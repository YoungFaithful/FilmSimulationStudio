import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';
import { CameraError } from '../core/develop-queue.js';
import { fieldOf, propertyOf, SLOT_FIELDS, type SlotField } from '../core/slots.mjs';
import type { CameraSlot, DevelopErrorCode, SlotContent, SlotProven, SlotValues } from '../shared/types.js';

// The helper's protocol for the custom settings: one JSON object per line in both directions, see native/macos/develop/main.swift.
type SlotCommand =
  | { id: number; kind: 'slots.read' }
  | { id: number; kind: 'settings.backup'; out: string }
  | { id: number; kind: 'slot.write'; slot: number; expected: { nameBytes: string; bytes: string }; values: [property: number, value: number][]; name?: string };
type WithoutId<T> = T extends unknown ? Omit<T, 'id'> : never;
/** `bytes`: all fields as received, in hexadecimal; the helper wants to see them again before it writes. */
interface SlotEvent { slot: number; name: string; nameBytes: string; bytes: string; values: [property: number, value: number][] }
export interface SlotsReady { event: 'ready'; model: string; firmware: string; proven: SlotProven }
/** What had become of a write when something went wrong. Numbers are properties; 0xD18D is the name. */
interface Outcome { written?: number[]; refused?: number; uncertain?: number; pointerBack?: boolean }
type HelperEvent =
  | SlotsReady
  | { event: 'progress'; id: number; done: number; total: number }
  | ({ event: 'slot'; id: number } & SlotEvent)
  | { event: 'slotsRead'; id: number; pointer: number }
  | ({ event: 'slotWritten'; id: number; written: number[] } & SlotEvent)
  | { event: 'settingsSaved'; id: number; file: string; bytes: number }
  | { event: 'refused'; id: number; reason: string }
  | ({ event: 'stopped'; code: DevelopErrorCode; reason: string; powerCycle: boolean } & Outcome)
  | { event: 'closed' };

const NAME = 0xd18d;
const named = (property: number | undefined) => (property === undefined ? undefined : property === NAME ? 'name' as const : fieldOf(property));
const fieldsOf = (properties: number[] = []) => properties.map(fieldOf).filter((field) => field !== undefined);

/** An error of a write also says what the slot holds now. */
export class SlotError extends CameraError {
  written: SlotField[];
  isNameWritten: boolean;
  refused: SlotField | 'name' | undefined;
  uncertain: SlotField | 'name' | undefined;

  constructor(code: DevelopErrorCode, reason?: string, powerCycle?: boolean, { written = [], refused, uncertain }: Outcome = {}) {
    super(code, reason, powerCycle);
    this.written = fieldsOf(written);
    this.isNameWritten = written.includes(NAME);
    this.refused = named(refused);
    this.uncertain = named(uncertain);
  }
}

interface Job extends PromiseWithResolvers<HelperEvent> { onProgress: (done: number, total: number, slot?: CameraSlot) => void }

/**
 * One run of `filmsimulationstudio-develop --slots`: one camera session for the custom settings, one job at a time. All rules about
 * what may be sent, in which order, and when to stop are in the helper, not here.
 */
export class SlotSession {
  ready: Promise<SlotsReady>;
  /** Resolves when the session is over, with the error if there was one. */
  ended: Promise<SlotError | null>;
  over = false;
  #opening = Promise.withResolvers<SlotsReady>();
  #ending = Promise.withResolvers<SlotError | null>();
  #child: ChildProcessWithoutNullStreams;
  #jobs = new Map<number, Job>();
  #error: SlotError | null = null;
  #isClosed = false;
  #isClosing = false;
  #nextId = 1;
  /** As last received in this session. */
  #bytes = new Map<number, { nameBytes: string; bytes: string }>();

  /** @param allowUnproven only for the supervised test script: also what was never written on a real camera */
  constructor({ binary, log = () => {}, allowUnproven = false }: { binary: string; log?: (line: string) => void; allowUnproven?: boolean }) {
    this.ready = this.#opening.promise;
    this.ready.catch(() => {}); // whoever needs it awaits it
    this.ended = this.#ending.promise;
    this.#child = spawn(binary, ['--slots', ...(allowUnproven ? ['--allow-unproven'] : [])], { stdio: 'pipe' });
    this.#child.stdin.on('error', () => {}); // the process is gone; 'close' tells the rest
    createInterface({ input: this.#child.stderr }).on('line', log);
    createInterface({ input: this.#child.stdout }).on('line', (line) => this.#receive(line));
    this.#child.on('error', (error) => this.#end(new SlotError('helper', error.message)));
    // Without a last word from the helper in the middle of a job, nobody knows where the pointer is.
    this.#child.on('close', (code) => this.#end(this.#error || (this.#isClosed ? null : new SlotError('helper', `helper ended (${code})`, this.#jobs.size > 0))));
  }

  /** @param onSlot called for every slot as soon as it is there */
  async readAll(onSlot: (slot: CameraSlot, done: number) => void): Promise<{ selected: number; slots: CameraSlot[] }> {
    const slots: CameraSlot[] = [];
    const end = await this.#run({ kind: 'slots.read' }, (_done, _total, slot) => {
      if (!slot) return;
      slots.push(slot);
      onSlot(slot, slots.length);
    });
    if (end.event !== 'slotsRead' || slots.length !== 7) throw new SlotError('helper', 'incomplete answer');
    return { selected: end.pointer, slots };
  }

  async saveSettings(out: string) {
    await this.#run({ kind: 'settings.backup', out });
  }

  /** The slot must have been read in this session. @param name only when it is to be changed */
  async write(slot: number, values: Partial<SlotValues>, name: string | undefined, onProgress: (done: number, total: number) => void) {
    const expected = this.#bytes.get(slot);
    if (!expected) throw new SlotError('refused', 'the slot was not read in this session');
    const pairs = SLOT_FIELDS.filter((field) => values[field] !== undefined).map((field) => [propertyOf(field), values[field]!] as [number, number]);
    const end = await this.#run({ kind: 'slot.write', slot, expected, values: pairs, ...(name !== undefined && { name }) }, onProgress);
    if (end.event !== 'slotWritten') throw new SlotError('helper', 'incomplete answer');
    return { slot: this.#take(end), written: fieldsOf(end.written), isNameWritten: end.written.includes(NAME) };
  }

  /** Ends the session once the camera is idle; a job that has begun is completed first. Rejects if that did not go well. */
  async close() {
    this.#isClosing = true;
    this.#child.stdin.end();
    const error = await this.ended;
    if (error) throw error;
  }

  #run(command: WithoutId<SlotCommand>, onProgress: Job['onProgress'] = () => {}): Promise<HelperEvent> {
    if (this.over || this.#isClosing) return Promise.reject(this.#error || new SlotError('lost'));
    const id = this.#nextId++;
    const job: Job = { ...Promise.withResolvers<HelperEvent>(), onProgress };
    this.#jobs.set(id, job);
    this.#child.stdin.write(`${JSON.stringify({ id, ...command })}\n`);
    return job.promise.finally(() => this.#jobs.delete(id));
  }

  #take({ slot, name, nameBytes, bytes, values }: SlotEvent): CameraSlot {
    this.#bytes.set(slot, { nameBytes, bytes });
    return { slot, name, values: Object.fromEntries(values.map(([property, value]) => [fieldOf(property), value])) as SlotContent['values'] };
  }

  #receive(line: string) {
    let event: HelperEvent;
    try {
      event = JSON.parse(line);
    } catch {
      return;
    }
    const job = 'id' in event ? this.#jobs.get(event.id) : undefined;
    if (event.event === 'ready') this.#opening.resolve(event);
    else if (event.event === 'progress') job?.onProgress(event.done, event.total);
    else if (event.event === 'slot') {
      const slot = this.#take(event); // also when nobody waits for it any more
      job?.onProgress(event.slot, 7, slot);
    } else if (event.event === 'refused') job?.reject(new SlotError('refused', event.reason));
    else if (event.event === 'stopped') this.#error ??= new SlotError(event.code, event.reason, event.powerCycle, event);
    else if (event.event === 'closed') this.#isClosed = true;
    else job?.resolve(event);
  }

  #end(error: SlotError | null) {
    if (this.over) return;
    this.over = true;
    this.#error = error;
    this.#ending.resolve(error);
    const reason = error || new SlotError('lost');
    this.#opening.reject(reason);
    for (const job of this.#jobs.values()) job.reject(reason);
  }
}
