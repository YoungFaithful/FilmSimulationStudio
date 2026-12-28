'use strict';
/**
 * Decides what the camera does next. One operation at a time, one session per photo.
 *
 * - `latest(slot, …)`: only the newest request of a slot is ever carried out; older ones resolve with `{ superseded: true }`.
 * - `add(…)`: developments that are to be saved; carried out in order and before anything else.
 * - After an error that leaves the camera in an unknown state (`error.powerCycle`) nothing more is sent until `reset()`.
 *   Nothing is ever repeated on its own.
 */
const SLOTS = ['preview', 'detail'];
const SUPERSEDED = { superseded: true };
/** Errors that concern one photo only: the next photo may be tried. */
const PHOTO_ERRORS = new Set(['raf', 'photo', 'refused']);

class CameraError extends Error {
  /** @param {string} code @param {string} [reason] technical detail for the log @param {boolean} [powerCycle] */
  constructor(code, reason = code, powerCycle = false) {
    super(reason);
    Object.assign(this, { code, powerCycle });
  }
}

class DevelopQueue {
  /**
   * @param {(photo: { id: any }) => { ready: Promise<object>, ended: Promise<CameraError | null>, close: () => Promise<void> }} openSession
   *   `ready` rejects with a CameraError; `ended` resolves when the session is over, with the error if there was one;
   *   `close` rejects if closing did not work
   */
  constructor(openSession) {
    this.openSession = openSession;
    this.slots = new Map();
    this.jobs = [];
    this.session = null; // { photo, handle, closing }
    this.active = null;
    this.halted = null; // CameraError that needs the camera to be switched off and on
    this.running = null;
  }

  /** @param {(handle: object, info: object) => Promise<any>} run gets the open session of the photo and what `ready` gave */
  latest(slot, photo, run) {
    if (!SLOTS.includes(slot)) throw new TypeError(`unknown slot ${slot}`);
    this.#supersede(slot);
    if (slot === 'preview') this.#supersede('detail'); // details of an older look are of no use
    return this.#enqueue((op) => this.slots.set(slot, op), photo, run);
  }

  add(photo, run) {
    return this.#enqueue((op) => this.jobs.push(op), photo, run);
  }

  /** Forgets everything that has not begun. */
  clear() {
    for (const slot of SLOTS) this.#supersede(slot);
    for (const op of this.jobs.splice(0)) op.resolve(SUPERSEDED);
  }

  /** Ends the session as soon as the camera is idle. */
  async close() {
    this.clear();
    const { active } = this;
    if (active) active.interrupted = true;
    const closed = this.#closeSession().catch((error) => this.#afterError(error));
    await Promise.allSettled([active?.result, closed]);
  }

  /** The user switched the camera off and on. */
  reset() {
    this.halted = null;
  }

  #supersede(slot) {
    this.slots.get(slot)?.resolve(SUPERSEDED);
    this.slots.delete(slot);
  }

  #enqueue(place, photo, run) {
    if (this.halted) return Promise.reject(this.halted);
    const op = { photo, run };
    op.result = new Promise((resolve, reject) => Object.assign(op, { resolve, reject }));
    place(op);
    this.#pump();
    return op.result;
  }

  #next() {
    if (this.jobs.length) return this.jobs.shift();
    for (const slot of SLOTS) {
      const op = this.slots.get(slot);
      if (op) {
        this.slots.delete(slot);
        return op;
      }
    }
    return null;
  }

  #pump() {
    this.running ??= this.#work();
  }

  async #work() {
    await null; // requests made in the same moment are weighed against each other
    for (let op = this.#next(); op; op = this.#next()) {
      this.active = op;
      let hasBegun = false;
      try {
        if (this.session?.closing || this.session?.photo.id !== op.photo.id) await this.#closeSession();
        const handle = op.interrupted ? null : this.#sessionFor(op.photo);
        const info = await handle?.ready;
        if (op.interrupted) {
          op.resolve(SUPERSEDED);
          continue;
        }
        hasBegun = true;
        op.resolve(await op.run(handle, info));
      } catch (error) {
        if (op.interrupted && !error.powerCycle && (!hasBegun || error.code === 'lost')) {
          op.resolve(SUPERSEDED);
          continue;
        }
        op.reject(error);
        this.#afterError(error);
      }
    }
    this.running = null; // in the same step as the last look into the queue, so no request gets lost
  }

  #afterError(error) {
    if (error?.powerCycle) this.halted = error;
    // An error that is not about the photo would hit all the others as well.
    if (!(error instanceof CameraError) || PHOTO_ERRORS.has(error.code)) return;
    for (const op of [...this.jobs.splice(0), ...this.slots.values()]) op.reject(error);
    this.slots.clear();
  }

  #sessionFor(photo) {
    if (!this.session) {
      const own = { photo, handle: this.openSession(photo), closing: null };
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
    session.closing ??= session.handle.close().catch((error) => {
      if (!PHOTO_ERRORS.has(error.code)) throw error;
    }).finally(() => {
      if (this.session === session) this.session = null;
    });
    await session.closing;
  }
}

module.exports = { DevelopQueue, CameraError };
