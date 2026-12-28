// Which single keys belong to the control that has the focus. Rules only, so that they can be tested.

const FIELD = 'input, select, textarea, [contenteditable="true"], [role="slider"], [role="application"]';
const CONTROL = `${FIELD}, button, summary, [role="button"], [role^="menu"], [popover]`;
/** They change marks; someone who is on a control does not mean the photo with them. Without Escape: that always leads out. */
const MARK_KEYS = ['Backspace', 'Delete', 'x', 'r', 'f'];
const PRESS_KEYS = ['Enter', ' '];

/**
 * @param target what has the focus
 * @param key as in KeyboardEvent, letters in lower case
 */
export function belongsToControl(target: Pick<Element, 'closest'> | null, key: string): boolean {
  if (target?.closest?.(FIELD)) return key !== 'Escape';
  return (MARK_KEYS.includes(key) || PRESS_KEYS.includes(key)) && Boolean(target?.closest?.(CONTROL));
}
