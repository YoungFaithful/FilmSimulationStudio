# Contributing

Thank you for helping. Small, focused pull requests are easiest to review.

## Setup

You need Node.js 22.18 or later and, on macOS, the Xcode command line tools (`xcode-select --install`).

```sh
npm install
npm start
npm run typecheck
npm test
```

The code is TypeScript. `npm start` and `npm test` compile it to `out/` first; edit only `src/`, `scripts/` and `test/`. New calls between page and main process start in `src/shared/ipc.ts`. Please avoid `any`, and give a reason where it cannot be avoided. [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) describes the modules and the reasons behind them. Please update it when you change behaviour it describes.

## Rules that must never be broken

People trust this app with the only copy of their photos.

1. **Nothing that exists on the card is changed, renamed, replaced or deleted before the user confirms the pop-up.** Previews, metadata, marks and dragging never write to the source, and scanning has one exception: it removes unfinished files that this app itself created and noted in `leftovers.json` before creating them, for example because the card was pulled out. Dragging hands out copies unless the user chose the originals. Only `src/core/save-beside.ts` may add a file: a developed picture next to its own original, if the user chose that, under the conditions in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).
2. **Delete is the last step and depends on verified copies.** If any copy or verification fails, nothing is deleted.
3. **Only files listed in the confirmed plan are deleted.** Each one is checked again immediately before: inside the source, a regular file, unchanged size and modification time.
4. **The interface never touches the file system.** It sends photo ids and options, and the main process decides.
5. **No photo ever leaves the computer, and nothing at all unless the user agreed.** No telemetry. The one exception are maps and place search from OpenStreetMap, off until the user agrees: its servers then get the shown piece of the map and search words. Place names have a switch of their own, also off: they send the coordinates of the photo on the screen (rounded). While maps are on, the app also fetches `map-services.json` of this repository from GitHub, at most once a day. That file can switch a service off or choose among the servers listed in `src/core/osm.ts`; a change to it reaches everyone within a day of use, so test it with `readRemoteServices()` (`npm test` does). All of it goes through `request()` in `src/main/maps.ts`; keep to the [tile](https://operations.osmfoundation.org/policies/tiles/) and [Nominatim](https://operations.osmfoundation.org/policies/nominatim/) policies. Develop sends a RAF to the user's own camera by cable, nowhere else.
6. **The app sends the camera only what `guard.swift` allows.** After an unexpected answer no further command is sent and nothing is repeated.
7. **Nothing automated may reach a real camera.** Tests set `FSS_FAKE_CAMERA=1`; set it yourself for development runs.

Changes to `src/core/plan.ts`, `src/core/transfer.ts`, `src/core/scan.ts` or `src/core/save-beside.ts` need a test that fails without the change.

## Testing safely

**Never test with a real card.** Use a throw-away folder with copies of photos, and separate app data:

```sh
mkdir -p /tmp/filmsimulationstudio-test/card/DCIM/100_FUJI
# copy a few photos into that folder, then:
FSS_FAKE_CAMERA=1 FSS_USERDATA=/tmp/filmsimulationstudio-test/data FSS_SOURCE=/tmp/filmsimulationstudio-test/card npm start
```

`FSS_FAKE_CAMERA` replaces a connected camera by a simulated one. `FSS_USERDATA` keeps your real marks and settings out of it. It does not change the destination folders, so choose throw-away ones in the summary before you confirm a run. Remove any real card before you start.

`npm test` works only in temporary folders. To also run the tests that read real camera files, point `FSS_SAMPLES` to a folder with copies of HIF and RAF files. They only read from it.

### Saving next to the original: check on a disk image

Memory cards use exFAT or FAT32, which have no hard links and give every empty file the same number. The unit tests only imitate that. After a change to `src/core/save-beside.ts`, check by hand on macOS with a disk image. It is an ordinary file; never use a real card for this.

```sh
cd /tmp/filmsimulationstudio-test
hdiutil create -size 220m -type SPARSE -fs ExFAT -volname FSSTEST card      # then again with: -fs "MS-DOS FAT32"
mkdir -p mnt && hdiutil attach card.sparseimage -nobrowse -mountpoint "$PWD/mnt"
mkdir -p mnt/DCIM/100_FUJI   # copy an X-T5 RAF or a sample RAF with a camera name (DSCF0001.RAF) into it
FSS_FAKE_CAMERA=1 FSS_USERDATA="$PWD/data" FSS_SOURCE="$PWD/mnt" npm --prefix <repository> start
```

1. Under Settings choose "Onto the card, right next to the original". Develop the same photo twice with the same look. Expect `…_<look>-simulated.HIF` and `…_2.HIF`, both complete, and no `.fss-*.part` in `ls -la`.
2. Create `DSCF0001_velvia-simulated.HIF` with some text yourself, then develop with Velvia. Expect a file with `_2`, and your text unchanged. In the app your file is a photo of its own.
3. Quit, detach, attach and start again: the developed pictures still belong to their photo.
4. While a picture is being developed, run `hdiutil detach -force "$PWD/mnt"`. Expect the picture in the folder on the computer with a reason. Attach again and open the folder: no `.fss-*.part` and no empty file stays.
5. Detach the image and delete it.

### Custom settings: trying a new field on a camera

Only with the owner of the camera present, and never as part of a test run. `scripts/slot-fieldtest.mts` reads all seven custom settings, saves a copy, writes one field of one slot, reads it back and prints every command. `--read` only reads all seven. Try it with `FSS_FAKE_CAMERA=1` and a throw-away `FSS_USERDATA` first. A field is added to `ProvenOnCamera` in `native/macos/develop/slots.swift` only after it was written, survived switching the camera off and on, and was put back.

## Photos

Do not commit photos, and do not attach pictures of people who have not agreed to it. The screenshots in `docs/screenshots` show photos approved for this by the project owner.

## Releases

1. Set the version in `package.json` and `package-lock.json`, and describe the changes in `CHANGELOG.md`.
2. Push a tag such as `v0.1.0`. The release workflow builds all systems and creates a **draft** release with checksums.
3. Test the files, then publish the draft by hand.
