/** Which files leave the app when photos are dragged into a browser or the Finder. */
import type { Photo, PhotoFile } from './scan.js';
import { developedOf } from './versions.js';

export interface DragItem { photo: Photo; file: PhotoFile }

/**
 * Per photo the newest developed picture, else the HIF or JPEG, else the video. RAW files only on request.
 * A photo without a picture and without `includeRaw` contributes none
 */
function itemsToDrag(photos: Photo[], { includeRaw = false }: { includeRaw?: boolean } = {}): DragItem[] {
  return photos.flatMap((photo) => ([developedOf(photo)[0] || photo.image || photo.video, includeRaw && photo.raw].filter(Boolean) as PhotoFile[])
    .map((file) => ({ photo, file })));
}

const filesToDrag = (...args: Parameters<typeof itemsToDrag>) => itemsToDrag(...args).map(({ file }) => file);

export { itemsToDrag, filesToDrag };
