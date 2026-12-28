import { randomUUID } from 'node:crypto';
import { createWriteStream, type WriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { DevelopQueue, CameraError, type Superseded } from '../core/develop-queue.js';
import { cleanLook, fitLook, HEIF_NEEDS, heifProblem, lookText, readAsShot, type Look } from '../core/look.mjs';
import { hashFile, isInside, nearestExisting } from '../core/plan.js';
import type { MetaReader } from '../core/meta.js';
import { saveBeside, SaveError, type SaveJob } from '../core/save-beside.js';
import type { Photo } from '../core/scan.js';
import type { DevelopedRecord } from '../core/store.js';
import { versionSuffix } from '../core/versions.js';
import { listSources } from '../core/volumes.js';
import { CameraSession, type ReadyEvent, type RenderedEvent, type RenderKind } from './camera-session.js';
import type { Send } from '../shared/ipc.js';
import type {
  Answer, CameraHalt, DevelopedPicture, DevelopError, DevelopErrorCode, DevelopFormat, DevelopPlace, DevelopProgress, ExportResult, OpenedPhoto, RenderSlot, SavedPicture,
  SaveErrorCode, Settings,
} from '../shared/types.js';
import type { OpenSource } from './session.js';

export interface DevelopDeps {
  /** Absolute path of filmsimulationstudio-develop. */
  binary: string;
  /** For temporary pictures; emptied on start. */
  folder: string;
  logFile: string;
  send: Send;
  findPhoto: (id: number) => Photo | undefined;
  getSource: () => Pick<OpenSource, 'number' | 'root' | 'card'> | null;
  getSettings: () => Pick<Settings, 'developDir' | 'developPlace'>;
  metaReader: Pick<MetaReader, 'shiftDates'>;
  /** @returns the id of the picture */
  onSaved?: (photo: Photo, file: DevelopedRecord, place: DevelopPlace) => string;
  /** Whether files of the source are being copied or deleted. */
  isSourceBusy?: () => boolean;
  /** A camera error of an earlier run of the app that still counts. */
  loadHalt?: () => CameraHalt | null | undefined;
  saveHalt?: (halt: CameraHalt | null) => void;
  /** No real camera, so the files get a name that says so. */
  simulated?: boolean;
  /** Why there is no camera access. */
  unavailable: DevelopErrorCode | null;
  /** Replaces fs.statfs in tests. */
  statfs?: (folder: string) => Promise<{ bavail: number; bsize: number }>;
}
/** What the queue and the camera session need to know about a photo. */
interface DevelopPhoto {
  /** Scan number and id, so that photos of different scans are different. */
  id: string;
  key: string;
  name: string;
  shiftMin: number;
  /** Path of the RAW file. */
  raf: string;
  photoId: number;
  photo: Photo;
  root: string;
}
interface Picture extends RenderedEvent { slot: RenderSlot; token: string }
interface Target { folder: string; isBeside: boolean; lookName: string }
type Extension = SaveJob['extension'];
type SavedAt = { file: Omit<DevelopedRecord, 'look'>; place: DevelopPlace; fallback?: SaveErrorCode | undefined };

const KINDS: Record<RenderSlot, RenderKind> = { preview: 'small-jpeg', detail: 'full-jpeg' };
const MIN_FREE_BYTES = 150e6; // a result that cannot be saved would leave the camera in the middle of its work
const KEEP: Record<RenderSlot, number> = { preview: 20, detail: 2 }; // finished pictures that can be shown again without the camera

/** Development in the camera: previews, 100 % details and finished files. The RAF itself is only ever read. */
interface Develop extends DevelopDeps {}
class Develop {
  /** By `${slot}|${photo key}|${settings}`, least recently used first. */
  pictures: Map<string, Picture>;
  /** Number of the next temporary file or token. */
  nextFile: number;
  /** The export that is running. */
  batch: ExportResult | null;
  queue: DevelopQueue<DevelopPhoto, ReadyEvent, CameraSession>;
  logStream?: WriteStream;

  constructor(deps: DevelopDeps) {
    Object.assign(this, deps);
    this.pictures = new Map();
    this.nextFile = 1;
    this.batch = null;
    this.queue = new DevelopQueue((photo) => this.#openSession(photo));
  }

  async prepare() {
    await fs.rm(this.folder, { recursive: true, force: true }).catch(() => {});
    await fs.mkdir(this.folder, { recursive: true });
    this.logStream = createWriteStream(this.logFile, { flags: 'w' }); // only the last run, no names of photos or people
    this.logStream.on('error', () => {});
    const halt = this.loadHalt?.();
    if (halt) this.queue.halted = new CameraError(halt.code as DevelopErrorCode, halt.reason, true);
  }

  /** What the photo looks like as shot. Opens the camera session if necessary. */
  open(id: number): Promise<Answer<OpenedPhoto>> {
    return this.#answer(this.queue.latest('preview', this.#photo(id), async (_session, info) => ({ asShot: readAsShot(info.cells), model: info.model, firmware: info.firmware })));
  }

  async render(id: number, slot: RenderSlot, look: Look): Promise<Answer<DevelopedPicture>> {
    const photo = this.#photo(id);
    const settings = lookText(cleanLook(look));
    const key = `${slot}|${photo.key}|${settings}`;
    const known = this.pictures.get(key);
    if (known) {
      this.pictures.delete(key); // most recently used goes last
      this.pictures.set(key, known);
      return show(known);
    }
    return this.#answer(this.queue.latest(slot, photo, async (session) => {
      await this.#checkSpace(this.folder);
      const result = await session.render(KINDS[slot], settings, this.#newFile('.JPG'));
      const picture = { ...result, slot, token: String(this.nextFile++) };
      this.pictures.set(key, picture);
      await this.#forgetOld(slot);
      return show(picture);
    }));
  }

  /** Path of a picture for ft://develop/<token> */
  findPicture(token: string | undefined) {
    return [...this.pictures.values()].find((p) => p.token === token)?.file ?? null;
  }

  /**
   * Develops photos one after the other and saves them. Progress is sent as 'developProgress'.
   * Next to the original when the user chose that (`developPlace`), otherwise, or when that does not work, in the folder on
   * this computer; `fallback` in the result then says why.
   * @param options name: of the saved look or recipe, if applied unchanged
   */
  async export(ids: number[], look: Look, { format, name = '' }: { format: DevelopFormat; name?: string }): Promise<ExportResult> {
    if (this.batch) throw new Error('Already developing');
    const style = cleanLook(look);
    const photos = ids.map((id) => this.#photo(id));
    const { developDir: folder, developPlace } = this.getSettings();
    const target: Target = { folder, isBeside: developPlace === 'original', lookName: name };
    const result: ExportResult = { done: [], failed: [], cancelled: false };
    this.batch = result; // cancel() notes it there
    const progress = (photo: DevelopPhoto, state: DevelopProgress['state']) => this.send('developProgress', { id: photo.photoId, state, done: result.done.length + result.failed.length, total: photos.length });
    try {
      if (!target.isBeside) await this.#checkFolder(folder);
      if (result.cancelled) return result;
      await Promise.all(photos.map(async (photo) => {
        try {
          const saved: (SavedPicture & { superseded?: never }) | Superseded = await this.queue.add(photo, async (session, info) => {
            progress(photo, 'running');
            return this.#develop(session, info, photo, style, format, target);
          });
          if (saved.superseded) return;
          result.done.push({ id: photo.photoId, ...saved });
          progress(photo, 'done');
        } catch (error) {
          result.failed.push({ id: photo.photoId, name: photo.name, error: describe(error) });
          progress(photo, 'failed');
        }
      }));
      return result;
    } catch (error) {
      return { ...result, cancelled: false, error: describe(error) };
    } finally {
      this.batch = null;
    }
  }

  /** The photo in the camera is finished, the others are left out. */
  cancel() {
    if (this.batch) this.batch.cancelled = true;
    this.queue.clear();
  }

  /** Lets go of the camera. */
  async close() {
    this.cancel();
    await this.queue.close();
    if (this.queue.session) return;
    this.send('develop', { state: this.queue.halted ? 'halted' : 'idle' });
  }

  reset() {
    this.queue.reset();
    this.saveHalt?.(null);
    this.send('develop', { state: 'idle' });
  }

  async dispose() {
    this.unavailable ??= 'lost';
    await this.close();
    this.logStream?.end();
    await fs.rm(this.folder, { recursive: true, force: true }).catch(() => {});
  }

  #photo(id: number): DevelopPhoto {
    const photo = this.findPhoto(id);
    if (!photo?.raw) throw new TypeError('invalid argument: id');
    return { id: `${this.getSource()!.number}|${id}`, key: photo.key, name: photo.name, shiftMin: photo.shiftMin, raf: photo.raw.path, photoId: id, photo, root: this.getSource()!.root };
  }

  #openSession(photo: DevelopPhoto) {
    if (this.unavailable) throw new CameraError(this.unavailable);
    const session = new CameraSession({
      binary: this.binary, raf: photo.raf, log: (line) => this.logStream?.write(`${line}\n`),
      onState: (state) => this.send('develop', { state, id: photo.photoId }),
    });
    session.ready.then(({ model, firmware }) => this.send('develop', { state: 'ready', id: photo.photoId, model, firmware }), () => {});
    session.ended.then((error) => {
      if (error?.powerCycle) this.saveHalt?.({ code: error.code, reason: error.message });
      this.send('develop', { state: error?.powerCycle ? 'halted' : 'idle', error: error && describe(error) });
    });
    return session;
  }

  async #develop(
    session: CameraSession, info: ReadyEvent, photo: DevelopPhoto, style: Look, format: DevelopFormat, target: Target,
  ): Promise<SavedPicture> {
    const asShot = readAsShot(info.cells);
    const heif = format === 'heif';
    const fitted = fitLook(heif ? { 'colour-space': HEIF_NEEDS['colour-space'], ...style } : style, asShot);
    const problem = heif && heifProblem(fitted.look, asShot);
    if (problem) throw new CameraError('refused', `heif:${problem}`);
    await this.#checkSpace(this.folder);
    if (!target.isBeside) await this.#checkSpace(target.folder);
    const extension = heif ? '.HIF' : '.JPG';
    const result = await session.render(heif ? 'full-heif' : 'full-jpeg', lookText(fitted.look), this.#newFile(extension));
    try {
      const look = versionSuffix(target.lookName, fitted.look.film ?? asShot.look.film);
      const { file, place, fallback } = await this.#save(result.file, photo, look, extension, target);
      const version = this.onSaved?.(photo.photo, { ...file, look }, place);
      return { file: file.path, place, fallback, version, notes: fitted.notes, warnings: result.warnings };
    } catch (error) {
      if (error instanceof CameraError) throw error;
      throw new CameraError('photo', `saving failed: ${(error as Error).message}`); // the camera is fine
    } finally {
      await fs.rm(result.file, { force: true }).catch(() => {});
    }
  }

  /**
   * Next to the original the picture keeps the time of the camera clock, like all files there: a correction is written into
   * the copies when they are made. In the folder it is a finished copy and gets the corrected time now.
   */
  async #save(from: string, photo: DevelopPhoto, look: string, extension: Extension, target: Target): Promise<SavedAt> {
    let fallback: SaveErrorCode | undefined;
    if (target.isBeside) {
      try {
        if (this.isSourceBusy?.()) throw new SaveError('busy');
        const suffix = this.simulated ? `${look}-simulated` : look;
        return { file: await saveBeside({ from, root: photo.root, original: photo.photo.raw!, suffix, extension }), place: 'original' };
      } catch (error) {
        if (!(error instanceof SaveError)) throw error;
        fallback = error.code;
        this.logStream?.write(`not saved next to the original: ${error.code}\n`);
      }
      await this.#checkFolder(target.folder);
      await this.#checkSpace(target.folder);
    }
    if (photo.shiftMin) await this.metaReader.shiftDates(from, photo.shiftMin);
    const name = path.basename(photo.raf).replace(/\.[^.]*$/, '') + (this.simulated ? ' (simulated)' : '');
    const file = await saveCopy(from, target.folder, name, extension);
    const { size, mtimeMs } = await fs.lstat(file);
    return { file: { path: file, size, mtimeMs }, place: 'folder', fallback };
  }

  /** The folder on this computer is never on a memory card or where the photos come from. */
  async #checkFolder(folder: string) {
    try {
      const existing = await nearestExisting(folder);
      const real = path.join(await fs.realpath(existing), path.relative(existing, folder));
      const source = this.getSource();
      const cards = (await listSources()).filter((s) => s.isCard).map((s) => s.path);
      for (const forbidden of [source!.root, source!.card, ...cards].filter(Boolean) as string[]) {
        const root = await fs.realpath(forbidden).catch(() => forbidden);
        if (isInside(root, real)) throw new CameraError('folder', 'the folder lies on the source');
      }
      await fs.mkdir(folder, { recursive: true });
    } catch (error) {
      throw error instanceof CameraError ? error : new CameraError('folder', (error as Error).message);
    }
  }

  /** Before anything is sent. */
  async #checkSpace(folder: string) {
    const disk = await (this.statfs || fs.statfs)(folder).catch(() => null);
    if (disk && disk.bavail * disk.bsize < MIN_FREE_BYTES) throw new CameraError('space', 'not enough free space');
  }

  #newFile(extension: Extension) {
    return path.join(this.folder, `${process.pid}-${this.nextFile++}${extension}`);
  }

  async #forgetOld(slot: RenderSlot) {
    const own = [...this.pictures].filter(([, p]) => p.slot === slot);
    for (const [key, picture] of own.slice(0, -KEEP[slot])) {
      this.pictures.delete(key);
      await fs.rm(picture.file, { force: true }).catch(() => {});
    }
  }

  /** Errors reach the page as data, because only the message of a rejected call would. */
  async #answer<T extends object>(promise: Promise<T | Superseded>): Promise<Answer<T>> {
    try {
      return await promise as Answer<T>;
    } catch (error) {
      return { error: describe(error) };
    }
  }
}

const show = ({ token, width, height, warnings, ms }: Picture): DevelopedPicture => ({ token, width, height, warnings, ms });
/** @param thrown a CameraError, or any error of the system */
const describe = (thrown: unknown): DevelopError => {
  const error = thrown as Error & { code?: string; powerCycle?: boolean };
  return { code: error.code || 'unknown', reason: error.message, powerCycle: Boolean(error.powerCycle) };
};

const isThere = (file: string) => fs.lstat(file).then(() => true, () => false);

/** Copies, compares with the original and only then gives the file its name. An existing file is never replaced. */
async function saveCopy(from: string, folder: string, name: string, extension: string) {
  for (let n = 1; ; n++) {
    const target = path.join(folder, `${name}${n === 1 ? '' : ` (${n})`}${extension}`);
    if (await isThere(target)) continue;
    const part = path.join(folder, `.${name}-${randomUUID()}.part`);
    await fs.copyFile(from, part, fs.constants.COPYFILE_EXCL);
    try {
      if ((await hashFile(part, fs)) !== (await hashFile(from, fs))) throw new Error('the copy differs');
      await fs.chmod(part, 0o644);
      await fs.link(part, target).catch(async (error: NodeJS.ErrnoException) => {
        if (error.code === 'EEXIST') throw error;
        if (await isThere(target)) throw Object.assign(new Error('the name is taken'), { code: 'EEXIST' });
        await fs.rename(part, target); // no hard links on this disk
      });
      return target;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    } finally {
      await fs.rm(part, { force: true });
    }
  }
}

export { Develop, saveCopy };
