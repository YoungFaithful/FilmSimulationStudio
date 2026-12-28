import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { FtApi, IpcCallName, IpcEventName, IpcEvents } from '../shared/ipc.js';

// A sandboxed preload script cannot load other files, so the names are repeated here. `satisfies` below makes sure that
// they are those of the contract, and all of them.

const EVENTS = new Set(['progress', 'meta', 'sources', 'fullscreen', 'command', 'develop', 'developProgress', 'drag', 'versions', 'camera'] as const satisfies IpcEventName[]);
const CALLS = [
  'init', 'listSources', 'chooseFolder', 'scan', 'getMeta', 'setMarks', 'setTimeShift', 'setLocations', 'mapTile', 'findPlaces', 'placeName', 'openMapCopyright', 'setSettings', 'previewPlan', 'runPlan',
  'cancelRun', 'reveal', 'openGooglePhotos', 'openVideo', 'eject',
  'prepareDrag', 'startDrag', 'cancelDrag', 'revealPhoto', 'openProjectPage', 'setMenuState', 'popupMenu',
  'developOpen', 'developRender', 'developExport', 'developSaveAs', 'developDiscard', 'developCancel', 'developClose', 'developReset',
  'getLibrary', 'saveLook', 'renameLook', 'updateLook', 'deleteLook', 'exportLooks', 'importLooks',
  'cameraRead', 'cameraBackup', 'cameraWrite', 'cameraClose', 'deleteCameraSettings', 'getCameraLibrary', 'createCameraLook', 'updateCameraLook', 'renameCameraBackup',
  'exportCameraBackup', 'importCameraBackup', 'removeFromCameraLibrary', 'restoreToCameraLibrary',
] as const satisfies IpcCallName[];
type EventName = typeof EVENTS extends Set<infer Name> ? Name : never;
type Api = Pick<FtApi, (typeof CALLS)[number]> & { on: <E extends EventName>(event: E, callback: (payload: IpcEvents[E]) => void) => () => void };

const api = Object.fromEntries(CALLS.map((name) => [name, (...args: unknown[]) => ipcRenderer.invoke(`ft:${name}`, ...args)])) as unknown as Api;

api.on = (event, callback) => {
  if (!EVENTS.has(event)) throw new Error(`unknown event ${event}`);
  const listener = (_event: IpcRendererEvent, payload: IpcEvents[typeof event]) => callback(payload);
  ipcRenderer.on(`ft:${event}`, listener);
  return () => ipcRenderer.removeListener(`ft:${event}`, listener);
};

contextBridge.exposeInMainWorld('ft', api satisfies FtApi);
