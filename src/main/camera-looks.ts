import { createWriteStream, type WriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { CameraError } from '../core/develop-queue.js';
import type { CameraLibraryStore } from '../core/camera-library.js';
import { cleanContent, hasWrites, isSameContent, planWrite, type SlotField } from '../core/slots.mjs';
import type { Send } from '../shared/ipc.js';
import type { CameraAnswer, CameraBackup, CameraProgress, CameraRead, CameraWriteError, CameraWriteRequest, CameraWritten, SlotValues } from '../shared/types.js';
import type { Develop } from './develop.js';
import { SlotError, SlotSession, type SlotsReady } from './slot-session.js';

const KEPT_SETTINGS_FILES = 10;
const SETTINGS_FILE = /^settings-\d+-\d+\.dat$/;
/** The helper found another value than expected or was refused one. It closed normally, but nothing more is written until the camera was switched off and on. */
const RESTART_CODES = ['slotChanged', 'slotPointer', 'slotRefused', 'slotDiffers'];

export interface CameraLooksDeps {
  /** Absolute path of filmsimulationstudio-develop. */
  binary: string;
  logFile: string;
  /** For the camera's settings files. They hold its serial number and Wi-Fi password, so they never leave this folder. */
  folder: string;
  library: Pick<CameraLibraryStore, 'addBackup' | 'addSnapshot' | 'flush'>;
  /** There is one camera: this service and development take turns, and an error that needs a power cycle counts for both. */
  develop: Pick<Develop, 'batch' | 'close' | 'unavailable' | 'halted' | 'halt'>;
  send: Send;
  /** Only for scripts/slot-fieldtest.mts. The app never sets it. */
  allowUnproven?: boolean;
  /** Gets every line of the helper's log. */
  onLog?: (line: string) => void;
}

/**
 * The camera's custom settings C1 to C7. One operation at a time, one session that stays open between them until release().
 * A slot is only written when it still is what the user saw, and after a copy of it was saved. Nothing is repeated or put back
 * on its own.
 */
interface CameraLooks extends CameraLooksDeps {}
class CameraLooks {
  session: SlotSession | null = null;
  /** What was read in the open session. */
  known: CameraRead | null = null;
  #ready: SlotsReady | null = null;
  #operation: Promise<unknown> | null = null;
  /** Waiting for development to let go of the camera: nothing has been opened yet. */
  #isAcquiring = false;
  #isDisposed = false;
  #hasSettingsFile = false;
  #needsRestart = false;
  #logStream?: WriteStream;
  #nextFile = 1;

  constructor(deps: CameraLooksDeps) {
    Object.assign(this, deps);
  }

  async prepare() {
    await fs.mkdir(this.folder, { recursive: true, mode: 0o700 });
    await fs.chmod(this.folder, 0o700); // also a folder that was there before
    this.#logStream = createWriteStream(this.logFile, { flags: 'w', mode: 0o600 }); // only the last run
    this.#logStream.on('error', () => {});
  }

  /** Reads all seven slots. */
  read(): Promise<CameraAnswer<CameraRead>> {
    return this.#exclusive(async () => this.#readAll(await this.#open()));
  }

  /** Reads all seven slots and keeps them under this name. The camera's settings file is saved along with them. */
  backup(name: string): Promise<CameraAnswer<CameraRead & { backup: CameraBackup }>> {
    return this.#exclusive(async () => {
      const session = await this.#open();
      const read = await this.#readAll(session);
      await this.#saveSettings(session);
      const backup = this.library.addBackup(name, read);
      await this.library.flush();
      return { ...read, backup };
    });
  }

  /** Writes what is proven and leaves the rest as it is. */
  write({ slot, expected, target }: CameraWriteRequest): Promise<CameraAnswer<CameraWritten>> {
    let snapshot: string | undefined;
    return this.#exclusive(async () => {
      if (!Number.isInteger(slot) || slot < 1 || slot > 7) throw new TypeError('invalid argument: slot');
      if (this.#needsRestart) throw new CameraError('slotRestart', 'the camera was not switched off and on yet');
      const [seen, wanted] = [cleanContent(expected), cleanContent(target)];
      const session = await this.#open();
      const read = this.known ?? await this.#readAll(session);
      const current = read.slots[slot - 1]!;
      if (!isSameContent(current, seen)) throw new CameraError('slotChanged', 'the slot is not what was shown');
      const proven = this.allowUnproven ? { fields: ALL_PROPERTIES, name: true, selectedSlot: true } : read.proven;
      const plan = planWrite(slot, current, wanted, proven, read.selected);
      if (!hasWrites(plan)) throw new SlotError('refused', 'nothing that can be written');
      // From here on something may change: first a copy of the slot and of the camera's settings on this computer.
      snapshot = this.library.addSnapshot(current, read);
      await this.library.flush();
      if (!this.#hasSettingsFile) await this.#saveSettings(session);
      const values = Object.fromEntries(plan.writes.map((field) => [field, plan.result.values[field]])) as Partial<SlotValues>;
      this.#progress('writing', 0, 1);
      const name = plan.result.name === current.name ? undefined : plan.result.name;
      const result = await session.write(slot, values, name, (done, total) => this.#progress('writing', done, total));
      this.known = { ...read, slots: read.slots.map((s) => (s.slot === slot ? result.slot : s)) };
      return { ...result, snapshot };
    }, () => ({ snapshot }));
  }

  /** The user switched the camera off and on. */
  restarted() {
    this.#needsRestart = false;
  }

  /** Deletes the copies of the camera's settings file. The next write saves a new one first. @returns how many there were */
  async deleteSettingsFiles(): Promise<number> {
    while (this.#operation) await this.#operation;
    this.#hasSettingsFile = false;
    const files = await this.#settingsFiles();
    for (const file of files) await fs.rm(path.join(this.folder, file), { force: true });
    return files.length;
  }

  async #settingsFiles() {
    return (await fs.readdir(this.folder)).filter((f) => SETTINGS_FILE.test(f)).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  }

  /** Lets go of the camera. What has begun is completed first. Rejects with `busy` when that cannot be waited for. */
  async release() {
    if (this.#isAcquiring) throw new CameraError('busy', 'the custom settings are being opened');
    while (this.#operation) await this.#operation;
    const { session } = this;
    await session?.close().catch(() => {}); // `ended` deals with errors
  }

  async dispose() {
    this.#isDisposed = true;
    while (this.#operation) await this.#operation;
    await this.release();
    this.#logStream?.end();
  }

  async #exclusive<T extends object>(run: () => Promise<T>, more: () => Partial<CameraWriteError> = () => ({})): Promise<CameraAnswer<T>> {
    if (this.#operation) return { error: describe(new CameraError('busy')) };
    const operation = run().then((result): CameraAnswer<T> => result, (error: unknown) => {
      const restart = error instanceof SlotError && RESTART_CODES.includes(error.code);
      if (restart) this.#needsRestart = true;
      return { error: { ...describe(error), ...(restart && { restart }), ...more() } };
    });
    this.#operation = operation;
    const answer = await operation;
    this.#operation = null;
    this.#progress('idle', 0, 0);
    return answer;
  }

  async #open(): Promise<SlotSession> {
    const { develop } = this;
    const check = () => {
      if (this.#isDisposed) throw new CameraError('lost');
      if (develop.unavailable) throw new CameraError(develop.unavailable);
      if (develop.halted) throw develop.halted;
      if (develop.batch) throw new CameraError('busy', 'photos are being developed');
    };
    check();
    if (this.session && !this.session.over) return this.session;
    this.#progress('searching', 0, 0);
    this.#isAcquiring = true;
    try {
      await develop.close();
    } finally {
      this.#isAcquiring = false;
    }
    check();
    const session = new SlotSession({
      binary: this.binary, allowUnproven: this.allowUnproven === true,
      log: (line) => { this.#logStream?.write(`${line}\n`); this.onLog?.(line); },
    });
    this.session = session;
    this.known = null;
    this.#hasSettingsFile = false;
    session.ended.then((error) => {
      if (this.session === session) Object.assign(this, { session: null, known: null });
      if (error?.powerCycle) develop.halt(error);
    });
    this.#ready = await session.ready;
    return session;
  }

  async #readAll(session: SlotSession): Promise<CameraRead> {
    this.known = null;
    this.#progress('reading', 0, 7);
    const { selected, slots } = await session.readAll((slot, done) => this.send('camera', { state: 'reading', done, total: 7, slot }));
    const { model, firmware, proven } = this.#ready!;
    this.known = { model, firmware, proven, selected, slots, read: Date.now() };
    return this.known;
  }

  async #saveSettings(session: SlotSession) {
    this.#progress('saving', 0, 1);
    await session.saveSettings(path.join(this.folder, `settings-${Date.now()}-${this.#nextFile++}.dat`));
    this.#hasSettingsFile = true;
    for (const file of (await this.#settingsFiles()).slice(0, -KEPT_SETTINGS_FILES)) await fs.rm(path.join(this.folder, file), { force: true });
  }

  #progress(state: CameraProgress['state'], done: number, total: number) {
    this.send('camera', { state, done, total });
  }
}

const ALL_PROPERTIES = Array.from({ length: 0xd1a4 - 0xd18e + 1 }, (_, i) => 0xd18e + i);

const describe = (thrown: unknown): CameraWriteError => {
  const error = thrown as Partial<SlotError> & Error;
  return {
    code: error.code || 'unknown', reason: error.message, powerCycle: Boolean(error.powerCycle),
    ...(error instanceof SlotError && { written: error.written as SlotField[], isNameWritten: error.isNameWritten, refused: error.refused, uncertain: error.uncertain }),
  };
};

export { CameraLooks };
