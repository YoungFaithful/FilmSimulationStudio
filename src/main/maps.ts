import { spawn, type ChildProcessByStdio } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { cleanLocation, type Location, type MapView } from '../core/location.mjs';
import type { FoundPlace, MapAnswer, MapSlot, MapsProblem } from '../shared/types.js';

type MapsProcess = ChildProcessByStdio<Writable, Readable, null>;
interface HelperAnswer { id: number; ok: boolean; error?: MapsProblem; places?: unknown[]; name?: unknown[] }
interface Waiting { resolve: (answer: HelperAnswer) => void; timer: NodeJS.Timeout }
type Operation = { op: 'snapshot'; latitude: number; longitude: number; zoom: number; width: number; height: number; file: string }
  | { op: 'search'; text: string } | { op: 'name'; latitude: number; longitude: number; locale: string };

const TIMEOUT_MS = 20_000; // the helper gives up after 15 s
const MAX_CRASHES = 3;
const MAX_PICTURES = 60;
const MAX_NAMES = 300;
/** Apple limits how many places are looked up in a short time, and says neither how many nor how short. */
const NAME_GAP_MS = 1500;
const PAUSE_MS = 60_000;
const NAME_DECIMALS = 4; // about 10 m
const NAME_PARTS = 3;

export interface MapsDeps {
  /** Absolute path of filmsimulationstudio-helper. */
  binary: string;
  /** For the pictures of the maps. Only for this run of the app: emptied at the start and at the end. */
  folder: string;
  /** Whether the user agreed. Asked before everything that leaves this computer. */
  isAllowed: () => boolean;
  /** BCP 47 tag, for the names of places. */
  locale: string;
  platform?: string;
  nameGapMs?: number;
}

/**
 * Maps, place search and place names from Apple, through `filmsimulationstudio-helper --maps`. The only part of the app that sends
 * anything about photos to a network service; the process is started by the first question after the user agreed. Names and
 * found places are only kept in memory. Nothing here writes a location to a log or into a file name.
 */
class Maps {
  readonly available: boolean;
  #child: MapsProcess | null = null;
  #waiting = new Map<number, Waiting>();
  #nextId = 1;
  #crashes = 0;
  /** What is shown -> its picture, the longest unused first. */
  #pictures = new Map<string, { token: string; file: string }>();
  #names = new Map<string, string[]>();
  /** The running question of each kind; a new one replaces it. */
  #latest = new Map<string, number>();
  #turn = 0;
  #nextName = 0;
  #pausedUntil = 0;

  constructor(readonly deps: MapsDeps) {
    this.available = (deps.platform ?? process.platform) === 'darwin' && fs.existsSync(deps.binary);
  }

  /** Map pictures of an earlier run that did not end properly. */
  prepare = () => this.#empty();

  /** @param slot a new picture for the same place in the page cancels the one before */
  async picture(slot: MapSlot, view: MapView, width: number, height: number): Promise<MapAnswer<{ token: string }>> {
    const problem = this.#whyNot();
    if (problem) return { problem };
    const key = [view.latitude.toFixed(6), view.longitude.toFixed(6), view.zoom, width, height].join();
    const known = this.#pictures.get(key);
    if (known) {
      this.#cancel(slot);
      this.#pictures.delete(key);
      this.#pictures.set(key, known);
      return { token: known.token };
    }
    const token = randomUUID();
    const file = path.join(this.deps.folder, `${token}.jpg`);
    await fs.promises.mkdir(this.deps.folder, { recursive: true });
    const answer = await this.#ask({ op: 'snapshot', latitude: view.latitude, longitude: view.longitude, zoom: view.zoom, width, height, file }, slot);
    if (!answer.ok || !this.deps.isAllowed()) {
      await fs.promises.rm(file, { force: true });
      return { problem: answer.error ?? 'failed' };
    }
    this.#pictures.set(key, { token, file });
    for (const [old, { file: outdated }] of this.#pictures) {
      if (this.#pictures.size <= MAX_PICTURES) break;
      this.#pictures.delete(old);
      fs.promises.rm(outdated, { force: true }).catch(() => {});
    }
    return { token };
  }

  /** @returns the file of a picture, for ft://map/<token> */
  findPicture = (token: string | undefined) => [...this.#pictures.values()].find((picture) => picture.token === token)?.file ?? null;

  async search(text: string): Promise<MapAnswer<{ places: FoundPlace[] }>> {
    const problem = this.#whyNot() ?? this.#whyWait();
    if (problem) return { problem };
    const answer = await this.#ask({ op: 'search', text }, 'search');
    if (!answer.ok) return { problem: this.#noted(answer) };
    const places = (answer.places ?? []).flatMap((place) => {
      const location = cleanLocation(place);
      const { name, detail } = place as Partial<FoundPlace>;
      return location ? [{ name: String(name ?? ''), detail: String(detail ?? ''), location }] : [];
    });
    return places.length ? { places } : { problem: 'notFound' };
  }

  /** The name of a place, from the smallest to the largest part. One question at a time; while one waits, a newer one replaces it. */
  async name(location: Location): Promise<MapAnswer<{ name: string[] }>> {
    const key = `${location.latitude.toFixed(NAME_DECIMALS)},${location.longitude.toFixed(NAME_DECIMALS)}`;
    const known = this.#names.get(key);
    const problem = this.#whyNot() ?? (known ? null : this.#whyWait());
    if (problem) return { problem };
    const turn = ++this.#turn;
    if (known) return { name: known };
    const wait = this.#nextName - Date.now();
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    if (turn !== this.#turn) return { problem: 'cancelled' };
    const later = this.#whyNot() ?? this.#whyWait();
    if (later) return { problem: later };
    this.#nextName = Date.now() + (this.deps.nameGapMs ?? NAME_GAP_MS);
    const answer = await this.#ask({ op: 'name', latitude: location.latitude, longitude: location.longitude, locale: this.deps.locale }, 'name');
    if (!answer.ok) return { problem: this.#noted(answer) };
    const name = (answer.name ?? []).filter((part): part is string => typeof part === 'string' && part !== '').slice(0, NAME_PARTS);
    if (!name.length) return { problem: 'notFound' };
    this.#names.set(key, name);
    if (this.#names.size > MAX_NAMES) this.#names.delete(this.#names.keys().next().value!);
    return { name };
  }

  /** Ends the process and forgets everything that came from Apple: at the end, and when the user no longer agrees. */
  async stop() {
    const child = this.#child;
    this.#child = null;
    child?.stdin.end();
    child?.kill();
    for (const id of [...this.#waiting.keys()]) this.#settle({ id, ok: false, error: 'cancelled' });
    this.#names.clear();
    this.#turn += 1;
    await this.#empty();
  }

  async #empty() {
    this.#pictures.clear();
    await fs.promises.rm(this.deps.folder, { recursive: true, force: true }).catch(() => {});
  }

  #whyNot(): MapsProblem | null {
    if (!this.deps.isAllowed()) return 'off';
    return this.available && this.#crashes < MAX_CRASHES ? null : 'unavailable';
  }
  #whyWait = (): MapsProblem | null => (Date.now() < this.#pausedUntil ? 'throttled' : null);

  /** Too many questions: none at all for a while. For names CoreLocation says "network" then, so that counts as well. */
  #noted({ error = 'failed' }: HelperAnswer) {
    if (error === 'throttled' || error === 'network') this.#pausedUntil = Date.now() + (error === 'throttled' ? PAUSE_MS : PAUSE_MS / 6);
    return error;
  }

  #cancel(kind: string) {
    const id = this.#latest.get(kind);
    this.#latest.delete(kind);
    if (id === undefined || !this.#waiting.has(id)) return;
    this.#child?.stdin.write(`${JSON.stringify({ id: this.#nextId++, op: 'cancel', request: id })}\n`);
    this.#settle({ id, ok: false, error: 'cancelled' });
  }

  #ask(operation: Operation, kind: string): Promise<HelperAnswer> {
    this.#cancel(kind);
    const id = this.#nextId++;
    this.#latest.set(kind, id);
    return new Promise((resolve) => {
      this.#waiting.set(id, { resolve, timer: setTimeout(() => this.#settle({ id, ok: false, error: 'timeout' }), TIMEOUT_MS) });
      this.#process().stdin.write(`${JSON.stringify({ id, ...operation })}\n`);
    });
  }

  #process(): MapsProcess {
    if (this.#child) return this.#child;
    const child = spawn(this.deps.binary, ['--maps'], { stdio: ['pipe', 'pipe', 'ignore'] });
    this.#child = child;
    let rest = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      const lines = (rest + chunk).split('\n');
      rest = lines.pop()!;
      for (const line of lines) {
        try {
          this.#settle(JSON.parse(line) as HelperAnswer);
        } catch { /* the question times out */ }
      }
    });
    const gone = () => {
      if (this.#child !== child) return;
      this.#child = null;
      this.#crashes += 1;
      for (const id of [...this.#waiting.keys()]) this.#settle({ id, ok: false, error: 'failed' });
    };
    child.stdin.on('error', gone);
    child.on('error', gone);
    child.on('exit', gone);
    return child;
  }

  #settle(answer: HelperAnswer) {
    const waiting = this.#waiting.get(answer.id);
    if (!waiting) return;
    this.#waiting.delete(answer.id);
    clearTimeout(waiting.timer);
    waiting.resolve(answer);
  }
}

export { Maps };
