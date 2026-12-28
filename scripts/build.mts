// Turns the TypeScript sources into the JavaScript that Electron and the tests run, in out/. Everything is built anew, so
// nothing of a deleted file stays behind.
import { spawnSync } from 'node:child_process';
import { copyFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
const out = join(root, 'out');
rmSync(out, { recursive: true, force: true });
const { status } = spawnSync(process.execPath, [join(root, 'node_modules/typescript/bin/tsc'), '-b', join(root, 'tsconfig.json')], { stdio: 'inherit' });
if (status !== 0) process.exit(status ?? 1);
for (const name of ['index.html', 'style.css', 'camera.css', 'location.css']) copyFileSync(join(root, 'src/renderer', name), join(out, 'src/renderer', name));
