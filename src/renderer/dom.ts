// Small DOM helpers. Text always ends up in text nodes, never in markup.
import type { PagePhoto } from './state.js';

type NameOf<Tag extends string> = Tag extends `${infer Name}.${string}` ? Name : Tag;
/** The element that h() makes for 'div.cell.current'. */
export type ElementFor<Tag extends string> = NameOf<Tag> extends keyof HTMLElementTagNameMap ? HTMLElementTagNameMap[NameOf<Tag>] : HTMLElement;
type EventFor<Type extends string> = Type extends keyof HTMLElementEventMap ? HTMLElementEventMap[Type] : Event;
type Listener<E, Type extends string> = (event: EventFor<Type> & (Type extends 'change' | 'input' ? { readonly target: E } : unknown)) => unknown;
/** Properties of an element. Texts can be given as numbers, like the DOM accepts them. */
export type Props<E> = {
  [Name in keyof E]?: Name extends `on${infer Type}` ? Listener<E, Type> : E[Name] extends string ? string | number : E[Name];
} & {
  /** For `aria-label`. */
  aria?: string;
  /** The photo that a tile of the filmstrip shows. */
  photo?: PagePhoto;
};
export type Child = Node | string | number | false | null | undefined | readonly Child[];

/**
 * @param tag tag name with optional classes: 'div.cell.current'
 * @param props `on*` functions become listeners, everything else is set as a property
 */
export function h<Tag extends string>(tag: Tag, props?: Props<ElementFor<Tag>> | null, ...children: Child[]): ElementFor<Tag> {
  const [name, ...classes] = tag.split('.');
  const el = document.createElement(name!);
  if (classes.length) el.className = classes.join(' ');
  for (const [key, value] of Object.entries(props || {})) {
    if (key.startsWith('on')) el.addEventListener(key.slice(2), value as EventListener);
    else if (key === 'aria') el.setAttribute('aria-label', value as string);
    else (el as unknown as Record<string, unknown>)[key] = value;
  }
  for (const child of (children as unknown[]).flat(Infinity) as Exclude<Child, readonly Child[]>[]) {
    if (child === null || child === undefined || child === false) continue;
    el.append(child instanceof Node ? child : String(child));
  }
  return el as ElementFor<Tag>;
}

/** Shows a dialog that exists only while it is open. @returns what it was closed with, '' when cancelled */
export function openDialog(dialog: HTMLDialogElement): Promise<string> {
  document.body.append(dialog);
  dialog.showModal();
  return new Promise((resolve) => {
    dialog.addEventListener('close', () => {
      dialog.remove();
      resolve(dialog.returnValue);
    });
  });
}

type PointerMove = (event: PointerEvent) => void;
/** Dragging with the main button. `begin` gets every press and returns what follows the pointer while the button is down. */
export function onDrag(element: HTMLElement, begin: (event: PointerEvent) => PointerMove) {
  let move: PointerMove | null = null;
  element.addEventListener('pointerdown', (event) => {
    move = begin(event);
    if (event.button === 0) element.setPointerCapture(event.pointerId);
  });
  element.addEventListener('pointermove', (event) => { if (element.hasPointerCapture(event.pointerId)) move?.(event); });
}

const PATHS = {
  reject: 'M4 4l8 8M12 4l-8 8',
  keep: 'M3 8.5l3.2 3.2L13 4.8',
  disk: 'M2.5 9.5h11v3.5h-11zM4 9.5l1.4-6h5.2l1.4 6M11 11.3h.6',
  cloud: 'M4.8 12.5a2.8 2.8 0 0 1-.3-5.6 3.7 3.7 0 0 1 7.1.8 2.4 2.4 0 0 1-.3 4.8zM8 11V7.4M6.5 8.7L8 7.2l1.5 1.5',
  play: 'M5.5 3.5v9l7-4.5z',
  back: 'M10 3L5 8l5 5',
  info: 'M8 7.2v4M8 4.8v.4M14 8A6 6 0 1 1 2 8a6 6 0 0 1 12 0z',
  folder: 'M2 4.2h4.2l1.3 1.6H14v7H2z',
  card: 'M4 2h6l2.5 2.5V14H4zM6 4v2M8 4v2M10 4.6V6',
  clock: 'M8 4.6V8l2.3 1.5M14 8A6 6 0 1 1 2 8a6 6 0 0 1 12 0z',
  help: 'M6 6.2A2 2 0 1 1 8.6 8c-.4.2-.6.5-.6 1v.4M8 11.4v.3M14 8A6 6 0 1 1 2 8a6 6 0 0 1 12 0z',
  develop: 'M2.5 4.5h7M12.5 4.5h1M2.5 11.5h1M6.5 11.5h7M11 3v3M5 10v3',
  film: 'M3 4h7v9H3zM5 2.5h3V4M10 5.5h3.5v5H10M12 5.5v.6M12 9.9v.6',
  trash: 'M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5',
  reset: 'M3.5 6.5a5 5 0 1 1-.4 3M3.2 3.2v3.4h3.4',
  up: 'M3 10l5-5 5 5',
  down: 'M3 6l5 5 5-5',
  forward: 'M6 3l5 5-5 5',
  plus: 'M8 3v10M3 8h10',
  minus: 'M3 8h10',
  more: 'M3.5 8h.01M8 8h.01M12.5 8h.01',
  undo: 'M5.5 3L2.5 6l3 3M2.8 6h6.4a3.6 3.6 0 0 1 0 7.2H6',
  redo: 'M10.5 3l3 3-3 3M13.2 6H6.8a3.6 3.6 0 0 0 0 7.2H10',
  grid: 'M2.5 3h4.5v4h-4.5zM9 3h4.5v4H9zM2.5 9h4.5v4h-4.5zM9 9h4.5v4H9z',
  single: 'M2 3.5h12v9H2z',
  settings: 'M8 5.8a2.2 2.2 0 1 0 0 4.4 2.2 2.2 0 0 0 0-4.4zM8 1.8v2M8 12.2v2M1.8 8h2M12.2 8h2M3.6 3.6l1.4 1.4M11 11l1.4 1.4M12.4 3.6L11 5M5 11l-1.4 1.4',
  pin: 'M8 14.2S3.8 9.6 3.8 6.4a4.2 4.2 0 0 1 8.4 0C12.2 9.6 8 14.2 8 14.2zM8 5.2a1.3 1.3 0 1 0 0 2.6 1.3 1.3 0 0 0 0-2.6z',
  search: 'M11 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0zM10 10l3.5 3.5',
  drag: 'M8 9.5V2.5M5.5 5L8 2.5 10.5 5M3 8.5v5h10v-5',
  warn: 'M8 2.5l6 11H2zM8 6.5v3.4M8 11.6v.3',
};

export type IconName = keyof typeof PATHS;

export function icon(name: IconName) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('class', `icon icon-${name}`);
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', PATHS[name]);
  svg.append(path);
  return svg;
}
