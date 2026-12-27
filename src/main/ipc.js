'use strict';

const { dialog, ipcMain, powerSaveBlocker, shell } = require('electron');
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { fileURLToPath } = require('node:url');
const { listSources } = require('../core/volumes');

const GOOGLE_PHOTOS_URL = 'https://photos.google.com/';
const RAW_STUDIO = 'FUJIFILM X RAW STUDIO';
const FOLDER_SETTINGS = ['backupDir', 'uploadDir', 'editDir', 'rejectsDir'];
const PLAN_OPTIONS = [
  'backup', 'upload', 'edit', 'del', 'delUnmarkedRaw', 'keepRejects', 'uploadVideos', 'backupVideos', 'uploadAsHeic',
];
const MARK_FLAGS = ['reject', 'keep', 'raw', 'edit'];
const MAX_TEXT = 4096;
const MAX_SHIFT_MINUTES = 14 * 24 * 60;

const isObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
const isText = (v) => typeof v === 'string' && v.length <= MAX_TEXT;
const isWithin = (v, min, max) => Number.isFinite(v) && v >= min && v <= max;

function check(condition, what) {
  if (!condition) throw new TypeError(`invalid argument: ${what}`);
}

/**
 * Every call from the renderer arrives here; nothing is trusted. In particular the renderer cannot name a folder
 * the user did not pick: paths must come from the source list or from a native folder dialog.
 * @param {object} deps
 * @param {Electron.BrowserWindow} deps.window
 * @param {string} deps.page file path of the only page allowed to call
 * @param {import('./session').Session} deps.session
 * @param {string} deps.playbackDir holds the one video that was last opened in another player
 */
function registerIpc({ window, page, session, store, getSettings, info, allowedPaths, playbackDir }) {
  const handle = (name, fn) => ipcMain.handle(`ft:${name}`, (event, ...args) => {
    const trusted = event.sender === window.webContents && isPage(event.senderFrame, page);
    if (!trusted) throw new Error('not allowed');
    return fn(...args);
  });

  handle('init', () => ({ ...info(), settings: getSettings(), rawStudio: Boolean(findRawStudio()) }));

  handle('listSources', listSources);

  handle('chooseFolder', async (title, defaultPath) => {
    check(isText(title), 'title');
    check(defaultPath === undefined || defaultPath === null || isText(defaultPath), 'defaultPath');
    const { canceled, filePaths } = await dialog.showOpenDialog(window, {
      title, message: title, defaultPath: nearestFolder(defaultPath), properties: ['openDirectory', 'createDirectory'],
    });
    if (canceled || !filePaths[0]) return null;
    allowedPaths.add(filePaths[0]);
    return filePaths[0];
  });

  handle('scan', async (root) => {
    check(isText(root), 'path');
    const known = allowedPaths.has(root) || root === session.source?.root || (await listSources()).some((s) => s.path === root);
    check(known, 'path');
    allowedPaths.add(root);
    const result = await session.scan(root);
    allowedPaths.add(result.root);
    return result;
  });

  handle('getMeta', (id) => {
    check(Number.isInteger(id) && id >= 0, 'id');
    return session.getMeta(id);
  });

  handle('setMarks', (changes) => {
    check(Array.isArray(changes) && changes.length <= 100_000, 'marks');
    session.setMarks(changes.map((change) => {
      check(isObject(change) && isText(change.key) && (change.mark === null || isObject(change.mark)), 'mark');
      const mark = change.mark && Object.fromEntries(MARK_FLAGS.filter((f) => change.mark[f] === true).map((f) => [f, true]));
      return { key: change.key, mark };
    }));
  });

  handle('setTimeShift', (ids, minutes) => {
    const count = session.source?.photos.length || 0;
    check(Array.isArray(ids) && ids.length <= count && ids.every((id) => Number.isInteger(id) && id >= 0 && id < count), 'ids');
    check(Number.isInteger(minutes) && Math.abs(minutes) <= MAX_SHIFT_MINUTES, 'minutes');
    return session.setTimeShift(ids, minutes);
  });

  handle('setSettings', (patch) => {
    check(isObject(patch), 'settings');
    const clean = {};
    for (const [key, value] of Object.entries(patch)) {
      if (FOLDER_SETTINGS.includes(key)) check(allowedPaths.has(value), key);
      else if (key === 'groupGapMinutes') check(isWithin(value, 1, 1440), key);
      else if (key === 'thumbSize') check(isWithin(value, 80, 1000), key);
      else if (key === 'finishOptions') check(isObject(value), key);
      else check(false, key);
      clean[key] = key === 'finishOptions' ? planOptions(value) : value;
    }
    store.setSettings(clean);
    return getSettings();
  });

  handle('previewPlan', (options) => session.previewPlan(planOptions(options)));
  handle('runPlan', async (options) => {
    const awake = powerSaveBlocker.start('prevent-app-suspension');
    try {
      return await session.runPlan(planOptions(options));
    } finally {
      powerSaveBlocker.stop(awake);
    }
  });
  handle('cancelRun', () => session.cancelRun());
  handle('eject', () => session.eject());

  handle('reveal', async (target) => {
    check(FOLDER_SETTINGS.includes(`${target}Dir`), 'target');
    const problem = await shell.openPath(getSettings()[`${target}Dir`]);
    if (problem) throw new Error(problem);
  });

  handle('openGooglePhotos', () => shell.openExternal(GOOGLE_PHOTOS_URL));

  handle('openRawStudio', () => new Promise((resolve, reject) => {
    if (!findRawStudio()) return reject(new Error('not installed'));
    execFile('/usr/bin/open', ['-a', RAW_STUDIO], (error) => (error ? reject(error) : resolve()));
  }));

  handle('openVideo', async (id) => {
    check(Number.isInteger(id) && id >= 0, 'id');
    const video = session.source?.photos[id]?.video;
    check(video, 'id');
    // macOS notes "last opened" next to a file it opens, which would write to the card. So a copy is opened.
    await clearFolder(playbackDir);
    const copy = path.join(playbackDir, path.basename(video.path));
    await fs.promises.copyFile(video.path, copy);
    const problem = await shell.openPath(copy);
    if (problem) throw new Error(problem);
  });
}

function isPage(frame, page) {
  try {
    return fileURLToPath(frame.url) === page;
  } catch {
    return false;
  }
}

async function clearFolder(dir) {
  await fs.promises.rm(dir, { recursive: true, force: true });
  await fs.promises.mkdir(dir, { recursive: true });
}

function planOptions(options) {
  check(isObject(options), 'options');
  return Object.fromEntries(PLAN_OPTIONS.map((name) => [name, options[name] === true]));
}

/** The folder itself or its closest existing parent, so the dialog opens somewhere useful. */
function nearestFolder(dir) {
  if (!dir || !path.isAbsolute(dir)) return undefined;
  while (!fs.existsSync(dir) && path.dirname(dir) !== dir) dir = path.dirname(dir);
  return dir;
}

function findRawStudio() {
  if (process.platform !== 'darwin') return null;
  return ['/Applications', path.join(os.homedir(), 'Applications')]
    .map((dir) => path.join(dir, `${RAW_STUDIO}.app`))
    .find((app) => fs.existsSync(app));
}

module.exports = { registerIpc };
