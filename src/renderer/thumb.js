// The thumbnail tile shared by the grid and the filmstrip.
import { h, icon } from './dom.js';
import { formatShift } from './format.js';
import { t } from './i18n.js';
import { aspectOf, imageUrl, isBackedUp, isStaged, markOf, state, typeLabel } from './state.js';

/** Icon and text for everything the app knows about a photo besides its marks. */
export const statusOf = (photo) => [
  photo.shiftMin && ['clock', t('shifted', formatShift(photo.shiftMin))],
  isBackedUp(photo) && ['disk', t('backedUp')],
  isStaged(photo) && ['cloud', t('staged')],
].filter(Boolean);

/** @param {object} photo @param {{ caption: boolean }} options */
export function createTile(photo, { caption }) {
  const img = h('img', { alt: '', draggable: false, decoding: 'async' });
  const frame = h('div.frame', null, img);
  const tile = h('div.tile', null, h('div.pic', null, frame));
  tile.photo = photo;
  tile.frame = frame;
  img.addEventListener('load', () => {
    const portrait = img.naturalHeight > img.naturalWidth;
    if (portrait !== Boolean(photo.portrait)) {
      photo.portrait = portrait;
      fitFrame(tile);
    }
    frame.classList.add('loaded');
  });
  img.addEventListener('error', () => {
    if (!img.getAttribute('src')) return;
    img.hidden = true;
    frame.classList.add('loaded', 'missing');
    if (!frame.querySelector('.missing-label')) frame.append(h('span.missing-label', null, typeLabel(photo)));
  });
  img.src = imageUrl(photo, 'thumb');
  if (photo.video) frame.append(h('span.play', null, icon('play')));
  if (caption) {
    tile.badges = h('span.badges');
    tile.append(h('div.caption', null, h('span.name', null, photo.name), tile.badges));
  }
  tile.marks = h('div.marks');
  tile.firstChild.append(tile.marks);
  fitFrame(tile);
  updateTile(tile);
  return tile;
}

export function fitFrame(tile) {
  const aspect = aspectOf(tile.photo);
  tile.frame.style.aspectRatio = String(aspect);
  tile.frame.classList.toggle('tall', aspect < 1.5);
}

export function updateTile(tile) {
  const { photo } = tile;
  const mark = markOf(photo);
  tile.classList.toggle('rejected', Boolean(mark.reject));
  tile.classList.toggle('kept', Boolean(mark.keep));
  tile.classList.toggle('current', photo === state.current);
  tile.classList.toggle('selected', state.selection.has(photo.id));
  tile.marks.replaceChildren(...markChips(mark));
  if (!tile.badges) return;
  tile.badges.replaceChildren(
    ...statusOf(photo).map(([name, title]) => h(name === 'clock' ? 'span.badge.badge-time' : 'span.badge', { title }, icon(name))),
    h('span.type', null, typeLabel(photo)));
}

export function markChips(mark) {
  return [
    mark.reject && h('span.chip.chip-reject', { title: t('rejected') }, icon('reject')),
    mark.keep && h('span.chip.chip-keep', { title: t('kept') }, icon('keep')),
    mark.raw && h('span.chip.chip-raw', { title: t('rawTaken') }, 'RAW'),
    mark.edit && h('span.chip.chip-edit', { title: t('edit') }, t('edit')),
  ].filter(Boolean);
}

/** Stops loading an image that scrolled out of view, so visible ones are served first. */
export function dropTile(tile) {
  const img = tile.frame.firstChild;
  if (!img.complete) img.removeAttribute('src');
  tile.remove();
}
