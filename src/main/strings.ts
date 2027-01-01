// Texts of native dialogs, menus and folder names. The interface itself has its own list in src/renderer/i18n.ts.
import type { CommandName } from '../shared/ipc.js';
import type { FolderSetting } from '../shared/types.js';

export interface Strings {
  folders: Record<FolderSetting, string>;
  deleteTitle(files: number): string;
  deleteDetail(facts: {
    photos: number; size: string; source: string; copies: number; /** All of them stay on this computer. */ kept: boolean; developed: number; raws: number;
  }): string;
  deleteConfirm: string;
  deleteOnly: string;
  cancel: string;
  damagedTitle: string;
  damagedMarks(file: string): string;
  damagedShifts(file: string): string;
  damagedLocations(file: string): string;
  damagedOther(files: string[]): string;
  damagedLooks(file: string): string;
  /** Suggested file name. */
  looksFile: string;
  file: string;
  edit: string;
  photo: string;
  /** Of the submenu. */
  location: string;
  view: string;
  window: string;
  help: string;
  /** Keys that have a sign on the Mac only. */
  keys: Record<'↩' | '↖' | '↘', string>;
  commands: Record<CommandName, string>;
}

const STRINGS: Record<'en' | 'de', Strings> = {
  en: {
    folders: { backupDir: 'Backup', uploadDir: 'For Google Photos', rejectsDir: 'Rejected', developDir: 'Developed' },
    deleteTitle: (files) => `Permanently delete ${files} ${files === 1 ? 'file' : 'files'} from the source?`,
    deleteDetail: ({ photos, size, source, copies, kept, developed, raws }) =>
      `${photos} ${photos === 1 ? 'photo' : 'photos'}, ${size}, from “${source}”.\n\n` +
      (raws ? `This includes ${raws === 1 ? '1 RAW file of a photo' : `${raws} RAW files of photos`} not marked “Keep RAW”. The pictures themselves stay. ` : '') +
      (copies ? `First ${copies} ${copies === 1 ? 'file is' : 'files are'} copied and verified. If any copy fails, nothing is deleted. ` : '') +
      (kept ? 'The files to be deleted stay on this computer for 30 days. '
        : developed ? 'Only photos with developed pictures stay on this computer for 30 days, no copy of the others is kept. ' : 'No copy of the dropped photos is kept. ') +
      'Deleting cannot be undone.',
    deleteConfirm: 'Copy and delete',
    deleteOnly: 'Delete',
    cancel: 'Cancel',
    damagedTitle: 'Some saved data could not be read',
    damagedMarks: (file) => `Your saved marks were reset. Photos you had marked appear unmarked again. The unreadable file was kept:\n${file}`,
    damagedShifts: (file) => `Your saved capture-time corrections were reset. The unreadable file was kept:\n${file}`,
    damagedLocations: (file) => `The locations you set or removed were reset; photos show the location the camera wrote. The unreadable file was kept:\n${file}`,
    damagedOther: (files) => `Your settings or the record of earlier copies and uploads were reset. Please check your folders; photos you already imported may be offered again. Unreadable files were kept:\n${files.join('\n')}`,
    damagedLooks: (file) => `Your saved looks could not be read, the list starts empty. The unreadable file was kept:\n${file}`,
    looksFile: 'FilmSimulationStudio looks',
    file: 'File', edit: 'Edit', photo: 'Photo', location: 'Location', view: 'View', window: 'Window', help: 'Help',
    keys: { '↩': 'Enter', '↖': 'Home', '↘': 'End' },
    commands: {
      open: 'Open card or folder…', changeSource: 'Close card or folder', eject: 'Eject card', importLooks: 'Import looks…', exportLooks: 'Export looks…',
      folders: 'Choose folders…', settings: 'Settings…', flow: 'What do you want to do?…', finish: 'Back up and clear card…', upload: 'Copy to the upload folder for Google Photos…', share: 'Drag to other apps…',
      undo: 'Undo', redo: 'Redo', selectAll: 'Select all', selectNone: 'Clear selection',
      toggleSelect: 'Select or deselect photo', copyLook: 'Copy look', pasteLook: 'Apply copied look to selection', saveLook: 'Save look…',
      resetLook: 'Reset to as shot', drop: 'Drop',
      keepRaw: 'Keep RAW', develop: 'Open in photo lab', developPhoto: 'Develop photo', developSelection: 'Develop selection with this look…',
      locationSet: 'Set location…', locationCopy: 'Copy location', locationPaste: 'Paste location', locationRemove: 'Remove location', locationReset: 'Back to the location in the file', noLocation: 'Only photos without location',
      shift: 'Correct capture time…', reveal: process.platform === 'darwin' ? 'Show in Finder' : process.platform === 'win32' ? 'Show in Explorer' : 'Show in folder', areaSelect: 'Select', areaLab: 'Photo lab', areaCamera: 'Camera',
      grid: 'Overview', single: 'Single photo', info: 'Capture data', recipes: 'Recipes', adjust: 'Adjust',
      library: 'Recipe library', previous: 'Previous photo', next: 'Next photo', newest: 'Newest photo',
      oldest: 'Oldest photo', zoomIn: 'Zoom in', zoomOut: 'Zoom out', zoomFit: 'Fit in window',
      zoomFull: '100 %', before: 'Show before', tour: 'Quick guide', help: 'Keyboard shortcuts',
      safety: 'Notes on camera safety', projectPage: 'Project page',
    },
  },
  de: {
    folders: { backupDir: 'Backup', uploadDir: 'Für Google Fotos', rejectsDir: 'Verworfen', developDir: 'Entwickelt' },
    deleteTitle: (files) => `${files} ${files === 1 ? 'Datei' : 'Dateien'} endgültig von der Quelle löschen?`,
    deleteDetail: ({ photos, size, source, copies, kept, developed, raws }) =>
      `${photos} ${photos === 1 ? 'Foto' : 'Fotos'}, ${size}, aus „${source}“.\n\n` +
      (raws ? `Darunter ${raws === 1 ? 'ist 1 RAW-Datei eines Fotos' : `sind ${raws} RAW-Dateien von Fotos`} ohne „RAW behalten“. Die Bilder selbst bleiben. ` : '') +
      (copies ? `Vorher ${copies === 1 ? 'wird 1 Datei' : `werden ${copies} Dateien`} kopiert und geprüft. Schlägt eine Kopie fehl, wird nichts gelöscht. ` : '') +
      (kept ? 'Die gelöschten Dateien bleiben 30 Tage auf diesem Computer. '
        : developed ? 'Nur Fotos mit entwickelten Bildern bleiben 30 Tage auf diesem Computer, von den anderen bleibt keine Kopie. ' : 'Von den verworfenen Fotos bleibt keine Kopie. ') +
      'Das Löschen lässt sich nicht rückgängig machen.',
    deleteConfirm: 'Kopieren und löschen',
    deleteOnly: 'Löschen',
    cancel: 'Abbrechen',
    damagedTitle: 'Gespeicherte Daten konnten nicht gelesen werden',
    damagedMarks: (file) => `Ihre gespeicherten Markierungen wurden zurückgesetzt. Bereits markierte Fotos erscheinen wieder ohne Markierung. Die unlesbare Datei wurde aufbewahrt:\n${file}`,
    damagedShifts: (file) => `Ihre gespeicherten Zeitkorrekturen wurden zurückgesetzt. Die unlesbare Datei wurde aufbewahrt:\n${file}`,
    damagedLocations: (file) => `Ihre gesetzten und entfernten Aufnahmeorte wurden zurückgesetzt; Fotos zeigen wieder den Ort, den die Kamera geschrieben hat. Die unlesbare Datei wurde aufbewahrt:\n${file}`,
    damagedOther: (files) => `Ihre Einstellungen oder das Verzeichnis früherer Kopien und Uploads wurden zurückgesetzt. Bitte prüfen Sie Ihre Ordner; bereits importierte Fotos werden eventuell erneut angeboten. Unlesbare Dateien wurden aufbewahrt:\n${files.join('\n')}`,
    damagedLooks: (file) => `Ihre gespeicherten Looks konnten nicht gelesen werden, die Liste beginnt leer. Die unlesbare Datei wurde aufbewahrt:\n${file}`,
    looksFile: 'FilmSimulationStudio Looks',
    file: 'Datei', edit: 'Bearbeiten', photo: 'Foto', location: 'Aufnahmeort', view: 'Darstellung', window: 'Fenster', help: 'Hilfe',
    keys: { '↩': 'Enter', '↖': 'Pos1', '↘': 'Ende' },
    commands: {
      open: 'Karte oder Ordner öffnen…', changeSource: 'Karte oder Ordner schließen', eject: 'Karte auswerfen', importLooks: 'Looks importieren…', exportLooks: 'Looks exportieren…',
      folders: 'Ordner wählen…', settings: 'Einstellungen…', flow: 'Was möchten Sie tun?…', finish: 'Sichern und Karte aufräumen…', upload: 'In den Upload-Ordner für Google Fotos kopieren…', share: 'In andere Programme ziehen…',
      undo: 'Widerrufen', redo: 'Wiederholen', selectAll: 'Alle auswählen', selectNone: 'Auswahl aufheben',
      toggleSelect: 'Foto aus- oder abwählen', copyLook: 'Look kopieren', pasteLook: 'Kopierten Look auf Auswahl anwenden', saveLook: 'Look sichern…',
      resetLook: 'Zurücksetzen wie aufgenommen', drop: 'Verwerfen',
      keepRaw: 'RAW behalten', develop: 'Im Fotolabor öffnen', developPhoto: 'Foto entwickeln', developSelection: 'Auswahl mit diesem Look entwickeln…',
      locationSet: 'Ort festlegen…', locationCopy: 'Ort kopieren', locationPaste: 'Ort einsetzen', locationRemove: 'Ort entfernen', locationReset: 'Zurück zum Ort in der Datei', noLocation: 'Nur Fotos ohne Aufnahmeort',
      shift: 'Aufnahmezeit korrigieren…', reveal: process.platform === 'darwin' ? 'Im Finder zeigen' : process.platform === 'win32' ? 'Im Explorer zeigen' : 'Im Ordner zeigen', areaSelect: 'Auswählen', areaLab: 'Fotolabor', areaCamera: 'Kamera',
      grid: 'Übersicht', single: 'Einzelbild', info: 'Aufnahmedaten', recipes: 'Rezepte', adjust: 'Anpassen',
      library: 'Rezept-Bibliothek', previous: 'Vorheriges Foto', next: 'Nächstes Foto', newest: 'Neuestes Foto',
      oldest: 'Ältestes Foto', zoomIn: 'Vergrößern', zoomOut: 'Verkleinern', zoomFit: 'Einpassen',
      zoomFull: '100 %', before: 'Vorher zeigen', tour: 'Kurze Einführung', help: 'Tastenkürzel',
      safety: 'Hinweise zur Kamera', projectPage: 'Projektseite',
    },
  },
};

/** @param locale BCP 47 tag */
const stringsFor = (locale: string) => (locale.toLowerCase().startsWith('de') ? STRINGS.de : STRINGS.en);

export { stringsFor };
