'use strict';

// Texts of native dialogs, menus and folder names. The interface itself has its own list in src/renderer/i18n.js.
const STRINGS = {
  en: {
    folders: { backupDir: 'Backup', uploadDir: 'For Google Photos', editDir: 'To develop', rejectsDir: 'Rejected' },
    deleteTitle: (files) => `Permanently delete ${files} ${files === 1 ? 'file' : 'files'} from the source?`,
    deleteDetail: ({ photos, size, source, copies, kept }) =>
      `${photos} ${photos === 1 ? 'photo' : 'photos'}, ${size}, from “${source}”.\n\n` +
      (copies ? `First ${copies} ${copies === 1 ? 'file is' : 'files are'} copied and verified. If any copy fails, nothing is deleted. ` : '') +
      (kept ? 'The files to be deleted stay on this computer for 30 days. ' : 'No copy of the rejected photos is kept. ') +
      'Deleting cannot be undone.',
    deleteConfirm: 'Copy and delete',
    deleteOnly: 'Delete',
    cancel: 'Cancel',
    file: 'File', view: 'View', window: 'Window', help: 'Help',
    openFolder: 'Open folder…', shiftTime: 'Adjust capture time…', finish: 'Finish…', shortcuts: 'Keyboard shortcuts',
  },
  de: {
    folders: { backupDir: 'Backup', uploadDir: 'Für Google Fotos', editDir: 'Zu entwickeln', rejectsDir: 'Verworfen' },
    deleteTitle: (files) => `${files} ${files === 1 ? 'Datei' : 'Dateien'} endgültig von der Quelle löschen?`,
    deleteDetail: ({ photos, size, source, copies, kept }) =>
      `${photos} ${photos === 1 ? 'Foto' : 'Fotos'}, ${size}, aus „${source}“.\n\n` +
      (copies ? `Vorher ${copies === 1 ? 'wird 1 Datei' : `werden ${copies} Dateien`} kopiert und geprüft. Schlägt eine Kopie fehl, wird nichts gelöscht. ` : '') +
      (kept ? 'Die gelöschten Dateien bleiben 30 Tage auf diesem Computer. ' : 'Von den verworfenen Fotos bleibt keine Kopie. ') +
      'Das Löschen lässt sich nicht rückgängig machen.',
    deleteConfirm: 'Kopieren und löschen',
    deleteOnly: 'Löschen',
    cancel: 'Abbrechen',
    file: 'Datei', view: 'Darstellung', window: 'Fenster', help: 'Hilfe',
    openFolder: 'Ordner öffnen…', shiftTime: 'Aufnahmezeit anpassen…', finish: 'Abschließen…', shortcuts: 'Tastenkürzel',
  },
};

/** @param {string} locale BCP 47 tag */
const stringsFor = (locale) => (locale.toLowerCase().startsWith('de') ? STRINGS.de : STRINGS.en);

module.exports = { stringsFor };
