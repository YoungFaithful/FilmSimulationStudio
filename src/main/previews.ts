import { nativeImage } from 'electron';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { readEmbeddedJpeg } from '../core/heif.js';
import { readRafPreview } from '../core/raf.js';
import { primaryFile, type Photo, type PhotoFile } from '../core/scan.js';
import type { ImageHelper } from './helper.js';
import { withRotation, readRotation } from './jpeg.js';

export type PreviewSize = 'thumb' | 'preview' | 'full';
type ScaledSize = Exclude<PreviewSize, 'full'>;
/** A photo, or one of its developed pictures as `image`. */
export type PreviewSource = Pick<Photo, 'image' | 'raw' | 'video'>;
type Signal = AbortSignal | undefined;

const LONG_EDGE: Record<ScaledSize, number> = { thumb: 640, preview: 1920 };
const JPEG_EXT = new Set(['JPG', 'JPEG']);
const MEMORY_LIMIT = 200 * 1024 * 1024;
const DISK_LIMIT = 3 * 1024 ** 3;
const TRIM_AFTER_BYTES = 512 * 1024 * 1024;
const WARM_BATCH = 4; // leaves room in the queues for what is on screen
const IMMUTABLE = 'max-age=31536000, immutable';

/** Runs jobs with limited concurrency, newest request first; waiting jobs whose signal aborts are dropped. */
class NewestFirstQueue {
  limit: number;
  maxWaiting: number;
  active: number;
  waiting: { task: () => unknown; signal: Signal; resolve: (value: unknown) => void; reject: (error: unknown) => void }[];

  constructor(limit: number, maxWaiting = Infinity) {
    this.limit = limit;
    this.maxWaiting = maxWaiting;
    this.active = 0;
    this.waiting = [];
  }

  run<T>(task: () => T | Promise<T>, signal?: Signal) {
    return new Promise<T>((resolve, reject) => {
      this.waiting.push({ task, signal, resolve: resolve as (value: unknown) => void, reject });
      while (this.waiting.length > this.maxWaiting) this.waiting.shift()!.reject(new Error('superseded'));
      this.#next();
    });
  }

  #next() {
    while (this.active < this.limit && this.waiting.length) {
      const job = this.waiting.pop()!;
      if (job.signal?.aborted) {
        job.reject(new Error('aborted'));
        continue;
      }
      this.active++;
      Promise.resolve()
        .then(job.task)
        .then(job.resolve, job.reject)
        .finally(() => {
          this.active--;
          this.#next();
        });
    }
  }
}

/** Produces the images behind ft://img/<size>/<id>. */
class Previews {
  cacheDir: string;
  helper: ImageHelper;
  memory: Map<string, Buffer>;
  memoryBytes: number;
  untrimmedBytes: number;
  trimming: boolean;
  inFlight: Map<string, Promise<Buffer>>;
  reads: NewestFirstQueue;
  renders: NewestFirstQueue;
  fullDecodes: NewestFirstQueue;

  constructor(cacheDir: string, helper: ImageHelper) {
    this.cacheDir = cacheDir;
    this.helper = helper;
    this.memory = new Map();
    this.memoryBytes = 0;
    this.untrimmedBytes = 0;
    this.trimming = false;
    this.inFlight = new Map();
    this.reads = new NewestFirstQueue(8);
    this.renders = new NewestFirstQueue(4);
    this.fullDecodes = new NewestFirstQueue(2, 3);
  }

  /** @returns JPEG */
  async get(photo: PreviewSource, size: PreviewSize, signal?: AbortSignal): Promise<Buffer> {
    const file = primaryFile(photo);
    const id = this.#cacheName(file, size);
    const hit = this.memory.get(id);
    if (hit) {
      this.memory.delete(id);
      this.memory.set(id, hit);
      return hit;
    }
    let job = this.inFlight.get(id);
    if (job) {
      // The running job belongs to another request; if that one was dropped, this one still needs the image.
      const data = await job.catch(() => null);
      if (data) return data;
    }
    job = this.#produce(photo, file, size, id, signal).finally(() => this.inFlight.delete(id));
    this.inFlight.set(id, job);
    const data = await job;
    if (size !== 'full') this.#remember(id, data);
    return data;
  }

  /**
   * Reads thumbnails ahead into memory, so that scrolling does not have to wait for the card.
   * @param wanted checked regularly; false stops the work
   */
  async warm(photos: PreviewSource[], wanted: () => boolean) {
    for (let i = 0; i < photos.length && wanted() && this.memoryBytes < MEMORY_LIMIT * 0.8; i += WARM_BATCH) {
      await Promise.allSettled(photos.slice(i, i + WARM_BATCH).map((photo) => this.get(photo, 'thumb')));
    }
  }

  async #produce(photo: PreviewSource, file: PhotoFile, size: PreviewSize, id: string, signal: Signal): Promise<Buffer> {
    if (file.kind === 'video') return this.#videoStill(file, id, signal);
    if (size === 'full') return this.#full(photo, file, id, signal);

    if (file.kind === 'image' && !JPEG_EXT.has(file.ext)) {
      const embedded = await this.reads.run(() => readEmbeddedJpeg(file.path, LONG_EDGE[size]), signal);
      if (embedded && Math.max(embedded.width, embedded.height) >= LONG_EDGE[size]) {
        return withRotation(embedded.data, embedded.rotation);
      }
    }
    return this.#rendered(photo, file, size, id, signal);
  }

  /** A scaled JPEG made by the helper (macOS) or by Electron itself (elsewhere). */
  #rendered(photo: PreviewSource, file: PhotoFile, size: ScaledSize, id: string, signal: Signal) {
    return this.#cached(id, async (dst) => {
      if (this.helper.available) {
        // The preview embedded in a JPEG is only 160 px wide, so JPEGs are always scaled from the full image.
        const mode = JPEG_EXT.has(file.ext) ? 'f' : 'e';
        return this.renders.run(() => this.helper.render({ src: file.path, dst, maxPx: LONG_EDGE[size], mode }), signal);
      }
      const source = await this.reads.run(() => this.#largestJpeg(photo, file), signal);
      const image = nativeImage.createFromBuffer(source);
      if (image.isEmpty()) throw new Error('cannot decode');
      const { width, height } = image.getSize();
      const scaled = image.resize(width >= height ? { width: LONG_EDGE[size] } : { height: LONG_EDGE[size] });
      return withRotation(scaled.toJPEG(85), readRotation(source));
    });
  }

  #full(photo: PreviewSource, file: PhotoFile, id: string, signal: Signal) {
    // For RAW-only photos the large JPEG inside the RAF shows the camera's own rendering; a generic RAW
    // conversion would look different. A JPEG file is its own full-size version.
    if (file.kind === 'raw' || JPEG_EXT.has(file.ext) || !this.helper.available) {
      return this.reads.run(() => this.#largestJpeg(photo, file), signal);
    }
    return this.#cached(id, (dst) =>
      this.fullDecodes.run(() => this.helper.render({ src: file.path, dst, maxPx: 0, mode: 'f' }), signal));
  }

  async #largestJpeg(photo: PreviewSource, file: PhotoFile): Promise<Buffer> {
    if (JPEG_EXT.has(file.ext)) return fs.readFile(file.path);
    const fromRaw = photo.raw && (await readRafPreview(photo.raw.path));
    if (fromRaw) return fromRaw;
    const embedded = file.kind === 'image' && (await readEmbeddedJpeg(file.path, Infinity));
    if (embedded) return withRotation(embedded.data, embedded.rotation);
    throw new Error('no embedded preview');
  }

  #videoStill(file: PhotoFile, id: string, signal: Signal) {
    return this.#cached(id, async () => {
      if (process.platform === 'linux') throw new Error('no video stills on this platform');
      const image = await this.renders.run(
        () => nativeImage.createThumbnailFromPath(file.path, { width: 960, height: 960 }), signal);
      return image.toJPEG(82);
    });
  }

  #cacheName(file: PhotoFile, size: PreviewSize) {
    const hash = createHash('sha1').update([file.path, file.size, file.mtimeMs, size].join('\n')).digest('hex');
    return `${hash}.jpg`;
  }

  /** The image from the disk cache, else from `produce(dst)`, which returns the JPEG or writes it to `dst` itself. */
  async #cached(id: string, produce: (dst: string) => Promise<Buffer | void>): Promise<Buffer> {
    const dst = path.join(this.cacheDir, id);
    const cached = await fs.readFile(dst).catch(() => null);
    if (cached) {
      const now = new Date();
      fs.utimes(dst, now, now).catch(() => {}); // keeps recently used images when the cache is trimmed
      return cached;
    }
    const made = await produce(dst);
    if (made) await this.#toDisk(dst, made);
    const data = made || (await fs.readFile(dst));
    if (!made) this.#countWritten(data.length);
    return data;
  }

  async #toDisk(dst: string, data: Buffer) {
    const tmp = `${dst}.${randomUUID()}.tmp`;
    try {
      await fs.writeFile(tmp, data);
      await fs.rename(tmp, dst);
      this.#countWritten(data.length);
    } catch {
      await fs.unlink(tmp).catch(() => {});
    }
  }

  #countWritten(bytes: number) {
    this.untrimmedBytes += bytes;
    if (this.trimming || this.untrimmedBytes < TRIM_AFTER_BYTES) return;
    this.untrimmedBytes = 0;
    this.trimming = true;
    this.prepare().catch(() => {}).finally(() => { this.trimming = false; });
  }

  #remember(id: string, data: Buffer) {
    if (this.memory.has(id)) return;
    this.memory.set(id, data);
    this.memoryBytes += data.length;
    for (const [oldest, buffer] of this.memory) {
      if (this.memoryBytes <= MEMORY_LIMIT) break;
      this.memory.delete(oldest);
      this.memoryBytes -= buffer.length;
    }
  }

  /** Creates the cache folder and removes the least recently used images beyond the size limit. */
  async prepare() {
    await fs.mkdir(this.cacheDir, { recursive: true });
    const entries: { file: string; size: number; mtimeMs: number }[] = [];
    for (const name of await fs.readdir(this.cacheDir)) {
      const file = path.join(this.cacheDir, name);
      const stat = await fs.stat(file).catch(() => null);
      if (stat?.isFile()) entries.push({ file, size: stat.size, mtimeMs: stat.mtimeMs });
    }
    entries.sort((a, b) => b.mtimeMs - a.mtimeMs);
    let total = 0;
    for (const entry of entries) {
      total += entry.size;
      if (total > DISK_LIMIT) await fs.unlink(entry.file).catch(() => {});
    }
  }
}

export { Previews, IMMUTABLE };
