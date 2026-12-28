'use strict';

const { protocol } = require('electron');
const { createReadStream } = require('node:fs');
const fs = require('node:fs/promises');
const { Readable } = require('node:stream');
const { findVersion } = require('../core/versions');
const { IMMUTABLE } = require('./previews');

const VIDEO_TYPES = { MOV: 'video/quicktime', MP4: 'video/mp4' };

/** Must run before the app is ready. */
function registerScheme() {
  protocol.registerSchemesAsPrivileged([
    { scheme: 'ft', privileges: { standard: true, secure: true, stream: true, supportFetchAPI: false } },
  ]);
}

/**
 * Serves ft://img/<thumb|preview|full>/<id>, ft://video/<id> and ft://develop/<token>, a picture developed by the camera. The `s` query parameter names the scan the id
 * belongs to, so an image of an earlier scan is never mistaken for the current one; `v` asks for a developed version of the photo.
 * @param {(scan: string, id: string) => object | undefined} findPhoto
 * @param {import('./previews').Previews} previews
 * @param {(token: string) => string | null} findPicture
 */
function handleScheme(findPhoto, previews, findPicture) {
  protocol.handle('ft', async (request) => {
    const url = new URL(request.url);
    const parts = url.pathname.split('/').filter(Boolean);
    if (url.host === 'develop') return fs.readFile(findPicture(parts.at(-1))).then(jpeg, () => new Response(null, { status: 404 }));
    const photo = findPhoto(url.searchParams.get('s'), parts.at(-1));
    if (!photo) return new Response(null, { status: 404 });
    try {
      if (url.host === 'video' && parts.length === 1 && photo.video) return await serveVideo(photo.video, request);
      if (url.host === 'img' && parts.length === 2 && ['thumb', 'preview', 'full'].includes(parts[0])) {
        const wanted = url.searchParams.get('v');
        const version = wanted && findVersion(photo, wanted);
        if (wanted && !version) return new Response(null, { status: 404 });
        return jpeg(await previews.get(version ? { image: version } : photo, parts[0], request.signal));
      }
    } catch {
      return new Response(null, { status: 503 });
    }
    return new Response(null, { status: 404 });
  });
}

const jpeg = (data) => new Response(data, {
  headers: { 'Content-Type': 'image/jpeg', 'Content-Length': String(data.length), 'Cache-Control': IMMUTABLE },
});

async function serveVideo(file, request) {
  const { size } = await fs.stat(file.path);
  const headers = { 'Content-Type': VIDEO_TYPES[file.ext] || 'video/mp4', 'Accept-Ranges': 'bytes' };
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
  return new Response(Readable.toWeb(stream), { status: headers['Content-Range'] ? 206 : 200, headers });
}

module.exports = { registerScheme, handleScheme };
