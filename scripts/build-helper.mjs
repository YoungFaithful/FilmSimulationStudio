// Compiles the two macOS helpers for Apple silicon and Intel: previews (ImageIO) and in-camera development
// (ImageCaptureCore). No-op on other platforms. Nothing is run here.
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const MIN_MACOS = '13.0'; // what Electron itself needs, see build.mac.minimumSystemVersion in package.json
const optional = process.argv.includes('--optional');
const native = join(import.meta.dirname, '../native/macos');
const develop = join(native, 'develop');
if (process.platform !== 'darwin') {
  console.log('macOS helpers: macOS only, skipping.');
  process.exit(0);
}
const out = join(native, 'build');
mkdirSync(out, { recursive: true });

function compile(sources, slice, arch) {
  try {
    execFileSync('swiftc', ['-O', '-target', `${arch}-apple-macos${MIN_MACOS}`, ...sources, '-o', slice], { stdio: 'inherit' });
    return slice;
  } catch {
    return null;
  }
}

const host = process.arch === 'arm64' ? 'arm64' : 'x86_64';
const other = host === 'arm64' ? 'x86_64' : 'arm64';

function build(name, sources, without) {
  const binary = join(out, name);
  const hostSlice = compile(sources, `${binary}-${host}`, host);
  if (!hostSlice) {
    console.error(`Could not build ${name} (needs the Xcode command line tools: xcode-select --install).`);
    console.error(`The app still works, but ${without}.`);
    return false;
  }
  const otherSlice = compile(sources, `${binary}-${other}`, other);
  rmSync(binary, { force: true }); // macOS may refuse to run a signed binary that was overwritten in place
  if (otherSlice) {
    execFileSync('lipo', ['-create', hostSlice, otherSlice, '-output', binary]);
    console.log(`${name} built (arm64 + x86_64).`);
  } else {
    copyFileSync(hostSlice, binary);
    console.warn(`${name} built for ${host} only: the ${other} part could not be compiled. Do not release this build for ${other} Macs.`);
  }
  for (const slice of [hostSlice, otherSlice]) if (slice) rmSync(slice);
  return true;
}

const built = [
  build('filmsimulationstudio-helper', [join(native, 'helper.swift')], 'previews fall back to the slower `sips`'),
  build('filmsimulationstudio-develop', readdirSync(develop).filter((f) => f.endsWith('.swift')).map((f) => join(develop, f)),
    'photos cannot be developed in the camera'),
];
if (!built.every(Boolean) && !optional) process.exit(1);
