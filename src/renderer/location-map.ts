// A piece of Apple's map with a pin, or a pale one where the search found something. It is a picture; moving and zooming ask for the next one, and meanwhile the old one moves along.
import { locationAt, MAX_ZOOM, MIN_ZOOM, pointOf, type Location, type MapView } from '../core/location.mjs';
import type { MapSlot } from '../shared/types.js';
import { h, icon, onDrag } from './dom.js';
import { t } from './i18n.js';

const { ft } = window;
const CLICK_PX = 4;
const WHEEL_STEP = 60;

export type LocationMap = ReturnType<typeof createMap>;

/**
 * @param delayMs how long the view has to rest before a picture is asked for
 * @param onPick makes the map movable; gets the point that was clicked
 */
export function createMap({ slot, width, height, delayMs, onPick }: { slot: MapSlot; width: number; height: number; delayMs: number; onPick?: (location: Location) => void }) {
  const picture = h('img', { alt: '', draggable: false, hidden: true });
  const pinMark = h('div.map-pin', { hidden: true }, icon('pin'));
  const foundMark = h('div.map-pin.is-found', { hidden: true }, icon('pin'));
  const message = h('div.map-message', { hidden: true });
  // The pictures come without it, and Apple asks for its name and its sources next to every map.
  const credit = h('div.map-credit', null, h('span', null, 'Apple Maps'), h('button.link', { type: 'button', onclick: () => ft.openMapsLegal() }, t('mapLegal')));
  const surface = h('div.map-surface', onPick ? { title: t('mapHint') } : null, picture, foundMark, pinMark);
  const element = h('div.map', null, surface, message,
    onPick && h('div.map-zoom', null,
      h('button.icon-only', { type: 'button', title: t('mapIn'), aria: t('mapIn'), onclick: () => zoomBy(1) }, icon('plus')),
      h('button.icon-only', { type: 'button', title: t('mapOut'), aria: t('mapOut'), onclick: () => zoomBy(-1) }, icon('minus'))),
    credit);
  element.style.width = `${width}px`;
  element.style.height = `${height}px`;

  let view: MapView | null = null;
  let shown: MapView | null = null; // what the picture shows
  let pin: Location | null = null;
  let found: Location | null = null;
  let timer: ReturnType<typeof setTimeout> | 0 = 0;
  let request = 0;

  function place(target: HTMLElement, x: number, y: number, scale = 1) {
    target.style.transform = `translate(${x}px, ${y}px) scale(${scale})`;
  }

  function draw() {
    for (const [mark, location] of [[pinMark, pin], [foundMark, found]] as const) {
      mark.hidden = !location || !view;
      if (!location || !view) continue;
      const { x, y } = pointOf(view, location);
      place(mark, x, y);
    }
    if (!view) return;
    if (shown) {
      const { x, y } = pointOf(view, shown);
      place(picture, x, y, 2 ** (view.zoom - shown.zoom));
    }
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
    const wanted = view;
    if (!wanted) return;
    say('');
    const answer = await ft.mapPicture(slot, wanted, width, height).catch(() => ({ problem: 'failed' as const, token: undefined }));
    if (own !== request) return;
    if (answer.problem) return say(t('mapProblems')[answer.problem], true);
    const next = h('img', { src: `ft://map/${answer.token}` });
    const isLoaded = await next.decode().then(() => true, () => false);
    if (own !== request) return;
    if (!isLoaded) return say(t('mapProblems').failed, true);
    picture.src = next.src;
    picture.hidden = false;
    shown = wanted;
    draw();
  }

  /** @param nextFound a place that is shown but not chosen */
  function show(next: MapView, nextPin: Location | null, nextFound: Location | null = null) {
    const isSame = view && view.latitude === next.latitude && view.longitude === next.longitude && view.zoom === next.zoom;
    view = next;
    pin = nextPin;
    found = nextFound;
    if (shown && !isSame && !onPick) { // another photo: its map must never show the place of the last one
      shown = null;
      picture.hidden = true;
    }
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
      found = null;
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
      view = shown = null;
      picture.hidden = true;
      say('');
    },
  };
}
