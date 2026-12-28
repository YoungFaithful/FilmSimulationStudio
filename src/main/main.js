'use strict';

const { app, BrowserWindow, Menu, dialog, session: electronSession } = require('electron');
const { existsSync } = require('node:fs');
const fs = require('node:fs/promises');
const path = require('node:path');
const { carryOverStores } = require('../core/legacy');
const { createMetaReader } = require('../core/meta');
const { createStore } = require('../core/store');
const { purgeOldRejects } = require('../core/transfer');
const { listSources } = require('../core/volumes');
const { Develop } = require('./develop');
const { ImageHelper } = require('./helper');
const { registerIpc } = require('./ipc');
const { Previews } = require('./previews');
const { handleScheme, registerScheme } = require('./protocol');
const { takeScreenshot } = require('./screenshot');
const { Session } = require('./session');
const { stringsFor } = require('./strings');

const SOURCE_POLL_MS = 3000;
const PAGE = path.join(__dirname, '../renderer/index.html');

const env = process.env;
const openOnStart = env.FSS_SOURCE ? path.resolve(env.FSS_SOURCE) : null;
// Scripts and screenshots are for development only and do not work in the packaged app.
const shotFile = !app.isPackaged && env.FSS_SHOT ? path.resolve(env.FSS_SHOT) : null;

if (env.FSS_USERDATA) app.setPath('userData', path.resolve(env.FSS_USERDATA));
registerScheme();

let window = null;
let closing = false;
const isSimulated = Boolean(env.FSS_FAKE_CAMERA);
const cleanup = []; // functions to run before quitting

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
  const defaults = {
    ...Object.fromEntries(Object.entries(strings.folders).map(([key, name]) => [key, path.join(pictures, name)])),
    groupGapMinutes: 30,
    thumbSize: 240,
    developFormat: 'heif',
    developAccepted: false,
  };
  const getSettings = () => ({ ...defaults, ...store.getSettings() });

  // Permission requests, pop-ups and navigation have no place in this app.
  electronSession.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  app.on('web-contents-created', (_event, contents) => {
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-navigate', (event) => event.preventDefault());
    contents.on('will-attach-webview', (event) => event.preventDefault());
  });

  const nativeDir = app.isPackaged ? process.resourcesPath : path.join(__dirname, '../../native/macos/build');
  const helper = new ImageHelper(path.join(nativeDir, 'filmsimulationstudio-helper'));
  // Not 'cache': on case-insensitive disks that is the folder Chromium itself uses.
  const previews = new Previews(path.join(userData, 'previews'), helper);
  await previews.prepare();
  const playbackDir = path.join(userData, 'playback');
  await fs.rm(playbackDir, { recursive: true, force: true }).catch(() => {});
  const metaReader = createMetaReader();
  await reportDamagedFiles(store.damagedFiles(), strings);

  window = createWindow();
  const send = (event, payload) => {
    if (!window.isDestroyed()) window.webContents.send(`ft:${event}`, payload);
  };
  const tidied = purgeOldRejects(getSettings().rejectsDir).catch(() => {}); // tidying up must never keep the app from starting
  const session = new Session({
    store, metaReader, previews, getSettings, send, tidied, confirmDelete: (plan, name) => confirmDelete(plan, name, locale, strings),
  });
  const developHelper = path.join(nativeDir, 'filmsimulationstudio-develop');
  const develop = new Develop({
    binary: developHelper, folder: path.join(userData, 'develop'), logFile: path.join(userData, 'develop.log'), send, getSettings, metaReader,
    findPhoto: (id) => session.source?.photos[id], getSource: () => session.source,
    loadHalt: () => (isSimulated ? null : store.getSettings().cameraHalt),
    saveHalt: (cameraHalt) => { if (!isSimulated) store.setSettings({ cameraHalt }); },
    simulated: isSimulated, unavailable: whyNoCamera(developHelper),
  });
  await develop.prepare();
  handleScheme((scan, id) => session.findPhoto(scan, id), previews, (token) => develop.findPicture(token));
  registerIpc({
    window, page: PAGE, session, develop, store, getSettings, strings,
    playbackDir,
    allowedPaths: new Set([openOnStart].filter(Boolean)),
    info: () => ({ locale, platform: process.platform, version: app.getVersion(), openOnStart, fullscreen: window.isFullScreen(), simulatedCamera: isSimulated }),
  });
  Menu.setApplicationMenu(buildMenu(strings, send));
  window.on('enter-full-screen', () => send('fullscreen', true));
  window.on('leave-full-screen', () => send('fullscreen', false));
  pollSources(send);

  cleanup.push(() => develop.dispose(), () => helper.close(), () => metaReader.close(), () => store.flush());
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
    trafficLightPosition: { x: 14, y: 14 },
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
function whyNoCamera(binary) {
  if (process.platform !== 'darwin') return 'platform';
  if (!existsSync(binary)) return 'helper';
  return shotFile && !isSimulated ? 'screenshot' : null;
}

async function reportDamagedFiles({ marks, shifts, settings, history, copies, looks }, strings) {
  const other = [settings, history, copies].filter(Boolean);
  const detail = [
    marks && strings.damagedMarks(marks), shifts && strings.damagedShifts(shifts), looks && strings.damagedLooks(looks), other.length && strings.damagedOther(other),
  ].filter(Boolean).join('\n\n');
  if (detail) await dialog.showMessageBox({ type: 'warning', message: strings.damagedTitle, detail });
}

/** The last word before anything is deleted. Deliberately not part of the web page. */
async function confirmDelete(plan, source, locale, strings) {
  const { del } = plan.summary;
  const [amount, unit] = del.bytes >= 1e9 ? [del.bytes / 1e9, 'GB'] : [del.bytes / 1e6, 'MB'];
  const size = `${new Intl.NumberFormat(locale, { maximumFractionDigits: unit === 'GB' ? 1 : 0 }).format(amount)} ${unit}`;
  const { response } = await dialog.showMessageBox(window, {
    type: 'warning',
    message: strings.deleteTitle(del.files),
    detail: strings.deleteDetail({
      photos: del.photos, size, source, copies: plan.jobs.length, kept: plan.deletes.every((d) => d.needsCopy),
      raws: plan.deletes.filter((d) => d.reason === 'unmarkedRaw').length,
    }),
    buttons: [strings.cancel, plan.jobs.length ? strings.deleteConfirm : strings.deleteOnly],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  });
  return response === 1;
}

function pollSources(send) {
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
async function finishAndQuit(session) {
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

function buildMenu(strings, send) {
  const command = (label, name, accelerator) => ({ label, accelerator, click: () => send('command', name) });
  return Menu.buildFromTemplate([
    ...(process.platform === 'darwin' ? [{ role: 'appMenu' }] : []),
    {
      label: strings.file,
      submenu: [
        command(strings.openFolder, 'open', 'CmdOrCtrl+O'),
        command(strings.shiftTime, 'shift'),
        command(strings.finish, 'finish', 'CmdOrCtrl+Return'),
        { type: 'separator' },
        { role: process.platform === 'darwin' ? 'close' : 'quit' },
      ],
    },
    {
      label: strings.view,
      submenu: [command(strings.develop, 'develop'), command(strings.library, 'library'), { type: 'separator' }, { role: 'togglefullscreen' }, ...(app.isPackaged ? [] : [{ role: 'toggleDevTools' }])],
    },
    { label: strings.window, submenu: [{ role: 'minimize' }, { role: 'zoom' }] },
    { label: strings.help, submenu: [command(strings.shortcuts, 'help')] },
  ]);
}
