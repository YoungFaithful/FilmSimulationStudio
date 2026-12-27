// Compiles the macOS preview helper (ImageIO based). No-op on other platforms.
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const optional = process.argv.includes('--optional');
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
if (process.platform !== 'darwin') {
  console.log('fototresor-helper: macOS only, skipping.');
  process.exit(0);
}
const out = join(root, 'native/macos/build');
mkdirSync(out, { recursive: true });
try {
  execFileSync('swiftc', ['-O', join(root, 'native/macos/helper.swift'), '-o', join(out, 'fototresor-helper')], { stdio: 'inherit' });
  console.log('fototresor-helper built.');
} catch (e) {
  console.error('Could not build fototresor-helper (needs the Xcode command line tools: xcode-select --install).');
  console.error('The app still works, but previews fall back to the slower `sips`.');
  process.exit(optional ? 0 : 1);
}
