'use strict';

const path = require('node:path');
const fs = require('node:fs/promises');
const { scanSource, addVersion, applyCaptureTimes, setCaptureTime, photoKey, newestFirst } = require('../core/scan');
const { buildPlan, isInside } = require('../core/plan');
const { runPlan } = require('../core/transfer');
const { developedOf, parseVersion, versionId } = require('../core/versions');
const { listSources, eject } = require('../core/volumes');

const META_BATCH = 48;
const PROGRESS_INTERVAL_MS = 80;

/** The open source folder and everything that happens to it. */
class Session {
  /**
   * @param {object} deps
   * @param {object} deps.store core store
   * @param {object} deps.metaReader core meta reader
   * @param {import('./previews').Previews} deps.previews
   * @param {() => object} deps.getSettings settings including defaults
   * @param {(event: string, payload: any) => void} deps.send pushes an event to the renderer
   * @param {(plan: object, sourceName: string) => Promise<boolean>} deps.confirmDelete native dialog
   */
  constructor(deps) {
    Object.assign(this, deps);
    this.scanNumber = 0;
    this.source = null;
    this.confirmedPreview = null;
    this.previewNumber = 0;
    this.hashes = new Map();
    this.run = null;
  }

  async scan(root) {
    const number = ++this.scanNumber;
    this.source = null;
    this.hashes = new Map();
    const [{ root: absRoot, photos }, sources] = await Promise.all([scanSource(root), listSources()]);
    await this.#findSaved(photos);
    if (number !== this.scanNumber) throw new Error('superseded by a newer scan');
    const cache = this.store.getMetaCache();
    applyCaptureTimes(photos, cache, this.store.getShifts(absRoot));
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
      photos: photos.map(toLite), marks: Object.fromEntries(photos.filter((p) => marks[p.key]).map((p) => [p.key, marks[p.key]])), history: this.store.getHistory(),
    };
  }

  /** Ids stay valid for one scan, so a request has to name the scan it belongs to. */
  findPhoto(scan, id) {
    if (!this.source || String(this.source.number) !== scan || !/^\d+$/.test(id)) return undefined;
    return this.source.photos[Number(id)];
  }

  /** Pictures developed earlier and saved on this computer, as far as they are still there. Never part of a plan. */
  async #findSaved(photos) {
    const records = this.store.getDeveloped();
    await Promise.all(photos.filter((photo) => records[photo.key]).map(async (photo) => {
      const found = await Promise.all(records[photo.key].map(async (record) => {
        const st = await fs.lstat(record.path).catch(() => null);
        return st?.isFile() && st.size === record.size && savedFile(record);
      }));
      photo.saved = found.filter(Boolean);
    }));
  }

  /**
   * A photo of this source was developed.
   * @param {object} photo @param {{ path: string, size: number, mtimeMs: number, look: string }} file
   * @param {'original' | 'folder'} place next to the original or in the folder on this computer
   * @returns {string} id of the new picture
   */
  addDeveloped(photo, file, place) {
    if (place === 'original') addVersion(photo, file);
    else {
      photo.saved = [...(photo.saved || []), savedFile(file)];
      this.store.addDeveloped(photo.key, file);
    }
    if (this.source?.photos.includes(photo)) this.send('versions', toLite(photo));
    return versionId(file);
  }

  async getMeta(id) {
    const photo = this.source?.photos[id];
    if (!photo) return null;
    return this.store.getMetaCache()[photo.key] || (await this.metaReader.read(photo).catch(() => ({})));
  }

  /**
   * Background work after a scan: capture data of all photos, newest first and pushed in batches, and thumbnails.
   * Thumbnails take a few seconds for a whole card, capture data ten times as long, and both compete for the card
   * reader. So thumbnails go first, right after the capture data of the photos on the first screen.
   */
  async #readAhead(source) {
    const current = () => this.source === source;
    if (!current()) return;
    const stills = source.photos.filter((p) => p.image);
    const others = source.photos.filter((p) => !p.image);
    const cache = this.store.getMetaCache();
    const known = source.photos.filter((p) => cache[p.key]);
    const unknown = source.photos.filter((p) => !cache[p.key]);
    const push = (photos, metas) => {
      const shifts = this.store.getShifts(source.root);
      this.send('meta', photos.map((photo, i) => {
        // The ids stay as they are: the renderer sorts by time itself.
        setCaptureTime(photo, metas[i], shifts[photo.key]);
        return { id: photo.id, meta: metas[i], time: photo.time };
      }));
    };
    if (known.length) push(known, known.map((p) => cache[p.key]));
    for (let i = 0; i < unknown.length; i += META_BATCH) {
      const batch = unknown.slice(i, i + META_BATCH);
      const metas = await this.metaReader.readMany(batch);
      if (!current()) return;
      batch.forEach((photo, n) => {
        // An empty result may be a passing read error, so it is tried again next time.
        if (Object.keys(metas[n]).length) this.store.putMeta(photo.key, metas[n]);
      });
      push(batch, metas);
      if (i === 0) await this.previews.warm(stills, current);
    }
    if (!unknown.length) await this.previews.warm(stills, current);
    await this.previews.warm(others, current);
  }

  setMarks(changes) {
    if (!this.source) return;
    const photos = new Map(this.source.photos.map((p) => [p.key, p]));
    const known = changes.filter((c) => photos.has(c.key));
    const outdated = known.map((c) => photoKey(photos.get(c.key))).filter((key, i) => key !== known[i].key);
    this.store.setMarks(this.source.root, [...outdated.map((key) => ({ key, mark: null })), ...known]);
  }

  /**
   * Corrects the capture time of some photos; the card is not touched. Ids and thumbnails stay valid.
   * @param {number[]} ids
   * @param {number} minutes total correction, 0 removes it
   * @returns {object[]} all photos, newest first
   */
  setTimeShift(ids, minutes) {
    if (!this.source) throw new Error('no source is open');
    const { root, photos } = this.source;
    const cache = this.store.getMetaCache();
    this.store.setShifts(root, ids.map((id) => ({ key: photos[id].key, minutes })));
    for (const id of ids) setCaptureTime(photos[id], cache[photos[id].key], minutes);
    return [...photos].sort(newestFirst).map(toLite);
  }

  async #plan(options) {
    if (!this.source) throw new Error('no source is open');
    const { root, photos } = this.source;
    return buildPlan({
      root,
      photos,
      marks: this.store.getMarks(root),
      history: this.store.getHistory(),
      copies: this.store.getCopies(),
      shifts: this.store.getShifts(root),
      settings: this.getSettings(),
      options,
      isRawWanted: this.store.rawWantedCheck(),
      hashes: this.hashes,
    });
  }

  async previewPlan(options) {
    const number = ++this.previewNumber;
    this.confirmedPreview = null;
    const plan = await this.#plan(options);
    if (number === this.previewNumber) this.confirmedPreview = fingerprint(plan);
    return { ...plan.summary, blocked: plan.blocked.length > 0 };
  }

  /**
   * Runs exactly what the summary showed. Anything that deletes needs the native confirmation first.
   * @returns {Promise<{ status: 'done' | 'cancelled' | 'changed', result?: object, saveError?: string }>}
   */
  async runPlan(options) {
    if (this.run) throw new Error('already running');
    const controller = new AbortController();
    this.run = { controller };
    try {
      await this.tidied;
      const source = this.source;
      const plan = await this.#plan(options);
      if (fingerprint(plan) !== this.confirmedPreview) return { status: 'changed' };
      const allowDelete = plan.deletes.length > 0 && (await this.confirmDelete(plan, source.name));
      if (plan.deletes.length > 0 && !allowDelete) return { status: 'cancelled' };
      this.confirmedPreview = null; // the next run needs a new summary
      const result = await runPlan(plan, {
        root: source.root,
        allowDelete,
        signal: controller.signal,
        onProgress: throttle((p) => this.send('progress', p), PROGRESS_INTERVAL_MS),
        onCopied: (job) => this.store.addCopy(job),
        beforeDelete: () => this.store.flush(),
        shiftDates: this.metaReader.shiftDates,
      });
      this.hashes = new Map();
      this.store.setMarks(source.root, result.deletedKeys.map((key) => ({ key, mark: null })));
      const saveError = await this.store.flush().then(() => undefined, (err) => err.message);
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
    this.source = null; // stops the background reading that would keep the card busy
    await eject(card);
  }
}

const savedFile = ({ path: file, size, mtimeMs, look }) => {
  const name = path.basename(file);
  return { path: file, name, ext: path.extname(name).slice(1).toUpperCase(), kind: 'image', size, mtimeMs, look };
};

const versionToLite = (photo) => (file) => {
  const isBeside = photo.versions.includes(file);
  return { id: versionId(file), name: file.name, look: isBeside ? parseVersion(path.parse(file.name).name, file.ext)?.look : file.look, place: isBeside ? 'original' : 'folder' };
};

const toLite = (photo) => ({
  id: photo.id, key: photo.key, name: photo.name, time: photo.time, shiftMin: photo.shiftMin, size: photo.size,
  image: photo.image?.ext || null, raw: Boolean(photo.raw), video: Boolean(photo.video),
  files: photo.files.map(({ name, size, kind }) => ({ name, size, kind })),
  versions: developedOf(photo).map(versionToLite(photo)),
});

/** Two plans with the same fingerprint copy and delete exactly the same files. */
const fingerprint = (plan) => JSON.stringify([
  plan.blocked,
  plan.jobs.map((j) => [j.src, j.dst, j.size, j.mtimeMs, j.shiftMin]),
  plan.deletes.map((d) => [d.path, d.size, d.mtimeMs, d.needsCopy]),
]);

/** Passes on the first, the last and in between at most one call per interval. */
function throttle(fn, interval) {
  let last = 0;
  return (p) => {
    const now = Date.now();
    if (now - last < interval && p.filesDone < p.filesTotal) return;
    last = now;
    fn(p);
  };
}

module.exports = { Session };
