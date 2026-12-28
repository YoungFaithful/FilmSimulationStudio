// Strings about the place a photo was taken; part of the dictionaries in i18n.ts.
import type { ParseProblem } from '../core/location.mjs';
import type { MapHosts, MapsProblem } from '../shared/types.js';

const photos = (count: number) => (count === 1 ? '1 Foto' : `${count} Fotos`);
const photosEn = (count: number) => (count === 1 ? '1 photo' : `${count} photos`);

const OSM = 'OpenStreetMap';
/** Who gets something: OpenStreetMap, or the servers the user has set. */
const serversOf = ({ tiles, places }: MapHosts, and: string) => [...new Set([tiles ?? OSM, places ?? OSM])].join(` ${and} `);
const isAllOwn = ({ tiles, places }: MapHosts) => Boolean(tiles && places);

export const de: typeof en = {
  // Details
  location: 'Aufnahmeort', locationNone: 'Kein Aufnahmeort', locationRemoved: 'Entfernt, nur in den Kopien', locationEdited: 'Von Ihnen festgelegt, nur in den Kopien',
  locationPlace: 'Ort', locationCoordinates: 'Koordinaten',
  locationSet: 'Festlegen…', locationChange: 'Ändern…', locationCopy: 'Kopieren', locationPaste: 'Einsetzen', locationRemove: 'Entfernen', locationReset: 'Zurücksetzen',
  locationResetHint: 'Zurück zum Ort in der Datei', locationCopyHint: 'Ort dieses Fotos merken, um ihn bei anderen einzusetzen', locationPasteHint: 'Kopierten Ort einsetzen', locationPasteShort: 'Ort einsetzen', locationPasteTo: (count) => `Ort bei ${photos(count)} einsetzen`, locationRemoveHint: 'Die Kopien erhalten keinen Ort',
  locationOldOnCard: 'Originale und entwickelte Bilder auf der Karte können noch einen Ort enthalten, den Sie geändert oder entfernt haben. Kopien erhalten den aktuellen Stand.', locationOldInFolder: 'Das entwickelte Bild im Ordner auf diesem Computer enthält noch den früheren Ort. Kopien aus dieser App erhalten den aktuellen Stand.',
  locationAt: (where: string) => `Ort: ${where}`,
  // Messages
  locationSetDone: (count) => `Ort festgelegt · ${photos(count)}`, locationRemoveDone: (count) => `Ort entfernt · ${photos(count)}`, locationResetDone: (count) => `Ort zurückgesetzt · ${photos(count)}`,
  locationCopied: 'Ort kopiert', locationFailed: 'Der Ort konnte nicht geändert werden.', undoFailed: 'Das ließ sich nicht rückgängig machen oder wiederholen.',
  onlyNoLocation: 'Nur Fotos ohne Aufnahmeort',
  // Dialog
  locationTitle: 'Aufnahmeort', locationLead: (count) => (count === 1 ? 'Für dieses Foto' : `Für ${photos(count)}`),
  locationField: 'Koordinaten oder Kartenlink', locationFieldOnline: 'Ort suchen, Koordinaten oder Kartenlink',
  locationExample: 'Zum Beispiel 52,5163, 13,3777 oder ein Link aus Google Maps oder Apple Karten', locationExampleOnline: 'Oder auf die Karte klicken.',
  locationApply: (count) => (count > 1 ? `Für ${photos(count)} übernehmen` : 'Übernehmen'), search: 'Suchen', searching: 'Suche läuft…',
  locationNote: 'Die Speicherkarte wird nicht geändert. Der Ort wird in die Kopien geschrieben.',
  parseProblems: {
    empty: '', format: 'Das sind keine Koordinaten.', range: 'Breite geht bis 90, Länge bis 180 Grad.', link: 'In diesem Link stehen keine Koordinaten.',
    shortLink: 'Kurzlinks enthalten keine Koordinaten. Bitte den Link im Browser öffnen und die lange Adresse kopieren.',
    otherLink: 'Gelesen werden nur Links von Google Maps, Apple Karten und OpenStreetMap.', comma: 'Eine Zahl oder zwei? Bitte mit Leerzeichen trennen, zum Beispiel 48,1, 11,5.',
  },
  // Maps
  mapHint: 'Klicken setzt die Nadel, ziehen verschiebt die Karte', mapIn: 'Karte vergrößern', mapOut: 'Karte verkleinern', mapCredit: '© OpenStreetMap-Mitwirkende', mapAgain: 'Erneut versuchen',
  mapProblems: {
    off: 'Karten sind ausgeschaltet.', network: 'Keine Verbindung zum Kartendienst.', throttled: 'Der Kartendienst begrenzt die Zahl der Anfragen. Bitte in einer Minute erneut versuchen.',
    blocked: 'Der Kartendienst nimmt gerade keine Anfragen dieser App an. Koordinaten und Kartenlinks gehen weiterhin.', notFound: 'Nichts gefunden.', cancelled: '', timeout: 'Der Kartendienst antwortet nicht.', failed: 'Das hat nicht geklappt.',
    tilesDisabled: 'Die Karte ist zurzeit vom Projekt abgeschaltet.', searchDisabled: 'Die Ortssuche ist zurzeit vom Projekt abgeschaltet.', reverseDisabled: 'Ortsnamen sind zurzeit vom Projekt abgeschaltet.',
  },
  // Agreement
  onlineTitle: 'Karte und Ortssuche einschalten?',
  onlineSent: (hosts) => `Karte und Ortssuche kommen von ${serversOf(hosts, 'und')}. Dorthin werden der Kartenausschnitt, also auch die Gegend um das angezeigte Foto, und Ihre Suchbegriffe gesendet.`,
  onlineSettingsFile: 'Ist die Karte eingeschaltet, lädt die App außerdem höchstens einmal am Tag eine kleine Einstellungsdatei dieses Projekts von GitHub. Damit lässt sich ein Kartendienst ohne Update abschalten oder wechseln.',
  onlineNote: 'Fotos, Dateinamen und Aufnahmezeiten werden nie gesendet. Ortsnamen zu Ihren Fotos bleiben aus, bis Sie sie in den Einstellungen einschalten. Wie bei jeder Internetverbindung ist Ihre IP-Adresse dort sichtbar. Abschalten geht jederzeit in den Einstellungen.',
  onlineYes: 'Karte einschalten', onlineNo: 'Ohne Karte', onlineShow: 'Karte zeigen…',
  onlineSetting: 'Karte und Ortssuche', onlineSettingText: (hosts) => `Von ${serversOf(hosts, 'und')}. Sendet Kartenausschnitt und Suchbegriffe dorthin.${isAllOwn(hosts) ? '' : ' Lädt höchstens einmal am Tag eine Einstellungsdatei des Projekts von GitHub.'}`,
  namesSetting: 'Ortsnamen anzeigen', namesSettingText: ({ places }) => `Sendet die Position des angezeigten Fotos, auf etwa 100 m gerundet, an ${places ?? OSM}.`,
  // Without location
  dragWithoutLocation: 'Ohne Aufnahmeort', dragWithoutLocationText: 'Die herausgezogenen Kopien enthalten keinen Ort.', dragWithoutLocationSwitch: 'Zieht wieder Kopien statt der Originale.',
  uploadWithoutLocation: 'Ohne Aufnahmeort', videoTracks: 'GPS-Spuren in Videos werden weder gelesen noch entfernt.',
  locationSummary: (count) => `Aufnahmeort bei ${photos(count)} geändert oder entfernt. Die Kopien erhalten das.`,
  locationOutdated: (count) => `${count} schon früher erstellte ${count === 1 ? 'Kopie behält ihren' : 'Kopien behalten ihren'} bisherigen Aufnahmeort.`,
  locationLost: (count) => `${count === 1 ? 'Eine Kopie eines entwickelten Bildes erhält' : `${count} Kopien entwickelter Bilder erhalten`} keinen Aufnahmeort, weil sich das Original nicht lesen ließ.`,
  refreshUploads: (count) => `${count === 1 ? 'Die frühere Kopie' : `${count} frühere Kopien`} im Upload-Ordner mit dem aktuellen Stand ersetzen`,
  refreshUploadsHint: 'Nur Kopien, die seit dem Kopieren unverändert sind und im Finder keine Tags oder Kommentare bekommen haben. Schon hochgeladene Bilder in Google Fotos ändern sich dadurch nicht.',
  locationLeft: (count) => `${count === 1 ? 'Ein Bild davon liegt' : `${count} Bilder davon liegen`} nicht mehr im Upload-Ordner. ${count === 1 ? 'Wurde es' : 'Wurden sie'} schon hochgeladen, ${count === 1 ? 'behält es' : 'behalten sie'} den früheren Ort und ${count === 1 ? 'muss' : 'müssen'} in Google Fotos selbst korrigiert werden.`,
  keptLocationText: 'Das Bild ist fertig, aber der geänderte Aufnahmeort ließ sich nicht hineinschreiben. Ohne die Änderung gespeichert, behält es den Ort des Originals, falls es einen hat.',
};

export const en = {
  location: 'Location', locationNone: 'No location', locationRemoved: 'Removed, only in the copies', locationEdited: 'Set by you, only in the copies',
  locationPlace: 'Place', locationCoordinates: 'Coordinates',
  locationSet: 'Set…', locationChange: 'Change…', locationCopy: 'Copy', locationPaste: 'Paste', locationRemove: 'Remove', locationReset: 'Reset',
  locationResetHint: 'Back to the location in the file', locationCopyHint: 'Remember the location of this photo to paste it to others', locationPasteHint: 'Use the copied location', locationPasteShort: 'Paste location', locationPasteTo: (count: number) => `Paste location to ${photosEn(count)}`, locationRemoveHint: 'The copies get no location',
  locationOldOnCard: 'Originals and developed pictures on the card can still contain a location you changed or removed. Copies get the current one.', locationOldInFolder: 'The developed picture in the folder on this computer still contains the earlier location. Copies from this app get the current one.',
  locationAt: (where: string) => `Location: ${where}`,
  locationSetDone: (count: number) => `Location set · ${photosEn(count)}`, locationRemoveDone: (count: number) => `Location removed · ${photosEn(count)}`, locationResetDone: (count: number) => `Location reset · ${photosEn(count)}`,
  locationCopied: 'Location copied', locationFailed: 'The location could not be changed.', undoFailed: 'That could not be undone or repeated.',
  onlyNoLocation: 'Only photos without location',
  locationTitle: 'Location', locationLead: (count: number) => (count === 1 ? 'For this photo' : `For ${photosEn(count)}`),
  locationField: 'Coordinates or map link', locationFieldOnline: 'Search a place, coordinates or map link',
  locationExample: 'For example 52.5163, 13.3777 or a link from Google Maps or Apple Maps', locationExampleOnline: 'Or click the map.',
  locationApply: (count: number) => (count > 1 ? `Use for ${photosEn(count)}` : 'Apply'), search: 'Search', searching: 'Searching…',
  locationNote: 'The memory card is not changed. The location is written into the copies.',
  parseProblems: {
    empty: '', format: 'These are not coordinates.', range: 'Latitude goes up to 90, longitude up to 180 degrees.', link: 'This link contains no coordinates.',
    shortLink: 'Short links contain no coordinates. Open the link in your browser and copy the long address.',
    otherLink: 'Only links from Google Maps, Apple Maps and OpenStreetMap are read.', comma: 'One number or two? Please separate them with a space, for example 48.1, 11.5.',
  } satisfies Record<ParseProblem, string> as Record<ParseProblem, string>,
  mapHint: 'Click to set the pin, drag to move the map', mapIn: 'Enlarge the map', mapOut: 'Reduce the map', mapCredit: '© OpenStreetMap contributors', mapAgain: 'Try again',
  mapProblems: {
    off: 'Maps are switched off.', network: 'No connection to the map service.', throttled: 'The map service limits the number of requests. Please try again in a minute.',
    blocked: 'The map service does not accept requests from this app right now. Coordinates and map links still work.', notFound: 'Nothing found.', cancelled: '', timeout: 'The map service does not answer.', failed: 'That did not work.',
    tilesDisabled: 'The map is currently switched off by the project.', searchDisabled: 'Place search is currently switched off by the project.', reverseDisabled: 'Place names are currently switched off by the project.',
  } satisfies Record<MapsProblem, string> as Record<MapsProblem, string>,
  onlineTitle: 'Switch on the map and place search?',
  onlineSent: (hosts: MapHosts) => `The map and the place search come from ${serversOf(hosts, 'and')}. The piece of the map you see, so also the area around the photo on the screen, and the words you search for are sent there.`,
  onlineSettingsFile: 'While the map is on, the app also fetches a small settings file of this project from GitHub, at most once a day. With it a map service can be switched off or changed without an update.',
  onlineNote: 'Photos, file names and capture times are never sent. Names of places for your photos stay off until you switch them on in the settings. As with any internet connection, your IP address is visible there. You can switch this off in the settings at any time.',
  onlineYes: 'Switch on the map', onlineNo: 'Without a map', onlineShow: 'Show map…',
  onlineSetting: 'Map and place search', onlineSettingText: (hosts: MapHosts) => `From ${serversOf(hosts, 'and')}. Sends the piece of the map and search words there.${isAllOwn(hosts) ? '' : ' Fetches a settings file of the project from GitHub, at most once a day.'}`,
  namesSetting: 'Show place names', namesSettingText: ({ places }: MapHosts) => `Sends the position of the photo on the screen, rounded to about 100 m, to ${places ?? OSM}.`,
  dragWithoutLocation: 'Without location', dragWithoutLocationText: 'The copies you drag out contain no location.', dragWithoutLocationSwitch: 'Drags copies again instead of the originals.',
  uploadWithoutLocation: 'Without location', videoTracks: 'GPS tracks inside videos are neither read nor removed.',
  locationSummary: (count: number) => `Location changed or removed for ${photosEn(count)}. The copies get that.`,
  locationOutdated: (count: number) => `${count} ${count === 1 ? 'copy' : 'copies'} made earlier ${count === 1 ? 'keeps its' : 'keep their'} previous location.`,
  locationLost: (count: number) => `${count === 1 ? 'One copy of a developed picture gets' : `${count} copies of developed pictures get`} no location, because the original could not be read.`,
  refreshUploads: (count: number) => `Replace ${count === 1 ? 'the earlier copy' : `${count} earlier copies`} in the upload folder with the current state`,
  refreshUploadsHint: 'Only copies that were not changed since they were made and got no tags or comments in the Finder. Pictures already uploaded to Google Photos do not change.',
  locationLeft: (count: number) => `${count === 1 ? 'One of these pictures is' : `${count} of these pictures are`} no longer in the upload folder. If already uploaded, ${count === 1 ? 'it keeps its' : 'they keep their'} earlier location and must be corrected in Google Photos itself.`,
  keptLocationText: 'The picture is finished, but the changed location could not be written into it. Saved without the change, it keeps the location of the original, if that has one.',
};
