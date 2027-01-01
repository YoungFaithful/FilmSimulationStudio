/**
 * The one contract between the page and the main process. `preload.ts` exposes it as `window.ft`, `ipc.ts` answers the calls.
 * A name that is not in here, a call that preload.ts does not pass on, or other types on one of the sides do not compile.
 */
import type { Location, LocationEdit, MapTile } from '../core/location.mjs';
import type { Look } from '../core/look.mjs';
import type {
  CameraAnswer, CameraBackup, CameraLibrary, CameraProgress, CameraRead, CameraWriteRequest, CameraWritten, OwnLook,
} from './types.js';
import type {
  Answer, CameraEvent, Dest, DevelopedPicture, DevelopError, DevelopFormat, DevelopProgress, DragState, ExportResult, FoundPlace, History, MapAnswer, MapHosts, MapSlot, MarkChange, Marks, Meta, OpenedPhoto, PhotoLite, PlanOptions,
  PlanPreview, Progress, Recipe, RenderSlot, RunOutcome, SavedLook, Settings, Source,
} from './types.js';

export interface InitInfo {
  settings: Settings;
  /** BCP 47 tag */
  locale: string;
  platform: string;
  version: string;
  /** Folder to open at the start. */
  openOnStart: string | null;
  fullscreen: boolean;
  simulatedCamera: boolean;
  mapHosts: MapHosts;
}

export interface ScanResult {
  root: string;
  name: string;
  /** Path of the memory card the folder is on. */
  card: string | null;
  /** Number of the scan. Photo ids are only valid within it. */
  scan: number;
  photos: PhotoLite[];
  marks: Marks;
  history: History;
}

/** Channel -> request and response. The response always arrives as a promise. */
export interface IpcCalls {
  init(): InitInfo;
  listSources(): Source[];
  chooseFolder(title: string, defaultPath?: string | null): string | null;
  /** Rejects when a newer scan started. */
  scan(path: string): ScanResult;
  /** `null` when no such photo is open. */
  getMeta(id: number): Meta | null;
  setMarks(changes: MarkChange[]): void;
  /** @param minutes the total correction, 0 removes it @returns all photos, newest first */
  setTimeShift(ids: number[], minutes: number): PhotoLite[];
  /** Only in the app: the card is not touched, copies get it. All of them or none. @param changes edit `null`: what the camera wrote counts again @returns these photos */
  setLocations(changes: { id: number; edit: LocationEdit | null }[]): PhotoLite[];
  /** Asks OpenStreetMap for one square of the map, if the user agreed. The picture is ft://map/<token>. @param turn another number for each view */
  mapTile(slot: MapSlot, turn: number, tile: MapTile): MapAnswer<{ token: string; /** When it is not the usual one. */ credit?: string }>;
  /** Sends the words to OpenStreetMap, if the user agreed. */
  findPlaces(text: string): MapAnswer<{ places: FoundPlace[] }>;
  /** Sends the coordinates, rounded to about 100 m, to OpenStreetMap, if the user switched on names as well. */
  placeName(location: Location): MapAnswer<{ name: string[] }>;
  /** Opens the page about the sources and the licence of the map in the browser. */
  openMapCopyright(): void;
  setSettings(patch: Partial<Settings>): Settings;
  previewPlan(options: PlanOptions): PlanPreview;
  runPlan(options: PlanOptions): RunOutcome;
  cancelRun(): void;
  reveal(target: Dest | 'develop'): void;
  openGooglePhotos(): void;
  openVideo(id: number): void;
  eject(): void;
  /** Makes temporary copies for startDrag() in the background, see the event `drag`. Without ids it stops. */
  prepareDrag(ids: number[], includeRaw: boolean): DragState;
  /** @returns how many files are being dragged, and how many were no longer there. `isPreparing`: none, the copies are not ready */
  startDrag(ids: number[], includeRaw: boolean): { files: number; missing: number; isPreparing: boolean };
  cancelDrag(): void;
  /** @param version id of a developed version, `null` for the original */
  revealPhoto(id: number, version: string | null): void;
  openProjectPage(): void;
  setMenuState(enabled: CommandName[], checked: CommandName[]): void;
  popupMenu(names: MenuEntry[]): void;
  developOpen(id: number): Answer<OpenedPhoto>;
  developRender(id: number, slot: RenderSlot, look: Look): Answer<DevelopedPicture>;
  /** @param name of the look or recipe applied unchanged, else '' */
  developExport(ids: number[], look: Look, format: DevelopFormat, name: string): ExportResult;
  /**
   * Asks where to save a developed picture that could be saved nowhere before.
   * @param kept from the result of developExport() @param isUncorrected without the corrected capture time, after the error `time`, or the changed location, after `location`
   * @returns `null` when the user cancelled
   */
  developSaveAs(kept: string, isUncorrected: boolean): { file: string; error?: never } | { error: DevelopError; file?: never } | null;
  /** Gives up such a picture. */
  developDiscard(kept: string): void;
  developCancel(): void;
  developClose(): void;
  /** Only after the user restarted the camera. */
  developReset(): void;
  getLibrary(): { recipes: Recipe[]; looks: SavedLook[]; /** Ids of the films that have a picture. */ art: string[] };
  saveLook(name: string, look: Look): SavedLook;
  renameLook(id: string, name: string): void;
  updateLook(id: string, name: string, look: Look): SavedLook;
  deleteLook(id: string): void;
  /** @returns false when the user cancelled */
  exportLooks(): boolean;
  /** @returns how many were added, `null` when the user cancelled */
  importLooks(): number | null;
  /** Reads C1 to C7. The connection stays open until cameraClose(). */
  cameraRead(): CameraAnswer<CameraRead>;
  /** Reads C1 to C7 and keeps them under this name. */
  cameraBackup(name: string): CameraAnswer<CameraRead & { backup: CameraBackup }>;
  /** Writes what is proven of the difference, after saving a copy of the slot. */
  cameraWrite(request: CameraWriteRequest): CameraAnswer<CameraWritten>;
  cameraClose(): void;
  /** Deletes the copies of the camera's settings file. @returns how many there were */
  deleteCameraSettings(): number;
  getCameraLibrary(): CameraLibrary;
  createCameraLook(name: string, look: Look): OwnLook;
  updateCameraLook(id: string, patch: { name?: string; look?: Look }): OwnLook;
  renameCameraBackup(id: string, name: string): void;
  /** @returns false when the user cancelled */
  exportCameraBackup(id: string): boolean;
  /** @returns `null` when the user cancelled */
  importCameraBackup(): CameraBackup | null;
  removeFromCameraLibrary(kind: 'looks' | 'backups' | 'snapshots', id: string): void;
  /** Takes the last call of removeFromCameraLibrary() for this entry back. */
  restoreToCameraLibrary(id: string): void;
}
export type IpcCallName = keyof IpcCalls;

export interface MetaUpdate { id: number; meta: Meta; time: number }

/** Event -> payload. */
export interface IpcEvents {
  progress: Progress;
  meta: MetaUpdate[];
  sources: Source[];
  fullscreen: boolean;
  command: { name: CommandName; popup: boolean };
  /** State of the camera. */
  develop: CameraEvent;
  developProgress: DevelopProgress;
  /** Copies for dragging. */
  drag: DragState;
  /** A photo that was developed. */
  versions: PhotoLite;
  /** What the camera's custom settings are being used for. */
  camera: CameraProgress;
}
export type IpcEventName = keyof IpcEvents;
/** Pushes an event to the page. */
export type Send = <E extends IpcEventName>(event: E, payload: IpcEvents[E]) => void;

/** `window.ft` */
export type FtApi = {
  [Name in IpcCallName]: (...args: Parameters<IpcCalls[Name]>) => Promise<ReturnType<IpcCalls[Name]>>;
} & {
  /** @returns a function that unsubscribes */
  on: <E extends IpcEventName>(event: E, callback: (payload: IpcEvents[E]) => void) => () => void;
};

/** Everything the user can do. The page carries it out (`commands.ts`), the menus offer it (`menu.ts`). */
export type CommandName =
  | 'open' | 'changeSource' | 'eject' | 'importLooks' | 'exportLooks' | 'folders' | 'settings' | 'flow' | 'finish' | 'upload' | 'share' | 'undo' | 'redo' | 'selectAll' | 'selectNone' | 'toggleSelect'
  | 'copyLook' | 'pasteLook' | 'saveLook' | 'resetLook' | 'drop' | 'keepRaw' | 'develop' | 'developPhoto' | 'developSelection' | 'shift'
  | 'locationSet' | 'locationCopy' | 'locationPaste' | 'locationRemove' | 'locationReset' | 'noLocation'
  | 'reveal' | 'areaSelect' | 'areaLab' | 'areaCamera' | 'grid' | 'single' | 'info' | 'recipes' | 'adjust' | 'library' | 'previous' | 'next' | 'newest' | 'oldest' | 'zoomIn' | 'zoomOut'
  | 'zoomFit' | 'zoomFull' | 'before' | 'tour' | 'help' | 'safety' | 'projectPage';
/** A command or a separator line. */
export type MenuEntry = CommandName | '-';
