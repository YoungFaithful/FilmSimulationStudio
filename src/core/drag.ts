/** Which files leave the app when photos are dragged into a browser or the Finder. */
import type { Photo, PhotoFile } from './scan.js';
import { developedOf } from './versions.js';

/**
 * Per photo the newest developed picture, else the HIF or JPEG, else the video. RAW files only on request.
 * A photo without a picture and without `includeRaw` contributes none
 */
function filesToDrag(photos: Photo[], { includeRaw = false }: { includeRaw?: boolean } = {}) {
  return photos.flatMap((photo) => [developedOf(photo)[0] || photo.image || photo.video, includeRaw && photo.raw].filter(Boolean) as PhotoFile[]);
}

export { filesToDrag };
