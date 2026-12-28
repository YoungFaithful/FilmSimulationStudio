// Strings about the place a photo was taken; part of the dictionaries in i18n.ts.
import type { ParseProblem } from '../core/location.mjs';
import type { MapsProblem } from '../shared/types.js';

const photos = (count: number) => (count === 1 ? '1 Foto' : `${count} Fotos`);
const photosEn = (count: number) => (count === 1 ? '1 photo' : `${count} photos`);

export const de: typeof en = {
  // Details
  location: 'Aufnahmeort', locationNone: 'Kein Aufnahmeort', locationRemoved: 'Entfernt, nur in den Kopien', locationEdited: 'Von Ihnen festgelegt, nur in den Kopien',
  locationPlace: 'Ort', locationCoordinates: 'Koordinaten',
  locationSet: 'Festlegen…', locationChange: 'Ändern…', locationCopy: 'Kopieren', locationPaste: 'Einsetzen', locationRemove: 'Entfernen', locationReset: 'Zurücksetzen',
  locationResetHint: 'Zurück zum Ort in der Datei', locationCopyHint: 'Ort dieses Fotos merken, um ihn bei anderen einzusetzen', locationPasteHint: 'Kopierten Ort einsetzen', locationPasteTo: (count) => `Ort bei ${photos(count)} einsetzen`, locationRemoveHint: 'Die Kopien erhalten keinen Ort',
  locationAt: (where: string) => `Ort: ${where}`,
  // Messages
  locationSetDone: (count) => `Ort festgelegt · ${photos(count)}`, locationRemoveDone: (count) => `Ort entfernt · ${photos(count)}`, locationResetDone: (count) => `Ort zurückgesetzt · ${photos(count)}`,
  locationCopied: 'Ort kopiert', locationFailed: 'Der Ort konnte nicht geändert werden.', undoFailed: 'Das ließ sich nicht rückgängig machen oder wiederholen.',
  onlyNoLocation: 'Nur Fotos ohne Aufnahmeort',
  // Dialog
  locationTitle: 'Aufnahmeort', locationLead: (count) => (count === 1 ? 'Für dieses Foto' : `Für ${photos(count)}`),
  locationField: 'Koordinaten oder Kartenlink', locationFieldOnline: 'Ort suchen, Koordinaten oder Kartenlink',
  locationExample: 'Zum Beispiel 52,5163, 13,3777 oder ein Link aus Google Maps oder Apple Karten', locationExampleOnline: 'Oder auf die Karte klicken.', locationFound: 'Auf die Karte klicken, um die Nadel zu setzen',
  locationApply: (count) => (count > 1 ? `Für ${photos(count)} übernehmen` : 'Übernehmen'), search: 'Suchen', searching: 'Suche läuft…',
  locationNote: 'Die Speicherkarte wird nicht geändert. Der Ort wird in die Kopien geschrieben.',
  parseProblems: {
    empty: '', format: 'Das sind keine Koordinaten.', range: 'Breite geht bis 90, Länge bis 180 Grad.', link: 'In diesem Link stehen keine Koordinaten.',
    shortLink: 'Kurzlinks enthalten keine Koordinaten. Bitte den Link im Browser öffnen und die lange Adresse kopieren.',
  },
  // Maps
  mapHint: 'Klicken setzt die Nadel, ziehen verschiebt die Karte', mapIn: 'Karte vergrößern', mapOut: 'Karte verkleinern', mapLegal: 'Rechtliches', mapAgain: 'Erneut versuchen',
  mapProblems: {
    off: 'Karten sind ausgeschaltet.', unavailable: 'Karten sind hier nicht verfügbar.', invalid: 'Apple konnte damit nichts anfangen.', busy: 'Einen Moment bitte.', network: 'Keine Verbindung zu Apple.',
    throttled: 'Apple begrenzt die Zahl der Anfragen. Bitte in einer Minute erneut versuchen.', notFound: 'Nichts gefunden.', cancelled: '', timeout: 'Apple antwortet nicht.', write: 'Die Karte ließ sich nicht zwischenspeichern.', failed: 'Das hat nicht geklappt.',
  },
  // Agreement
  onlineTitle: 'Karten und Ortsnamen von Apple nutzen?',
  onlineLead: 'Dafür fragt die App Apple über das Internet. Sonst arbeitet sie ohne Netz.',
  onlineSent: [
    'Der Kartenausschnitt, den Sie gerade sehen, und damit ungefähr der Aufnahmeort des Fotos.',
    'Die Koordinaten des Fotos, dessen Aufnahmedaten Sie ansehen, um den Ortsnamen zu finden.',
    'Die Wörter, nach denen Sie suchen.',
  ],
  onlineSentTitle: 'An Apple gesendet wird:',
  onlineNote: 'Fotos, Dateinamen und Aufnahmezeiten werden nie gesendet. Wie bei jeder Internetverbindung sieht Apple Ihre IP-Adresse. Abschalten geht jederzeit in den Einstellungen.',
  onlineYes: 'Karten nutzen', onlineNo: 'Ohne Karten', onlineShow: 'Karte zeigen…',
  onlineSetting: 'Karten, Suche und Ortsnamen von Apple', onlineSettingText: 'Sendet Koordinaten und Suchwörter an Apple.',
  // Without location
  dragWithoutLocation: 'Ohne Aufnahmeort', dragWithoutLocationText: 'Die herausgezogenen Kopien enthalten keinen Ort.', dragWithoutLocationSwitch: 'Zieht wieder Kopien statt der Originale.',
  uploadWithoutLocation: 'Ohne Aufnahmeort',
  locationSummary: (count) => `Aufnahmeort bei ${photos(count)} geändert oder entfernt. Die Kopien erhalten das.`,
  locationOutdated: (count) => `${count} schon früher erstellte ${count === 1 ? 'Kopie behält ihren' : 'Kopien behalten ihren'} bisherigen Aufnahmeort.`,
  keptLocationText: 'Das Bild ist fertig, aber der geänderte Aufnahmeort ließ sich nicht hineinschreiben. Ohne die Änderung gespeichert, behält es den Ort des Originals, falls es einen hat.',
};

export const en = {
  location: 'Location', locationNone: 'No location', locationRemoved: 'Removed, only in the copies', locationEdited: 'Set by you, only in the copies',
  locationPlace: 'Place', locationCoordinates: 'Coordinates',
  locationSet: 'Set…', locationChange: 'Change…', locationCopy: 'Copy', locationPaste: 'Paste', locationRemove: 'Remove', locationReset: 'Reset',
  locationResetHint: 'Back to the location in the file', locationCopyHint: 'Remember the location of this photo to paste it to others', locationPasteHint: 'Use the copied location', locationPasteTo: (count: number) => `Paste location to ${photosEn(count)}`, locationRemoveHint: 'The copies get no location',
  locationAt: (where: string) => `Location: ${where}`,
  locationSetDone: (count: number) => `Location set · ${photosEn(count)}`, locationRemoveDone: (count: number) => `Location removed · ${photosEn(count)}`, locationResetDone: (count: number) => `Location reset · ${photosEn(count)}`,
  locationCopied: 'Location copied', locationFailed: 'The location could not be changed.', undoFailed: 'That could not be undone or repeated.',
  onlyNoLocation: 'Only photos without location',
  locationTitle: 'Location', locationLead: (count: number) => (count === 1 ? 'For this photo' : `For ${photosEn(count)}`),
  locationField: 'Coordinates or map link', locationFieldOnline: 'Search a place, coordinates or map link',
  locationExample: 'For example 52.5163, 13.3777 or a link from Google Maps or Apple Maps', locationExampleOnline: 'Or click the map.', locationFound: 'Click the map to set the pin',
  locationApply: (count: number) => (count > 1 ? `Use for ${photosEn(count)}` : 'Apply'), search: 'Search', searching: 'Searching…',
  locationNote: 'The memory card is not changed. The location is written into the copies.',
  parseProblems: {
    empty: '', format: 'These are not coordinates.', range: 'Latitude goes up to 90, longitude up to 180 degrees.', link: 'This link contains no coordinates.',
    shortLink: 'Short links contain no coordinates. Open the link in your browser and copy the long address.',
  } satisfies Record<ParseProblem, string> as Record<ParseProblem, string>,
  mapHint: 'Click to set the pin, drag to move the map', mapIn: 'Enlarge the map', mapOut: 'Reduce the map', mapLegal: 'Legal', mapAgain: 'Try again',
  mapProblems: {
    off: 'Maps are switched off.', unavailable: 'Maps are not available here.', invalid: 'Apple could not make sense of that.', busy: 'One moment please.', network: 'No connection to Apple.',
    throttled: 'Apple limits the number of requests. Please try again in a minute.', notFound: 'Nothing found.', cancelled: '', timeout: 'Apple does not answer.', write: 'The map could not be stored for display.', failed: 'That did not work.',
  } satisfies Record<MapsProblem, string> as Record<MapsProblem, string>,
  onlineTitle: 'Use maps and place names from Apple?',
  onlineLead: 'The app asks Apple over the internet for these. Otherwise it works offline.',
  onlineSent: [
    'The piece of the map you are looking at, and with it roughly where the photo was taken.',
    'The coordinates of the photo whose capture data you are viewing, to find the name of the place.',
    'The words you search for.',
  ],
  onlineSentTitle: 'What is sent to Apple:',
  onlineNote: 'Photos, file names and capture times are never sent. As with any internet connection, Apple sees your IP address. You can switch this off in the settings at any time.',
  onlineYes: 'Use maps', onlineNo: 'Without maps', onlineShow: 'Show map…',
  onlineSetting: 'Maps, search and place names from Apple', onlineSettingText: 'Sends coordinates and search words to Apple.',
  dragWithoutLocation: 'Without location', dragWithoutLocationText: 'The copies you drag out contain no location.', dragWithoutLocationSwitch: 'Drags copies again instead of the originals.',
  uploadWithoutLocation: 'Without location',
  locationSummary: (count: number) => `Location changed or removed for ${photosEn(count)}. The copies get that.`,
  locationOutdated: (count: number) => `${count} ${count === 1 ? 'copy' : 'copies'} made earlier ${count === 1 ? 'keeps its' : 'keep their'} previous location.`,
  keptLocationText: 'The picture is finished, but the changed location could not be written into it. Saved without the change, it keeps the location of the original, if that has one.',
};
