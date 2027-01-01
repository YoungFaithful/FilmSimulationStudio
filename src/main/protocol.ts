import { protocol } from 'electron';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import { Readable } from 'node:stream';
import type { Photo, PhotoFile } from '../core/scan.js';
import { findVersion } from '../core/versions.js';
import { IMMUTABLE, type PreviewSize, type Previews } from './previews.js';

const VIDEO_TYPES: Record<string, string> = { MOV: 'video/quicktime', MP4: 'video/mp4' };

/** Must run before the app is ready. */
function registerScheme() {
  protocol.registerSchemesAsPrivileged([
    { scheme: 'ft', privileges: { standard: true, secure: true, stream: true, supportFetchAPI: false, corsEnabled: true } }, // corsEnabled: the page counts the pixels of a picture for the histogram
  ]);
}

/**
 * Serves ft://img/<thumb|preview|full>/<id>, ft://video/<id>, ft://develop/<token>, a picture developed by the camera, and ft://map/<token>, a square of a map. The `s` query parameter names the scan the id
 * belongs to, so an image of an earlier scan is never mistaken for the current one; `v` asks for a developed version of the photo.
 */
function handleScheme(
  findPhoto: (scan: string | null, id: string | undefined) => Photo | undefined, previews: Previews, findPicture: (token: string | undefined) => string | null, readTile: (token: string | undefined) => Promise<Buffer | null>,
) {
  protocol.handle('ft', async (request) => {
    const url = new URL(request.url);
    const parts = url.pathname.split('/').filter(Boolean);
    if (url.host === 'develop') return fs.readFile(findPicture(parts.at(-1))!).then(jpeg, () => new Response(null, { status: 404 }));
    if (url.host === 'map') {
      const tile = await readTile(parts.at(-1));
      return tile ? new Response(tile as Buffer<ArrayBuffer>, { headers: { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' } }) : new Response(null, { status: 404 });
    }
    const photo = findPhoto(url.searchParams.get('s'), parts.at(-1));
    if (!photo) return new Response(null, { status: 404 });
    try {
      if (url.host === 'video' && parts.length === 1 && photo.video) return await serveVideo(photo.video, request);
      if (url.host === 'img' && parts.length === 2 && ['thumb', 'preview', 'full'].includes(parts[0]!)) {
        const wanted = url.searchParams.get('v');
        const version = wanted && findVersion(photo, wanted);
        if (wanted && !version) return new Response(null, { status: 404 });
        return jpeg(await previews.get(version ? { image: version } : photo, parts[0] as PreviewSize, request.signal));
      }
    } catch {
      return new Response(null, { status: 503 });
    }
    return new Response(null, { status: 404 });
  });
}

const jpeg = (data: Buffer) => new Response(data as Buffer<ArrayBuffer>, {
  headers: { 'Content-Type': 'image/jpeg', 'Content-Length': String(data.length), 'Cache-Control': IMMUTABLE, 'Access-Control-Allow-Origin': '*' }, // only this app's page can ask
});

async function serveVideo(file: PhotoFile, request: Request) {
  const { size } = await fs.stat(file.path);
  const headers: Record<string, string> = { 'Content-Type': VIDEO_TYPES[file.ext] || 'video/mp4', 'Accept-Ranges': 'bytes' };
  const match = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get('Range') || '');
  let start = 0;
  let end = size - 1;
  if (match && (match[1] || match[2])) {
    if (match[1]) {
      start = Number(match[1]);
      if (match[2]) end = Math.min(Number(match[2]), end);
    } else {
      start = Math.max(0, size - Number(match[2]));
    }
    if (start > end) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
    headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
  }
  headers['Content-Length'] = String(end - start + 1);
  const stream = createReadStream(file.path, { start, end });
  request.signal?.addEventListener('abort', () => stream.destroy());
  return new Response(Readable.toWeb(stream) as ReadableStream, { status: headers['Content-Range'] ? 206 : 200, headers });
}

export { registerScheme, handleScheme };
