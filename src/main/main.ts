import { app, BrowserWindow, dialog, session as electronSession } from 'electron';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { carryOverStores } from '../core/legacy.js';
import { createMetaReader } from '../core/meta.js';
import { userAgent } from '../core/osm.js';
import type { Plan } from '../core/plan.js';
import { readSettings, type SettingsDefaults } from '../core/settings.js';
import { createCameraLibrary, type CameraLibraryData } from '../core/camera-library.js';
import { createStore, jsonFile } from '../core/store.js';
import { purgeOldRejects } from '../core/transfer.js';
import { listSources } from '../core/volumes.js';
import { CameraLooks } from './camera-looks.js';
import { Develop } from './develop.js';
import { DragCopies } from './drag-copies.js';
import { ImageHelper } from './helper.js';
import { registerIpc } from './ipc.js';
import { createMaps } from './maps.js';
import { createMenus } from './menu.js';
import { Previews } from './previews.js';
import { handleScheme, registerScheme } from './protocol.js';
import { takeScreenshot } from './screenshot.js';
import { Session } from './session.js';
import { stringsFor, type Strings } from './strings.js';
import type { Send } from '../shared/ipc.js';
import type { DevelopErrorCode, FolderSetting } from '../shared/types.js';

const SOURCE_POLL_MS = 3000;
const PAGE = path.join(__dirname, '../renderer/index.html');

const env = process.env;
const openOnStart = env.FSS_SOURCE ? path.resolve(env.FSS_SOURCE) : null;
// Scripts and screenshots are for development only and do not work in the packaged app.
const shotFile = !app.isPackaged && env.FSS_SHOT ? path.resolve(env.FSS_SHOT) : null;

if (env.FSS_USERDATA) app.setPath('userData', path.resolve(env.FSS_USERDATA));
registerScheme();

let window: BrowserWindow | null = null;
let closing = false;
const isSimulated = Boolean(env.FSS_FAKE_CAMERA);
const cleanup: (() => unknown)[] = []; // functions to run before quitting

// Two instances would overwrite each other's marks.
if (app.requestSingleInstanceLock()) {
  app.on('second-instance', () => {
    if (window?.isMinimized()) window.restore();
    window?.focus();
  });
  app.whenReady().then(start).catch((error) => {
    dialog.showErrorBox('FilmSimulationStudio', String(error?.message || error));
    app.exit(1);
  });
} else {
  app.quit();
}

async function start() {
  const locale = app.commandLine.getSwitchValue('lang') || app.getPreferredSystemLanguages()[0] || app.getLocale() || 'en';
  const strings = stringsFor(locale);
  const userData = app.getPath('userData');
  carryOverStores(userData);
  const store = createStore(userData);
  const pictures = path.join(app.getPath('pictures'), 'FilmSimulationStudio');
  const defaults: SettingsDefaults = {
    ...Object.fromEntries(Object.entries(strings.folders).map(([key, name]) => [key, path.join(pictures, name)])) as Record<FolderSetting, string>,
    groupGapMinutes: 30,
    thumbSize: 240,
    developFormat: 'heif',
    developAccepted: false,
    cameraAccepted: false,
    recipePanel: false,
  };
  const getSettings = () => readSettings(store.getSettings(), defaults);

  // Permission requests, pop-ups and navigation have no place in this app.
  electronSession.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  app.on('web-contents-created', (_event, contents) => {
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-navigate', (event) => event.preventDefault());
    contents.on('will-attach-webview', (event) => event.preventDefault());
  });

  const nativeDir = app.isPackaged ? process.resourcesPath : path.join(__dirname, '../../../native/macos/build');
  const helper = new ImageHelper(path.join(nativeDir, 'filmsimulationstudio-helper'));
  // Not 'cache': on case-insensitive disks that is the folder Chromium itself uses.
  const previews = new Previews(path.join(userData, 'previews'), helper);
  await previews.prepare();
  const playbackDir = path.join(userData, 'playback');
  await fs.rm(playbackDir, { recursive: true, force: true }).catch(() => {});
  const metaReader = createMetaReader();
  const damaged = store.damagedFiles();
  const cameraLibrary = createCameraLibrary(jsonFile<CameraLibraryData>(path.join(userData, 'camera-library.json'), (keptAs) => { damaged.cameraLibrary = keptAs; }));
  // One list of looks: those an earlier build kept with the camera area move to the looks of the photo lab.
  if (!cameraLibrary.get().isLocked) for (const { id, name, look } of cameraLibrary.get().looks) {
    try {
      store.saveLook(name, look);
      cameraLibrary.remove('looks', id);
    } catch {
      break; // too many: the rest stays where it is, and the camera area still shows it
    }
  }
  await reportDamagedFiles(damaged, strings);

  window = createWindow();
  const send: Send = (event, payload) => {
    if (!window!.isDestroyed()) window!.webContents.send(`ft:${event}`, payload);
  };
  const tidied = purgeOldRejects(getSettings().rejectsDir).catch(() => {}); // tidying up must never keep the app from starting
  const session = new Session({
    store, metaReader, previews, getSettings, send, tidied, isDeveloping: () => Boolean(develop.batch), confirmDelete: (plan, name) => confirmDelete(plan, name, locale, strings),
  });
  const developHelper = path.join(nativeDir, 'filmsimulationstudio-develop');
  const develop: Develop = new Develop({
    binary: developHelper, folder: path.join(userData, 'develop'), logFile: path.join(userData, 'develop.log'), send, getSettings, metaReader,
    findPhoto: (id) => session.source?.photos[id], getSource: () => session.source,
    loadHalt: () => (isSimulated ? null : store.getSettings().cameraHalt),
    saveHalt: (cameraHalt) => { if (!isSimulated) store.setSettings({ cameraHalt }); },
    onSaved: (photo, file, place) => session.addDeveloped(photo, file, place), isSourceBusy: () => Boolean(session.run), journal: store.journal,
    simulated: isSimulated, unavailable: whyNoCamera(developHelper), claimCamera: () => cameraLooks.release(),
  });
  await develop.prepare();
  const cameraLooks: CameraLooks = new CameraLooks({
    binary: developHelper, logFile: path.join(userData, 'camera.log'), folder: path.join(userData, 'camera-settings'), library: cameraLibrary, develop, send,
  });
  await cameraLooks.prepare();
  // A session of its own that keeps nothing: no cookies, no traces of places in Chromium's cache.
  const mapsSession = electronSession.fromPartition('maps', { cache: false });
  mapsSession.setUserAgent(userAgent(app.getVersion()));
  const maps = await createMaps({ userData, getSettings, language: locale.startsWith('de') ? 'de' : 'en', version: app.getVersion(), fetch: (url, init) => mapsSession.fetch(url, init) });
  await maps.prepare();
  const dragCopies = new DragCopies({ folder: path.join(userData, 'drag'), metaReader, withoutLocation: () => getSettings().dragWithoutLocation === true, originalLocation: session.originalLocation, onState: (state) => send('drag', state) });
  await dragCopies.reset();
  handleScheme((scan, id) => session.findPhoto(scan, id), previews, (token) => develop.findPicture(token), maps.readTile);
  registerIpc({
    window, page: PAGE, session, develop, cameraLooks, cameraLibrary, previews, dragCopies, maps, menus: createMenus({ window, strings, send, flow: getSettings().flow }), store, getSettings, strings,
    playbackDir,
    allowedPaths: new Set([openOnStart].filter(Boolean) as string[]),
    info: () => ({ locale, platform: process.platform, version: app.getVersion(), openOnStart, fullscreen: window!.isFullScreen(), simulatedCamera: isSimulated, mapHosts: maps.hosts }),
  });
  window.on('enter-full-screen', () => send('fullscreen', true));
  window.on('leave-full-screen', () => send('fullscreen', false));
  pollSources(send);

  cleanup.push(() => cameraLooks.dispose(), () => cameraLibrary.flush(), () => develop.dispose(), () => dragCopies.dispose(), () => maps.stop(), () => helper.close(), () => metaReader.close(), () => store.flush());
  app.on('before-quit', (event) => {
    if (closing) return;
    event.preventDefault();
    closing = true;
    finishAndQuit(session);
  });
  window.on('close', (event) => {
    if (closing) return;
    event.preventDefault();
    app.quit();
  });

  await window.loadFile(PAGE);
  if (shotFile) {
    try {
      await takeScreenshot(window, shotFile, env.FSS_EVAL);
    } catch (error) {
      console.error(error);
      process.exitCode = 1;
    }
    app.quit();
  }
}

function createWindow() {
  const created = new BrowserWindow({
    width: 1600,
    height: 1000,
    minWidth: 1000,
    minHeight: 640,
    fullscreen: !shotFile,
    useContentSize: true,
    show: false,
    backgroundColor: '#1a1a1a',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    trafficLightPosition: { x: 16, y: 19 },
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webviewTag: false,
      spellcheck: false,
      backgroundThrottling: !shotFile,
      devTools: !app.isPackaged,
    },
  });
  created.once('ready-to-show', () => (shotFile ? created.showInactive() : created.show()));
  return created;
}

/** Development needs macOS and the helper. Unattended screenshots must never reach a real camera. */
function whyNoCamera(binary: string): DevelopErrorCode | null {
  if (process.platform !== 'darwin') return 'platform';
  if (!existsSync(binary)) return 'helper';
  return shotFile && !isSimulated ? 'screenshot' : null;
}

async function reportDamagedFiles({ marks, shifts, settings, history, copies, developed, versions, leftovers, looks, locations, cameraLibrary }: Record<string, string>, strings: Strings) {
  const other = [settings, history, copies, developed, versions, leftovers, cameraLibrary].filter(Boolean) as string[];
  const detail = [
    marks && strings.damagedMarks(marks), shifts && strings.damagedShifts(shifts), locations && strings.damagedLocations(locations), looks && strings.damagedLooks(looks), other.length && strings.damagedOther(other),
  ].filter(Boolean).join('\n\n');
  if (detail) await dialog.showMessageBox({ type: 'warning', message: strings.damagedTitle, detail });
}

/** The last word before anything is deleted. Deliberately not part of the web page. */
async function confirmDelete(plan: Plan, source: string, locale: string, strings: Strings) {
  const { del } = plan.summary;
  const [amount, unit] = del.bytes >= 1e9 ? [del.bytes / 1e9, 'GB'] : [del.bytes / 1e6, 'MB'];
  const size = `${new Intl.NumberFormat(locale, { maximumFractionDigits: unit === 'GB' ? 1 : 0 }).format(amount)} ${unit}`;
  const { response } = await dialog.showMessageBox(window!, {
    type: 'warning',
    message: strings.deleteTitle(del.files),
    detail: strings.deleteDetail({
      photos: del.photos, size, source, copies: plan.jobs.length, kept: plan.deletes.every((d) => d.needsCopy),
      developed: plan.summary.keptDeveloped,
      raws: plan.deletes.filter((d) => d.reason === 'unmarkedRaw').length,
    }),
    buttons: [strings.cancel, plan.jobs.length ? strings.deleteConfirm : strings.deleteOnly],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  });
  return response === 1;
}

function pollSources(send: Send) {
  let last = '';
  setInterval(async () => {
    const sources = await listSources().catch(() => null);
    const signature = JSON.stringify(sources);
    if (!sources || signature === last) return;
    last = signature;
    send('sources', sources);
  }, SOURCE_POLL_MS);
}

/** Lets a running copy finish its current file and saves everything before the app goes away. */
async function finishAndQuit(session: Session) {
  session.cancelRun();
  while (session.run) await new Promise((resolve) => setTimeout(resolve, 100));
  for (const step of cleanup) {
    try {
      await step();
    } catch (error) {
      console.error(error);
    }
  }
  app.quit();
}
