'use strict';

const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const { CameraError } = require('../core/develop-queue');

/**
 * One run of `filmsimulationstudio-develop`: one camera session for one RAF. The process ends with the session, so the next photo
 * starts from the same clean state. All rules about what may be sent to the camera are in the helper, not here.
 */
class CameraSession {
  /**
   * @param {object} options
   * @param {string} options.binary
   * @param {string} options.raf
   * @param {NodeJS.ProcessEnv} [options.env]
   * @param {(line: string) => void} [options.log]
   * @param {(state: 'searching' | 'uploading') => void} [options.onState]
   */
  constructor({ binary, raf, env = process.env, log = () => {}, onState = () => {} }) {
    this.renders = new Map();
    this.nextId = 1;
    this.error = null;
    this.uploading = false;
    this.ready = new Promise((resolve, reject) => Object.assign(this, { resolveReady: resolve, rejectReady: reject }));
    this.ready.catch(() => {}); // whoever needs it awaits it
    this.ended = new Promise((resolve) => { this.resolveEnded = resolve; });
    this.onState = onState;
    onState('searching');

    this.child = spawn(binary, ['--develop', raf], { stdio: ['pipe', 'pipe', 'pipe'], env });
    this.child.stdin.on('error', () => {}); // the process is gone; 'close' tells the rest
    createInterface({ input: this.child.stderr }).on('line', log);
    createInterface({ input: this.child.stdout }).on('line', (line) => this.#receive(line));
    this.child.on('error', (error) => this.#end(new CameraError('helper', error.message)));
    // After the upload the camera has to be in a known state; without a last word from the helper it is not.
    this.child.on('close', (code) => this.#end(this.error || (this.closed ? null : new CameraError('helper', `helper ended (${code})`, this.uploading))));
  }

  /**
   * @param {'small-jpeg' | 'full-jpeg' | 'full-heif'} kind @param {string} settings see lookText() @param {string} out new file
   * @returns {Promise<{ file: string, width: number, height: number, bytes: number, ms: number, warnings: string[] }>}
   */
  render(kind, settings, out) {
    if (this.over || this.closing) return Promise.reject(this.error || new CameraError('lost'));
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      this.renders.set(id, { resolve, reject });
      this.child.stdin.write(`${JSON.stringify({ id, kind, settings, out })}\n`);
    });
  }

  /** Ends the session once the camera is idle. Rejects if that did not go well. */
  async close() {
    this.closing = true;
    this.child.stdin.end();
    const error = await this.ended;
    if (error) throw error;
  }

  #receive(line) {
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      return;
    }
    const render = this.renders.get(event.id);
    if (event.event === 'uploading') {
      this.uploading = true;
      this.onState('uploading');
    } else if (event.event === 'ready') this.resolveReady(event);
    else if (event.event === 'rendered' && render) this.#settle(event.id, () => render.resolve(event));
    else if (event.event === 'refused' && render) this.#settle(event.id, () => render.reject(new CameraError('refused', event.reason)));
    else if (event.event === 'stopped') this.error ??= new CameraError(event.code, event.reason, event.powerCycle);
    else if (event.event === 'closed') this.closed = true;
  }

  #settle(id, action) {
    this.renders.delete(id);
    action();
  }

  #end(error) {
    if (this.over) return;
    this.over = true;
    this.error = error;
    this.resolveEnded(error);
    const reason = error || new CameraError('lost');
    this.rejectReady(reason);
    for (const { reject } of this.renders.values()) reject(reason);
    this.renders.clear();
  }
}

module.exports = { CameraSession };
