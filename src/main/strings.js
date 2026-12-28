'use strict';

// Texts of native dialogs, menus and folder names. The interface itself has its own list in src/renderer/i18n.js.
const STRINGS = {
  en: {
    folders: { backupDir: 'Backup', uploadDir: 'For Google Photos', editDir: 'To develop', rejectsDir: 'Rejected', developDir: 'Developed' },
    deleteTitle: (files) => `Permanently delete ${files} ${files === 1 ? 'file' : 'files'} from the source?`,
    deleteDetail: ({ photos, size, source, copies, kept, raws }) =>
      `${photos} ${photos === 1 ? 'photo' : 'photos'}, ${size}, from “${source}”.\n\n` +
      (raws ? `This includes ${raws === 1 ? '1 RAW file of a photo' : `${raws} RAW files of photos`} you are keeping. ` : '') +
      (copies ? `First ${copies} ${copies === 1 ? 'file is' : 'files are'} copied and verified. If any copy fails, nothing is deleted. ` : '') +
      (kept ? 'The files to be deleted stay on this computer for 30 days. ' : 'No copy of the rejected photos is kept. ') +
      'Deleting cannot be undone.',
    deleteConfirm: 'Copy and delete',
    deleteOnly: 'Delete',
    cancel: 'Cancel',
    damagedTitle: 'Some saved data could not be read',
    damagedMarks: (file) => `Your saved marks were reset. Photos you had marked appear unmarked again. The unreadable file was kept:\n${file}`,
    damagedShifts: (file) => `Your saved capture-time corrections were reset. The unreadable file was kept:\n${file}`,
    damagedOther: (files) => `Your settings or the record of earlier copies and uploads were reset. Please check your folders; photos you already imported may be offered again. Unreadable files were kept:\n${files.join('\n')}`,
    damagedLooks: (file) => `Your saved looks could not be read, the list starts empty. The unreadable file was kept:\n${file}`,
    develop: 'Develop', library: 'Recipe library', looksFile: 'FilmSimulationStudio looks',
    file: 'File', view: 'View', window: 'Window', help: 'Help',
    openFolder: 'Open folder…', shiftTime: 'Adjust capture time…', finish: 'Finish…', shortcuts: 'Keyboard shortcuts',
  },
  de: {
    folders: { backupDir: 'Backup', uploadDir: 'Für Google Fotos', editDir: 'Zu entwickeln', rejectsDir: 'Verworfen', developDir: 'Entwickelt' },
    deleteTitle: (files) => `${files} ${files === 1 ? 'Datei' : 'Dateien'} endgültig von der Quelle löschen?`,
    deleteDetail: ({ photos, size, source, copies, kept, raws }) =>
      `${photos} ${photos === 1 ? 'Foto' : 'Fotos'}, ${size}, aus „${source}“.\n\n` +
      (raws ? `Darunter ${raws === 1 ? 'ist 1 RAW-Datei eines Fotos, das' : `sind ${raws} RAW-Dateien von Fotos, die`} Sie behalten. ` : '') +
      (copies ? `Vorher ${copies === 1 ? 'wird 1 Datei' : `werden ${copies} Dateien`} kopiert und geprüft. Schlägt eine Kopie fehl, wird nichts gelöscht. ` : '') +
      (kept ? 'Die gelöschten Dateien bleiben 30 Tage auf diesem Computer. ' : 'Von den verworfenen Fotos bleibt keine Kopie. ') +
      'Das Löschen lässt sich nicht rückgängig machen.',
    deleteConfirm: 'Kopieren und löschen',
    deleteOnly: 'Löschen',
    cancel: 'Abbrechen',
    damagedTitle: 'Gespeicherte Daten konnten nicht gelesen werden',
    damagedMarks: (file) => `Ihre gespeicherten Markierungen wurden zurückgesetzt. Bereits markierte Fotos erscheinen wieder ohne Markierung. Die unlesbare Datei wurde aufbewahrt:\n${file}`,
    damagedShifts: (file) => `Ihre gespeicherten Zeitkorrekturen wurden zurückgesetzt. Die unlesbare Datei wurde aufbewahrt:\n${file}`,
    damagedOther: (files) => `Ihre Einstellungen oder das Verzeichnis früherer Kopien und Uploads wurden zurückgesetzt. Bitte prüfen Sie Ihre Ordner; bereits importierte Fotos werden eventuell erneut angeboten. Unlesbare Dateien wurden aufbewahrt:\n${files.join('\n')}`,
    damagedLooks: (file) => `Ihre gespeicherten Looks konnten nicht gelesen werden, die Liste beginnt leer. Die unlesbare Datei wurde aufbewahrt:\n${file}`,
    develop: 'Entwickeln', library: 'Rezept-Bibliothek', looksFile: 'FilmSimulationStudio Looks',
    file: 'Datei', view: 'Darstellung', window: 'Fenster', help: 'Hilfe',
    openFolder: 'Ordner öffnen…', shiftTime: 'Aufnahmezeit anpassen…', finish: 'Abschließen…', shortcuts: 'Tastenkürzel',
  },
};

/** @param {string} locale BCP 47 tag */
const stringsFor = (locale) => (locale.toLowerCase().startsWith('de') ? STRINGS.de : STRINGS.en);

module.exports = { stringsFor };
