import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

const MAX_FILES = 2000; // about 40 MB
const UNUSED_MS = 60 * 24 * 60 * 60_000;
const NAME = /^[0-9a-f]{64}$/;

export interface CacheNotes {
  expires: number;
  etag?: string;
  modified?: string;
}

/** Answers of the map services on disk. A file is named after a hash of its address, so its name says nothing about a place. */
export class MapCache {
  constructor(readonly folder: string) {}

  static nameOf = (url: string) => createHash('sha256').update(url).digest('hex');

  /** What nobody looked at for long, and whatever is too much, the longest unused first. */
  async tidy(now = Date.now(), maxFiles = MAX_FILES) {
    const names = await fs.readdir(this.folder).catch(() => []);
    const files = await Promise.all(names.map(async (name) => ({ name, usedAt: NAME.test(name) ? await fs.stat(path.join(this.folder, name)).then((s) => s.mtimeMs, () => 0) : 0 })));
    files.sort((a, b) => b.usedAt - a.usedAt);
    await Promise.all(files.filter(({ usedAt }, i) => i >= maxFiles || now - usedAt > UNUSED_MS).map(({ name }) => fs.rm(path.join(this.folder, name), { recursive: true, force: true })));
  }

  /** @param name from `nameOf` */
  async read(name: string | undefined): Promise<{ data: Buffer; notes: CacheNotes } | null> {
    if (!name || !NAME.test(name)) return null;
    const file = path.join(this.folder, name);
    try {
      const content = await fs.readFile(file);
      const end = content.indexOf('\n');
      const notes = JSON.parse(content.toString('utf8', 0, end)) as CacheNotes;
      const now = new Date();
      await fs.utimes(file, now, now).catch(() => {});
      return { data: content.subarray(end + 1), notes };
    } catch {
      return null;
    }
  }

  async write(name: string, data: Buffer, notes: CacheNotes) {
    const file = path.join(this.folder, name);
    const part = `${file}.${randomUUID()}`;
    await fs.mkdir(this.folder, { recursive: true });
    try {
      await fs.writeFile(part, Buffer.concat([Buffer.from(`${JSON.stringify(notes)}\n`), data]));
      await fs.rename(part, file);
    } catch (error) {
      await fs.rm(part, { force: true }).catch(() => {});
      throw error;
    }
  }

  clear = () => fs.rm(this.folder, { recursive: true, force: true }).catch(() => {});
}
