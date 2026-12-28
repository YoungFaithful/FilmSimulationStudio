import path from 'node:path';
import fs from 'node:fs/promises';
import { editKey, type Location, type LocationEdit } from '../core/location.mjs';
import type { CopyEditor, MetaReader } from '../core/meta.js';
import { scanSource, addVersion, applyCaptureTimes, setCaptureTime, photoKey, newestFirst, type Photo, type PhotoFile, type SavedFile } from '../core/scan.js';
import { buildPlan, isCopyOf, isInside, type Plan } from '../core/plan.js';
import { removeLeftovers } from '../core/save-beside.js';
import type { DevelopedRecord, Store } from '../core/store.js';
import { runPlan } from '../core/transfer.js';
import { developedOf, parseVersion, versionId } from '../core/versions.js';
import { listSources, eject } from '../core/volumes.js';
import type { ScanResult, Send } from '../shared/ipc.js';
import type { DevelopPlace, MarkChange, Meta, PhotoLite, PlanOptions, PlanPreview, Progress, RunOutcome, Settings, VersionLite } from '../shared/types.js';
import type { Previews } from './previews.js';

const META_BATCH = 48;
const PROGRESS_INTERVAL_MS = 80;

export interface OpenSource {
  /** Number of the scan. */
  number: number;
  /** Real path. */
  root: string;
  photos: Photo[];
  name: string;
  /** Path of the memory card the folder is on. */
  card: string | null;
}
export interface SessionDeps {
  store: Store;
  metaReader: Pick<MetaReader, 'read' | 'readMany'> & Partial<Pick<MetaReader, 'saysLocation'>> & CopyEditor;
  previews: Pick<Previews, 'warm'>;
  /** Settings including defaults. */
  getSettings: () => Settings;
  send: Send;
  /** Native dialog. */
  confirmDelete: (plan: Plan, sourceName: string) => Promise<boolean>;
  /** Purging old rejects, which a run has to wait for. */
  tidied?: Promise<unknown>;
  /** Whether photos are being developed, which may add files to the source. */
  isDeveloping?: () => boolean;
}

/** The open source folder and everything that happens to it. */
interface Session extends SessionDeps {}
class Session {
  /** Number of the latest scan. */
  scanNumber: number;
  source: OpenSource | null;
  /** Fingerprint of the plan the summary showed last. */
  confirmedPreview: string | null;
  previewNumber: number;
  hashes: Map<string, Promise<string>>;
  run: { controller: AbortController } | null;

  constructor(deps: SessionDeps) {
    Object.assign(this, deps);
    this.scanNumber = 0;
    this.source = null;
    this.confirmedPreview = null;
    this.previewNumber = 0;
    this.hashes = new Map();
    this.run = null;
  }

  async scan(root: string): Promise<ScanResult> {
    const number = ++this.scanNumber;
    this.source = null;
    this.hashes = new Map();
    await removeLeftovers(root, this.store.getLeftovers(), this.store.journal).catch(() => {}); // an unreadable folder is reported by the scan
    const [{ root: absRoot, photos }, sources] = await Promise.all([scanSource(root, this.store.isOwnVersion), listSources()]);
    await this.#findSaved(photos);
    if (number !== this.scanNumber) throw new Error('superseded by a newer scan');
    const cache = this.store.getMetaCache();
    applyCaptureTimes(photos, cache, this.store.getShifts(absRoot));
    const locations = this.store.getLocations(absRoot);
    for (const photo of photos) {
      photo.location = locations[photo.key];
      for (const version of photo.versions) version.writtenLocation = this.store.writtenLocationOf(version, photo.raw!);
    }
    const card = sources.find((s) => s.isCard && isInside(s.path, absRoot));
    const source = {
      number, root: absRoot, photos,
      name: card && card.path === absRoot ? card.name : path.basename(absRoot) || absRoot,
      card: card?.path || null,
    };
    this.source = source;
    const marks = this.store.getMarks(absRoot);
    // After the reply, so the renderer knows the photos before their metadata arrives.
    setImmediate(() => this.#readAhead(source));
    return {
      root: absRoot, name: source.name, card: source.card, scan: number,
      photos: photos.map((photo) => this.#toLite(photo)), marks: Object.fromEntries(photos.filter((p) => marks[p.key]).map((p) => [p.key, marks[p.key]!])), history: this.store.getHistory(),
    };
  }

  /** Ids stay valid for one scan, so a request has to name the scan it belongs to. */
  findPhoto(scan: string | null, id: string | undefined) {
    if (!this.source || String(this.source.number) !== scan || !/^\d+$/.test(id!)) return undefined;
    return this.source.photos[Number(id)];
  }

  /** Pictures developed earlier and saved on this computer, as far as they are still there. Never part of a plan. */
  async #findSaved(photos: Photo[]) {
    await Promise.all(photos.map(async (photo) => {
      const records = this.store.getDeveloped(photo.key);
      if (!records.length) return;
      const found = await Promise.all(records.map(async (record) => {
        const st = await fs.lstat(record.path).catch(() => null);
        return st?.isFile() && st.size === record.size && savedFile(record);
      }));
      photo.saved = found.filter(Boolean) as SavedFile[];
    }));
  }

  /**
   * A photo of this source was developed.
   * @param file a PhotoFile when it is next to the original
   * @param place next to the original or in the folder on this computer
   * @returns id of the new picture
   */
  addDeveloped(photo: Photo, file: DevelopedRecord, place: DevelopPlace) {
    if (place === 'original') {
      addVersion(photo, file as SavedFile);
      this.store.addVersion(photo.raw!, file as SavedFile);
    } else {
      photo = this.source?.photos.find((p) => p.key === photo.key) ?? photo; // "Save as" may come after another scan
      photo.saved = [...(photo.saved || []), savedFile(file)];
      this.store.addDeveloped(photo.key, file);
    }
    if (this.source?.photos.includes(photo)) this.send('versions', this.#toLite(photo));
    return versionId(file);
  }

  async getMeta(id: number): Promise<Meta | null> {
    const photo = this.source?.photos[id];
    if (!photo) return null;
    const cached = this.store.getMetaCache()[photo.key];
    return isComplete(cached) ? cached : this.metaReader.read(photo).catch(() => cached ?? {});
  }

  /**
   * Background work after a scan: capture data of all photos, newest first and pushed in batches, and thumbnails.
   * Thumbnails take a few seconds for a whole card, capture data ten times as long, and both compete for the card
   * reader. So thumbnails go first, right after the capture data of the photos on the first screen.
   */
  async #readAhead(source: OpenSource) {
    const current = () => this.source === source;
    if (!current()) return;
    const stills = source.photos.filter((p) => p.image);
    const others = source.photos.filter((p) => !p.image);
    const cache = this.store.getMetaCache();
    const known = source.photos.filter((p) => isComplete(cache[p.key]));
    const unknown = source.photos.filter((p) => !isComplete(cache[p.key]));
    const push = (photos: Photo[], metas: Meta[]) => {
      const shifts = this.store.getShifts(source.root);
      this.send('meta', photos.map((photo, i) => {
        // The ids stay as they are: the renderer sorts by time itself.
        setCaptureTime(photo, metas[i], shifts[photo.key]);
        return { id: photo.id, meta: metas[i]!, time: photo.time };
      }));
    };
    if (known.length) push(known, known.map((p) => cache[p.key]!));
    for (let i = 0; i < unknown.length; i += META_BATCH) {
      const batch = unknown.slice(i, i + META_BATCH);
      const read = await this.metaReader.readMany(batch);
      const metas = read.map((meta, n) => (Object.keys(meta).length ? meta : cache[batch[n]!.key] ?? meta));
      if (!current()) return;
      batch.forEach((photo, n) => {
        // An empty result may be a passing read error, so it is tried again next time.
        if (Object.keys(read[n]!).length) this.store.putMeta(photo.key, metas[n]!);
      });
      push(batch, metas);
      if (i === 0) await this.previews.warm(stills, current);
    }
    if (!unknown.length) await this.previews.warm(stills, current);
    await this.previews.warm(others, current);
  }

  setMarks(changes: MarkChange[]) {
    if (!this.source) return;
    const photos = new Map(this.source.photos.map((p) => [p.key, p]));
    const known = changes.filter((c) => photos.has(c.key));
    const outdated = known.map((c) => photoKey(photos.get(c.key)!)).filter((key, i) => key !== known[i]!.key);
    this.store.setMarks(this.source.root, [...outdated.map((key) => ({ key, mark: null })), ...known]);
  }

  /**
   * Corrects the capture time of some photos; the card is not touched. Ids and thumbnails stay valid.
   * @param minutes total correction, 0 removes it
   * @returns all photos, newest first
   */
  setTimeShift(ids: number[], minutes: number) {
    if (!this.source) throw new Error('no source is open');
    const { root, photos } = this.source;
    const cache = this.store.getMetaCache();
    this.store.setShifts(root, ids.map((id) => ({ key: photos[id]!.key, minutes })));
    for (const id of ids) setCaptureTime(photos[id]!, cache[photos[id]!.key], minutes);
    return [...photos].sort(newestFirst).map((photo) => this.#toLite(photo));
  }

  /**
   * Changes or removes the location of some photos, of all or of none; the card is not touched.
   * @param changes edit null: what the camera wrote counts again @returns these photos
   */
  setLocations(changes: { id: number; edit: LocationEdit | null }[]) {
    if (!this.source) throw new Error('no source is open');
    const { root, photos } = this.source;
    const known = changes.map(({ id, edit }) => ({ photo: photos[id]!, edit }));
    this.store.changeLocations(root, known.map(({ photo, edit }) => ({ key: photo.key, edit })));
    for (const { photo, edit } of known) photo.location = edit ?? undefined;
    return known.map(({ photo }) => this.#toLite(photo));
  }

  /** What the file of the camera says; undefined while unknown. */
  originalLocation = (photo: Pick<Photo, 'key'>): Location | null | undefined => this.store.getMetaCache()[photo.key]?.location;

  /** Copies of developed pictures need the original location when there is no edit, so it is read now if the scan has not come that far. */
  async readOriginals(photos: Photo[]) {
    await Promise.all(photos.filter((photo) => !photo.location && developedOf(photo).length && this.originalLocation(photo) === undefined).map(async (photo) => {
      const meta = await this.metaReader.read(photo).catch(() => undefined);
      if (isComplete(meta)) this.store.putMeta(photo.key, meta);
    }));
  }

  async #plan(options: PlanOptions) {
    if (!this.source) throw new Error('no source is open');
    const { root, photos } = this.source;
    if (options.backup || options.upload) await this.readOriginals(photos);
    const plan = await buildPlan({
      root,
      photos,
      marks: this.store.getMarks(root),
      history: this.store.getHistory(),
      copies: this.store.getCopies(),
      shifts: this.store.getShifts(root),
      locations: this.store.getLocations(root),
      originalLocation: (key) => this.originalLocation({ key }),
      saysLocation: this.metaReader.saysLocation,
      settings: this.getSettings(),
      options,
      isRawWanted: this.store.rawWantedCheck(),
      hashes: this.hashes,
    });
    for (const repair of plan.repairs) this.store.repairCopy(repair);
    return plan;
  }

  async previewPlan(options: PlanOptions): Promise<PlanPreview> {
    const number = ++this.previewNumber;
    this.confirmedPreview = null;
    const plan = await this.#plan(options);
    if (number === this.previewNumber) this.confirmedPreview = fingerprint(plan);
    return { ...plan.summary, blocked: plan.blocked.length > 0, unmarkedRaws: plan.deletes.filter((d) => d.reason === 'unmarkedRaw').length };
  }

  /** Runs exactly what the summary showed. Anything that deletes needs the native confirmation first. */
  async runPlan(options: PlanOptions): Promise<RunOutcome> {
    if (this.run) throw new Error('already running');
    if (this.isDeveloping?.()) throw new Error('photos are being developed');
    const controller = new AbortController();
    this.run = { controller };
    try {
      await this.tidied;
      const source = this.source;
      const plan = await this.#plan(options);
      if (fingerprint(plan) !== this.confirmedPreview) return { status: 'changed' };
      const allowDelete = plan.deletes.length > 0 && (await this.confirmDelete(plan, source!.name));
      if (plan.deletes.length > 0 && !allowDelete) return { status: 'cancelled' };
      this.confirmedPreview = null; // the next run needs a new summary
      const result = await runPlan(plan, {
        root: source!.root,
        allowDelete,
        signal: controller.signal,
        onProgress: throttle((p) => this.send('progress', p), PROGRESS_INTERVAL_MS),
        onCopied: (job) => this.store.addCopy(job),
        beforeDelete: () => this.store.flush(),
        shiftDates: this.metaReader.shiftDates,
        ...(this.metaReader.writeLocation && { writeLocation: this.metaReader.writeLocation }),
      });
      this.hashes = new Map();
      this.store.setMarks(source!.root, result.deletedKeys.map((key) => ({ key, mark: null })));
      const saveError = await this.store.flush().then(() => undefined, (err: Error) => err.message);
      return { status: 'done', result, saveError };
    } finally {
      this.run = null;
    }
  }

  cancelRun() {
    this.run?.controller.abort();
  }

  async eject() {
    const card = this.source?.card;
    if (!card) throw new Error('the source is not a card');
    if (this.run) throw new Error('still running');
    if (this.isDeveloping?.()) throw new Error('photos are being developed');
    this.source = null; // stops the background reading that would keep the card busy
    await eject(card);
  }

  #toLite(photo: Photo): PhotoLite {
    return {
      id: photo.id, key: photo.key, name: photo.name, time: photo.time, shiftMin: photo.shiftMin, location: photo.location ?? null, size: photo.size,
      image: photo.image?.ext || null, raw: Boolean(photo.raw), video: Boolean(photo.video),
      files: photo.files.map(({ name, size, kind }) => ({ name, size, kind })),
      versions: developedOf(photo).map((file) => this.#versionToLite(photo, file)),
    };
  }

  #versionToLite(photo: Photo, file: PhotoFile): VersionLite {
    const version = { id: versionId(file), name: file.name, writtenLocation: file.writtenLocation ?? '' }; // up to 0.4.0 nothing was written
    if (!photo.versions.includes(file)) return { ...version, look: (file as SavedFile).look, place: 'folder', isBackedUp: false };
    const copy = this.store.copyOf('backup', photo.key, file.name);
    return { ...version, look: parseVersion(path.parse(file.name).name, file.ext)?.look, place: 'original', isBackedUp: Boolean(copy) && isCopyOf(copy!, photo, file) };
  }
}

/** What versions up to 0.3.0 read says nothing about the location, so it is read again once. */
const isComplete = (meta: Meta | undefined): meta is Meta => meta?.location !== undefined;

const savedFile = ({ path: file, size, mtimeMs, look, writtenLocation }: DevelopedRecord): SavedFile => {
  const name = path.basename(file);
  return { path: file, name, ext: path.extname(name).slice(1).toUpperCase(), kind: 'image', size, mtimeMs, look, ...(writtenLocation !== undefined && { writtenLocation }) };
};

/** Two plans with the same fingerprint copy and delete exactly the same files. */
const fingerprint = (plan: Plan) => JSON.stringify([
  plan.blocked,
  plan.jobs.map((j) => [j.src, j.dst, j.size, j.mtimeMs, j.shiftMin, editKey(j.location), j.replaces?.hash]),
  plan.deletes.map((d) => [d.path, d.size, d.mtimeMs, d.needsCopy]),
]);

/** Passes on the first, the last and in between at most one call per interval. */
function throttle(fn: (p: Progress) => void, interval: number) {
  let last = 0;
  return (p: Progress) => {
    const now = Date.now();
    if (now - last < interval && p.filesDone < p.filesTotal) return;
    last = now;
    fn(p);
  };
}

export { Session };
