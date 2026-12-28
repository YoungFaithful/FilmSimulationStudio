/**
 * Decides what the camera does next. One operation at a time, one session per photo.
 *
 * - `latest(slot, …)`: only the newest request of a slot is ever carried out; older ones resolve with `{ superseded: true }`.
 * - `add(…)`: developments that are to be saved; carried out in order and before anything else.
 * - After an error that leaves the camera in an unknown state (`error.powerCycle`) nothing more is sent until `reset()`.
 *   Nothing is ever repeated on its own.
 */
import type { DevelopErrorCode, RenderSlot } from '../shared/types.js';

type Kind = 'file' | RenderSlot;
const KINDS: Kind[] = ['file', 'preview', 'detail']; // in the order they are carried out; the last two are the slots
const SUPERSEDED = { superseded: true } as const;
export type Superseded = typeof SUPERSEDED;
/** Errors that concern one photo only: the next photo may be tried. */
const PHOTO_ERRORS = new Set<DevelopErrorCode>(['raf', 'photo', 'refused', 'time', 'location']);

class CameraError extends Error {
  code!: DevelopErrorCode;
  powerCycle!: boolean;

  /** @param reason technical detail for the log */
  constructor(code: DevelopErrorCode, reason: string = code, powerCycle = false) {
    super(reason);
    Object.assign(this, { code, powerCycle });
  }
}

/** An open session with the camera, for one photo. */
export interface SessionHandle<Info> {
  /** Rejects with a CameraError. */
  ready: Promise<Info>;
  /** Resolves when the session is over, with the error if there was one. */
  ended: Promise<CameraError | null>;
  /** Rejects if closing did not work. */
  close(): Promise<void>;
}
/** Gets the open session of the photo and what `ready` gave. */
type Run<Handle, Info, Result> = (handle: Handle, info: Info) => Result | Promise<Result>;
interface Session<Photo, Handle> { photo: Photo; handle: Handle; closing: Promise<void> | null }
interface Operation<Photo, Handle, Info> extends PromiseWithResolvers<unknown> {
  kind: Kind;
  photo: Photo;
  run: Run<Handle, Info, unknown>;
  interrupted?: boolean;
}

class DevelopQueue<Photo extends { id: unknown }, Info, Handle extends SessionHandle<Info>> {
  openSession: (photo: Photo) => Handle;
  /** Next one first. */
  waiting: Operation<Photo, Handle, Info>[];
  session: Session<Photo, Handle> | null;
  active: Operation<Photo, Handle, Info> | null;
  /** Error that needs the camera to be switched off and on. */
  halted: CameraError | null;
  running: Promise<void> | null;
  claim: () => Promise<void>;

  /** @param openSession may throw a CameraError @param claim resolves when nothing else uses the camera; may reject with a CameraError */
  constructor(openSession: (photo: Photo) => Handle, claim = async () => {}) {
    this.openSession = openSession;
    this.claim = claim;
    this.waiting = [];
    this.session = null;
    this.active = null;
    this.halted = null;
    this.running = null;
  }

  latest<Result>(slot: RenderSlot, photo: Photo, run: Run<Handle, Info, Result>) {
    this.clear((op) => op.kind === slot || (slot === 'preview' && op.kind === 'detail')); // details of an older look are of no use
    return this.#enqueue(slot, photo, run);
  }

  add<Result>(photo: Photo, run: Run<Handle, Info, Result>) {
    return this.#enqueue('file', photo, run);
  }

  /** Forgets what has not begun. */
  clear(matches: (op: Operation<Photo, Handle, Info>) => boolean = () => true) {
    for (const op of this.waiting.filter(matches)) op.resolve(SUPERSEDED);
    this.waiting = this.waiting.filter((op) => !matches(op));
  }

  /** Ends the session as soon as the camera is idle. */
  async close() {
    this.clear();
    const { active } = this;
    if (active) active.interrupted = true;
    const closed = this.#closeSession().catch((error) => this.#afterError(error));
    await Promise.allSettled([active?.promise, closed]);
  }

  /** The user switched the camera off and on. */
  reset() {
    this.halted = null;
  }

  #enqueue<Result>(kind: Kind, photo: Photo, run: Run<Handle, Info, Result>): Promise<Result | Superseded> {
    if (this.halted) return Promise.reject(this.halted);
    const op: Operation<Photo, Handle, Info> = { kind, photo, run, ...Promise.withResolvers() };
    this.waiting.push(op);
    this.waiting.sort((a, b) => KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind));
    this.running ??= this.#work();
    return op.promise as Promise<Result | Superseded>;
  }

  async #work() {
    await null; // requests made in the same moment are weighed against each other
    for (let op = this.waiting.shift(); op; op = this.waiting.shift()) {
      this.active = op;
      let hasBegun = false;
      try {
        if (this.session?.closing || this.session?.photo.id !== op.photo.id) await this.#closeSession();
        if (!this.session && !op.interrupted) {
          await this.claim();
          if (this.halted) throw this.halted; // by whoever used the camera until now
        }
        const handle = op.interrupted ? null : this.#sessionFor(op.photo);
        const info = await handle?.ready;
        hasBegun = !op.interrupted;
        op.resolve(hasBegun ? await op.run(handle!, info!) : SUPERSEDED);
      } catch (error) {
        if (op.interrupted && !(error as CameraError).powerCycle && (!hasBegun || (error as CameraError).code === 'lost')) {
          op.resolve(SUPERSEDED);
          continue;
        }
        op.reject(error);
        this.#afterError(error as CameraError);
      }
    }
    this.running = null; // in the same step as the last look into the queue, so no request gets lost
  }

  #afterError(error: CameraError) {
    if (error?.powerCycle) this.halted = error;
    // An error that is not about the photo would hit all the others as well.
    if (!(error instanceof CameraError) || PHOTO_ERRORS.has(error.code)) return;
    // Nothing can be saved: that says nothing about previews, and the camera is fine.
    const isHit = ({ kind }: Operation<Photo, Handle, Info>) => error.code !== 'save' || kind === 'file';
    const hit = this.waiting.filter(isHit);
    this.waiting = this.waiting.filter((op) => !isHit(op));
    for (const op of hit) op.reject(error);
  }

  #sessionFor(photo: Photo) {
    if (!this.session) {
      const own: Session<Photo, Handle> = { photo, handle: this.openSession(photo), closing: null };
      this.session = own;
      own.handle.ended.then((error) => {
        if (this.session === own) this.session = null;
        if (error?.powerCycle) this.#afterError(error);
      });
    }
    return this.session.handle;
  }

  async #closeSession() {
    const { session } = this;
    if (!session) return;
    session.closing ??= session.handle.close().catch((error: CameraError) => {
      if (!PHOTO_ERRORS.has(error.code)) throw error;
    }).finally(() => {
      if (this.session === session) this.session = null;
    });
    await session.closing;
  }
}

export { DevelopQueue, CameraError };
