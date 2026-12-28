// The thumbnail tile shared by the grid and the filmstrip.
import type { Mark } from '../shared/types.js';
import { about, run } from './commands.js';
import { decisionOf, hasExtraRaw } from './decision.js';
import { h, type Child } from './dom.js';
import { formatShift } from './format.js';
import { t } from './i18n.js';
import { icon, type IconName } from './icons.js';
import { locationStatus } from './location.js';
import { aspectOf, hasStep, imageUrl, isBackedUp, isSelected, isStaged, markOf, state, typeLabel, type PagePhoto } from './state.js';
import { rawIsUsual, rawNote } from './visible.js';
import { lookLabel } from './versions.js';

/** The element of a photo with its parts. */
export interface Tile extends HTMLDivElement {
  photo: PagePhoto;
  frame: HTMLDivElement;
  marks: HTMLDivElement;
  tick: HTMLButtonElement;
  /** Only with a caption: the marks as switches, seen on hover or when they are on. */
  drop?: HTMLButtonElement;
  keepRaw?: HTMLButtonElement;
  /** Only with a caption. */
  badges?: HTMLSpanElement;
}
export type Status = [icon: IconName, text: string, count?: number];

/** Icon and text for everything the app knows about a photo besides its marks. */
export const statusOf = (photo: PagePhoto) => [
  photo.versions.length > 0 && ['lab', `${t('chipDone')}: ${photo.versions.map((v) => lookLabel(v.look)).join(', ')}`, photo.versions.length],
  photo.shiftMin && ['clock', t('shifted', formatShift(photo.shiftMin))],
  locationStatus(photo),
  isBackedUp(photo) && ['backUp', t('backedUp')],
  isStaged(photo) && ['cloud', t('staged')],
].filter(Boolean) as Status[];

export function createTile(photo: PagePhoto, { caption }: { caption: boolean }): Tile {
  const img = h('img', { alt: '', draggable: false, decoding: 'async' });
  const frame = h('div.frame', null, img);
  const tile = h('div.tile', null, h('div.pic', null, frame)) as Tile;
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
  if (photo.video) frame.append(h('span.play', null, icon('play')));
  if (caption) {
    tile.badges = h('span.badges');
    tile.append(h('div.caption', null, h('span.name', null, photo.name), tile.badges));
    frame.after(h('button.enlarge', { title: t('enlarge'), aria: t('enlarge'), tabIndex: -1 }, icon('enlarge')));
  }
  tile.marks = h('div.marks');
  if (caption) {
    const mark = (name: 'drop' | 'keepRaw', content: Child) =>
      h(`button.tile-mark.is-${name}`, { title: t(`${name}Hint`), aria: t(name), tabIndex: -1, onclick: () => about([photo], () => run(name)) }, content);
    tile.drop = mark('drop', [icon('drop'), h('span', null, t('dropped'))]);
    tile.keepRaw = mark('keepRaw', 'RAW');
    tile.marks.append(tile.drop, tile.keepRaw);
  }
  tile.tick = tickBox();
  (tile.firstChild as Element).append(tile.marks, tile.tick);
  fitFrame(tile);
  updateTile(tile);
  return tile;
}

/** The checkbox on every photo, the obvious way to select it. */
export const tickBox = () => h('button.tick', { title: t('selectPhoto'), aria: t('selectPhoto'), tabIndex: -1 }, h('i.box', null, icon('tick')));

export function fitFrame(tile: Tile) {
  const aspect = aspectOf(tile.photo);
  tile.frame.style.aspectRatio = String(aspect);
  tile.frame.classList.toggle('tall', aspect < 1.5);
}

export function updateTile(tile: Tile) {
  const { photo } = tile;
  const decision = decisionOf(markOf(photo));
  const src = imageUrl(photo, 'thumb');
  const img = tile.frame.firstChild as HTMLImageElement;
  if (img.getAttribute('src') !== src) {
    img.hidden = false;
    img.src = src;
  }
  tile.tick.ariaPressed = String(isSelected(photo));
  tile.classList.toggle('dropped', decision === 'dropped');
  tile.classList.toggle('current', photo === state.current);
  tile.classList.toggle('selected', isSelected(photo));
  if (tile.drop && tile.keepRaw) {
    tile.drop.ariaPressed = String(decision === 'dropped');
    tile.keepRaw.ariaPressed = String(decision === 'raw');
    // A mark is always seen, even that of a step the user has hidden.
    tile.drop.hidden = !hasStep('cull') && decision !== 'dropped';
    tile.keepRaw.hidden = !(hasStep('cull') && hasStep('backup') && hasExtraRaw(photo)) && decision !== 'raw';
  } else tile.marks.replaceChildren(...markChips(markOf(photo)));
  if (!tile.badges) return;
  tile.badges.replaceChildren(
    ...statusOf(photo).map(([name, title, count]) => h(`span.badge.badge-${name}`, { title }, icon(name), count)),
    noteOf(photo));
}

let usual: { photos: PagePhoto[]; isUsual: boolean } | null = null; // counted once per list
/** "no RAW" on a card where the others have one, and the like. */
function noteOf(photo: PagePhoto) {
  if (usual?.photos !== state.photos) usual = { photos: state.photos, isUsual: rawIsUsual(state.photos) };
  const note = rawNote(photo, usual.isUsual);
  return note ? h('span.type', { title: typeLabel(photo) }, t('rawNotes')[note]) : '';
}

/** A kept photo has none: that is the normal case. */
export function markChips(mark: Mark) {
  const decision = decisionOf(mark);
  return [
    decision === 'dropped' && h('span.chip.chip-dropped', { title: t('dropped') }, icon('drop'), h('span', null, t('dropped'))),
    decision === 'raw' && h('span.chip.chip-raw', { title: t('rawKept') }, 'RAW'),
  ].filter(Boolean) as HTMLSpanElement[];
}

/** Stops loading an image that scrolled out of view, so visible ones are served first. */
export function dropTile(tile: Tile) {
  const img = tile.frame.firstChild as HTMLImageElement;
  if (!img.complete) img.removeAttribute('src');
  tile.remove();
}
