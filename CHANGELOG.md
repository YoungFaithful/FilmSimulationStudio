# Changelog

## 0.6.0 – 2027-01-01

A third area, "Camera", reads, keeps, changes and writes the custom settings C1 to C7 of an X-T5. The photo lab got a histogram.

**New area "Camera": the custom settings C1 to C7 of an X-T5** (experimental, macOS, firmware 4.31):

- "Read camera" shows all seven with film simulation and values. "Back up all…" keeps them as a named set, with export and import.
- A library on the computer: your looks, the same list as in the photo lab, the recipes and the backups. A look saved from a custom setting appears in the photo lab too. Looks can be created and edited without a camera, with the controls of the photo lab.
- Drag a camera setting to the library to keep it as a look, or a look onto a camera setting to write it. Buttons do the same.
- A custom setting and a look of the same name are compared: "differs from the look" on the row, and "Compare…" shows where, and takes the camera into the look or writes the look to the camera.
- "Edit…" on an open custom setting changes it in place, name included: the controls of the photo lab with what the camera holds, then the same table before anything is written. Only what you changed goes on.
- Before writing, a table shows every value before and after. A copy of the old setting is kept, everything is read back, and "Put back…" writes the old state again.
- **Everything but clarity is written**, the name too, also into the custom setting the camera is on. Each value was written once on a real X-T5 (firmware 4.31), read back, seen in the camera menu, kept through switching off and on, and put back. The camera refused clarity, so the dialog names it as not written.
- "Send to camera…" in the recipe library now leads there.

New in the photo lab: a histogram of the picture shown, in the group "Light"; the names of the film simulations below their canisters. The filmstrip is hidden until you switch it on with "Filmstrip" above the picture; the arrow keys go through the photos either way.

New: "Eject card" next to the name of the card and in the File menu, at any time, not only after backing up.

Changed: a card opens with the photos that are not dropped, and a dropped photo leaves the view; "Dropped" and "All" show it again. Dropping the photo in front of you goes on to the next photo at the right.

Known limits: the app itself has run only with a simulated camera; the real camera was tried with the separate test program. A colour temperature that is not one of the app's 31 steps (the camera has 10 K steps) cannot be written. Custom settings without a name were not tried.

## 0.5.0 – 2026-12-28

You can see, set, change and remove where a photo was taken. It is written only into the copies; the card is never touched.

New:

- **Where a photo was taken.** The capture data of a photo show its location. You can set, change, copy, paste and remove it for one photo or a selection: under "Info", with the right mouse button or in the menu "Photo > Location". While a location is copied, the bar offers "Paste location to 3 photos" for a selection. Type or paste coordinates or a link from Google Maps, Apple Maps or OpenStreetMap. The card is never changed; the location is written into the copies for backup, upload and dragging, and into newly developed pictures.
- **Map and place search from OpenStreetMap** (off until you agree, on all systems): search for a place or click on the map. The app says beforehand what is sent: the piece of the map you look at and the words you search for, never photos, file names or capture times. You can switch it off in the settings. While the map is on, the app also fetches a small settings file of this project from GitHub (`map-services.json`), at most once a day, with which a map service can be switched off or changed without an update.
- **Show place names** next to photos: a switch of its own in the settings, off at first, because it sends the position of the photo, rounded to about 100 m. The names are only shown, not written into photos.
- **Without location:** an option in the explanation of the drag field and for the upload folder removes the location from the copies you share. A video with data recorded while filming, which can hold a GPS track, cannot be cleaned: it counts as failed and is not handed out.
- **Pictures developed or uploaded before** you changed or removed a location: copies of developed pictures always get the current one, and the summary says which earlier uploads still have the old one. Copies that are still exactly as the app wrote them can be replaced in the upload folder, checked by their SHA-256 right before; copies made with 0.4.0 or earlier, and copies with tags or comments from the Finder, are left alone; what is already in Google Photos has to be corrected in Google Photos.
- A small pin marks photos with a location. "View > Only photos without location" shows the others.

Changed:

- `R` now means "Keep RAW" and nothing else. In the photo lab, `⌘ 3` shows the recipes and `⌘ 4` the settings.
- The bar in the single photo says what it is about: "Drag out this photo", "Back up and clear card…".
- The capture data of photos you opened with an earlier version are read once more, to find their location.
- If a location cannot be written into a copy, that copy counts as failed and nothing is deleted, as with a corrected capture time.

Limits:

- GPS tracks inside videos are neither read nor removed.
- Originals and developed pictures on the card can still contain a location you changed or removed. That matters if you switch on "Drag originals directly" or copy files from the card yourself.
- Short map links (`maps.app.goo.gl`) are not opened. Paste the long address instead.
- Not tried with a real card, with real videos or with Google Photos yet.

## 0.4.0 – 2026-12-28

A simpler interface with the same functions, and a simpler way to sort out photos.

**Every photo is kept unless you drop it:**

- "Drop" (`⌫` or `Delete`) greys a photo out, "Keep RAW" (`R`) takes its RAW file along. The same button or key again takes it back, and a photo that is no longer dropped has its "Keep RAW" again. Both also appear on a photo in the overview when you point at it.
- "Drop" only marks a photo. Nothing is deleted from the card until you confirm "Back up and clear…".
- "Keep", "Unreviewed" and "Clear mark" are gone, there is nothing left to mark for a photo you like. The arrow keys only move from photo to photo.
- **What is copied and deleted for a given mark is unchanged.** Your existing marks stay valid: "Keep" is now simply kept, "Reject" is "Dropped", "RAW" is "Keep RAW".
- The summary says how many RAW files are not copied, and how many would be deleted with "Also delete RAW files not marked 'Keep RAW'".

**Simpler screens:**

- **Overview:** one line above the photos instead of two toolbars. Filters appear only when they separate photos, for example "Dropped" once there is a dropped photo. File names show on hover and on selected photos. File types are named only where a photo differs from the others.
- **Wrong camera clock:** the small clock next to each date, or a click on the time in the single photo.
- **Bar at the bottom:** almost empty until you select something, then only what fits these photos, with one filled button for the next step. "Back up and clear…" is always there. The "…" menu is gone.
- **Single photo:** arrows and the circle for selecting are on the picture, film and exposure in the bar.
- **Photo lab:** the picture is larger. One panel at the right shows either Recipes or Adjust, with the settings grouped as Film, Light, Colour, Detail and Output. The film simulations are two rows of small canisters. Closed groups say their values in one line, and the app remembers which are open. The 100 % window is a small sample in the corner that grows with a click. The line above the picture mentions the camera only while there is something to wait for.
- **New icons** from one set, the Material Design Icons: Settings is a gear, the photo lab a flask, recipes an open book.
- **Dialogs** with shorter texts. The pause that starts a new group is now chosen in the settings.
- "With RAW" for dragging is asked where it matters: in the explanation of the drag field, and in the bar when a photo is only a RAW file.

**What behaves differently:**

- The app no longer moves on to the next photo by itself after a mark.
- Any mark on a selection ends the selection, not only some of them.
- Messages appear above the bar at the bottom and no longer cover the photos at the top. Correcting the capture time can be undone there too.
- The Help button opens Help: short tips, then the keys and the introduction. Hints on the screen disappear once you have used the function.
- The keys for marking do nothing while a button, a slider or a field has the focus.
- On Windows and Linux, where the camera cannot develop, "Back up and clear…" is the filled button.

Known limits, as in 0.3.0:

- Saving to and dragging from a real memory card, and dropping into Google Photos, have only been tried with disk images or in simulation.
- Google Photos may not accept `.HIF` files. If it refuses them, develop as JPEG or use the upload folder.
- The Windows and Linux builds have not been tried by hand.
- The simplified interface has not been used with a real camera yet, only with a simulated one.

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
