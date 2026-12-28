'use strict';

const { dialog, ipcMain, nativeImage, powerSaveBlocker, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { fileURLToPath } = require('node:url');
const { filesToDrag } = require('../core/drag');
const library = require('../core/recipe-library.json');
const { cleanFlow, DEVELOP_PLACES } = require('../core/settings');
const { developedOf, findVersion } = require('../core/versions');
const { listSources } = require('../core/volumes');
const { isCommand, SEPARATOR } = require('./menu');

const GOOGLE_PHOTOS_URL = 'https://photos.google.com/';
const PROJECT_URL = 'https://github.com/YoungFaithful/FilmSimulationStudio';
const FOLDER_SETTINGS = ['backupDir', 'uploadDir', 'rejectsDir', 'developDir'];
const FILM_ART = path.join(__dirname, '../../assets/films');
const PLAN_OPTIONS = [
  'backup', 'upload', 'del', 'delUnmarkedRaw', 'keepRejects', 'uploadVideos', 'backupVideos', 'uploadAsHeic',
];
const LOOK_FILES = [{ name: 'JSON', extensions: ['json'] }];
const MAX_TEXT = 4096;
const DRAG_ICON_PX = 128;
const MAX_SHIFT_MINUTES = 14 * 24 * 60;

const isObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
const isText = (v) => typeof v === 'string' && v.length <= MAX_TEXT;
const isWithin = (v, min, max) => Number.isFinite(v) && v >= min && v <= max;

function check(condition, what) {
  if (!condition) throw new TypeError(`invalid argument: ${what}`);
}

const checkId = (id) => check(Number.isInteger(id) && id >= 0, 'id');

async function openPath(target) {
  const problem = await shell.openPath(target);
  if (problem) throw new Error(problem);
}

/**
 * Every call from the renderer arrives here; nothing is trusted. In particular the renderer cannot name a folder
 * the user did not pick: paths must come from the source list or from a native folder dialog.
 * @param {object} deps
 * @param {Electron.BrowserWindow} deps.window
 * @param {string} deps.page file path of the only page allowed to call
 * @param {import('./session').Session} deps.session
 * @param {import('./develop').Develop} deps.develop
 * @param {string} deps.playbackDir holds the one video that was last opened in another player
 */
function registerIpc({ window, page, session, develop, previews, menus, store, getSettings, info, strings, allowedPaths, playbackDir }) {
  const handle = (name, fn) => ipcMain.handle(`ft:${name}`, (event, ...args) => {
    const trusted = event.sender === window.webContents && isPage(event.senderFrame, page);
    if (!trusted) throw new Error('not allowed');
    return fn(...args);
  });

  /** Different ids of the open source. */
  const checkIds = (ids) => {
    const count = session.source?.photos.length || 0;
    check(Array.isArray(ids) && ids.length > 0 && ids.length <= count && new Set(ids).size === ids.length, 'ids');
    for (const id of ids) check(Number.isInteger(id) && id >= 0 && id < count, 'ids');
  };

  handle('init', () => ({ ...info(), settings: getSettings() }));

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
    await develop.close(); // its photos belong to the old scan
    const result = await session.scan(root);
    allowedPaths.add(result.root);
    return result;
  });

  handle('getMeta', (id) => {
    checkId(id);
    return session.getMeta(id);
  });

  handle('setMarks', (changes) => {
    check(Array.isArray(changes) && changes.length <= 100_000, 'marks');
    for (const change of changes) {
      check(isObject(change) && isText(change.key) && (change.mark === null || isObject(change.mark)), 'mark');
    }
    session.setMarks(changes); // the store keeps known flags only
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
      else if (key === 'developFormat') check(value === 'heif' || value === 'jpeg', key);
      else if (key === 'developAccepted') check(value === true, key);
      else if (key === 'developPlace') check(DEVELOP_PLACES.includes(value), key);
      else if (key === 'recipePanel' || key === 'tourDone') check(typeof value === 'boolean', key);
      else if (key === 'flow') check(cleanFlow(value), key);
      else check(key === 'finishOptions', key);
      clean[key] = key === 'finishOptions' ? planOptions(value) : key === 'flow' ? cleanFlow(value) : value;
    }
    store.setSettings(clean);
    return getSettings();
  });

  handle('previewPlan', (options) => session.previewPlan(planOptions(options)));
  handle('runPlan', async (options) => {
    if (develop.batch) throw new Error('photos are being developed'); // they may be saved on the source
    const awake = powerSaveBlocker.start('prevent-app-suspension');
    try {
      return await session.runPlan(planOptions(options));
    } finally {
      powerSaveBlocker.stop(awake);
    }
  });
  handle('cancelRun', () => session.cancelRun());
  handle('eject', () => {
    if (develop.batch) throw new Error('photos are being developed');
    return session.eject();
  });

  handle('reveal', (target) => {
    check(FOLDER_SETTINGS.includes(`${target}Dir`), 'target');
    return openPath(getSettings()[`${target}Dir`]);
  });

  handle('revealPhoto', (id, version) => {
    checkIds([id]);
    const photo = session.source.photos[id];
    const file = version === null ? photo.files[0] : findVersion(photo, String(version));
    check(file, 'version');
    shell.showItemInFolder(file.path);
  });

  handle('openGooglePhotos', () => shell.openExternal(GOOGLE_PHOTOS_URL));
  handle('openProjectPage', () => shell.openExternal(PROJECT_URL));

  // Dragging out of the window. The page names photos, never files. Reading only: what happens to the files is up to the
  // program they are dropped on.
  let drag = 0;
  handle('startDrag', async (ids, includeRaw) => {
    checkIds(ids);
    check(typeof includeRaw === 'boolean', 'includeRaw');
    const own = ++drag;
    const photos = ids.map((id) => session.source.photos[id]);
    const wanted = filesToDrag(photos, { includeRaw });
    const present = await Promise.all(wanted.map((file) => fs.promises.lstat(file.path).then((st) => st.isFile() && st.size === file.size, () => false)));
    const files = wanted.filter((_file, i) => present[i]).map((file) => file.path);
    const icon = files.length > 0 && await dragIcon(photos[0]);
    if (!icon || own !== drag) return { files: 0, missing: wanted.length - files.length }; // the button was released meanwhile
    window.webContents.startDrag({ file: files[0], files, icon });
    return { files: files.length, missing: wanted.length - files.length };
  });
  handle('cancelDrag', () => { drag += 1; });

  async function dragIcon(photo) {
    const [version] = developedOf(photo);
    const data = await previews.get(version ? { image: version } : photo, 'thumb').catch(() => null);
    const image = data ? nativeImage.createFromBuffer(data) : nativeImage.createEmpty();
    // macOS refuses to drag without a picture.
    return image.isEmpty() ? nativeImage.createFromBitmap(Buffer.alloc(32 * 32 * 4, 0x99), { width: 32, height: 32 }) : image.resize({ width: DRAG_ICON_PX });
  }

  const isNames = (list) => Array.isArray(list) && list.length <= 200 && list.every((name) => typeof name === 'string');
  handle('setMenuState', (enabled, checked) => {
    check(isNames(enabled) && isNames(checked), 'commands');
    menus.setState(enabled, checked);
  });
  handle('popupMenu', (names) => {
    check(isNames(names) && names.every((name) => name === SEPARATOR || isCommand(name)), 'commands');
    menus.popup(names);
  });

  // Nothing is sent to a camera before the user has read and accepted the notice.
  const develops = (name, fn) => handle(name, (...args) => {
    check(getSettings().developAccepted === true, 'not accepted');
    return fn(...args);
  });
  develops('developOpen', (id) => {
    checkId(id);
    return develop.open(id);
  });
  develops('developRender', (id, slot, look) => {
    checkId(id);
    check(slot === 'preview' || slot === 'detail', 'slot');
    return develop.render(id, slot, look);
  });
  develops('developExport', (ids, look, format, name) => {
    checkIds(ids);
    check(format === 'heif' || format === 'jpeg', 'format');
    check(isText(name), 'name');
    return develop.export(ids, look, { format, name });
  });
  handle('developCancel', () => develop.cancel());
  handle('developClose', () => develop.close());
  handle('developReset', () => develop.reset());

  handle('getLibrary', () => ({
    recipes: library,
    looks: store.getLooks(),
    art: fs.existsSync(FILM_ART) ? fs.readdirSync(FILM_ART).filter((f) => f.endsWith('.webp')).map((f) => path.parse(f).name) : [],
  }));
  handle('saveLook', (name, look) => {
    check(isText(name), 'name');
    return store.saveLook(name, look);
  });
  handle('renameLook', (id, name) => {
    check(isText(id) && isText(name), 'name');
    store.renameLook(id, name);
  });
  handle('deleteLook', store.deleteLook); // refuses anything but the id of a look
  handle('exportLooks', async () => {
    const { canceled, filePath } = await dialog.showSaveDialog(window, { defaultPath: `${strings.looksFile}.json`, filters: LOOK_FILES });
    if (canceled || !filePath) return false;
    await fs.promises.writeFile(filePath, store.exportLooks());
    return true;
  });
  handle('importLooks', async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog(window, { properties: ['openFile'], filters: LOOK_FILES });
    if (canceled || !filePaths[0]) return null;
    check((await fs.promises.stat(filePaths[0])).size < 5e6, 'file');
    return store.importLooks(await fs.promises.readFile(filePaths[0], 'utf8'));
  });

  handle('openVideo', async (id) => {
    checkId(id);
    const video = session.source?.photos[id]?.video;
    check(video, 'id');
    // macOS notes "last opened" next to a file it opens, which would write to the card. So a copy is opened.
    await fs.promises.rm(playbackDir, { recursive: true, force: true });
    await fs.promises.mkdir(playbackDir, { recursive: true });
    const copy = path.join(playbackDir, path.basename(video.path));
    await fs.promises.copyFile(video.path, copy);
    await openPath(copy);
  });
}

function isPage(frame, page) {
  try {
    return fileURLToPath(frame.url) === page;
  } catch {
    return false;
  }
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

module.exports = { registerIpc };
