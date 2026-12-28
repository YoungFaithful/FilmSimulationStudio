/** Tags, comments and labels that somebody gave a file in the Finder. They change neither its content nor its modification time. */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

/** What macOS notes on files by itself. Everything else was put there by somebody. */
const OF_THE_SYSTEM = new Set(['com.apple.provenance', 'com.apple.quarantine', 'com.apple.lastuseddate#PS', 'com.apple.macl']);

/** Whether `file` has any. Rejects when that cannot be found out. Only macOS is asked. */
async function hasFinderMarks(file: string) {
  if (process.platform !== 'darwin') return false;
  const { stdout } = await promisify(execFile)('/usr/bin/xattr', [file]);
  return stdout.split('\n').some((name) => name && !OF_THE_SYSTEM.has(name));
}

export { hasFinderMarks };
