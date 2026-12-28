<img src="build/icon.png" width="96" alt="FilmSimulationStudio icon">

# FilmSimulationStudio

Sort through the photos on your Fujifilm X memory card quickly, copy the good ones to your computer, and only then clear the bad ones off the card.

FilmSimulationStudio is a free desktop app for photographers who shoot HIF or JPEG, with or without RAF. It shows the newest photos first, treats a picture and its RAW file as one photo, and can develop RAF files with an X-T5. Everything works with the mouse, and faster with keys. No photo on the card is changed or deleted until you confirm it.

> **Independent project.** FilmSimulationStudio is an independent open-source project. It is not affiliated with, endorsed by or supported by FUJIFILM Corporation. FUJIFILM, X RAW STUDIO and the names of film simulations are trademarks of their owners.

FilmSimulationStudio was called Fototresor until version 0.1.0. Your settings and marks are carried over the first time you start the new version, see the [changelog](CHANGELOG.md).

**Status: an early release.** macOS is the main platform. Linux and Windows are experimental. Please read [what has not been tested yet](#known-limitations) and make your first runs with a card whose photos are also stored somewhere else.

## Screenshots

These screenshots use a simulated camera. The developed castle in them is an earlier real render by an X-T5 with the same film simulation, not the exact result of the recipe shown.

| Select | Single photo |
|---|---|
| ![Overview with days, time groups and marks](docs/screenshots/grid.jpg) | ![Single photo with its developed version and the original](docs/screenshots/loupe.jpg) |
| **Back up and clear** | **Correct the capture time** |
| ![Summary before anything is copied or deleted](docs/screenshots/finish.jpg) | ![Correcting a camera clock that was wrong](docs/screenshots/time-correction.jpg) |
| **Photo lab** | **Recipe library** |
| ![RAW development with film simulations, light and colour next to a large picture](docs/screenshots/develop.jpg) | ![Shelf of film canisters with recipes](docs/screenshots/library.jpg) |

## Sponsors

<a href="https://www.rizm.de/de/careers"><img src="docs/sponsors/rizm.svg" alt="RIZM" width="180"></a>

**Premium sponsor: [RIZM](https://www.rizm.de/de/careers).** RIZM is looking for people who build. [See the open positions →](https://www.rizm.de/de/careers)

The RIZM logo is a trademark of its owner and is not covered by this project's licence.

## How it works

The first time, the app asks what you want to do and shows only that: sort out photos, develop with the camera, drag pictures into Google Photos, back up and clear the card. You can change this under Settings. Tabs at the top lead to the three areas, **Select**, **Photo lab** and **Camera**.

1. **Insert the card.** Use a card reader. If a card is already inserted when you start FilmSimulationStudio, it opens by itself. Otherwise pick it from the list, or open any folder.
2. **Look through and select.** The newest photos come first, grouped by day and by pauses between shots. Click the circle on a photo to select it. The bar at the bottom shows what you can do with the selection.
3. **Drop what you do not want.** All photos are kept, so there is nothing to mark for the good ones. "Drop" (`⌫`) greys a photo out. It only marks the photo: nothing is deleted before step 6. "Keep RAW" (`R`) backs up the RAW file too. The same button or key again takes it back; a photo you no longer drop has its "Keep RAW" again. Both buttons are in the bar at the bottom, and on a photo when you point at it.
4. **Develop** RAF files in the photo lab, if you like.
5. **Drag pictures out** into your browser or a folder, with the dashed field in the bar.
6. **Back up and clear…** A summary shows what will be copied where, and what will be deleted. You can switch off each part. Cancel is preselected. If anything is to be deleted, the system asks once more. Every copy is read back and compared with the original. Deleting is the last step.

What gets copied:

- **Every photo you did not drop is kept.**
- **The RAW file of a kept photo is copied only if you mark it with "Keep RAW".** Without the mark it simply stays on the card, and the summary tells you how many RAW files are not copied. A photo that exists only as RAW is always copied.
- **Developed pictures next to the original are copied too.** The app recognises the ones it saved itself. A picture you edited, such as `DSCF1234_edit.JPG`, is a photo of its own with its own marks.
- **Kept photos are never deleted from the card**, only dropped ones.
- The backup is sorted into day folders such as `2026/2026-05-10/`. Existing files are never overwritten.

## Keyboard

| Key | Action |
|---|---|
| `⌫` or `Delete` | Drop, or take it back. Only marks the photo |
| `R` | Keep RAW, or take it back |
| `S` | Select or deselect the photo |
| `T` | Correct capture time |
| `⌘ Z` / `⌘ ⇧ Z` | Undo / redo |
| `←` `→` | Previous / next photo |
| `↑` `↓` | Row up / down (grid) |
| `Home` / `End` | Newest / oldest photo |
| `⌘ Click`, `⇧ Click` | Select several photos, select a range |
| `⌘ A`, `Esc` | Select all, clear the selection |
| `⌘ 1`, `⌘ 2` | Select, Photo lab |
| `Enter`, `Esc` | Switch between single photo and grid |
| `Space` or `Z` | 100 % zoom, drag to pan (in the grid: open the photo) |
| Pinch, `⌘` + scroll | Zoom smoothly at the pointer, pan with two fingers (single photo, photo lab) |
| `+` `-` `0` | Zoom in, zoom out, fit (single photo, photo lab) |
| `I` | Capture data (single photo) |
| `D` | Open in the photo lab |
| `⌘ 3`, `⌘ 4` | Recipes, Adjust (photo lab) |
| `⌘ 5` | Camera area |
| `↑` `↓` | Step through recipes (photo lab) |
| `L` | Recipe library |
| `B` (hold) | Before / after (photo lab) |
| `⌘ Enter` | Back up and clear |
| `?` | Show these shortcuts |

On Linux and Windows, use `Ctrl` instead of `⌘`. The menu bar lists every function with its shortcut, also those of steps you have hidden. The single keys of hidden steps do nothing.

In the grid, `⌫` and `R` mean the photo with the frame. If it is part of your selection, they mean the whole selection, like the buttons in the bar. The buttons on a photo mean only that photo. In the single photo, keys and buttons always mean the photo you see. While a button, a slider or a field has the focus, these keys do nothing. Marking a selection also ends it. A message says what was marked, with an Undo button. `X` and `F`, the keys for this up to version 0.3.0, still work.

## What happens to your card, and when

- **Before you confirm, nothing that is on the card is changed or deleted.** Your marks are stored on the computer.
- **One exception adds files, and only if you choose it:** developed pictures can be saved on the card next to their original, as new files such as `DSCF2484_classic-chrome.HIF`. This is off at first. Existing files are never replaced. If the card is write-protected, too full or anything goes wrong, the picture goes to the folder on your computer and the app says so. If the card is pulled out while a picture is being written, an unfinished file may stay on it; the app removes it the next time you open the card.
- **Dropped photos are deleted permanently**, once you confirm the summary. They do not go to the trash, because on a memory card the trash would keep the space occupied.
- **Deleting starts only after every copy was verified.** If a single copy fails, nothing is deleted.
- **All or nothing per photo.** A photo is the picture, its RAW file and everything developed from it. If one of these files is write-protected or has changed, all of them stay and the app tells you. Only a card that fails in the middle of deleting could leave half a photo behind.
- **Safety copy for 30 days.** Dropped photos are first copied to a folder on your computer. The app clears them from there once 30 days have passed. This is on by default, and you can switch it off in the summary. Dropped photos with developed pictures on the card are always kept for the 30 days.
- **RAW files of kept photos** are deleted only if you tick "Also delete RAW files not marked 'Keep RAW'". RAW files are then kept only for photos marked "Keep RAW" and for developed photos, and the summary says how many are deleted. This is off every time you open the summary. RAW files that a developed picture on the card came from are spared.

To rule out any change at all, slide the card's write-protect switch to "Lock". Copying still works.

## If the camera clock was wrong

Click the small clock next to the date above the photos, or the time at the top of the single photo, and shift the capture time for one photo, a selection, a group, a day or all photos. The app sorts them by the corrected time at once. When you finish, the new time is written **into the copies**. The files on the card and the 30-day safety copies keep the original time. Copies you made earlier are not changed.

## Where a photo was taken

![Capture data of a photo with a location that was typed in](docs/screenshots/location.jpg)

Open "Info" in the single photo. You can type coordinates or paste a link from Google Maps, Apple Maps or OpenStreetMap. To give several photos the same location, copy it from one photo and select the others: the bar at the bottom then offers "Paste location to 3 photos". The right mouse button and the menu "Photo > Location" work for a selection too. "Remove" takes the location out, also the names of city and country if the photo has them. The files on the card and the 30-day safety copies stay as they are, so originals and developed pictures on the card can still contain a location you changed or removed. The change is written **into the copies** for backup, upload and dragging, and into newly developed pictures. A new location also replaces the old altitude and the old names of city and country in the copies. Copies you made earlier are not changed, but the summary of "Back up and clear…" counts them, and copies in the upload folder that are still exactly as the app made them can be replaced there. Copies you edited, tagged or commented in the Finder, and copies made with version 0.4.0 or earlier, are never replaced. Pictures already uploaded to Google Photos keep their earlier location; correct them in Google Photos.

To share photos without their location, switch on "Without location". For dragging, click the dashed field in the bar; for the upload folder, it is in the summary of "Back up and clear…". GPS tracks inside videos are neither read nor removed: a video with data recorded while filming counts as failed there, and as long as one copy fails, nothing is deleted from the card. Untick the videos to go on without them.

You can also search for a place or click on a map. If you want, the app also shows the name of the place next to a photo: that is off until you switch on "Show place names" under Settings. Map, search and names come from [OpenStreetMap](https://www.openstreetmap.org/copyright) over the internet, so the app asks you first, see [Privacy](#privacy). Without it, coordinates and links still work. Place names are only shown, not written into your photos.

## Google Photos

FilmSimulationStudio does not upload anything itself. There are two ways:

**Drag the pictures over.** Select photos, then drag the dashed field in the bar, for example "Drag out 3 pictures", into the browser window with Google Photos. Of each photo the newest developed picture is taken, otherwise the HIF or JPEG. RAW files come along only if you tick "with RAW". You find that box when you click the field, which also explains dragging, and in the bar when one of the photos exists only as RAW.

What you drag are verified copies, so nothing can happen to the photos on the card, and a corrected capture time or location is included. The app makes them as soon as you select photos and shows the progress on the field. They need free space on your computer, up to 8 GB at a time, and are removed when you quit. A click on the field, and the Settings, have the option **"Drag originals directly"**: faster and without copies, but if you drop the files in the Finder on the same card or in the Trash, they are **moved** off their place without this app asking. Originals and developed pictures on the card can also still contain a location you changed or removed. It is off at first.

**Or let your browser watch a folder:**

1. Open [photos.google.com](https://photos.google.com) in Chrome or Edge.
2. Add the folder **once** under "Back up folders". By default it is `Pictures/FilmSimulationStudio/For Google Photos`.
3. Keep the tab open while it uploads.

- `.HIF` copies in this folder are named `.HEIC`, because Google does not list `.HIF` as a supported format. The picture itself is unchanged, and you can switch this off.
- Google Drive for desktop no longer backs up to Google Photos, so that route does not work.
- Files you drag keep the name `.HIF`. If Google Photos refuses them, develop as JPEG or use the folder.
- FilmSimulationStudio cannot see whether an upload succeeded, and it never empties this folder. Rely on your backup, not on the upload folder.

## Photo lab: develop RAF files in the camera (experimental)

In the photo lab, your camera develops a RAF from the computer or card reader again, with another look. You get the camera's own film simulations, as JPEG or HEIF. macOS only.

![One photo of a castle, developed with twelve recipes one after another](docs/screenshots/recipes.gif)

*Not simulated: real in-camera renders of one RAF by an X-T5, with twelve recipes from the built-in library.*

1. Set the camera's USB mode to "USB RAW CONV./BACKUP RESTORE" and connect it by cable. It needs no card for this.
2. Quit Preview, Photos, Image Capture and X RAW Studio completely, with `⌘ Q`. Closing the window is not enough. They hold on to the camera.
3. Select photos and click "Develop 3 photos".

The panel at the right has two sides: **Recipes** tries a ready-made look with one click, and the arrow keys step through; **Adjust** has the single settings, grouped as film, light, colour, detail and output. The film simulations are small canisters; the name of the chosen one stands above them, the others say theirs when you point at them. A closed group shows its values in one line, and a dot when you changed something. Every change is rendered by the camera as a small preview, followed by a 100 % sample in the corner of the picture; click it to enlarge it. Pinch, or double-click the picture, to zoom into it; the zoom stays while you change the look. Double-click a slider to reset it. Select several photos in the filmstrip to give them all the same look, one after another. The result is shown right there.

You choose where the results go: into a folder on your computer, or on the card next to the original. There the name tells the look, for example `DSCF2484_classic-chrome.HIF`, and the app shows all versions as one photo.

- **Experimental, unofficial, at your own risk.** The commands are not documented by FUJIFILM. The app's camera connection has run on one X-T5 with firmware 4.31, in several sessions without an error: previews, full-size pictures and HEIF files. It developed one photo with all 26 library recipes as previews, and with six film simulations as previews and full-size pictures. Firmware 4.32 is accepted based on reports from other owners. The app refuses all other models and versions.
- The app sends only a short, fixed list of commands. Developing does not change camera settings or the custom settings C1 to C7. If anything unexpected happens, it stops and asks you to switch the camera off and on again.
- Only RAF files taken with an X-T5 in the format L 3:2 work, no HDR shots and no multiple exposures.
- HEIF is possible only with clarity 0 and sRGB. Dynamic range cannot be higher than the photo was taken with.

The recipe library holds 26 ready-made looks next to your own, each with the film canister of its film simulation. Try them on a photo, save them, or export yours as a file. "Send to camera…" opens the camera area, see below.

![A recipe with all its values](docs/screenshots/recipe.jpg)

## Camera: custom settings C1 to C7 (experimental)

In the camera area you see the seven custom settings of your X-T5 and keep them on the computer. Reading needs macOS and the same connection as the photo lab. Editing looks works without a camera.

- **Read camera** shows C1 to C7 with film simulation and values. Nothing is stored in the camera; to read them, the app switches it to each setting in turn and then back.
- **Back up all…** keeps all seven as a named set, which you can export and import as a file.
- **Save as my look:** drag a card to the left, or click its button. Your looks can be edited with the controls of the photo lab, also without a camera, and tried on a photo there. Recipes can be duplicated and then edited.
- **Write to the camera:** drag a look onto a card, or click it and choose C1 to C7. A table shows every value before and after. The app keeps a copy of the old setting first, reads back what it wrote, and offers to put the old state back.

**So far the app writes one value only: sharpness.** It is the only one that was written and put back on a real camera. The dialog names every other value that would change but is not written; you can set those in the camera menu. More will follow as they are tried.

- Experimental, unofficial, at your own risk. Tried on one X-T5 with firmware 4.31; everything else is refused, firmware 4.32 too.
- The app does not write to the custom setting the camera is on. Choose another one in the camera menu and read again.
- Before writing, the app also saves the camera's settings file in its data folder. It contains the serial number and the Wi-Fi password of the camera. It stays on your computer, readable only by you, and is not part of an export. Settings has a button to delete these files.
- Image size, image quality, lens optimizer and colour space are shown and backed up, but never written.
- If "AUTO UPDATE CUSTOM SETTING" is off in the camera menu, a written value may be lost when the camera is switched off. Do not turn a dial or use the menu while the app writes.
- If the camera holds another value than expected, the app writes nothing more until you have switched the camera off and on.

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
| Linux, Windows | Experimental, never tried by hand and never with a real card. HIF photos cannot be shown at full resolution, because 100 % zoom needs the macOS helper |

## Known limitations

These points have not been tested on real hardware yet:

- how a camera behaves after photos were deleted from its card on a computer
- saving developed pictures to a real memory card, and dragging pictures out from one. Both were tried only with disk images and in simulation
- dropping pictures into Google Photos: it may not accept `.HIF` files. Nor is it known whether it accepts the copies renamed to `.HEIC` and the RAF files
- correcting the time or location of very large videos, and removing the location from videos of a real camera
- whether Google Photos shows a location that this app wrote, or none after it was removed
- the photo lab with more than one camera: it has run on a single X-T5 of one owner, with firmware 4.31
- the interface since version 0.4.0 together with a real camera: so far it has run only with a simulated one
- the camera area with a real camera: reading and writing sharpness were tried with a separate test program, the app itself has run only with a simulated camera
- whether the camera shows developed pictures that were saved on the card next to the original. Probably not, because of their names; the originals are not affected

These limits are known:

- **GPS tracks inside videos are neither read nor removed.** "Without location" removes the location that stands in the file for the whole video. Action cameras, phones and drones can also record the way they took. If the app notices such data, it reports that the location could not be removed and does not hand out the copy; it may not notice every kind.
- **Verification cannot detect a failing destination drive.** The system may read a copy back from memory instead of from the disk. The check finds incomplete and wrong copies.
- **One backup is not enough.** Format a card only once a second copy exists on another drive.
- **The macOS app is not hardened and not notarised.**
- There are no automatic updates.

## Privacy

FilmSimulationStudio works offline and collects no usage data. Your photos stay on your computer. The one exception needs your permission: if you switch on the map and place search, servers of OpenStreetMap receive the piece of the map you are looking at, so also the area around the photo on the screen, and the words you search for. Only if you also switch on "Show place names" do they receive the coordinates of the photo on the screen, rounded to about 100 metres. While the map is on, the app also fetches a small settings file of this project from GitHub, at most once a day and only when you use the map or the search. With it a map service can be switched off or moved to another server of OpenStreetMap without an update; it cannot send you to any other server. The servers also see your IP address, as with any internet connection. Photos, file names and capture times are never sent. The app keeps the squares of the map, search results and place names on your computer, so that it does not ask twice. Switching the map or the place names off under Settings deletes them. If you run your own map servers, you can name them in a file, see [Architecture](docs/ARCHITECTURE.md#maps); the app then shows their names wherever it says who receives something. The "Open Google Photos" button only opens the website in your browser.

Before the app writes a custom setting, it saves the settings file of your camera in its own data folder. This file contains the camera's serial number and a Wi-Fi password. It never leaves your computer, is not part of any export, and can be deleted under Settings with "Delete camera settings files".

## Build from source

You need Node.js 22.18 or later. On macOS you also need the Xcode command line tools (`xcode-select --install`) for the small helper that decodes HIF files.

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

The icons of the interface are [Material Design Icons](https://pictogrammers.com/library/mdi/) by the Pictogrammers, under the [Apache License 2.0](THIRD-PARTY-NOTICES.md). The licence is also part of the app, in its resources folder.

The film canister artwork and the app icon were generated with an AI image model. They contain no FUJIFILM logos. The names of the film simulations are trademarks of FUJIFILM and only describe which simulation is meant.

This is an independent project. It is not affiliated with, endorsed by or supported by FUJIFILM Corporation or Google. Their product names are trademarks of their owners.

Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), available under the Open Database License. Maps and place names come from the servers of the OpenStreetMap Foundation, which are paid for by donations. If something on the map is wrong, you can [report it](https://www.openstreetmap.org/fixthemap).

## Kurz auf Deutsch

FilmSimulationStudio hilft beim Sichten und Importieren von Fotos einer Fujifilm-X-Kamera. Karte einlegen, die neuesten Fotos zuerst ansehen, unerwünschte Fotos verwerfen, im Fotolabor entwickeln, in Google Fotos ziehen oder mit „Sichern und aufräumen…“ auf den Computer kopieren. Alles geht mit der Maus.

**Unabhängiges Projekt:** FilmSimulationStudio ist ein unabhängiges Open-Source-Projekt. Es steht in keiner Verbindung zur FUJIFILM Corporation und wird von ihr weder empfohlen noch unterstützt. FUJIFILM, X RAW STUDIO und die Namen der Filmsimulationen sind Marken ihrer jeweiligen Inhaber.

- **Vor Ihrer Bestätigung wird auf der Karte nichts verändert oder gelöscht.** Die Markierungen liegen nur auf dem Computer. Nur wenn Sie es so einstellen, kommen entwickelte Bilder als neue Dateien neben das Original auf die Karte.
- **Alle Fotos bleiben, außer Sie verwerfen sie.** „Verwerfen“ markiert nur. **Verworfene Fotos werden endgültig gelöscht**, wenn Sie „Sichern und aufräumen…“ bestätigen, und erst, wenn alle Kopien geprüft sind. Auf Wunsch bleiben sie vorher 30 Tage auf dem Computer; das ist voreingestellt.
- **RAW-Dateien behaltener Fotos werden nur kopiert, wenn Sie sie mit „RAW behalten“ markieren.** Sonst bleiben sie auf der Karte.
- **Eigene bearbeitete Bilder** wie `DSCF1234_edit.JPG` sind eigene Fotos mit eigenen Markierungen. Zum Original gehören nur Bilder, die die App selbst entwickelt hat.
- **Google Fotos:** Ausgewählte Bilder lassen sich direkt ins Browserfenster ziehen. Gezogen werden geprüfte Kopien, die Fotos auf der Karte bleiben, wo sie sind. Wer „Originale direkt ziehen“ einschaltet, sollte die Dateien nicht im Finder auf derselben Karte oder im Papierkorb ablegen: Dann werden sie verschoben. Oder die App füllt einen Ordner. Diesen einmal auf photos.google.com in Chrome oder Edge unter „Ordner sichern“ auswählen.
- **Aufnahmeort:** Unter „Info“ oder im Menü „Foto > Aufnahmeort“ festlegen, ändern, kopieren oder entfernen, auch für mehrere Fotos. Der Ort steht nur in den Kopien, nie auf der Speicherkarte. Karte und Ortssuche kommen von OpenStreetMap und werden erst nach Ihrer Zustimmung geladen; dann holt die App auch höchstens einmal am Tag eine kleine Einstellungsdatei dieses Projekts von GitHub. Ortsnamen zu Ihren Fotos haben einen eigenen Schalter und sind zunächst aus. „Ohne Aufnahmeort“ entfernt den Ort aus den Kopien, die Sie weitergeben; GPS-Spuren in Videos werden weder gelesen noch entfernt. Originale und entwickelte Bilder auf der Karte können noch einen Ort enthalten, den Sie geändert oder entfernt haben.
- **Fotolabor (experimentell, nur Mac):** Eine per USB angeschlossene X-T5 entwickelt ihre RAF-Dateien neu. Bisher an einer einzigen Kamera mit Firmware 4.31 erprobt, dort ohne Fehler, auch mit allen 26 Rezepten der Bibliothek als Vorschau. Nur mit der X-T5, inoffiziell und auf eigene Gefahr.
- **Kamera (experimentell, nur Mac):** Zeigt die Benutzereinstellungen C1 bis C7 einer X-T5 mit Firmware 4.31, sichert sie auf dem Computer und macht daraus eigene Looks. Geschrieben wird bisher nur die Schärfe, alles andere wurde noch an keiner echten Kamera erprobt.
- **Erster Start auf dem Mac:** macOS blockiert die App zunächst, weil sie nicht von Apple beglaubigt ist. Unter Systemeinstellungen → Datenschutz & Sicherheit auf „Dennoch öffnen“ klicken und danach den Zugriff auf die Speicherkarte erlauben.

Die App erscheint auf einem deutschsprachigen System auf Deutsch. Bitte testen Sie sie zuerst mit einer Karte, deren Fotos auch anderswo gesichert sind.
