# Changelog

## Unreleased

New:

- **Where a photo was taken.** The capture data of a photo show its location. You can set, change, copy, paste and remove it for one photo or a selection: under "Info" or in the menu "Photo > Location". Type or paste coordinates or a link from Google Maps or Apple Maps. The card is never changed; the location is written into the copies for backup, upload and dragging, and into newly developed pictures.
- **Maps, place search and place names from Apple** (macOS only, off until you agree): search for a place or click on the map. The app says beforehand what is sent to Apple, and you can switch it off in the settings.
- **Without location:** an option for dragging and for the upload folder removes the location from the copies you share.
- A small pin marks photos with a location. "View > Only photos without location" shows the others.

Changed:

- The capture data of photos you opened with an earlier version are read once more, to find their location.
- If a location cannot be written into a copy, that copy counts as failed and nothing is deleted, as with a corrected capture time.

## 0.3.0 – 2026-12-28

New:

- **Two areas, Select and Photo lab**, as large tabs. Everything works with buttons and the mouse; keys are an extra. The menu bar and the right mouse button offer every function.
- **Select photos with the circle on each photo**, all or a range. A bar at the bottom shows what you can do with the selection: keep, reject, develop, drag out, back up. A click elsewhere no longer ends the selection.
- **Your steps:** at the first start the app asks what you want to do and shows only that. A short tour explains it. Both can be opened again. After an update the question comes once, with all steps ticked.
- **Recipe list in the photo lab**: one click tries a recipe on the photo, arrows step through.
- **Developed pictures next to the original** (off at first): with the look in the name, for example `DSCF2484_classic-chrome.HIF`. The app only adds a new file and never changes an existing one. If it cannot, the picture goes to the folder on the computer and you are told why.
- **Versions**: developed pictures belong to their photo. You see them large in the app, and they are kept, rejected, backed up and deleted together with it. Only pictures the app saved itself count. Your own `DSCF1234_edit.JPG` stays a photo of its own, as before.
- **Drag selected pictures** into Google Photos or the Finder. The app hands out verified copies with the corrected capture time and shows how far they are. "Drag originals directly" is an option with a warning: the Finder can move those files off the card.
- **Save as…** when a developed picture can be saved neither on the card nor in the folder, so that no work is lost. "1 unsaved picture" stays in the bar at the top until you save or discard it. If only the corrected capture time cannot be written, you can save the picture without it.
- **Smooth zoom** in the photo lab and in the single-photo view: pinch on the trackpad or `⌘` + scroll zooms at the pointer (up to 400 %), two fingers or dragging move the picture, `+`, `-` and `0` zoom by keyboard. In the photo lab a double-click switches between the whole photo and 100 %, and the zoom stays while you change the look.
- **Hidden steps stay in the menu bar**, including dragging and the upload folder. Their single keys do nothing.

Changed:

- Keep, Reject, RAW and Clear always say which photos were marked, with an Undo button. With the keys the photo with the frame is meant, unless it is part of the selection.
- In the photo lab, `Esc` leaves the zoom first and then the view.
- "Finish…" is now called "Back up and clear…".
- The hand-off to X RAW Studio is gone. Your "To develop" folder and its files stay where they are. RAW files marked for it earlier are still protected from "Also delete RAW files".
- A rejected photo with developed pictures on the card is always kept on the computer for 30 days, even if you switched that off for the others.
- The upload folder gets the newest developed picture in place of the original.
- The message about programs that hold the camera says that they have to be quit completely.
- The app's own connection has now run on a real X-T5 with firmware 4.31: one camera of one owner, several sessions, no error. It developed one photo with all 26 library recipes as previews, and with six film simulations as previews and full-size pictures. It stays experimental and unofficial, for the X-T5 only and at your own risk. Firmware 4.32 is accepted based on reports from other owners.

Under the hood:

- The code base is now TypeScript; no change in behaviour.
- Fixed: the settings showed `rejectsDirHint` in place of the text for the folder of rejected photos.

Known limits:

- Saving to and dragging from a real memory card, and dropping into Google Photos, have only been tried with disk images or in simulation.
- Google Photos may not accept `.HIF` files. If it refuses them, develop as JPEG or use the upload folder.
- The Windows and Linux builds have not been tried by hand.

## 0.2.0 – 2026-12-28

New:

- **Develop** (`D`, macOS, experimental): an X-T5 connected by USB develops RAF files again with another look. With camera previews, a 100 % window, looks for several photos at once, and JPEG or HEIF as the result.
- **Recipe library** (`L`): 26 original recipes to try on your photos.
- **Saved looks**: keep your own looks, and export or import them as a file.
- Film canister artwork for all twelve film simulations, and a new app icon.

Please read before you use Develop:

- It is experimental and unofficial, not affiliated with, endorsed by or supported by FUJIFILM. Use it at your own risk.
- The commands were proven on one X-T5 with firmware 4.31, using a separate test program. The app's own connection to the camera has so far run only against a simulated camera.
- "Send to camera" is a disabled placeholder. The app cannot write looks to the camera.

Credits: the canister artwork and the app icon were generated with an AI image model and contain no FUJIFILM logos. The names of the film simulations are trademarks of FUJIFILM, used only to describe them.

## 0.1.1

- Renamed from Fototresor to FilmSimulationStudio. The app works as before.
- On the first start, settings, marks, history, time corrections and copy records of version 0.1.0 are copied over once. The old data stays where it is.
- The default destination folders are now in `Pictures/FilmSimulationStudio`. Folders you chose yourself stay selected. If you used the default folders of 0.1.0, your files stay where they are, but rejected photos in the old folder are no longer cleared after 30 days. To keep using the old folders, select them in the summary with "Change…".

## 0.1.0

- First release.
