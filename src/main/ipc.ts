import { dialog, ipcMain, nativeImage, powerSaveBlocker, shell, type BrowserWindow, type WebFrameMain } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { itemsToDrag, type DragItem } from '../core/drag.js';
import library from '../core/recipe-library.json';
import { cleanEdit, cleanLocation, cleanTile } from '../core/location.mjs';
import { COPYRIGHT_URL } from '../core/osm.js';
import type { Photo } from '../core/scan.js';
import { cleanFlow, DEVELOP_PLACES, HINTS, isListOf, LAB_GROUPS } from '../core/settings.js';
import type { Store } from '../core/store.js';
import { developedOf, findVersion } from '../core/versions.js';
import { listSources } from '../core/volumes.js';
import { isCommand, SEPARATOR, type Menus } from './menu.js';
import type { InitInfo, IpcCallName, IpcCalls } from '../shared/ipc.js';
import type { DevelopPlace, FolderSetting, PlanOptionName, PlanOptions, Settings } from '../shared/types.js';
import type { CameraLibraryStore } from '../core/camera-library.js';
import type { CameraLooks } from './camera-looks.js';
import type { Develop } from './develop.js';
import type { DragCopies } from './drag-copies.js';
import type { Maps } from './maps.js';
import type { Previews } from './previews.js';
import type { Session } from './session.js';
import type { Strings } from './strings.js';

export interface IpcDeps {
  window: BrowserWindow;
  /** File path of the only page allowed to call. */
  page: string;
  session: Session;
  develop: Develop;
  cameraLooks: CameraLooks;
  cameraLibrary: CameraLibraryStore;
  previews: Previews;
  dragCopies: DragCopies;
  maps: Maps;
  menus: Menus;
  store: Store;
  getSettings: () => Settings;
  info: () => Omit<InitInfo, 'settings'>;
  strings: Strings;
  /** Folders the user picked. */
  allowedPaths: Set<string>;
  /** Holds the one video that was last opened in another player. */
  playbackDir: string;
}
/** Answers a call. The arguments have the types of the contract only once they were checked: they come from the page. */
type Handler<Name extends IpcCallName> = (...args: Parameters<IpcCalls[Name]>) => ReturnType<IpcCalls[Name]> | Promise<ReturnType<IpcCalls[Name]>>;

const GOOGLE_PHOTOS_URL = 'https://photos.google.com/';
const PROJECT_URL = 'https://github.com/YoungFaithful/FilmSimulationStudio';
const MAX_SEARCH = 200;
const FOLDER_SETTINGS: FolderSetting[] = ['backupDir', 'uploadDir', 'rejectsDir', 'developDir'];
const FILM_ART = path.join(__dirname, '../../../assets/films');
const PLAN_OPTIONS: PlanOptionName[] = [
  'backup', 'upload', 'del', 'delUnmarkedRaw', 'keepRejects', 'uploadVideos', 'backupVideos', 'uploadAsHeic', 'uploadWithoutLocation', 'refreshUploads',
];
const LOOK_FILES = [{ name: 'JSON', extensions: ['json'] }];
const MAX_TEXT = 4096;
const DRAG_ICON_PX = 128;
const MAX_SHIFT_MINUTES = 14 * 24 * 60;

const isObject = (v: unknown): v is object => typeof v === 'object' && v !== null && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === 'string' && v.length <= MAX_TEXT;
const isWithin = (v: unknown, min: number, max: number) => Number.isFinite(v) && (v as number) >= min && (v as number) <= max;

function check(condition: unknown, what: string): asserts condition {
  if (!condition) throw new TypeError(`invalid argument: ${what}`);
}

const checkId = (id: number) => check(Number.isInteger(id) && id >= 0, 'id');

async function openPath(target: string) {
  const problem = await shell.openPath(target);
  if (problem) throw new Error(problem);
}

/**
 * Every call from the renderer arrives here; nothing is trusted. In particular the renderer cannot name a folder
 * the user did not pick: paths must come from the source list or from a native folder dialog.
 */
function registerIpc({ window, page, session, develop, cameraLooks, cameraLibrary, previews, dragCopies, maps, menus, store, getSettings, info, strings, allowedPaths, playbackDir }: IpcDeps) {
  const handle = <Name extends IpcCallName>(name: Name, fn: Handler<Name>) => ipcMain.handle(`ft:${name}`, (event, ...args) => {
    const trusted = event.sender === window.webContents && isPage(event.senderFrame, page);
    if (!trusted) throw new Error('not allowed');
    return fn(...args as Parameters<IpcCalls[Name]>);
  });

  /** Different ids of the open source. */
  const checkIds = (ids: number[]) => {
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
      title, message: title, defaultPath: nearestFolder(defaultPath)!, properties: ['openDirectory', 'createDirectory'],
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
    dragCopies.stop();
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

  handle('setLocations', (changes) => {
    check(Array.isArray(changes) && changes.every(isObject), 'locations');
    checkIds(changes.map(({ id }) => id));
    return session.setLocations(changes.map(({ id, edit }) => {
      const clean = cleanEdit(edit);
      check(edit === null || clean, 'location');
      return { id, edit: clean };
    }));
  });
  // These three send something to OpenStreetMap. `maps` refuses unless the user agreed, to names separately.
  handle('mapTile', (slot, turn, tile) => {
    check(slot === 'details' || slot === 'picker', 'slot');
    check(Number.isInteger(turn), 'turn');
    const clean = cleanTile(tile);
    check(clean, 'tile');
    return maps.tile(slot, turn, clean);
  });
  handle('findPlaces', (text) => {
    check(isText(text) && text.trim() && text.length <= MAX_SEARCH, 'text');
    return maps.search(text.trim());
  });
  handle('placeName', (location) => {
    const clean = cleanLocation(location);
    check(clean, 'location');
    return maps.name(clean);
  });
  handle('openMapCopyright', () => shell.openExternal(COPYRIGHT_URL));

  handle('setSettings', async (patch) => {
    check(isObject(patch), 'settings');
    const clean: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(patch)) {
      if (FOLDER_SETTINGS.includes(key as FolderSetting)) check(allowedPaths.has(value as string), key);
      else if (key === 'groupGapMinutes') check(isWithin(value, 1, 1440), key);
      else if (key === 'thumbSize') check(isWithin(value, 80, 1000), key);
      else if (key === 'developFormat') check(value === 'heif' || value === 'jpeg', key);
      else if (key === 'developAccepted' || key === 'cameraAccepted') check(value === true, key);
      else if (key === 'developPlace') check(DEVELOP_PLACES.includes(value as DevelopPlace), key);
      else if (key === 'labGroups') check(isListOf(LAB_GROUPS, value), key);
      else if (key === 'seenHints') check(isListOf(HINTS, value), key);
      else if (['recipePanel', 'detailOpen', 'labStrip', 'tourDone', 'dragOriginals', 'dragOriginalsWarned', 'dragWithoutLocation', 'openStreetMap', 'placeNames'].includes(key)) check(typeof value === 'boolean', key);
      else if (key === 'flow') check(cleanFlow(value), key);
      else check(key === 'finishOptions', key);
      clean[key] = key === 'finishOptions' ? planOptions(value) : key === 'flow' ? cleanFlow(value) : value;
    }
    // The originals cannot be handed out without their location, so whoever chooses one gives up the other.
    if (clean.dragOriginals) clean.dragWithoutLocation = false;
    else if (clean.dragWithoutLocation) clean.dragOriginals = false;
    if (clean.openStreetMap === false) clean.placeNames = false; // asked again when the map comes back
    store.setSettings(clean as Partial<Settings>);
    if (clean.openStreetMap === false || clean.placeNames === false) await maps.forget();
    if (clean.flow) menus.setFlow(getSettings().flow);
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
  handle('eject', async () => {
    await dragCopies.stop(); // it may be reading from the card
    return session.eject();
  });

  handle('reveal', (target) => {
    check(FOLDER_SETTINGS.includes(`${target}Dir`), 'target');
    return openPath(getSettings()[`${target}Dir`]);
  });

  handle('revealPhoto', (id, version) => {
    checkIds([id]);
    const photo = session.source!.photos[id]!;
    const file = version === null ? photo.files[0] : findVersion(photo, String(version));
    check(file, 'version');
    shell.showItemInFolder(file.path);
  });

  handle('openGooglePhotos', () => shell.openExternal(GOOGLE_PHOTOS_URL));
  handle('openProjectPage', () => shell.openExternal(PROJECT_URL));

  // Dragging out of the window. The page names photos, never files. What happens to the files is up to the program they are
  // dropped on, which can also move them. So it gets temporary copies, unless the user chose the originals.
  const dragged = (ids: number[], includeRaw: boolean) => itemsToDrag(ids.map((id) => session.source!.photos[id]!), { includeRaw });
  handle('prepareDrag', async (ids, includeRaw) => {
    check(typeof includeRaw === 'boolean', 'includeRaw');
    const nothing = { request: 0, total: 0, done: 0, missing: 0, problem: null };
    if (Array.isArray(ids) && !ids.length) {
      await dragCopies.stop();
      return nothing;
    }
    checkIds(ids);
    if (getSettings().dragOriginals) return nothing;
    const { source } = session;
    await session.readOriginals(ids.map((id) => source!.photos[id]!));
    check(session.source === source, 'ids'); // another folder was opened meanwhile
    return dragCopies.prepare(dragged(ids, includeRaw), source!.root);
  });
  let drag = 0;
  handle('startDrag', async (ids, includeRaw) => {
    checkIds(ids);
    check(typeof includeRaw === 'boolean', 'includeRaw');
    const own = ++drag;
    const photo = session.source!.photos[ids[0]!]!;
    const items = dragged(ids, includeRaw);
    const { root } = session.source!;
    const taken = getSettings().dragOriginals ? await originalsOf(items) : await dragCopies.take(items);
    if (!taken) {
      dragCopies.prepare(items, root);
      return { files: 0, missing: 0, isPreparing: true };
    }
    const { files, missing } = taken;
    const icon = files.length > 0 && await dragIcon(photo);
    if (!icon || own !== drag) return { files: 0, missing, isPreparing: false }; // the button was released meanwhile
    window.webContents.startDrag({ file: files[0]!, files, icon });
    return { files: files.length, missing, isPreparing: false };
  });
  handle('cancelDrag', () => { drag += 1; });

  async function dragIcon(photo: Photo) {
    const [version] = developedOf(photo);
    const data = await previews.get(version ? { image: version } : photo, 'thumb').catch(() => null);
    const image = data ? nativeImage.createFromBuffer(data) : nativeImage.createEmpty();
    // macOS refuses to drag without a picture.
    return image.isEmpty() ? nativeImage.createFromBitmap(Buffer.alloc(32 * 32 * 4, 0x99), { width: 32, height: 32 }) : image.resize({ width: DRAG_ICON_PX });
  }

  const isNames = (list: unknown) => Array.isArray(list) && list.length <= 200 && list.every((name) => typeof name === 'string');
  handle('setMenuState', (enabled, checked) => {
    check(isNames(enabled) && isNames(checked), 'commands');
    menus.setState(enabled, checked);
  });
  handle('popupMenu', (names) => {
    check(isNames(names) && names.every((name) => name === SEPARATOR || isCommand(name)), 'commands');
    menus.popup(names);
  });

  // Nothing is sent to a camera before the user has read and accepted the notice.
  const develops = <Name extends IpcCallName>(name: Name, fn: Handler<Name>) => handle(name, (...args) => {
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
  handle('developSaveAs', async (kept, isUncorrected) => {
    check(typeof isUncorrected === 'boolean', 'isUncorrected');
    const name = isText(kept) && develop.nameOfUnsaved(kept);
    check(name, 'kept');
    const { canceled, filePath } = await dialog.showSaveDialog(window, { defaultPath: name });
    return canceled || !filePath ? null : develop.saveAs(kept, filePath, isUncorrected);
  });
  handle('developDiscard', (kept) => {
    check(isText(kept), 'kept');
    return develop.discard(kept);
  });
  handle('developCancel', () => develop.cancel());
  handle('developClose', () => develop.close());
  handle('developReset', () => {
    develop.reset();
    cameraLooks.restarted();
  });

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
  handle('updateLook', store.updateLook); // checks all three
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

  // The camera's custom settings: the same rule, with a notice of their own. What may be written is up to CameraLooks and the helper.
  const usesSlots = <Name extends IpcCallName>(name: Name, fn: Handler<Name>) => handle(name, (...args) => {
    check(getSettings().cameraAccepted === true, 'not accepted');
    return fn(...args);
  });
  usesSlots('cameraRead', () => cameraLooks.read());
  usesSlots('cameraBackup', (name) => {
    check(isText(name) && name.trim(), 'name');
    return cameraLooks.backup(name);
  });
  usesSlots('cameraWrite', (request) => {
    check(isObject(request), 'request');
    return cameraLooks.write(request); // checks every field
  });
  handle('cameraClose', () => cameraLooks.release());
  handle('deleteCameraSettings', () => cameraLooks.deleteSettingsFiles());
  handle('getCameraLibrary', () => cameraLibrary.get());
  // The library checks names and looks itself, and refuses ids it does not know.
  handle('createCameraLook', (name, look) => cameraLibrary.createLook(name, look));
  handle('updateCameraLook', (id, patch) => {
    check(isObject(patch), 'patch');
    return cameraLibrary.updateLook(id, patch);
  });
  handle('renameCameraBackup', (id, name) => cameraLibrary.renameBackup(id, name));
  handle('removeFromCameraLibrary', (kind, id) => {
    check(kind === 'looks' || kind === 'backups' || kind === 'snapshots', 'kind');
    cameraLibrary.remove(kind, id);
  });
  handle('restoreToCameraLibrary', (id) => cameraLibrary.restore(id));
  handle('exportCameraBackup', async (id) => {
    const { name, text } = cameraLibrary.exportBackup(id);
    const { canceled, filePath } = await dialog.showSaveDialog(window, { defaultPath: `${name.replace(/[/\\:*?"<>|]/g, '-')}.json`, filters: LOOK_FILES });
    if (canceled || !filePath) return false;
    await fs.promises.writeFile(filePath, text);
    return true;
  });
  handle('importCameraBackup', async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog(window, { properties: ['openFile'], filters: LOOK_FILES });
    if (canceled || !filePaths[0]) return null;
    check((await fs.promises.stat(filePaths[0])).size < 1e6, 'file');
    return cameraLibrary.importBackup(await fs.promises.readFile(filePaths[0], 'utf8'));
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

/** The files themselves, as far as they are still there. */
async function originalsOf(items: DragItem[]) {
  const present = await Promise.all(items.map(({ file }) => fs.promises.lstat(file.path).then((st) => st.isFile() && st.size === file.size, () => false)));
  const files = items.filter((_item, i) => present[i]).map(({ file }) => file.path);
  return { files, missing: items.length - files.length };
}

function isPage(frame: WebFrameMain | null, page: string) {
  try {
    return fileURLToPath(frame!.url) === page;
  } catch {
    return false;
  }
}

function planOptions(options: unknown): PlanOptions {
  check(isObject(options), 'options');
  return Object.fromEntries(PLAN_OPTIONS.map((name) => [name, (options as PlanOptions)[name] === true]));
}

/** The folder itself or its closest existing parent, so the dialog opens somewhere useful. */
function nearestFolder(dir: string | null | undefined) {
  if (!dir || !path.isAbsolute(dir)) return undefined;
  while (!fs.existsSync(dir) && path.dirname(dir) !== dir) dir = path.dirname(dir);
  return dir;
}

export { registerIpc };
