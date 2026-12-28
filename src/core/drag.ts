/** Which files leave the app when photos are dragged into a browser or the Finder. */
import { developedOf } from './versions.js';

/**
 * Per photo the newest developed picture, else the HIF or JPEG, else the video. RAW files only on request.
 * @param {object[]} photos core photos @param {{ includeRaw?: boolean }} [options]
 * @returns {object[]} Files; a photo without a picture and without `includeRaw` contributes none
 */
function filesToDrag(photos, { includeRaw = false } = {}) {
  return photos.flatMap((photo) => [developedOf(photo)[0] || photo.image || photo.video, includeRaw && photo.raw].filter(Boolean));
}

export { filesToDrag };
