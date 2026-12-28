# FilmSimulationStudio architecture

FilmSimulationStudio is a culling and import tool for Fujifilm X photographers. It reads a memory card, shows the newest
photos first (HIF/JPEG and RAF with the same name are one photo), lets the photographer mark photos, develop RAF files
with the camera, drag pictures into other programs, and, after one confirmation pop-up, copies, verifies and only then deletes.

## Rules that must never be broken

1. **Nothing that exists on the card is changed, renamed, replaced or deleted before the user confirms the pop-up.**
   Previews, metadata, marks and dragging never write to the source, and scanning only removes what is described below as
   left over from the app's own unfinished work. Marks, caches and history live in the
   app's user-data folder. There is exactly one other way to write to a source: when the user chose "next to the original"
   (`developPlace`, off by default) and has a photo developed, `save-beside.ts` **adds one new file** to the folder of that
   photo's own original. It
   - writes only to a temporary file with a random name (`.fss-<uuid>.part`) that it creates itself (`wx`), syncs it, reads it
     back and compares the hash;
   - gives the file its name only while no entry has it, in any letter case: by hard link, or on cards, which have none, by
     reserving the name with an empty file of its own (`wx`, which fails when somebody was faster) and renaming over exactly
     that file, once it was checked to be still ours and empty. If it is empty but cannot be told to be ours, it stays noted and
     saving stops instead of trying more names. Only an error that says "no hard links" leads there;
   - refuses when the folder is not really inside the source (symlinks), when the scanned original is gone or changed, when
     the volume is write-protected or has less than the size of the picture plus 50 MB free;
   - removes nothing but these two files of its own. When it cannot, because the card was pulled out for example, they stay
     on the card. Each of them is noted in `leftovers.json` before it is created (source folder, path within it, largest size,
     and name, size and time of the original), and the next scan of the source removes it, also when the card is mounted
     elsewhere: only under the noted path within the source, only a regular file that is not larger than noted, and only while
     the unchanged original is next to it. Under its full old path a temporary file is known by its random name alone. A note
     whose file was not found for 180 days is dropped;
   - reports no failure once the picture has its name.

   After any refusal or error the picture goes to the folder on the computer and the page says why. That folder is checked before
   the camera starts. If it fails as well, the picture is kept until the app quits and the user can save it elsewhere
   or discard it. The same goes for a picture whose capture time could not be corrected or whose location could not be written: it can be
   saved without that.

   With "Drag originals directly" (`dragOriginals`, off by default, with a warning) the app still only reads, but the program
   the files are dropped on can move them. Otherwise only temporary copies leave the app.
2. **Delete is the last step and depends on verified copies.** If any copy or verification fails, nothing is deleted.
3. **The core only deletes files it listed in the confirmed plan**, and re-checks each one (inside the source root,
   regular file, same size and modification time as scanned) immediately before `unlink`.
4. **The renderer never touches the file system.** It sends photo ids and options; the main process decides.
5. **Location edits never touch the card.** Setting, changing or removing where a photo was taken is stored in the app and
   written only into files the app itself is making: copies for backup, upload and dragging, and new developed pictures before
   they get their name. Existing files, on the card or not, are never rewritten; only an earlier copy in the upload folder that nobody has changed
   is replaced by a new one, when the user asks for it.
6. **No photo ever leaves the machine, and nothing at all unless the user agreed.** No telemetry. The one exception are maps
   and place search from two services of OpenStreetMap, the tile server and Nominatim (`openStreetMap`, missing until
   asked): then the shown piece of the map and search words go there. The coordinates of the photo on the screen (rounded to about 100 m)
   only go there for its place name, which is a permission of its own (`placeNames`, off). While maps are on, the settings file of the project
   is also fetched from GitHub, which gets nothing but the request. `request()` in `maps.ts` is the only function that uses the network (a test looks for others) and checks
   the setting before each request. Coordinates and search words never appear in logs, error messages, file names or `ft://` addresses.
   Develop sends a RAF to the user's own camera by cable, nowhere else.
7. **The app sends only what `guard.swift` allows**: a fixed list of commands. Developing writes two properties and deletes
   only a result that appeared after our own trigger. The custom settings have a gate of their own (`SlotGate`), and a session
   has one of the two, never both; what it may write is described under "Custom settings". The camera's whole settings file is only
   read; the commands to send one back are not in the source. Opening and closing the session and reading the content
   catalogue are done by macOS and do not pass the guard. After an unexpected answer no further command is sent and
   nothing is repeated; macOS is only asked to close the session. After a timeout or a missing or malformed response
   even that is left out. Whenever the state of the camera is uncertain, the user is asked to restart it.
8. **Nothing automated may reach a real camera.** Tests set `FSS_FAKE_CAMERA=1`; set it yourself for development runs.
   Screenshot runs refuse a real camera.

## Layers

```
src/shared/     types used on both sides: data shapes and the IPC contract
src/core/       pure Node.js, no Electron imports, fully unit-tested (node --test)
src/main/       Electron main process: window, IPC, custom protocol, dialogs, preview helper
src/renderer/   UI (plain HTML/CSS/ES modules, no framework)
native/macos/   filmsimulationstudio-helper (Swift, ImageIO): full-resolution decode and fallback previews
native/macos/develop/   filmsimulationstudio-develop (Swift, ImageCaptureCore): RAW development and custom settings in the camera
```

TypeScript in strict mode (with `noUncheckedIndexedAccess` and `exactOptionalPropertyTypes`). No bundler.

### Build

`npm run build` runs the TypeScript compiler and writes one JavaScript file per source file to `out/`, with source maps, plus
`index.html` and the style sheets. `npm start`, `npm test`, `npm run pack` and `npm run dist` build first. `package.json` → `main` and
the packaged app use `out/`; nothing in there is edited or committed.

- Every folder has its own `tsconfig.json` that says what it may use: core and main know Node.js and become CommonJS, the
  renderer knows the DOM and stays ES modules, `src/shared` knows neither. The compiler therefore refuses a Node.js import in the page.
- `look.mts` and `location.mts` are the modules with code that both sides load. They compile to ES modules, which Node.js can `require()`.
- Imports name the compiled file (`./plan.js`), as ES modules need it.
- `scripts/*.mts` run directly in Node.js, which skips the types. They may only use syntax that can be removed (no `enum`).
- `npm run typecheck` is `tsc -b`: it checks all parts including tests and scripts. Referenced projects need each other's
  declaration files, so it writes to `out/` as well; `--noEmit` does not work with them.

## Core modules (`src/core`)

| Module | Responsibility |
|---|---|
| `scan.ts` | Walk a source folder, ignore hidden/system entries, group files and developed versions into photos |
| `versions.ts` | Names of developed pictures (`DSCF2484_classic-chrome.HIF`): make, recognise, sort |
| `save-beside.ts` | Rule 1: add a developed picture next to its original, and remove what an interrupted attempt left. The only code that writes to a source |
| `drag.ts` | Which files of a photo are dragged into other programs |
| `settings.ts` | Stored settings with defaults; drops what earlier versions wrote and this one no longer knows |
| `heif.ts` | Find the JPEG thumbnail items embedded in Fujifilm HIF files and return their bytes + rotation |
| `raf.ts` | Read the RAF header and return the embedded JPEG preview bytes |
| `meta.ts` | Capture data via ExifTool (`exiftool-vendored`): time, lens, exposure, film simulation, rating, location; corrects times and writes locations in copies |
| `finder-marks.ts` | Whether somebody gave a file tags, a comment or a label in the Finder (macOS, through `xattr`) |
| `fuji.ts` | Pure mapping from raw MakerNote values to display names (film simulation etc.) |
| `store.ts` | Small JSON stores in the user-data folder (settings, marks, history, versions, leftovers), atomic writes |
| `legacy.ts` | Names of version 0.1.0 and the one-time carry-over of its stores |
| `plan.ts` | Photos + marks + history + options -> plan (copy jobs, delete list, totals); reads destinations, changes nothing |
| `transfer.ts` | Execute a plan: copy to `.part`, hash, fsync, re-read and compare, rename; then delete |
| `volumes.ts` | Find memory cards (folders containing `DCIM`), eject |
| `look.mts` | The look model shared with the renderer: films, settings, allowed values, dependencies, fitting a look to a photo |
| `location.mts` | Where a photo was taken, shared with the renderer: reading typed coordinates and map links (without opening them), the photographer's edit, showing it, the arithmetic of the map |
| `osm.ts` | Addresses of the map services, what they are asked, reading their answers and the settings files about them. Uses no network itself |
| `looks.ts` | Saved looks (`looks.json`), export and import; entries it cannot read stay in the field `unreadable` |
| `recipe-library.json` | The bundled recipes, validated by a test |
| `develop-queue.ts` | One camera job at a time: exports first, of previews only the newest; stands still after a camera error until `reset()`; `raf`, `photo`, `refused`, `time` and `location` concern one photo only, `save` the waiting exports but no preview |
| `slots.mts` | Custom settings C1 to C7: the 23 fields, the values that may be written, look to slot and back (with what is lost or left out), and `planWrite`: field by field what would change, what will be written and why the rest will not. Also used by the page |
| `camera-library.ts` | `camera-library.json`: own looks, sets of seven, and the copies made before writing (the newest 300). Schema version 1; a file of a newer version is shown and never changed; never a serial number |

### Data shapes

The exact types are in `src/shared/types.ts` (what the page sees) and next to the functions in `src/core`.

```js
// A file on the source
File  = { path, name, ext /* upper case, no dot */, kind /* 'image' | 'raw' | 'video' */, size, mtimeMs }

// One photo = image + RAW in the same folder with the same base name (case-insensitive). A video is always its own
// photo. An HIF and a JPG with the same base name stay two photos (the RAW goes with the HIF), so that nothing is
// hidden behind another picture.
Photo = {
  id,            // stable within one scan: index after sorting
  key,           // stable across scans: `${baseName}|${primary.size}|${round(primary.mtimeMs)}`, see "Photo key"
  name,          // base name, e.g. DSCF2470
  dir,           // absolute folder
  image, raw, video,   // File | undefined   (image = HIF/HEIF/HEIC/JPG/JPEG, raw = RAF, video = MOV/MP4)
  versions,      // Files developed from it, on the source, newest first; also part of `files`
  saved,         // the same for pictures saved on this computer; never part of `files` or of a plan
  files,         // all Files of the photo on the source
  time,          // ms; camera clock when known, else primary file mtime, plus shiftMin; see "Camera clock"
  shiftMin,      // correction of the camera clock in minutes, 0 when none
  location,      // the photographer's edit: { latitude, longitude, altitude? } | { removed: true } | undefined
  size,          // total bytes
}

Mark = { reject?: true, raw?: true }   // per photo key; no mark = kept. Up to 0.3.0 also `keep` (means kept), up to 0.2.0 `edit` (still protects the RAW)

Meta = { wallClock, time, offset, make, model, lens, focal, focal35, fnumber, exposure, iso, expComp, width, height,
         orientation, rating, filmSim, dynamicRange, grain, colorChrome, colorChromeBlue, whiteBalance,
         highlight, shadow, driveMode, sequence,
         location /* null: the file has none; missing: read by an older version, so it is read again */, place }
```

Sorting is newest first by `time`, ties by name descending.

**Photo key.** Name, size and modification time of the primary file (image, else RAW, else video), never the capture
time: that is only known after metadata was read, and a key must not change under marks that are already set.
Identical copies in several folders also get their relative path added, so that a mark applies to one of them only.
Marking such a photo clears an older mark under its plain key, which would otherwise return once the duplicate is gone.

**Developed versions.** A file on the source is a version of a photo **only if this app recorded creating it**: `versions.json` holds,
per RAW (name, size, time), the name, size and time of each picture saved next to it. The folder is not part of it, because a card
can be mounted elsewhere; the picture has to be in the same folder as the RAW. Everything else is a photo of its own with its own
key and marks, whatever its name: a picture edited by the user must not be deleted together with the original. The same goes for a
version that was changed in place, whose original is gone, or after the app's data was lost.
Versions are named `<camera name>_<look>` or `<camera name>_<look>_<n>`. A camera name is four letters, digits or underscores and four digits; `<look>` is lower
case, starts with a letter and has only `a-z`, `0-9` and `-`. It is the slug of the saved look or recipe when that was
applied unchanged (the exposure does not count), else the id of the film simulation. Versions never change the key, the
time or the name of a photo, are never its `image` and never a source for developing. When HIF and JPG of the same name are two photos, the versions go with the one that has
the RAW. Pictures saved on this computer are remembered in `developed.json` by photo key and shown as long as the file is there.

**Marks and time corrections belong to one source folder.** `marks.json` and `shifts.json` hold
`{ [root]: { [key]: value } }` with the real path of the opened folder (symlinks and letter case resolved), so rejecting a
photo on the card does not reject its backup copy. The consequence: marks and corrections do not follow a card that
mounts under another name, nor a subfolder that is opened on its own. **Protection does follow:** a `raw` mark (or an `edit` mark of version 0.2.0)
under any root keeps `delUnmarkedRaw` from deleting that photo's RAW. For this the folder part of the key is ignored,
so it covers all identical copies of the photo. History and copy records stay keyed by photo alone. Files without the
root level (development builds) are discarded. If either file is damaged, it is kept as `<name>.json.corrupt-<time>`, the app
starts without that data and says so in a native message. The same goes for settings, history and copy records.

**Camera clock.** `Meta.wallClock` is the date and time the camera wrote (`2026-12-25T16:35:57`). `time` is that
reading taken as local time of this computer, so formatting it locally shows exactly what the camera showed, in any
time zone; `offset` is information only. Day headings and day folders both come from `Photo.time` and always agree.
`time` depends on the computer's time zone, so the store derives it from `wallClock` again on every start.

**Time correction.** When the camera clock was wrong, the photographer sets a shift in minutes per photo. It is stored
by source folder and key in the user-data folder (`shifts.json`); the card is never changed and `Meta` keeps what the camera wrote.
`Photo.time` includes the shift, so sorting, headings and day folders follow at once. The correction is written into
the copies for backup and upload. Kept rejects stay identical to the original. A version next to its original keeps the
time of the camera clock like every file there and is corrected in the copies; one in the folder on the computer is
corrected when it is saved. Times of a photo are always those of the shot, never those of the development.

**Location.** The edit of a photo (another location, or none) is stored by source folder and key in `locations.json`; `Meta`
keeps what the file says, and `locationAfter()` puts both together. It applies to all files of the photo, so HIF, JPG and RAF stay
consistent in the copies. Kept rejects stay identical to the original. Unlike the time, it is also written into a new developed
picture next to its original, before that gets its name. "Remove" is always noted, also when the file of the camera has no location. A
place name in a file is shown only while its location is not edited.

**Developed pictures and an older location.** A picture developed earlier can contain a location that was changed, removed or reset since. It is
never rewritten. Its copies therefore never rely on what is in it: `editForCopy()` gives every one the location of today, without an edit that of the
original. When the original cannot be read, a picture into which nothing was written is copied as it is; one with a written location gets none in its
copies, and `summary.located.lost` counts these. `versions.json` and `developed.json` record as `writtenLocation` what was
written into each picture (as `editKey()`, `''` for nothing, missing up to 0.4.0, when nothing was). With that the info panel says when a
picture on the card or in the folder still has an earlier location.

### Plan rules

Options: `{ backup, upload, del, delUnmarkedRaw, keepRejects, uploadVideos, backupVideos, uploadAsHeic, uploadWithoutLocation, refreshUploads }`
plus the folders from settings (`backupDir`, `uploadDir`, `rejectsDir`).

- A photo is **kept** unless it is marked `reject`.
- "Wanted files" of a kept photo: its `image`; its `raw` when marked `raw` **or** when it has no `image`
  (a RAW-only photo is the photo); its `video` when the destination includes videos; all its `versions`.
- **backup**: wanted files -> `backupDir/YYYY/YYYY-MM-DD/<original name>` (camera day, from `time`).
- **upload** (Google Photos staging folder): wanted files not yet in the upload history (by name, and for a version also by the size and time of the recorded copy, because a deleted one can be developed again under the same name) -> `uploadDir/<name>`;
  with `uploadAsHeic`, `.HIF` copies are named `.HEIC` (content unchanged). Of a photo with versions only the newest one goes
  there, in place of the image, and the RAW only when it is marked.
- **del**: all files of rejected photos, versions included. **A rejected photo with versions always needs a verified copy of
  every file in `rejectsDir`, even without `keepRejects`** (`summary.keptDeveloped` counts them): the work in them exists nowhere
  else. With `delUnmarkedRaw` also the `raw` of kept photos that have an `image`
  and no versions, and are not `raw`-marked under this or any other source folder. With
  `keepRejects`, files to delete are first copied (and verified) to `rejectsDir/YYYY-MM-DD/` (camera day). An existing copy there is compared again before the original goes.
- **Purge** on app start: `.filmsimulationstudio-rejects` in each of these folders lists the files the app put there and since
  when, with size and modification time. Only listed files that still have exactly these are removed, 30 days after
  they were put aside (not after they were taken). Others, and entries of older lists without these fields, are dropped
  from the list and the file stays. A list with the name used by version 0.1.0 is read as well and replaced by the new
  one when the folder is next purged. A file that cannot be deleted stays listed and does not stop the clean-up, nor does
  a folder whose list cannot be read or written. A run waits until the purge has finished.
- A destination file with the same name and the same content (equal size, then SHA-256) counts as already there
  (skipped). Same name, different content: the new copy gets a ` (2)`, ` (3)` ... suffix. Nothing is ever overwritten.
  The session keeps the hashes (by path, size and modification time) for the next summary, until a source is scanned or
  a run ends. `transfer.ts` never uses them: it compares again.
- **Copies made earlier.** Correcting the time changes the content of a file, so comparing would not recognise such a
  copy and create a ` (2)`. The store therefore records every finished copy (`copies.json`: destination, key and
  source file name -> path, size and time of the original, size, time and SHA-256 of the copy, shift). Records of 0.2.0 have no time of the
  original; they are never taken for a version. The plan consults this first: if it is about exactly this original and the
  recorded file is still inside the destination folder with its recorded size, it is already there, whatever day
  folder the photo belongs to now. Only without a valid record the name and content rule applies. If `copies.json` is
  lost, corrected copies are copied once more as ` (2)`; nothing is lost.
- **A shift that changes after the copy was made** does not touch the copy: files in the backup are never rewritten or
  moved. `summary.shifted.outdated` counts such copies so that the interface can say so. To get a corrected copy,
  the user removes the old one from the destination (for upload, the history also prevents a second copy).
- `summary.shifted = { photos, files, outdated }`: photos and copies that this run will correct, and see above.
- **Locations** follow the same rules: `Job.location`, the record in `copies.json` and `summary.located`. With `uploadWithoutLocation` every
  upload job removes the location. Two jobs of one file with different edits never share a destination. An identical file that is
  already there is left alone and counts as `outdated` when it should have another location.
- **Uploaded before with another location.** Every file of a kept photo that was uploaded is compared too, also when a developed picture took its
  place since. It counts as `outdated`, and as `left` when it is no longer in the upload folder: then only Google Photos can correct it.
  While the copy is still there with the size and `mtimeMs` of its record, it is `refreshable`, and with the option `refreshUploads`
  (never remembered) a new copy takes its place. Size and time prove nothing, so with that option the plan also compares the `hash` (SHA-256 of the
  finished copy) and looks for tags and comments (`finder-marks.ts`), and `transfer.ts` does both again before the copy and right before the
  rename (`Job.replaces`). What was changed or tagged, was in the folder before, or was copied by 0.4.0 or older (no hash) is never replaced.
- **A crash between replacing a copy and noting it** leaves an old record. When the copy is not as recorded, `saysLocation()` reads it; if it
  says exactly the wanted location, it does not count as outdated and `Plan.repairs` puts the record right. The new record has no time and no hash:
  nobody can tell whether the file is ours, so it is never replaced. What is deleted from the card does not depend on any of this.
- The plan reports, per destination: file count by kind, bytes to copy, files skipped, free space on the target.
- `summary.warnings` holds codes that the renderer translates. `noFolder:<dest>` (none chosen, or drive not
  connected) and `insideSource:<dest>` are also in `plan.blocked`; `runPlan` refuses a blocked plan and neither
  copies nor deletes. `notEnoughSpace:<dest>` only warns; it counts a second copy of the largest file that is corrected.

### Transfer

First, stale `<dest>.part` files of a crashed run are removed, only at the names this run uses and never inside the
source. Then, per copy job: open source read-only; write `<dest>.part` with flag `wx`; hash while copying (SHA-256 from
`node:crypto`); set mtime; `sync()`; re-read the destination and compare the hash; rename to the final name; record
in history and copy records (written in the background). When deletion is about to start, `beforeDelete` is awaited once:
history and records have to be on disk, otherwise the run reports a failure and deletes nothing. A job
fails when its day folder really lies inside the source or when the destination is the original itself (same device and inode). Progress callback with bytes done / total. Cancellable between files. Errors are collected per file.

For a job with `shiftMin` the dates inside the `.part` file are corrected after its hash was compared with the original
and before it gets its final name; its modification time becomes the corrected time. `shiftDates` checks its own
result: every date moved by exactly the shift, and ExifTool's hash of the picture, sound and film data is unchanged.
A failed correction is a failed job, so nothing is deleted. A plan with such jobs but no `shiftDates` function fails
with `shiftUnavailable` before anything is copied. Changed are DateTimeOriginal, CreateDate and ModifyDate in EXIF and
XMP and the create and modify dates of a video and its tracks; not the time zone fields, GPS time or MakerNotes.
ExifTool rewrites the whole file, so the destination briefly needs room for a second copy of it.

For a job with `location`, `writeLocation` then works on the same `.part` file, after the comparison with the original and after a
corrected time. `PLACE_TAGS` in `meta.ts` is the one list of everything that tells a place, in all kinds of files; reading, removing and
checking use it. Latitude and longitude are written with their hemispheres to EXIF and to XMP (only `Keys:GPSCoordinates` in videos, after
everything else is gone, the block of the camera included), an altitude only when the edit has one. The old altitude and the names of place, city, state and country go
with the old location; the time of the GPS fix stays in pictures. Removing takes everything. A file that says the right thing already is
not rewritten. Then all of it is read back: the wanted location is the only one in every group and every copy of a tag (or nothing is left, also in
embedded pictures), all dates are the same, and the hash of the picture data is unchanged. What ExifTool cannot take out therefore makes the copy fail. So does a video with timed data when its location is to be removed
(`locationInVideo`): ExifTool only warns that `ExtractEmbedded` may find more, and cannot remove it. Such tracks are not read, because that means reading the whole video. The rest is as for the time: failure is a failed job, so nothing is deleted, and without the function
the run fails with `locationUnavailable` before anything is copied.

Deletion runs only when `del` was confirmed **and** every copy job of the run succeeded. Each file is re-checked
(rule 3) and removed with `fs.unlink` (not the trash: on memory cards the trash keeps the space occupied).

A rejected photo is deleted **completely or not at all**: all its files are checked before the first one goes. If one
is read-only or fails the check, all stay and the photo appears once in `deleteSkipped`, with the path of that file.
Reasons: `outsideSource`, `missing`, `notAFile`, `changed`, `readOnly`, `noCopy`, `error:<code>`. Only a card that
fails between two files can still leave half a photo. Cancelling takes effect between photos.

## Main process (`src/main`)

- One fullscreen, dark `BrowserWindow`; `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`, strict CSP.
- Custom protocol `ft://`:
  - `ft://img/thumb/<id>?s=<scan>` 640 px, `ft://img/preview/<id>?s=<scan>` 1920 px, `ft://img/full/<id>?s=<scan>`
    original size; with `&v=<version id>` that of a developed version
  - `ft://video/<id>?s=<scan>` with HTTP range support
  - `ft://map/<token>` a piece of a map

  `s` is the scan number from `ft.scan()`: ids are only valid within one scan, others give 404.
  Thumb and preview of HIF files come from the embedded JPEGs (`heif.ts`), rotated if needed. RAW-only photos, JPEGs,
  other HEIC files and `full` go through `filmsimulationstudio-helper` on macOS; elsewhere Electron scales the embedded JPEG.
  `full` of a RAW-only photo is the JPEG inside the RAF (`raf.ts`), that of a JPEG the file itself.
  Newest request first, with at most 8 reads, 4 renderings and 2 full decodes at a time (3 more full decodes may wait).
  Rendered images are cached as JPEG in the user-data folder (`previews`), trimmed to 3 GB at start and after every
  512 MB written.
- The delete confirmation is a **native dialog shown by the main process itself** (default button: Cancel),
  in addition to the summary pop-up in the renderer. No IPC call can delete without it. A run has to match the summary
  requested last, once that is complete. The dialog names the RAW files of kept
  photos that `delUnmarkedRaw` removes.
- **Menus** (`menu.ts`): one table of commands feeds the menu bar and the context menus, which the main process builds and
  shows. A choice goes to the page as the event `command`; the page reports which commands are possible and which are
  switched on (`setMenuState`). Only combinations with Cmd/Ctrl are real accelerators. Single keys are handled by the page, so
  that they never interfere with typing, and are only written behind the name.
  Commands of a step the user has hidden stay in the menus; only their single key is off and not shown.
- **Dragging out**: the page sends photo ids; the main process picks the files (`drag.ts`) and calls `webContents.startDrag`.
  The receiving program can move what it gets, so it gets copies: `drag-copies.ts` makes them in the background as soon as
  photos are ticked, in `drag` in the user-data folder, with the same code as a run (`copyVerified`: compared with the original,
  corrected time and location; without any with `dragWithoutLocation`, which excludes `dragOriginals`). A copy whose time or location was changed again meanwhile is made anew. They have the name of the source, each in a folder of its own. All together take at most 8 GB and leave 1 GB
  free; older ones go first, but not within 30 minutes after they were dragged. Too little space or a folder that cannot be used is reported and nothing is
  copied. The folder is emptied at the start and when quitting. With `dragOriginals` the files themselves are dragged.
- While photos are being developed, neither a run nor ejecting starts; while a run is going on, developed pictures go to the
  folder on the computer. `Session` itself refuses, so every way there is covered.

### Maps

- `maps.ts` (`createMaps()` ties it to the settings) asks two services, on all systems and only after the user agreed: `tile.openstreetmap.org` for squares of the map and
  `nominatim.openstreetmap.org` for search and, with `placeNames`, for names. Addresses and the reading of answers are in `core/osm.ts`, the arithmetic of the
  map in `core/location.mts`. The page never uses the network: it asks for a square with `ft.mapTile()` and shows `ft://map/<token>`, which
  only reads the cache. The Content-Security-Policy knows no other origin.
- **The rules of the [tile policy](https://operations.osmfoundation.org/policies/tiles/) and the
  [Nominatim policy](https://operations.osmfoundation.org/policies/nominatim/)** are requirements (read on 2026-12-28):
  every request carries `FilmSimulationStudio/<version> (+project address)` and no referrer, as native apps must; "© OpenStreetMap contributors"
  with a link to the licence is on every map, never hidden; only squares in view are loaded, two at a time, nothing in advance and no
  offline maps; squares are kept as long as the server says, else 7 days, then asked for with `If-None-Match`/`If-Modified-Since`; no
  `no-cache`. Nominatim gets at most one request per 1.1 s by the monotonic clock, search and names together, only after the search button or Enter
  (never while typing) and, if names are switched on, for the photo on the screen while its Location group is in view.
- **Limits:** 2 MB and 15 s per answer, 64 KB and 5 s for the settings file, counted while reading.
- After 429 or 503 a service is left alone for a minute or as long as it says, after 403 for ten minutes. Nothing is repeated by itself.
- **Kept on disk:** the answers, in `maps` in the user-data folder: squares, and search results and names for 30 days. Files are named
  after a hash of the address. At most 2000 files, unused ones go after 60 days (checked at the start). Switching the map or the names off ends
  what is under way and deletes the folder. Names are only shown: neither `locations.json` nor a photo gets them. A chosen search result is stored like any other location.
- **Remote switch** (`map-services.ts`): the Nominatim policy wants an app to change its provider without an update. `map-services.json` at the root
  of this repository (`main`) says for `tiles`, `search` and `reverse` the `url` and whether it is `enabled`, for `tiles` the `attribution`, and optionally a
  `message` `{ en, de }` for users. It is asked for through `request()` only when something is about to be asked or shown, at most once in 24 h, also after a
  failure. The last good one is kept as `map-services-project.json` in the user-data folder; without one, `MAP_SERVICES` counts. `readRemoteServices()` believes a file only
  as a whole: version 1, no unknown field, and every address equal to one of the list compiled into `core/osm.ts`. So it can switch services off or among
  these servers, but never send anybody elsewhere. A service that is off gets no request, and its cached answers are not shown either.
- **Own servers:** `map-services.json` in the user-data folder, `{ "tiles": "https://…/{z}/{x}/{y}.png", "places": "https://…" }` (a Nominatim server), read at the
  start. Only https and no password in the address. Their hosts are named in the question, in the settings and in the credit on the map. The remote switch has no say in them, and with both set it is not asked for.

### Develop

- **One helper process per RAF**, which is one camera session: it uploads the file once, renders as often as asked (JSON
  lines on stdin and stdout), and ends when the user moves to another photo. A second upload within one session has not been
  tried on a camera.
- `camera-session.ts` runs the helper, `develop.ts` connects queue, sessions, temporary pictures (`ft://develop/<token>`) and
  the output: next to the original (rule 1), or a folder on this computer or an external drive that is never on a memory
  card or in the source. The helper
  itself writes only to the app's temporary folder and refuses `/Volumes`. `develop.log` in the user-data folder records
  the commands except the repeated polls, and is overwritten at each start of the app.
- Only one helper at a time reaches a real camera: it holds a lock file and otherwise stops with the code `busy`.
- A camera error that needs a restart of the camera is stored (`cameraHalt` in the settings) and still counts after the app
  was restarted, until `reset()`.
- Quitting, rescanning and leaving Develop tell the helper to close at once. It completes a development that has begun; a
  request that was still waiting for the camera ends as `superseded`.
- The helper checks everything itself: programs that hold the camera, exactly one Fujifilm device, model, firmware, USB
  mode, empty object list, value ranges, and every result before it is deleted from the camera.
- `filmsimulationstudio-develop --selftest` tests it against a simulated camera; `--sample-raf FILE SEED` writes a synthetic RAF.

### Custom settings (camera area)

`filmsimulationstudio-develop --slots` is a session without a RAF. `camera-looks.ts` owns it, `slot-session.ts` speaks with it.
Develop and custom settings never have a session at the same time: each closes the other's first, and while photos are developed
the custom settings answer `busy`. A stop that needs a restart of the camera blocks both.

| Command | What is sent |
|---|---|
| opening | 2: device info, USB mode |
| `slots.read` | 185: read pointer P (`0xD18C`); for slot 1 to 7 set the pointer, read it back, read the name (`0xD18D`) and 23 fields (`0xD18E` to `0xD1A4`); set P, read it back |
| `slot.write` | 54 + 3 per value: read P; set the pointer to n, read it back; read name and fields and compare them with what the user saw; per value read the pointer, write, read back; read the pointer, name and all fields and compare them with the intended result; set P, read it back |
| `settings.backup` | 2: object info and object 0, the camera's settings file |

Order of writing: name, film simulation, D-range priority, dynamic range, monochrome warm/cool and magenta/green, grain, Color
Chrome, FX Blue, smooth skin, white balance, Kelvin, shift red, shift blue, highlight, shadow, colour, sharpness, noise reduction,
clarity. **Image size, image quality, lens optimizer and colour space are never written**, not when a backup is put back and not with
`--allow-unproven`: they are read and backed up, and belong to the camera, not to a look. Only values that differ are written, with one exception: after white
balance or Kelvin both shifts are written again, because the camera may change them.

**Stop rule.** Nothing is ever repeated.

| What happened | What the helper does |
|---|---|
| A value read is not the expected one, all answers well-formed | writes nothing more, sets P once, reads it back, closes. The app writes nothing until the user says that the camera was switched off and on; reading is possible |
| The camera refuses a value with a complete answer | the same; reports what was written before. Putting back is a new action of the user |
| Timeout, malformed answer, lost connection, anything else, also while setting P | sends nothing more, does not close; the user restarts the camera |

**What is proven.** `ProvenOnCamera` in `slots.swift` lists what was written on a real camera and may be written in normal use: the
slot pointer and **sharpness**, with firmware 4.31, not to the slot the camera is on. Everything else (18 fields, the name, the
selected slot) is implemented and tested in simulation, and refused by the helper. It sends this list with `ready`, and the page
shows and unlocks accordingly, so a newly proven field needs one line there. Only `scripts/slot-fieldtest.mts` starts the helper with
`--allow-unproven`: one field per run, a real camera only with `--i-am-supervised`. It is not part of the app.

Not known, so not claimed: the longest name (25 characters of printable ASCII are allowed here), whether a slot was never saved,
and whether the camera's file format (HEIF needs clarity 0) matters for a slot. Values that mean "as is" or point to a measured
white balance are never written.

Before each write the slot is stored as a snapshot, and once per session the settings file (`camera-settings` in the user-data
folder: mode 700, files 600, the newest 10; "Delete camera settings files" in the settings removes them). If either cannot be saved, nothing is written. That file holds the serial number and
the Wi-Fi password: it never leaves the folder and is never part of an export.

### IPC contract (`window.ft` in the renderer, exposed by `preload.ts`)

`src/shared/ipc.ts` is the contract: `IpcCalls` maps every call to its arguments and answer, `IpcEvents` every event to what it
carries. Main process, preload and page are checked against it, so a call that one side does not know fails the type check.
The types are no protection at run time: `ipc.ts` in the main process still checks every argument. This table explains the calls.

| Call | Returns |
|---|---|
| `ft.init()` | `{ settings, locale, platform, version, openOnStart, fullscreen, simulatedCamera, mapHosts: { tiles, places } }` (hosts of own servers, else `null`) |
| `ft.listSources()` | `[{ path, name, isCard }]` |
| `ft.chooseFolder(title, defaultPath?)` | `path \| null` |
| `ft.scan(path)` | `{ root, name, card: path \| null, scan, photos: PhotoLite[], marks, history }`; rejects when a newer scan started |
| `ft.getMeta(id)` | `Meta` |
| `ft.setMarks([{ key, mark }])` | `void` (a `null` mark clears it) |
| `ft.setTimeShift(ids, minutes)` | all photos as `PhotoLite[]`, newest first (`minutes` is the total correction, 0 removes it) |
| `ft.setLocations([{ id, edit \| null }])` | these photos as `PhotoLite[]`, all changed or none; `null` forgets the edit |
| `ft.mapTile('details' \| 'picker', turn, { zoom, x, y })` | `{ token, credit? }` or `{ problem, message? }`; another `turn` for the same slot cancels what still waits. **Asks OpenStreetMap** |
| `ft.findPlaces(text)`, `ft.placeName(location)` | `{ places: [{ name, detail, location }] }`, `{ name: [string] }` or `{ problem, message? }`. **Ask OpenStreetMap**, names only with `placeNames` |
| `ft.openMapCopyright()` | `void`; opens the page about the sources and the licence of the map in the browser |
| `ft.setSettings(patch)` | new settings; among them `flow: { cull, develop, share, backup }` (`null` until asked), `developPlace: 'folder' \| 'original'`, `recipePanel` (recipes or controls at the side of the photo lab), `labGroups` (open groups there), `detailOpen` (large 100 % window), `seenHints`, `tourDone`, `dragOriginals`, `dragOriginalsWarned`, `dragWithoutLocation`, `openStreetMap` (missing until asked), `placeNames` (`false` together with `openStreetMap`) |
| `ft.previewPlan(options)` | plan summary (counts, bytes, free space, warnings) plus `blocked: bool` |
| `ft.runPlan(options)` | `{ status: 'done' \| 'cancelled' \| 'changed', result?, saveError? }`; `result` as from `transfer.ts`, `saveError` when history and marks could not be saved at the end; emits progress events |
| `ft.cancelRun()` | `void` |
| `ft.openVideo(id)` | `void`; opens a copy in the default player |
| `ft.reveal(target)`, `ft.openGooglePhotos()`, `ft.openProjectPage()`, `ft.eject()` | `void` |
| `ft.revealPhoto(id, version \| null)` | `void`; shows that file in the Finder |
| `ft.prepareDrag(ids, includeRaw)` | `DragState = { request, total, done, missing, problem: 'space' \| 'folder' \| null }`; makes the copies in the background, progress in the event `drag`; without ids it stops |
| `ft.startDrag(ids, includeRaw)` | `{ files, missing, isPreparing }`: how many files are being dragged, and how many were no longer there; `isPreparing` when the copies are not ready, then nothing is dragged |
| `ft.cancelDrag()` | `void`; the button was released before the drag began |
| `ft.setMenuState(enabled, checked)`, `ft.popupMenu(names)` | `void`; names of commands, unknown ones are ignored or refused |
| `ft.developOpen(id)` | `{ asShot, model, firmware }`; wait for it before rendering the same photo |
| `ft.developRender(id, 'preview' \| 'detail', look)` | `{ token, width, height, warnings, ms }` |
| `ft.developExport(ids, look, 'heif' \| 'jpeg', name)` | `{ done: [{ id, file, version, place, fallback?, isLeftBehind, notes, warnings }], failed: [{ id, name, error, kept? }], cancelled, error? }`; `name` of the look applied unchanged, else `''`; `place` is `'original'` or `'folder'`, `fallback` why it is not next to the original (`name`, `outside`, `changed`, `readOnly`, `space`, `failed`, `busy`); emits `developProgress` |
| `ft.developSaveAs(kept, isUncorrected)` | `{ file }`, `{ error }` or `null` when cancelled; asks where to save a picture that could be saved nowhere (`kept` from `failed`). Never on a memory card or in the source, never over an existing file. `isUncorrected` leaves out the corrected capture time, for a picture that failed with the code `time`, or the changed location after `location` |
| `ft.developDiscard(kept)` | `void`; gives up such a picture |
| `ft.developCancel()`, `ft.developClose()`, `ft.developReset()` | `void`; `Reset` only after the user restarted the camera |
| `ft.getLibrary()` | `{ recipes, looks, art }` |
| `ft.saveLook(name, look)`, `ft.renameLook(id, name)`, `ft.deleteLook(id)`, `ft.exportLooks()`, `ft.importLooks()` | see `looks.ts` |
| `ft.cameraRead()`, `ft.cameraBackup(name)` | `CameraRead`: model, firmware, selected slot, `proven`, seven slots; `Backup` also the stored set |
| `ft.cameraWrite({ slot, expected, target })` | `{ slot, written, isNameWritten, snapshot }`; an error also says what was `written`, `refused` or is `uncertain` |
| `ft.cameraClose()` | `void`; leaving the camera area frees the camera |
| `ft.getCameraLibrary()`, `ft.createCameraLook`, `ft.updateCameraLook`, `ft.renameCameraBackup`, `ft.exportCameraBackup`, `ft.importCameraBackup`, `ft.removeFromCameraLibrary(kind, id)`, `ft.restoreToCameraLibrary(id)` | see `camera-library.ts`; `restore` undoes the removal |
| `ft.on('progress' \| 'meta' \| 'sources' \| 'fullscreen' \| 'command' \| 'drag' \| 'versions' \| 'camera', cb)` | unsubscribe function; `fullscreen` carries a bool, `command` is `{ name, popup }`; `versions` a `PhotoLite` that was developed; `camera` progress and each slot as it is read |

`PhotoLite = { id, key, name, time, shiftMin, location: edit \| null, size, image: ext \| null, raw: bool, video: bool, files: [{ name, size, kind }],
versions: [{ id, name, look, place: 'original' | 'folder', isBackedUp, writtenLocation }] }`, versions newest first.
Develop calls return failures as `{ error: { code, reason, powerCycle } }` and outdated requests as `{ superseded: true }`.
The events `develop` (state of the camera) and `developProgress` belong to them.
Metadata for all photos is read in the background after a scan and pushed in batches via the `meta` event
(`[{ id, meta, time }]`); results are cached by photo key.

## Renderer (`src/renderer`)

- **Three areas**, as tabs in the app bar: *Select* (overview and single photo), *Photo lab* (developing and
  the recipe library) and *Camera* (custom settings). The selection stays when changing between them.
- **Nothing is for the keyboard only.** `commands.ts` holds every action once, with what makes it possible; buttons, menu bar,
  context menus and keys run the same commands.
- **A control appears where and when it means something.** The rules are in `visible.ts`, without the DOM: a filter is offered
  only when it separates photos, the action bar offers only what fits the photos. There is no container for leftovers ("More",
  "Advanced"): a function without a place next to its object needs a better idea or stays in the menu bar.
- **Action bar** (`actionbar.ts`) below overview and single photo: at the left what it is about, then "Drop" and "Keep RAW"
  (a second click takes them back), the drag field (`drag-tray.ts`), "Back up and clear…" and "Develop". One button is filled, the next step:
  developing chosen RAW files on the Mac, else backing up. The bar is one line that never overlaps from the smallest window (1000 px) on:
  what is secondary disappears in narrow windows, then the drag field gives way, the buttons never do.
  "Paste location to n photos" is there only for a selection and while a location is copied that would change something.
  In the single photo the whole bar is about the photo shown, whatever is selected, and its texts say so.
  The options of the drag field (without location, originals) are in its explanation, which a click opens.
- **Icons** (`icons.ts`): path data copied from Material Design Icons, named by what they mean here. Outlined forms, 16 px next to text. A button
  without a text needs `title` and `aria-label`. A new icon comes from the same set; the licence is in `THIRD-PARTY-NOTICES.md` and in the packaged app.
- **Hints** are shown until the function was used once (`needsHint()`); the help dialog repeats them.
- **Selection** (`state.ts`): the circle on a photo, Cmd/Ctrl-click and Shift-click work alike in the overview and in both
  filmstrips. Clicks and arrow keys keep the selection; Esc and "Clear" end it. In the overview commands act on the selection,
  in the single photo on the photo shown. Marking ends the selection. The single keys for marking mean the photo with the
  frame when it is not part of the selection, which then stays. A message names the photo or the number of photos, with Undo.
  A context menu is about the photo that was clicked, or the selection when it belongs to it.
- **Decision** (`decision.ts`): a photo is kept, dropped, or kept with its RAW file, one at a time; kept is the normal case, has no mark
  and shows none. The same button or key takes a decision back. A dropped photo keeps its `raw` mark, which counts again once the drop is
  taken back; until then `reject` wins, in the page and in the plan. Dropping only marks, and the texts say so. `decisionOf()` reads old marks
  the way `plan.ts` does; `test/decision.test.ts` compares the plans for every combination.
- **Steps** (`setup.ts`, `hasStep()`): what the user does not need is hidden. The menu still offers it, `share` and `upload`
  included; the single keys of hidden steps do nothing.
- **Focus** (`keys.ts`): a focused field keeps all its keys but Escape. On a focused button Enter and Space press it, and the keys that mark
  photos do nothing. After a mouse click no button keeps the focus.
- **Key names** are written for the Mac and converted by `hotkey()` elsewhere.
- **Versions**: the newest developed picture stands for a photo until another one is chosen in the single photo.
- **Grid**: virtualised, day headings, within a day groups split where the gap between shots exceeds a setting
  (default 30 min). Newest first. The line above the grid is the heading of the day at the top; the clock in a day heading corrects the capture time.
  The info panel of the single photo (`info.ts`) consists of sections; a new one about the photo belongs there. "Location" is between camera and files.
- **Loupe**: one photo fullscreen, filmstrip, neighbours preloaded in browsing direction, full resolution loaded
  after a short dwell and for zoom.
- **Keys**: arrows browse, Home/End newest and oldest photo, `S` select, Backspace/Delete drop, `R` keep RAW (both also undo; `X` and `F` still work),
  Space/`Z` zoom, `+`/`-`/`0` zoom in, out and fit, Enter/Esc switch grid and loupe, `I` info, `T` adjust capture time, Cmd/Ctrl+`Z` undo, Cmd/Ctrl+Shift+`Z` redo, `?` help.
  Cmd/Ctrl+`1`/`2` switch the areas, Cmd/Ctrl+`3`/`4` recipes and controls in the lab. One key means one thing everywhere (tested): `R` does nothing in the lab.
  While a folder is being scanned, keys, time correction and Finish are blocked.
- **Photo lab** (`develop.ts`, controls in `develop-panel.ts`, recipes in `recipe-list.ts`): the panel at the right shows recipes or controls, never both, so the
  picture keeps its size. Groups are named by task (`GROUPS` in `look-text.ts`); closed ones say their values in one line, and the film group always says the chosen film, because its canisters have no captions. Embedded preview at once, small camera preview after a change,
  full-size render for the 100 % window once that has settled. Edits live in memory until the source changes. A recipe from the list takes the same way as
  any other change, so stepping through quickly asks the camera only for the last one. After developing, the stage shows the
  saved file itself. Pictures that could be saved nowhere are listed in `state.unsaved`, apart from the photos, and offered in the
  app bar (`unsaved.ts`) in every area, whatever happens to the look or the source. The filmstrip is limited to the chosen photos when the lab was opened with several of them.
- **Location** (`location*.ts`, `location.css`): the group in the capture data, the dialog, the map and the question about OpenStreetMap.
  Buttons are there only where they do something. For a selection the actions are in the context menu and in "Photo > Location". A
  map consists of squares; while it is moved or zoomed the old ones move along until the new ones arrive. Text goes to the search only when it
  has words and is neither a link nor coordinates. "Without location" is a filter in the menu only.
- **Zoom** (`zoom.ts`, for loupe and Develop): the picture is laid out once at the size that fits, then moved only by a
  transform, at most once per frame. While it moves, the class `moving` (`will-change`) keeps the browser from drawing it
  again; at rest it is drawn sharply. Scale 1 is one picture pixel per screen pixel. In Develop the full-size render for the
  100 % window also goes on top of the main preview when that has too few pixels, so zooming never asks the camera for
  anything. A press that moves less than 4 px is a click (chooses the 100 % spot), more is panning; while the whole photo
  is visible, dragging moves the spot. The zoom is kept for new previews of the same photo and reset for another one.
- **Recipe library** (`library.ts`): canisters are drawn in `films.ts`; `assets/films/<film-id>.webp` replaces a drawing.
  "Send to camera…" opens the camera area with the recipe chosen.
- **Camera** (`camera.ts`, styles in `camera.css`, texts in `i18n-camera.ts` and `slot-text.ts`): the library on this computer at the left, C1 to C7 at
  the right. Dragging and clicking do the same: a chosen entry offers the slots, and every card offers to take it. `camera-write.ts` shows every value
  before and after, and what will not be written, from `planWrite`. After any problem during writing the camera has to be read again.
  `camera-edit.ts` is the look editor: the panel of the photo lab (`develop-panel.ts`) without a photo.
- **Finish dialog**: the full summary of what will be copied where and what will be deleted, including photos
  hidden by the current filter. Cancel is the default.
- UI strings in German and English (`i18n.ts`), chosen from the system locale.
- File names and metadata are inserted with `textContent`, never `innerHTML`.

## Carry-over from version 0.1.0

The app had another name then. On the first start under the new name, `legacy.ts` copies `settings`, `marks`, `history`,
`shifts` and `copies` from the old user-data folder next to the new one; caches are rebuilt. The old folder is not
changed. "First start" means that the new folder holds no store yet. Destination folders the user had chosen stay as
they are; the defaults, which are never stored, are now below `Pictures/FilmSimulationStudio`.

## Development hooks (not for end users)

- `FSS_USERDATA=<dir>` use a separate user-data folder.
- `FSS_SOURCE=<dir>` open this folder on start.
- `FSS_SHOT=<file.png>` windowed 1600x1000, capture a screenshot once idle and quit;
  `FSS_EVAL=<js>` run this in the renderer before the screenshot. Develop refuses to work with `FSS_SHOT` unless the camera is simulated.
- `FSS_FAKE_CAMERA=1` simulated camera, no device access; saved files get ` (simulated)` or `-simulated` in their name. `FSS_FAKE_SPEED=<factor>` (0 = no waiting),
  `FSS_FAKE_SLOTS=<file>` keeps the simulated custom settings between sessions,
  `FSS_FAKE_FAULT=<stop code or render2>`, for custom settings also `refuse:`, `silent:`, `short:` or `stuck:` with a property (`stuck:D1A0`), `turn:<n>` (someone turns the dial at command n) and `edit:<n>`, `FSS_FAKE_IMAGES=<dir>` pictures `<film-id>.JPG` for sample RAFs with seed 100.

## Core API (what `src/main` calls)

```js
// scan.ts
scanSource(root, isOwnVersion?)          // -> Promise<{ root, photos: Photo[] }>   sorted newest first, ids assigned;
                                         //    isOwnVersion(file, raw): from the store; without it nothing is a version
applyCaptureTimes(photos, metaByKey, shiftsByKey)
                                         // -> photos, in place: sets `time` and `shiftMin`, sorts, re-assigns ids; keys stay
setCaptureTime(photo, meta, shiftMin)    // the same for one photo, without changing order and ids

// save-beside.ts
saveBeside({ from, root, original, suffix, extension, journal })
                                         // -> Promise<File>; throws SaveError with a code, then no picture was added; what could
                                         //    not be removed again is still in the journal
removeLeftovers(root, entries, journal)  // -> Promise<void>; before a scan

// heif.ts   (never throws on unknown layouts: returns null so the caller can fall back)
readEmbeddedJpeg(path, minLongEdge)      // -> Promise<{ data: Buffer, width, height, rotation /* 0|90|180|270 cw */ } | null>
                                         //    smallest embedded JPEG whose long edge >= minLongEdge, else the largest
// raf.ts
readRafPreview(path)                     // -> Promise<Buffer | null>   the embedded JPEG (has its own EXIF orientation)

// meta.ts
createMetaReader()                       // -> { read(photo): Promise<Meta>, readMany(photos): Promise<Meta[]>,
                                         //      shiftDates(path, minutes): Promise<void>, writeLocation(path, edit): Promise<void>, saysLocation(path, edit): Promise<bool>, close(): Promise<void> }

// store.ts
createStore(dir)                         // -> { getSettings(), setSettings(patch), getMarks(root), setMarks(root, [{key, mark}]),
                                         //      getHistory(), addHistory(dest, key, fileNames),
                                         //      addCopy(job) /* history + record */, repairCopy(repair) /* from Plan.repairs */, getCopies(), getShifts(root),
                                         //      getDeveloped(key) /* [{ path, size, mtimeMs, look }] */, addDeveloped(key, file),
                                         //      addVersion(raw, file), isOwnVersion(file, raw), journal /* { begin(entry), end(entry) } */, getLeftovers(),
                                         //      copyOf(dest, key, name),
                                         //      rawWantedCheck() /* -> (key) => bool, marked raw (or, up to 0.2.0, edit) under any root */,
                                         //      setShifts(root, [{key, minutes}]), getLocations(root), setLocations(root, [key], edit | null), changeLocations(root, [{key, edit}]) /* all or none */, damagedFiles() /* { [name]: path where it was kept } */,
                                         //      getMetaCache(), putMeta(key, meta), flush() }
                                         //    history shape: { upload: { [key]: [fileName] }, backup: {...} }

// plan.ts
buildPlan({ root, photos, marks, history, copies, shifts, locations, originalLocation, saysLocation, settings, options, isRawWanted, hashes /* Map, reused between plans */ })
                                         // -> Promise<Plan>  { jobs: [{ dest: 'backup'|'upload'|'rejects', key, src, name, dst, size, mtimeMs, kind, verifyOnly?,
                                         //                              shiftMin?, correctedTime?, location?, replaces? }],
                                         //                     deletes: [{ key, path, size, mtimeMs, reason: 'reject'|'unmarkedRaw', needsCopy }],
                                         //                     blocked: [code], repairs: [{ dest, key, name, was, now }],
                                         //                     summary: { backup, upload, rejects: { files, images, raws, videos, bytes, skipped, freeBytes, dir },
                                         //                                del: { photos, files, bytes }, shifted: { photos, files, outdated }, located: { … }, keptDeveloped, warnings: [string] } }
// transfer.ts
runPlan(plan, { root, allowDelete, onProgress, signal, onCopied, beforeDelete, shiftDates, writeLocation })
                                         // -> Promise<{ copied, skipped, failed: [{ path, error }], deleted, deleteSkipped: [{ path, reason }],
                                         //              deletedKeys: [key] /* rejected photos completely gone */, aborted: bool }>
purgeOldRejects(rejectsDir, now?)        // -> Promise<[folder]>
// volumes.ts
listSources()                            // -> Promise<[{ path, name, isCard }]>
eject(path)                              // -> Promise<void>
```
