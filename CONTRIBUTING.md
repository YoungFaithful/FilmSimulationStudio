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

1. **Nothing that exists on the card is changed, renamed, replaced or deleted before the user confirms the pop-up.** Scanning, previews, metadata, marks and dragging never write to the source. Only `src/core/save-beside.ts` may add a file: a developed picture next to its own original, if the user chose that, under the conditions in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).
2. **Delete is the last step and depends on verified copies.** If any copy or verification fails, nothing is deleted.
3. **Only files listed in the confirmed plan are deleted.** Each one is checked again immediately before: inside the source, a regular file, unchanged size and modification time.
4. **The interface never touches the file system.** It sends photo ids and options, and the main process decides.
5. **No photo data leaves the computer.** No telemetry. Develop sends a RAF to the user's own camera by cable, nowhere else.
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

## Photos

Do not commit photos, and do not attach pictures of people who have not agreed to it. The screenshots in `docs/screenshots` show photos approved for this by the project owner.

## Releases

1. Set the version in `package.json` and `package-lock.json`, and describe the changes in `CHANGELOG.md`.
2. Push a tag such as `v0.1.0`. The release workflow builds all systems and creates a **draft** release with checksums.
3. Test the files, then publish the draft by hand.
