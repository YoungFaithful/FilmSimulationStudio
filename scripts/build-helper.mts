// Compiles the two macOS helpers for Apple silicon and Intel: previews (ImageIO) and maps (MapKit), and in-camera development
// (ImageCaptureCore). No-op on other platforms. Nothing is run here.
import { execFileSync } from 'node:child_process';
import { copyFileSync, globSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const MIN_MACOS = '13.0'; // what Electron itself needs, see build.mac.minimumSystemVersion in package.json
const HELPERS: [name: string, sources: string, without: string][] = [
  ['filmsimulationstudio-helper', 'helper/*.swift', 'previews fall back to the slower `sips`, and there are no maps'],
  ['filmsimulationstudio-develop', 'develop/*.swift', 'photos cannot be developed in the camera'],
];
const optional = process.argv.includes('--optional');
const root = join(import.meta.dirname, '..');
if (process.platform !== 'darwin') {
  console.log('macOS helpers: macOS only, skipping.');
  process.exit(0);
}
const native = join(root, 'native/macos');
const out = join(root, 'native/macos/build');
mkdirSync(out, { recursive: true });
const host = process.arch === 'arm64' ? 'arm64' : 'x86_64';
const other = host === 'arm64' ? 'x86_64' : 'arm64';

for (const [name, sources, without] of HELPERS) {
  const binary = join(out, name);
  const files = globSync(sources, { cwd: native }).map((file) => join(native, file));

  function compile(arch: string) {
    const slice = `${binary}-${arch}`;
    try {
      execFileSync('swiftc', ['-O', '-target', `${arch}-apple-macos${MIN_MACOS}`, ...files, '-o', slice], { stdio: 'inherit' });
      return slice;
    } catch {
      return null;
    }
  }

  const hostSlice = compile(host);
  if (!hostSlice) {
    console.error(`Could not build ${name} (needs the Xcode command line tools: xcode-select --install).`);
    console.error(`The app still works, but ${without}.`);
    process.exitCode = optional ? 0 : 1;
    continue;
  }
  const otherSlice = compile(other);
  rmSync(binary, { force: true }); // macOS may refuse to run a signed binary that was overwritten in place
  if (otherSlice) {
    execFileSync('lipo', ['-create', hostSlice, otherSlice, '-output', binary]);
    console.log(`${name} built (arm64 + x86_64).`);
  } else {
    copyFileSync(hostSlice, binary);
    console.warn(`${name} built for ${host} only: the ${other} part could not be compiled. Do not release this build for ${other} Macs.`);
  }
  for (const slice of [hostSlice, otherSlice]) if (slice) rmSync(slice);
}
