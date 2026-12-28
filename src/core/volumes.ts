/** Finds mounted drives and memory cards, and ejects them. */
import childProcess from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { Source } from '../shared/types.js';

const execFile = promisify(childProcess.execFile);

/** Cards first. */
async function listSources(): Promise<Source[]> {
  const sources = process.platform === 'win32' ? await windowsDrives() : await mountedIn(mountParents());
  return sources.sort((a, b) => Number(b.isCard) - Number(a.isCard) || a.name.localeCompare(b.name));
}

function mountParents() {
  if (process.platform === 'darwin') return ['/Volumes'];
  const user = os.userInfo().username;
  return [`/media/${user}`, `/run/media/${user}`];
}

/** Real folders directly below the given ones. (/Volumes holds the system disk as a symlink, which is left out.) */
async function mountedIn(parents: string[]) {
  const found: Source[] = [];
  for (const parent of parents) {
    const entries = await fs.readdir(parent, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      const full = path.join(parent, entry.name);
      found.push({ path: full, name: entry.name, isCard: await hasDcim(full) });
    }
  }
  return found;
}

async function windowsDrives() {
  const drives = await Promise.all([...'DEFGHIJKLMNOPQRSTUVWXYZ'].map(async (letter) => {
    const root = `${letter}:\\`;
    const present = await fs.stat(root).then(() => true, () => false);
    return present && { path: root, name: `${letter}:`, isCard: await hasDcim(root) };
  }));
  return drives.filter((drive) => drive !== false);
}

const hasDcim = (dir: string) => fs.stat(path.join(dir, 'DCIM')).then((st) => st.isDirectory(), () => false);

/** Rejects when the drive is busy or `volume` is not a mounted drive. */
async function eject(volume: string) {
  const known = (await listSources()).find((s) => s.path === path.resolve(volume));
  if (!known) throw new Error(`Not a mounted drive: ${volume}`);
  await execFile(...ejectCommand(known.path));
}

/** Always program + argument list, never a shell line: a volume name can contain anything. */
function ejectCommand(volume: string, platform: NodeJS.Platform = process.platform): [program: string, args: string[]] {
  if (platform === 'darwin') return ['diskutil', ['eject', volume]];
  if (platform !== 'win32') return ['gio', ['mount', '--eject', volume]];
  const letter = /^([A-Z]):\\?$/i.exec(volume)?.[1];
  if (!letter) throw new Error(`Not a drive: ${volume}`);
  const script = `(New-Object -ComObject Shell.Application).Namespace(17).ParseName('${letter}:').InvokeVerb('Eject')`;
  return ['powershell', ['-NoProfile', '-Command', script]];
}

export { listSources, eject, mountedIn, ejectCommand };
