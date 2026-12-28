import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';
import type { SettingKey } from '../core/look.mjs';
import { CameraError, type SessionHandle } from '../core/develop-queue.js';
import type { DevelopErrorCode } from '../shared/types.js';

// The helper's protocol: one JSON object per line in both directions, see native/macos/develop/main.swift.
export type RenderKind = 'small-jpeg' | 'full-jpeg' | 'full-heif';
/** To the helper. `settings`: see lookText(). `out`: a new file. */
interface RenderCommand { id: number; kind: RenderKind; settings: string; out: string }
export interface ReadyEvent {
  event: 'ready';
  model: string;
  firmware: string;
  /** The as-shot profile, see readAsShot(). */
  cells: [cell: number, value: number][];
}
export interface RenderedEvent {
  event: 'rendered';
  id: number;
  file: string;
  bytes: number;
  width: number;
  height: number;
  ms: number;
  /** Settings that the picture does not show according to its capture data. */
  warnings: SettingKey[];
}
/** From the helper. */
type HelperEvent =
  | { event: 'uploading' }
  | ReadyEvent
  | RenderedEvent
  | { event: 'refused'; id: number; reason: string }
  | { event: 'stopped'; code: DevelopErrorCode; reason: string; powerCycle: boolean }
  | { event: 'closed' };
type SessionState = 'searching' | 'uploading';

/**
 * One run of `filmsimulationstudio-develop`: one camera session for one RAF. The process ends with the session, so the next photo
 * starts from the same clean state. All rules about what may be sent to the camera are in the helper, not here.
 */
class CameraSession implements SessionHandle<ReadyEvent> {
  renders: Map<number, PromiseWithResolvers<RenderedEvent>>;
  opening: PromiseWithResolvers<ReadyEvent>;
  ready: Promise<ReadyEvent>;
  ending: PromiseWithResolvers<CameraError | null>;
  ended: Promise<CameraError | null>;
  onState: (state: SessionState) => void;
  child: ChildProcessWithoutNullStreams;
  error?: CameraError | null;
  uploading?: boolean;
  /** The helper said that the session was closed properly. */
  closed?: boolean;
  closing?: boolean;
  over?: boolean;

  constructor({ binary, raf, log = () => {}, onState = () => {} }: {
    binary: string; raf: string; log?: (line: string) => void; onState?: (state: SessionState) => void;
  }) {
    this.renders = new Map();
    this.opening = Promise.withResolvers();
    this.ready = this.opening.promise;
    this.ready.catch(() => {}); // whoever needs it awaits it
    this.ending = Promise.withResolvers();
    this.ended = this.ending.promise;
    this.onState = onState;
    onState('searching');

    this.child = spawn(binary, ['--develop', raf], { stdio: 'pipe' });
    this.child.stdin.on('error', () => {}); // the process is gone; 'close' tells the rest
    createInterface({ input: this.child.stderr }).on('line', log);
    createInterface({ input: this.child.stdout }).on('line', (line) => this.#receive(line));
    this.child.on('error', (error) => this.#end(new CameraError('helper', error.message)));
    // After the upload the camera has to be in a known state; without a last word from the helper it is not.
    this.child.on('close', (code) => this.#end(this.error || (this.closed ? null : new CameraError('helper', `helper ended (${code})`, this.uploading))));
  }

  /** @param settings see lookText() @param out new file */
  render(kind: RenderKind, settings: string, out: string): Promise<RenderedEvent> {
    if (this.over || this.closing) return Promise.reject(this.error || new CameraError('lost'));
    const id = this.renders.size + 1;
    this.renders.set(id, Promise.withResolvers());
    this.child.stdin.write(`${JSON.stringify({ id, kind, settings, out } satisfies RenderCommand)}\n`);
    return this.renders.get(id)!.promise;
  }

  /** Ends the session once the camera is idle. Rejects if that did not go well. */
  async close() {
    this.closing = true;
    this.child.stdin.end();
    const error = await this.ended;
    if (error) throw error;
  }

  #receive(line: string) {
    let event: HelperEvent;
    try {
      event = JSON.parse(line);
    } catch {
      return;
    }
    const render = this.renders.get((event as RenderedEvent).id);
    if (event.event === 'uploading') {
      this.uploading = true;
      this.onState('uploading');
    } else if (event.event === 'ready') this.opening.resolve(event);
    else if (event.event === 'rendered') render?.resolve(event);
    else if (event.event === 'refused') render?.reject(new CameraError('refused', event.reason));
    else if (event.event === 'stopped') this.error ??= new CameraError(event.code, event.reason, event.powerCycle);
    else if (event.event === 'closed') this.closed = true;
  }

  #end(error: CameraError | null) {
    if (this.over) return;
    this.over = true;
    this.error = error;
    this.ending.resolve(error);
    const reason = error || new CameraError('lost');
    this.opening.reject(reason);
    for (const render of this.renders.values()) render.reject(reason); // no effect on those that are done
  }
}

export { CameraSession };
