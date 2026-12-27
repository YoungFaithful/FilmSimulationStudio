'use strict';

const { spawn, execFile } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const JOB_TIMEOUT_MS = 60_000;

/**
 * Renders JPEG files on macOS: through the long-running `fototresor-helper` (ImageIO), or, when that binary is
 * missing or keeps failing, through the slower system tool `sips`.
 */
class ImageHelper {
  /** @param {string} binary absolute path of fototresor-helper */
  constructor(binary) {
    this.binary = binary;
    this.available = process.platform === 'darwin';
    this.useSips = !fs.existsSync(binary);
    this.child = null;
    this.pending = new Map();
    this.nextId = 1;
    this.crashes = 0;
  }

  /**
   * @param {{ src: string, dst: string, maxPx: number, mode: 'e' | 'f' }} job maxPx 0 = original size
   * @returns {Promise<void>} resolves once dst exists
   */
  render(job) {
    if (!this.available) return Promise.reject(new Error('no image helper on this platform'));
    // The line protocol separates fields with tabs, so exotic names take the other route.
    if (this.useSips || /[\t\n\r]/.test(job.src + job.dst)) return this.#sips(job);
    return new Promise((resolve, reject) => {
      const id = String(this.nextId++);
      const timer = setTimeout(() => this.#settle(id, new Error('image helper timed out')), JOB_TIMEOUT_MS);
      this.pending.set(id, { resolve, reject, timer });
      this.#process().stdin.write(`${id}\t${job.maxPx}\t${job.mode}\t${job.src}\t${job.dst}\n`);
    });
  }

  close() {
    this.child?.stdin.end();
    this.child?.kill();
    this.child = null;
  }

  #process() {
    if (this.child) return this.child;
    const child = spawn(this.binary, [], { stdio: ['pipe', 'pipe', 'ignore'] });
    this.child = child;
    let rest = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      const lines = (rest + chunk).split('\n');
      rest = lines.pop();
      for (const line of lines) {
        const [id, status, message] = line.split('\t');
        this.#settle(id, status === 'OK' ? null : new Error(message || 'cannot decode'));
      }
    });
    const gone = () => {
      if (this.child !== child) return;
      this.child = null;
      if (++this.crashes >= 3) this.useSips = true;
      for (const id of [...this.pending.keys()]) this.#settle(id, new Error('image helper stopped'));
    };
    child.stdin.on('error', gone);
    child.on('error', gone);
    child.on('exit', gone);
    return child;
  }

  #settle(id, error) {
    const job = this.pending.get(id);
    if (!job) return;
    this.pending.delete(id);
    clearTimeout(job.timer);
    if (error) job.reject(error);
    else job.resolve();
  }

  #sips({ src, dst, maxPx }) {
    const tmp = path.join(path.dirname(dst), `sips-${process.pid}-${this.nextId++}.jpg`);
    const args = ['-s', 'format', 'jpeg', '-s', 'formatOptions', '85'];
    if (maxPx > 0) args.push('-Z', String(maxPx));
    return new Promise((resolve, reject) => {
      execFile('/usr/bin/sips', [...args, src, '--out', tmp], { timeout: JOB_TIMEOUT_MS }, (error) => {
        if (error) return reject(error);
        fs.rename(tmp, dst, (e) => (e ? reject(e) : resolve()));
      });
    });
  }
}

module.exports = { ImageHelper };
