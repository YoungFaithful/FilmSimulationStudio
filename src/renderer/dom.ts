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
