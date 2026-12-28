// A piece of the map of OpenStreetMap with a pin. It consists of squares; moving and zooming ask for the missing ones, and meanwhile the old ones move along.
import { locationAt, MAX_ZOOM, MIN_ZOOM, pointOf, tileBox, tilesOf, type Location, type MapTile, type MapView } from '../core/location.mjs';
import type { MapSlot } from '../shared/types.js';
import { h, onDrag } from './dom.js';
import { t } from './i18n.js';
import { icon } from './icons.js';
import { problemText, type Problem } from './location-online.js';
import { state } from './state.js';

const { ft } = window;
const CLICK_PX = 4;
const WHEEL_STEP = 60;

const isSameTile = (a: MapTile, b: MapTile) => a.zoom === b.zoom && a.x === b.x && a.y === b.y;

export type LocationMap = ReturnType<typeof createMap>;

/**
 * @param delayMs how long the view has to rest before squares are asked for
 * @param onPick makes the map movable; gets the point that was clicked
 */
export function createMap({ slot, width, height, delayMs, onPick }: { slot: MapSlot; width: number; height: number; delayMs: number; onPick?: (location: Location) => void }) {
  const squares = h('div.map-squares');
  const pinMark = h('div.map-pin', { hidden: true }, icon('marker'));
  const message = h('div.map-message', { hidden: true });
  const { tiles: host } = state.env.mapHosts;
  // The licence asks for it on every map, always readable.
  const credit = h('button.link.map-credit', { type: 'button', onclick: () => ft.openMapCopyright() }, [t('mapCredit'), host].filter(Boolean).join(' · '));
  const surface = h('div.map-surface', onPick ? { title: t('mapHint') } : null, squares, pinMark);
  const element = h('div.map', null, surface, message,
    onPick && h('div.map-zoom', null,
      h('button.icon-only', { type: 'button', title: t('mapIn'), aria: t('mapIn'), onclick: () => zoomBy(1) }, icon('plus')),
      h('button.icon-only', { type: 'button', title: t('mapOut'), aria: t('mapOut'), onclick: () => zoomBy(-1) }, icon('minus'))),
    credit);
  element.style.width = `${width}px`;
  element.style.height = `${height}px`;

  let view: MapView | null = null;
  let shown: { tile: MapTile; image: HTMLImageElement }[] = [];
  let pin: Location | null = null;
  let timer: ReturnType<typeof setTimeout> | 0 = 0;
  let request = 0;

  function draw() {
    pinMark.hidden = !pin || !view;
    if (!view) return;
    if (pin) {
      const { x, y } = pointOf(view, pin);
      pinMark.style.transform = `translate(${x}px, ${y}px)`;
    }
    for (const { tile, image } of shown) {
      const box = tileBox(view, tile);
      for (const side of ['left', 'top', 'width', 'height'] as const) image.style[side] = `${box[side]}px`;
    }
  }

  /** Drops all other squares. */
  function keep(tiles: MapTile[]) {
    shown = shown.filter(({ tile, image }) => {
      if (tiles.some((other) => isSameTile(tile, other))) return true;
      image.remove();
      return false;
    });
  }

  function say(text: string, canRetry = false) {
    message.hidden = !text;
    message.replaceChildren(text, ...(canRetry ? [h('button', { type: 'button', onclick: load }, t('mapAgain'))] : []));
  }

  function ask() {
    clearTimeout(timer);
    timer = setTimeout(load, delayMs);
  }

  async function load() {
    clearTimeout(timer);
    const own = ++request;
    if (!view) return;
    say('');
    const wanted = tilesOf(view, width, height);
    const problems = await Promise.all(wanted.filter((tile) => !shown.some((other) => isSameTile(tile, other.tile))).map((tile) => loadTile(tile, own)));
    if (own !== request) return;
    const problem = problems.find(Boolean);
    const isDisabled = problem?.problem === 'tilesDisabled';
    keep(isDisabled ? [] : wanted);
    if (problem && !shown.length) say(problemText(problem), !isDisabled);
  }

  async function loadTile(tile: MapTile, own: number): Promise<Problem | null> {
    const answer = await ft.mapTile(slot, own, tile).catch(() => ({ problem: 'failed' as const }));
    if (own !== request) return null;
    if (answer.problem) return answer;
    const { token, credit: other } = answer;
    if (other) credit.textContent = other;
    const image = h('img', { src: `ft://map/${token}`, alt: '', draggable: false });
    const isLoaded = await image.decode().then(() => true, () => false);
    if (own !== request) return null;
    if (!isLoaded) return { problem: 'failed' };
    shown.push({ tile, image });
    draw();
    squares.append(image);
    return null;
  }

  function show(next: MapView, nextPin: Location | null) {
    const isSame = view && view.latitude === next.latitude && view.longitude === next.longitude && view.zoom === next.zoom;
    view = next;
    pin = nextPin;
    if (!isSame && !onPick) keep([]); // another photo: its map must never show the place of the last one
    draw();
    if (!isSame) ask();
  }

  function zoomBy(steps: number) {
    if (!view) return;
    const zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, view.zoom + steps));
    if (zoom === view.zoom) return;
    view = { ...view, zoom };
    draw();
    ask();
  }

  if (onPick) {
    let moved = 0;
    onDrag(surface, (start) => {
      const from = view;
      moved = 0;
      return (event) => {
        const [x, y] = [event.clientX - start.clientX, event.clientY - start.clientY];
        moved = Math.max(moved, Math.hypot(x, y));
        if (!from || moved < CLICK_PX) return;
        view = { ...locationAt(from, -x, -y), zoom: from.zoom };
        draw();
        ask();
      };
    });
    surface.addEventListener('click', (event) => {
      if (!view || moved >= CLICK_PX) return;
      const box = element.getBoundingClientRect();
      pin = locationAt(view, event.clientX - box.left - box.width / 2, event.clientY - box.top - box.height / 2);
      draw();
      onPick(pin);
    });
    let wheel = 0;
    surface.addEventListener('wheel', (event) => {
      event.preventDefault();
      wheel += event.deltaY;
      if (Math.abs(wheel) < WHEEL_STEP) return;
      zoomBy(wheel < 0 ? 1 : -1);
      wheel = 0;
    }, { passive: false });
  }

  return {
    element, show,
    view: () => view,
    /** Nothing is asked for any more. */
    stop() {
      clearTimeout(timer);
      request += 1;
      view = null;
      keep([]);
      say('');
    },
  };
}
