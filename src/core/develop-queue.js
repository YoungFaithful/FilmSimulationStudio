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
    this.session = null; // { photo, handle }
    this.halted = null; // CameraError that needs the camera to be switched off and on
    this.running = null;
  }

  get busy() {
    return Boolean(this.running);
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
    while (this.running) await this.running;
    try {
      await this.#closeSession();
    } catch (error) {
      this.#afterError(error);
    }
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
    return new Promise((resolve, reject) => {
      place({ photo, run, resolve, reject });
      this.#pump();
    });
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
      try {
        const handle = await this.#sessionFor(op.photo);
        op.resolve(await op.run(handle, await handle.ready));
      } catch (error) {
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

  async #sessionFor(photo) {
    if (this.session?.photo.id !== photo.id) await this.#closeSession();
    if (!this.session) {
      const own = { photo, handle: this.openSession(photo) };
      this.session = own;
      own.handle.ended.then((error) => {
        if (this.session === own) this.session = null;
        if (error?.powerCycle) this.halted = error;
      });
    }
    return this.session.handle;
  }

  async #closeSession() {
    const { session } = this;
    if (!session) return;
    await session.handle.close();
    if (this.session === session) this.session = null;
  }
}

module.exports = { DevelopQueue, CameraError };
