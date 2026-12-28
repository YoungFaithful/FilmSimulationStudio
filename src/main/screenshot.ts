import type { BrowserWindow } from 'electron';
import fs from 'node:fs/promises';

const MAX_WAIT_MS = 20_000;

// Idle: no scan running, no DOM change and no loading image for a moment.
const WAIT_UNTIL_IDLE = `new Promise((resolve) => {
  let last = performance.now();
  const start = last;
  new MutationObserver(() => { last = performance.now(); })
    .observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
  const timer = setInterval(() => {
    if (document.body.ariaBusy === 'true' || [...document.images].some((img) => !img.complete)) last = performance.now();
    if (performance.now() - last < 900 && performance.now() - start < ${MAX_WAIT_MS}) return;
    clearInterval(timer);
    resolve();
  }, 100);
})`;

/** Development hook: waits until the loaded window is idle, runs an optional script and saves a screenshot. */
async function takeScreenshot(window: BrowserWindow, file: string, script: string | undefined) {
  const { webContents } = window;
  await webContents.executeJavaScript(WAIT_UNTIL_IDLE);
  if (script) {
    const value: unknown = await webContents.executeJavaScript(script);
    if (value !== undefined) console.log(typeof value === 'string' ? value : JSON.stringify(value));
    await webContents.executeJavaScript(WAIT_UNTIL_IDLE);
  }
  await fs.writeFile(file, (await webContents.capturePage()).toPNG());
}

export { takeScreenshot };
