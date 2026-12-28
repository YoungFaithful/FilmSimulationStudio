<img src="build/icon.png" width="96" alt="FilmSimulationStudio icon">

# FilmSimulationStudio

Sort through the photos on your Fujifilm X memory card quickly, copy the good ones to your computer, and only then clear the bad ones off the card.

FilmSimulationStudio is a free desktop app for photographers who shoot HIF or JPEG, with or without RAF. It shows the newest photos first, treats a picture and its RAW file as one photo, and works from the keyboard. Nothing on the card changes until you confirm it.

> **Independent project.** FilmSimulationStudio is an independent open-source project. It is not affiliated with, endorsed by or supported by FUJIFILM Corporation. FUJIFILM, X RAW STUDIO and the names of film simulations are trademarks of their owners.

FilmSimulationStudio was called Fototresor until version 0.1.0. Your settings and marks are carried over the first time you start the new version, see the [changelog](CHANGELOG.md).

**Status: version 0.2, an early release.** macOS is the main platform. Linux and Windows are experimental. Please read [what has not been tested yet](#known-limitations) and make your first runs with a card whose photos are also stored somewhere else.

## Screenshots

The pictures shown are computer-generated, except for the photo of the castle in Develop. The screenshots of Develop use a simulated camera.

| Overview | Single photo |
|---|---|
| ![Overview with days, time groups and marks](docs/screenshots/grid.jpg) | ![Single photo with capture data](docs/screenshots/loupe.jpg) |
| **Finish** | **Adjust capture time** |
| ![Summary before anything is copied or deleted](docs/screenshots/finish.jpg) | ![Correcting a camera clock that was wrong](docs/screenshots/time-correction.jpg) |
| **Develop** | **Recipe library** |
| ![RAW development with film simulations, white balance, tone and a 100 % window](docs/screenshots/develop.jpg) | ![Shelf of film canisters with recipes](docs/screenshots/library.jpg) |

## How it works

1. **Insert the card.** Use a card reader. If a card is already inserted when you start FilmSimulationStudio, it opens by itself. Otherwise pick it from the list, or open any folder.
2. **Review.** The newest photos come first, grouped by day and by pauses between shots.
3. **Mark.** Reject with `X`, keep with `P`, take the RAW along with `F`, flag for developing with `E`.
4. **Finish…** A summary shows what will be copied where, and what will be deleted. You can switch off each part.
5. **Confirm.** Cancel is preselected. If anything is to be deleted, the system asks once more.
6. **Copy, verify, delete.** Every copy is read back and compared with the original. Deleting is the last step.

What gets copied:

- **Every photo you did not reject counts as kept**, even if you never marked it.
- **The RAW file of a kept photo is copied only if you mark it with `F`.** Without the mark it simply stays on the card. A photo that exists only as RAW is always copied.
- The backup is sorted into day folders such as `2026/2026-05-10/`. Existing files are never overwritten.

## Keyboard

| Key | Action |
|---|---|
| `X` or `Delete` | Reject and advance |
| `P` | Keep and advance |
| `F` | Take RAW |
| `E` | Flag for X RAW Studio |
| `T` | Adjust capture time |
| `U` | Clear mark |
| `⌘ Z` / `⌘ ⇧ Z` | Undo / redo |
| `←` `→` | Previous / next photo |
| `↑` `↓` | Row up / down (grid) |
| `Home` / `End` | Newest / oldest photo |
| `⌘ Click`, `⇧ Click` | Select several (grid) |
| `Enter`, `Esc` | Switch between single photo and grid |
| `Space` or `Z` | 100 % zoom, drag to pan (in the grid: open the photo) |
| Pinch, `⌘` + scroll | Zoom smoothly at the pointer, pan with two fingers (single photo, Develop) |
| `+` `-` `0` | Zoom in, zoom out, fit (single photo, Develop) |
| `I` | Capture data (single photo) |
| `D` | Develop |
| `L` | Recipe library |
| `B` (hold) | Before / after (Develop) |
| `⌘ Enter` | Finish |
| `?` | Show these shortcuts |

On Linux and Windows, use `Ctrl` instead of `⌘`.

## What happens to your card, and when

- **Before you confirm: nothing.** FilmSimulationStudio only reads the card. Your marks are stored on the computer.
- **Rejected photos are deleted permanently.** They do not go to the trash, because on a memory card the trash would keep the space occupied.
- **Deleting starts only after every copy was verified.** If a single copy fails, nothing is deleted.
- **All or nothing per photo.** If the picture or its RAW file is write-protected or has changed, both stay and the app tells you. Only a card that fails in the middle of deleting could leave half a photo behind.
- **Safety copy for 30 days.** Rejected photos are first copied to a folder on your computer. The app clears them from there once 30 days have passed. This is on by default, and you can switch it off in the summary.
- **RAW files of kept photos** are deleted only if you tick "Also delete RAW files not flagged with F or E". This is off every time you open the summary.

To rule out any change at all, slide the card's write-protect switch to "Lock". Copying still works.

## If the camera clock was wrong

Press `T` and shift the time for one photo, a selection, a group, a day or all photos. The app sorts them by the corrected time at once. When you finish, the new time is written **into the copies**. The files on the card and the 30-day safety copies keep the original time. Copies you made earlier are not changed.

## Google Photos

FilmSimulationStudio does not upload anything itself. It fills a folder, and your browser does the rest:

1. Open [photos.google.com](https://photos.google.com) in Chrome or Edge.
2. Add the folder **once** under "Back up folders". By default it is `Pictures/FilmSimulationStudio/For Google Photos`.
3. Keep the tab open while it uploads.

You can also drag the files into the browser window.

- `.HIF` copies are named `.HEIC`, because Google does not list `.HIF` as a supported format. The picture itself is unchanged, and you can switch this off.
- Google Drive for desktop no longer backs up to Google Photos, so that route does not work.
- FilmSimulationStudio cannot see whether an upload succeeded, and it never empties this folder. Rely on your backup, not on the upload folder.

## Fujifilm X RAW Studio

Photos marked with `E` are copied to a "To develop" folder, and on macOS a button starts X RAW Studio. Open the folder there.

X RAW Studio uses the camera itself to develop the pictures. The camera must be connected by USB, set to "USB RAW CONV./BACKUP RESTORE", and be the same model that took the photo.

## Develop RAW files in the camera (experimental)

In the Develop view (`D`), your camera develops a RAF from the computer again, with another look. You get the camera's own film simulations, as JPEG or HEIF. macOS only.

1. Set the camera's USB mode to "USB RAW CONV./BACKUP RESTORE" and connect it by cable. It needs no card for this.
2. Quit Preview, Photos, Image Capture and X RAW Studio. They hold on to the camera.
3. Open a folder or card with RAF files, choose a photo and press `D`.

Every change is rendered by the camera as a small preview, followed by a 100 % detail. Pinch, or double-click the picture, to zoom into it; the zoom stays while you change the look. Double-click a slider to reset it. Select several photos in the filmstrip to give them all the same look, one after another. The results go to a folder on this computer or an external drive, never on a memory card or in the source.

- **Unofficial, at your own risk.** The commands are not documented by FUJIFILM. They were tried on one X-T5 with firmware 4.31. The app refuses other models, and firmware other than 4.31 and 4.32.
- The app sends only a short, fixed list of commands. It does not change camera settings or the custom slots C1 to C7. If anything unexpected happens, it stops and asks you to switch the camera off and on again.
- Only RAF files taken with an X-T5 in the format L 3:2 work, no HDR shots and no multiple exposures.
- HEIF is possible only with clarity 0 and sRGB. Dynamic range cannot be higher than the photo was taken with.

The recipe library (`L`) holds 26 ready-made looks next to your own, each with the film canister of its film simulation. Try them on a photo, save them, or export yours as a file. Sending a look to the camera's custom slots is not possible yet.

![A recipe with all its values](docs/screenshots/recipe.jpg)

## Install on macOS

You need macOS 13 or later.

1. Download the DMG from the [releases page](https://github.com/YoungFaithful/FilmSimulationStudio/releases): `FilmSimulationStudio-<version>-mac-arm64.dmg` for Apple silicon (M1 and later), `FilmSimulationStudio-<version>-mac-x64.dmg` for Intel Macs.
2. Open it and drag FilmSimulationStudio into Applications.
3. Open FilmSimulationStudio. **macOS will block it the first time**, because the app is not notarised by Apple. That requires a paid developer account, which this project does not have.
4. Open **System Settings → Privacy & Security**, scroll down and click **Open Anyway** next to the message about FilmSimulationStudio. Confirm with your password.

If you are comfortable with the Terminal, this command does the same as step 4:

```sh
xattr -dr com.apple.quarantine /Applications/FilmSimulationStudio.app
```

Do this only for a file you downloaded from this project's releases page. You can compare it with `SHA256SUMS.txt` there by running `shasum -a 256` on the DMG.

When you first open a card, macOS asks whether FilmSimulationStudio may access files on a removable volume. Click **Allow**, otherwise the app cannot see your photos. You can change this later under Privacy & Security → Files & Folders. macOS may ask again after an update.

## Supported files and systems

| Files | |
|---|---|
| Pictures | Fujifilm HIF and JPEG |
| RAW | Fujifilm RAF, shown using the JPEG preview inside the file |
| Video | MOV |

| System | Status |
|---|---|
| macOS 13 or later | Main platform |
| Linux, Windows | Experimental, never tested with a real card. HIF photos cannot be shown at full resolution, because 100 % zoom needs the macOS helper |

## Known limitations

These points have not been tested on real hardware yet:

- how a camera behaves after photos were deleted from its card on a computer
- whether Google Photos accepts and displays the renamed HIF files and the RAF files
- whether X RAW Studio accepts RAF files with a corrected capture time
- time correction of very large videos
- the Develop view as part of this app: its command sequence was tried on an X-T5 with a separate test program, the app itself so far only with a simulated camera

These limits are known:

- **Verification cannot detect a failing destination drive.** The system may read a copy back from memory instead of from the disk. The check finds incomplete and wrong copies.
- **One backup is not enough.** Format a card only once a second copy exists on another drive.
- **The macOS app is not hardened and not notarised.**
- There are no automatic updates.

## Privacy

FilmSimulationStudio makes no network connections and collects no usage data. Your photos stay on your computer. The "Open Google Photos" button only opens the website in your browser.

## Build from source

You need Node.js 22 or later. On macOS you also need the Xcode command line tools (`xcode-select --install`) for the small helper that decodes HIF files.

```sh
git clone https://github.com/YoungFaithful/FilmSimulationStudio.git
cd FilmSimulationStudio
npm install
npm start        # run the app
npm test         # run the tests
npm run dist     # build the installer for your system into dist/
```

[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) explains how the app is built.

## Contributing

Bug reports and pull requests are welcome, see [CONTRIBUTING.md](CONTRIBUTING.md). Reports from real cameras and cards help most. Please report security problems as described in [SECURITY.md](SECURITY.md).

## Licence

[MIT](LICENSE). FilmSimulationStudio includes [ExifTool](https://exiftool.org) by Phil Harvey, which has [its own licence](https://exiftool.org/#license).

The film canister artwork and the app icon were generated with an AI image model. They contain no FUJIFILM logos. The names of the film simulations are trademarks of FUJIFILM and only describe which simulation is meant.

This is an independent project. It is not affiliated with, endorsed by or supported by FUJIFILM Corporation or Google. Their product names are trademarks of their owners.

## Kurz auf Deutsch

FilmSimulationStudio hilft beim Sichten und Importieren von Fotos einer Fujifilm-X-Kamera. Karte einlegen, die neuesten Fotos zuerst ansehen, mit `X` verwerfen oder mit `P` behalten und dann auf „Abschließen…“ klicken.

**Unabhängiges Projekt:** FilmSimulationStudio ist ein unabhängiges Open-Source-Projekt. Es steht in keiner Verbindung zur FUJIFILM Corporation und wird von ihr weder empfohlen noch unterstützt. FUJIFILM, X RAW STUDIO und die Namen der Filmsimulationen sind Marken ihrer jeweiligen Inhaber.

- **Vor Ihrer Bestätigung ändert sich auf der Karte nichts.** Die Markierungen liegen nur auf dem Computer.
- **Verworfene Fotos werden endgültig gelöscht**, aber erst, wenn alle Kopien geprüft sind. Auf Wunsch bleiben sie vorher 30 Tage auf dem Computer; das ist voreingestellt.
- **RAW-Dateien behaltener Fotos werden nur kopiert, wenn Sie sie mit `F` markieren.** Sonst bleiben sie auf der Karte.
- **Google Fotos:** Die App füllt einen Ordner. Diesen einmal auf photos.google.com in Chrome oder Edge unter „Ordner sichern“ auswählen.
- **Entwickeln in der Kamera (experimentell, nur Mac):** Eine per USB angeschlossene X-T5 entwickelt ihre RAF-Dateien neu. Nur mit der X-T5, inoffiziell und auf eigene Gefahr.
- **Erster Start auf dem Mac:** macOS blockiert die App zunächst, weil sie nicht von Apple beglaubigt ist. Unter Systemeinstellungen → Datenschutz & Sicherheit auf „Dennoch öffnen“ klicken und danach den Zugriff auf die Speicherkarte erlauben.

Die App erscheint auf einem deutschsprachigen System auf Deutsch. Bitte testen Sie sie zuerst mit einer Karte, deren Fotos auch anderswo gesichert sind.
