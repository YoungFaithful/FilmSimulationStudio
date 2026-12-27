'use strict';
/** Finds mounted drives and memory cards, and ejects them. */
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { promisify } = require('node:util');
const execFile = promisify(require('node:child_process').execFile);

/** @returns {Promise<{ path: string, name: string, isCard: boolean }[]>} cards first */
async function listSources() {
  const sources = process.platform === 'win32' ? await windowsDrives() : await mountedIn(mountParents());
  return sources.sort((a, b) => b.isCard - a.isCard || a.name.localeCompare(b.name));
}

function mountParents() {
  if (process.platform === 'darwin') return ['/Volumes'];
  const user = os.userInfo().username;
  return [`/media/${user}`, `/run/media/${user}`];
}

/** Real folders directly below the given ones. (/Volumes holds the system disk as a symlink, which is left out.) */
async function mountedIn(parents) {
  const found = [];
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
  return drives.filter(Boolean);
}

const hasDcim = (dir) => fs.stat(path.join(dir, 'DCIM')).then((st) => st.isDirectory(), () => false);

/** Rejects when the drive is busy or `volume` is not a mounted drive. */
async function eject(volume) {
  const known = (await listSources()).find((s) => s.path === path.resolve(volume));
  if (!known) throw new Error(`Not a mounted drive: ${volume}`);
  const [command, args] = ejectCommand(known.path);
  await execFile(command, args);
}

/** Always program + argument list, never a shell line: a volume name can contain anything. */
function ejectCommand(volume, platform = process.platform) {
  if (platform === 'darwin') return ['diskutil', ['eject', volume]];
  if (platform !== 'win32') return ['gio', ['mount', '--eject', volume]];
  const letter = /^([A-Z]):\\?$/i.exec(volume)?.[1];
  if (!letter) throw new Error(`Not a drive: ${volume}`);
  const script = `(New-Object -ComObject Shell.Application).Namespace(17).ParseName('${letter}:').InvokeVerb('Eject')`;
  return ['powershell', ['-NoProfile', '-Command', script]];
}

module.exports = { listSources, eject, mountedIn, ejectCommand };
