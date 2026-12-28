'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const EVENTS = new Set(['progress', 'meta', 'sources', 'fullscreen', 'command', 'develop', 'developProgress', 'versions']);
const CALLS = [
  'init', 'listSources', 'chooseFolder', 'scan', 'getMeta', 'setMarks', 'setTimeShift', 'setSettings', 'previewPlan', 'runPlan',
  'cancelRun', 'reveal', 'openGooglePhotos', 'openVideo', 'eject',
  'startDrag', 'cancelDrag', 'revealPhoto', 'openProjectPage', 'setMenuState', 'popupMenu',
  'developOpen', 'developRender', 'developExport', 'developCancel', 'developClose', 'developReset',
  'getLibrary', 'saveLook', 'renameLook', 'deleteLook', 'exportLooks', 'importLooks',
];

const api = Object.fromEntries(CALLS.map((name) => [name, (...args) => ipcRenderer.invoke(`ft:${name}`, ...args)]));

api.on = (event, callback) => {
  if (!EVENTS.has(event)) throw new Error(`unknown event ${event}`);
  const listener = (_event, payload) => callback(payload);
  ipcRenderer.on(`ft:${event}`, listener);
  return () => ipcRenderer.removeListener(`ft:${event}`, listener);
};

contextBridge.exposeInMainWorld('ft', api);
