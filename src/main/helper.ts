import { spawn, execFile, type ChildProcessByStdio } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { promisify } from 'node:util';

const JOB_TIMEOUT_MS = 60_000;

type HelperProcess = ChildProcessByStdio<Writable, Readable, null>;
export interface RenderJob {
  src: string;
  dst: string;
  /** 0 = original size */
  maxPx: number;
  mode: 'e' | 'f';
}

/**
 * Renders JPEG files on macOS: through the long-running `filmsimulationstudio-helper` (ImageIO), or, when that binary is
 * missing or keeps failing, through the slower system tool `sips`.
 */
class ImageHelper {
  binary: string;
  available: boolean;
  useSips: boolean;
  child: HelperProcess | null;
  pending: Map<string, { resolve: () => void; reject: (error: Error) => void; timer: NodeJS.Timeout }>;
  nextId: number;
  crashes: number;

  /** @param binary absolute path of filmsimulationstudio-helper */
  constructor(binary: string) {
    this.binary = binary;
    this.available = process.platform === 'darwin';
    this.useSips = !fs.existsSync(binary);
    this.child = null;
    this.pending = new Map();
    this.nextId = 1;
    this.crashes = 0;
  }

  /** Resolves once dst exists. */
  async render(job: RenderJob): Promise<void> {
    if (!this.available) throw new Error('no image helper on this platform');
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

  #process(): HelperProcess {
    if (this.child) return this.child;
    const child = spawn(this.binary, [], { stdio: ['pipe', 'pipe', 'ignore'] });
    this.child = child;
    let rest = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      const lines = (rest + chunk).split('\n');
      rest = lines.pop()!;
      for (const line of lines) {
        const [id, status, message] = line.split('\t');
        this.#settle(id!, status === 'OK' ? null : new Error(message || 'cannot decode'));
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

  #settle(id: string, error: Error | null) {
    const job = this.pending.get(id);
    if (!job) return;
    this.pending.delete(id);
    clearTimeout(job.timer);
    if (error) job.reject(error);
    else job.resolve();
  }

  async #sips({ src, dst, maxPx }: RenderJob) {
    const tmp = path.join(path.dirname(dst), `sips-${process.pid}-${this.nextId++}.jpg`);
    const args = ['-s', 'format', 'jpeg', '-s', 'formatOptions', '85'];
    if (maxPx > 0) args.push('-Z', String(maxPx));
    await promisify(execFile)('/usr/bin/sips', [...args, src, '--out', tmp], { timeout: JOB_TIMEOUT_MS });
    await fs.promises.rename(tmp, dst);
  }
}

export { ImageHelper };
