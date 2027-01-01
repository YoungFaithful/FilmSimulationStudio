/**
 * The words of this app as types: photos, marks, plans, settings, looks, camera events. Types only, so that the main process,
 * the preload script and the page can all use this file. What only the core knows (paths, for example) is in `src/core`.
 */
import type { Location, LocationEdit } from '../core/location.mjs';
import type { Look, SettingKey } from '../core/look.mjs';
import type { SlotField } from '../core/slots.mjs';

// ---- Photos ------------------------------------------------------------------------------------------------------

export type FileKind = 'image' | 'raw' | 'video';

/** What the photographer decided about a photo. An empty mark is never stored: the photo is kept. */
export interface Mark {
  /** Dropped: deleted from the source once "Back up and clear" was confirmed. */
  reject?: true;
  /** Set by versions up to 0.3.0, where keeping was an answer of its own. Means kept; should `reject` be set too, "keep" counts. */
  keep?: true;
  /** Keep RAW: the RAW file is backed up and never deleted as unmarked. */
  raw?: true;
  /** Set by versions before 0.3.0 (hand-off to X RAW Studio). Still protects the RAW file. */
  edit?: true;
}
/** Photo key -> mark, for one source folder. */
export type Marks = Record<string, Mark>;
export interface MarkChange { key: string; mark: Mark | null }

/** Capture data. Every field is left out when unknown. */
export interface Meta {
  /** What the camera's clock showed, e.g. '2026-12-25T16:35:57'. */
  wallClock?: string;
  /** `wallClock` as ms: formatted in this computer's time zone it shows exactly that. */
  time?: number;
  /** Camera time zone, e.g. '+01:00'; for information only, not part of `time`. */
  offset?: string;
  make?: string;
  model?: string;
  lens?: string;
  /** mm */
  focal?: number;
  /** mm, 35 mm equivalent */
  focal35?: number;
  fnumber?: number;
  /** Seconds */
  exposure?: number;
  iso?: number;
  /** EV */
  expComp?: number;
  /** Stored pixels, before applying `orientation`. */
  width?: number;
  height?: number;
  /** EXIF orientation 1-8 */
  orientation?: number;
  /** 0-5 */
  rating?: number;
  filmSim?: string;
  /** 'DR200' */
  dynamicRange?: string;
  /** 'Off' | 'Weak' | 'Strong Large' ... */
  grain?: string;
  /** 'Off' | 'Weak' | 'Strong' */
  colorChrome?: string;
  colorChromeBlue?: string;
  whiteBalance?: string;
  /** As in the camera menu, -2 ... +4 */
  highlight?: number;
  shadow?: number;
  driveMode?: string;
  /** Position within a burst, 0 = no burst. */
  sequence?: number;
  /** Where the photo was taken; `null`: the file does not say. Missing in what earlier versions read. */
  location?: Location | null;
  /** Name of the place, when the file itself carries one. */
  place?: string;
}

/** Where a developed picture is: next to the original, or in the folder on this computer. */
export type DevelopPlace = 'original' | 'folder';

/** A developed picture as the page sees it: an id, never a path. */
export interface VersionLite {
  id: string;
  name: string;
  look: string | undefined;
  place: DevelopPlace;
  /** Whether the backup has exactly this picture. Always false for pictures on this computer, which are never part of a run. */
  isBackedUp: boolean;
  /** The edit of the location that is in this file, as editKey(); '' when none was written into it. */
  writtenLocation: string;
}

/** Why there is no map, place or name. `off`: the user has not agreed. `throttled`: asked too often, later again. `blocked`: the service refuses this app. */
export type MapsProblem = 'off' | 'network' | 'throttled' | 'blocked' | 'notFound' | 'cancelled' | 'timeout' | 'failed'
  /** Switched off by the project, see map-services.json in the repository. */
  | 'tilesDisabled' | 'searchDisabled' | 'reverseDisabled';
export type MapAnswer<Result> = (Result & { problem?: never; message?: never }) | ({ [Key in keyof Result]?: never } & { problem: MapsProblem; /** From the project, why. */ message?: string });
/** Own servers of the user instead of those of OpenStreetMap, which are `null`. */
export interface MapHosts { tiles: string | null; places: string | null }
/** Where in the page a map is shown. */
export type MapSlot = 'details' | 'picker';
export interface FoundPlace { name: string; /** Address. */ detail: string; location: Location }

/** A photo as the page sees it, see "Data shapes" in docs/ARCHITECTURE.md. */
export interface PhotoLite {
  /** Position in the scan; only valid together with its number. */
  id: number;
  /** Stable across scans. */
  key: string;
  name: string;
  /** ms; includes `shiftMin`. */
  time: number;
  /** Correction of the camera clock in minutes, 0 when none. */
  shiftMin: number;
  /** What the photographer decided about the location; `null`: nothing. */
  location: LocationEdit | null;
  size: number;
  /** Extension of the picture in upper case. */
  image: string | null;
  raw: boolean;
  video: boolean;
  files: { name: string; size: number; kind: FileKind }[];
  /** Newest first. */
  versions: VersionLite[];
}

/** A drive or folder that can be opened. */
export interface Source { path: string; name: string; isCard: boolean }

// ---- Settings ----------------------------------------------------------------------------------------------------

/** The steps of the work the user can switch on and off. */
export type FlowStep = 'cull' | 'develop' | 'share' | 'backup';
export type Flow = Record<FlowStep, boolean>;

/** Groups of controls in the photo lab. */
export type LabGroup = 'gFilm' | 'gLight' | 'gColour' | 'gDetail' | 'gOutput';
/** Hints that are shown until the user has done it once. */
export type Hint = 'select' | 'marks' | 'batch';

export type DevelopFormat = 'heif' | 'jpeg';

/** A camera error that still counts after the app was restarted. */
export interface CameraHalt { code: string; reason: string }

/** Destinations of a run, each with a folder of its own in the settings. */
export type Dest = 'backup' | 'upload' | 'rejects';
export type DestFolders = Record<`${Dest}Dir`, string>;
/** The settings that name a folder. */
export type FolderSetting = keyof DestFolders | 'developDir';

export interface Settings extends DestFolders {
  developDir: string;
  /** Minutes without a shot that start a new group. */
  groupGapMinutes: number;
  thumbSize: number;
  developFormat: DevelopFormat;
  /** The notes on camera safety were read and accepted. */
  developAccepted: boolean;
  /** The same for reading and writing the camera's custom settings. */
  cameraAccepted: boolean;
  developPlace: DevelopPlace;
  /** The photo lab shows the recipes instead of the controls. */
  recipePanel: boolean;
  /** Open groups of controls in the photo lab; missing: the usual ones. */
  labGroups?: LabGroup[];
  /** The photo lab shows the other photos in a filmstrip below the picture. Missing: it does not, the picture has the room. */
  labStrip?: boolean;
  /** The 100 % window of the photo lab is large. */
  detailOpen?: boolean;
  /** Hints that have done their work and are only in the help from now on. */
  seenHints?: Hint[];
  /** Drag the files themselves instead of temporary copies. */
  dragOriginals: boolean;
  /** The warning about that was read. */
  dragOriginalsWarned?: boolean;
  /** Copies for dragging carry no location. Excludes `dragOriginals`. */
  dragWithoutLocation?: boolean;
  /** Maps and place search from OpenStreetMap. Missing until the user was asked; nothing is sent then. */
  openStreetMap?: boolean;
  /** Also names for the locations of photos, which sends their coordinates. Off unless switched on. */
  placeNames?: boolean;
  tourDone?: boolean;
  /** `null` until the user was asked. */
  flow: Flow | null;
  finishOptions?: PlanOptions;
  cameraHalt?: CameraHalt | null;
}

// ---- Dragging ----------------------------------------------------------------------------------------------------

/** How far the temporary copies for a drag are. Ready when `done` and `missing` make up `total`. */
export interface DragState {
  /** Number of the preparation this is about. */
  request: number;
  total: number;
  done: number;
  /** Files that are no longer there or could not be read. */
  missing: number;
  /** There is too little free space for the copies, or their folder cannot be used. */
  problem: 'space' | 'folder' | null;
}

// ---- Plan and run ------------------------------------------------------------------------------------------------

export type PlanOptionName =
  'backup' | 'upload' | 'del' | 'delUnmarkedRaw' | 'keepRejects' | 'uploadVideos' | 'backupVideos' | 'uploadAsHeic' | 'uploadWithoutLocation' | 'refreshUploads';
/** What the user ticked in the summary; missing means no. */
export type PlanOptions = Partial<Record<PlanOptionName, boolean>>;

/** The interface translates these. The first two block the run, `notEnoughSpace` does not. */
export type PlanProblem = 'noFolder' | 'insideSource';
export type PlanWarning = `${PlanProblem | 'notEnoughSpace'}:${Dest}`;

export interface DestSummary {
  files: number;
  images: number;
  raws: number;
  videos: number;
  bytes: number;
  /** Already there. */
  skipped: number;
  /** `null` when the destination is not used or cannot be. */
  freeBytes: number | null;
  dir: string;
}

export interface PlanSummary extends Record<Dest, DestSummary> {
  del: { photos: number; files: number; bytes: number };
  /** Copies that this run corrects, and earlier ones made with another correction. */
  shifted: { photos: number; files: number; outdated: number };
  /** The same for changed and removed locations. Copies are `outdated` also when they have a location and should have none. */
  located: {
    photos: number; files: number; outdated: number;
    /** Uploaded before with another location, but the copy is still in the upload folder: `refreshUploads` replaces it. */
    refreshable: number;
    /** Of the outdated ones: those that have left the upload folder, so that only Google Photos can correct them. */
    left: number;
    /** Copies of developed pictures that get no location, because the original cannot be read and so nobody knows what it says today. */
    lost: number;
  };
  /** Photos that get a copy because they have developed pictures, although `keepRejects` is off. */
  keptDeveloped: number;
  warnings: PlanWarning[];
}
export type PlanPreview = PlanSummary & { blocked: boolean; /** RAW files of kept photos that would be deleted. */ unmarkedRaws: number };

export interface Progress {
  phase: 'copy' | 'delete';
  filesDone: number;
  filesTotal: number;
  bytesDone: number;
  bytesTotal: number;
  file: string;
}

export type SkipReason = 'outsideSource' | 'missing' | 'notAFile' | 'changed' | 'readOnly' | 'noCopy' | `error:${string}`;

export interface RunResult {
  copied: number;
  skipped: number;
  /** `path` is empty when the whole run failed. */
  failed: { path: string; error: string }[];
  deleted: number;
  /** A rejected photo at most once, with the file that stood in the way. */
  deleteSkipped: { path: string; reason: SkipReason }[];
  /** Keys of rejected photos that are completely gone. */
  deletedKeys: string[];
  aborted: boolean;
}
export type RunOutcome =
  | { status: 'done'; result: RunResult; /** History and marks could not be saved at the end. */ saveError: string | undefined }
  | { status: 'cancelled' | 'changed' };

/** Names of files that were copied before, by photo key. */
export type History = Record<'upload' | 'backup', Record<string, string[]>>;

// ---- Developing --------------------------------------------------------------------------------------------------

/** Why the camera cannot be used, or did not do what it was asked for. The helper's own codes, then those of the app. */
export type DevelopErrorCode =
  | 'apps' | 'busy' | 'noCamera' | 'severalCameras' | 'open' | 'model' | 'firmware' | 'mode' | 'raf' | 'photo' | 'disk' | 'refused' | 'timeout' | 'camera' | 'lost'
  | 'leftover' | 'rejected' | 'result'
  | 'slotChanged' | 'slotPointer' | 'slotRefused' | 'slotDiffers' | 'slotRestart'
  | 'space' | 'folder' | 'save' | 'time' | 'location' | 'helper' | 'platform' | 'screenshot';

/** Errors reach the page as data. Any other error of the system passes its own code on. */
export interface DevelopError {
  code: DevelopErrorCode | (string & {});
  reason: string;
  /** The camera has to be switched off and on before anything else is sent. */
  powerCycle?: boolean;
}

/** Why a picture could not be saved next to its original. */
export type SaveErrorCode = 'name' | 'outside' | 'changed' | 'readOnly' | 'space' | 'failed' | 'busy';

/** The answer to a request that only counts while it is the newest one. */
export type Answer<T> = (T & { error?: never; superseded?: never }) | { error: DevelopError; superseded?: never } | { superseded: true; error?: never };

/** What the camera says about a photo, see readAsShot(). */
export interface AsShot {
  /** `null` when the camera reports something that is not offered. */
  look: Record<SettingKey, string | null>;
  filmName: string;
  mono: boolean;
  tinted: boolean;
  rangePriority: boolean;
  range: number;
}
export interface OpenedPhoto { asShot: AsShot; model: string; firmware: string }

/** Small preview of the whole photo, or the full-size picture for the 100 % window. */
export type RenderSlot = 'preview' | 'detail';
/** A picture under ft://develop/<token>. */
export interface DevelopedPicture {
  token: string;
  width: number;
  height: number;
  /** Settings that the finished picture does not show according to its capture data. */
  warnings: SettingKey[];
  ms: number;
}

/** What had to be left out or lowered so that a look fits a photo. */
export interface LookNote {
  key: SettingKey;
  reason: 'range' | 'rangePriority' | 'mono' | 'tinted';
  from: string | undefined;
  to?: string;
}

export interface SavedPicture {
  file: string;
  place: DevelopPlace;
  /** Why it is not next to the original, although the user wanted that. */
  fallback: SaveErrorCode | undefined;
  /** Id of the picture. */
  version: string | undefined;
  /** Whether a temporary file had to stay next to the original. The next scan removes it. */
  isLeftBehind: boolean;
  notes: LookNote[];
  warnings: SettingKey[];
}
export interface ExportResult {
  done: (SavedPicture & { id: number })[];
  /** `kept`: the finished picture could be saved nowhere and waits for developSaveAs(). */
  failed: { id: number; name: string; error: DevelopError; kept?: string }[];
  cancelled: boolean;
  /** Nothing or not everything was developed. */
  error?: DevelopError;
}

export type CameraState = 'idle' | 'searching' | 'uploading' | 'ready' | 'halted';
export interface CameraEvent {
  state: CameraState;
  /** Id of the photo. */
  id?: number;
  model?: string;
  firmware?: string;
  error?: DevelopError | null;
}
export interface DevelopProgress { id: number; state: 'running' | 'done' | 'failed'; done: number; total: number }

// ---- Looks -------------------------------------------------------------------------------------------------------

/** A look the user saved. */
export interface SavedLook { id: string; name: string; look: Look; created: number }

/** An entry of src/core/recipe-library.json. Numbers in `settings` become text in cleanLook(). */
export interface Recipe {
  id: string;
  name: string;
  film: string;
  description_en: string;
  description_de: string;
  tags: string[];
  settings: Partial<Record<Exclude<SettingKey, 'film'>, string | number>>;
  exposure_hint_en: string;
  exposure_hint_de: string;
  best_for_en: string;
  best_for_de: string;
}

// ---- The camera's custom settings C1 to C7 -------------------------------------------------------------------------

/** The camera's own 16-bit number of every field, see src/core/slots.mts. */
export type SlotValues = Record<SlotField, number>;
export interface SlotContent { name: string; values: SlotValues }
/** @property slot 1 to 7 */
export interface CameraSlot extends SlotContent { slot: number }
/** What the helper writes in normal operation, because it was tried on a real camera. */
export interface SlotProven { fields: number[]; name: boolean; selectedSlot: boolean }

/** All slots, as read from the camera. */
export interface CameraRead {
  model: string;
  firmware: string;
  /** The slot the camera is on. */
  selected: number;
  slots: CameraSlot[];
  read: number;
  proven: SlotProven;
}
/** Seven slots kept on the computer. Never holds a serial number. */
export interface CameraBackup { id: string; name: string; created: number; model: string; firmware: string; slots: CameraSlot[] }
/** One slot as it was right before this app wrote to it. */
export interface CameraSnapshot extends CameraSlot { id: string; created: number; model: string; firmware: string }
/** A look made in the camera area. */
export interface OwnLook extends SavedLook { changed: number }
export interface CameraLibrary {
  looks: OwnLook[];
  backups: CameraBackup[];
  /** Newest first. */
  snapshots: CameraSnapshot[];
  /** The file was written by a newer version of the app: it is left alone, nothing can be saved. */
  isLocked: boolean;
}

export interface CameraWriteRequest { slot: number; /** What the user saw. */ expected: SlotContent; /** What the user wants. */ target: SlotContent }
export interface CameraWritten { slot: CameraSlot; written: SlotField[]; isNameWritten: boolean; snapshot: string }
/** What is known about a slot after something went wrong. */
export interface CameraWriteError extends DevelopError {
  /** Written and confirmed before that. */
  written?: SlotField[];
  /** Whether the new name was written and confirmed. */
  isNameWritten?: boolean;
  /** The camera said no to these. `name`: the slot's name */
  refused?: SlotField | 'name' | undefined;
  /** Sent, but it is not known what the slot holds now. */
  uncertain?: SlotField | 'name' | undefined;
  /** The connection ended normally, but nothing more is written until the camera was switched off and on. */
  restart?: boolean;
  snapshot?: string | undefined;
}
export type CameraAnswer<T> = (T & { error?: never }) | { error: CameraWriteError };
export interface CameraProgress { state: 'searching' | 'reading' | 'saving' | 'writing' | 'idle'; done: number; total: number; /** One that was just read. */ slot?: CameraSlot }
