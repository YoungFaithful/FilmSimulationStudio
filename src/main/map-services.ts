import fs from 'node:fs/promises';
import { readRemoteServices, type MapServices } from '../core/osm.js';

const DAY_MS = 24 * 60 * 60_000;

/** What is kept between starts. */
interface Notes { /** Of the last attempt, also one that failed. */ askedAt: number; /** The last good file, as it came. */ text?: string | undefined }

/**
 * The settings file of the project, with which it can switch a map service off or to another server of OpenStreetMap without an update of the app
 * (map-services.json in the repository). Asked for at most once a day, and only when somebody wants a map, a search or a name.
 */
export class RemoteServices {
  #notes: Promise<Notes> | null = null;
  #asking: Promise<void> | null = null;

  /** @param file where the last good copy is kept @param load throws when there is no answer */
  constructor(readonly file: string, readonly load: () => Promise<string>, readonly now: () => number) {}

  /** @returns null: none yet, so what the app was built with counts */
  async current(): Promise<MapServices | null> {
    const notes = await (this.#notes ??= this.#read());
    const age = this.now() - notes.askedAt;
    if (this.#asking || age >= DAY_MS || age < 0) await (this.#asking ??= this.#ask(notes).finally(() => { this.#asking = null; }));
    return readRemoteServices(notes.text);
  }

  async #ask(notes: Notes) {
    notes.askedAt = this.now();
    await this.#write(notes); // before asking: whatever happens now, the next attempt is tomorrow
    try {
      const text = await this.load();
      if (!readRemoteServices(text)) return;
      notes.text = text;
      await this.#write(notes);
    } catch { /* the last good one goes on */ }
  }

  async #read(): Promise<Notes> {
    try {
      const { askedAt, text } = Object(JSON.parse(await fs.readFile(this.file, 'utf8'))) as Partial<Notes>;
      if (typeof askedAt === 'number') return { askedAt, text: typeof text === 'string' ? text : undefined };
    } catch { /* none yet */ }
    return { askedAt: -Infinity };
  }

  async #write(notes: Notes) {
    const part = `${this.file}.tmp`;
    await fs.writeFile(part, JSON.stringify(notes)).then(() => fs.rename(part, this.file)).catch(() => {});
  }
}
