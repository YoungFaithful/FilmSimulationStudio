// The look editor of the camera area: the panel of the photo lab, without a photo. A setting that is not in the look has no
// value here; the camera then keeps its own.
import { change, cleanLook, SETTINGS, type Look, type SettingKey } from '../core/look.mjs';
import type { AsShot } from '../shared/types.js';
import { createPanel } from './develop-panel.js';
import { h, openDialog } from './dom.js';
import { t } from './i18n.js';
import { icon } from './icons.js';
import type { GroupName } from './look-text.js';

/** Stands in for the photo: knows no value and allows everything. */
const NOTHING: AsShot = {
  look: Object.fromEntries(Object.keys(SETTINGS).map((key) => [key, null])) as AsShot['look'], filmName: '', mono: false, tinted: false, rangePriority: false, range: 400,
};
/** Where a new look begins: everything set and neutral. */
export const NEW_LOOK: Look = cleanLook({
  film: 'provia', 'dynamic-range': 100, highlight: 0, shadow: 0, colour: 0, sharpness: 0, nr: 0, clarity: 0, grain: 'off', 'colour-chrome': 'off', 'fx-blue': 'off', 'smooth-skin': 'off', wb: 'auto', 'wb-shift': '0:0',
});

/**
 * @param canDelete for a look that exists
 * @returns `null` when cancelled
 */
export async function editLook(title: string, initial: { name: string; look: Look }, canDelete = false): Promise<{ name: string; look: Look } | 'delete' | null> {
  let look = { ...initial.look };
  const open = new Set<GroupName>(['gFilm', 'gLight', 'gColour', 'gDetail']);
  const panel = createPanel({
    onChange(key: SettingKey, value: string | null) {
      if (key === 'wb' && value === 'kelvin') [key, value] = ['kelvin', look.kelvin || '5000'];
      if (key === 'wb' && value === 'as-shot') value = null;
      if (key === 'wb' && !value) delete look.kelvin;
      look = change(look, NOTHING, key, value);
      panel.update({ edits: look, asShot: NOTHING });
    },
    before: {}, summary: {}, open, onToggle: () => {},
  });
  const name = h('input', { type: 'text', value: initial.name, maxLength: 60, aria: t('lookName'), oninput: check });
  const save = h('button.primary', { type: 'submit' }, t('save'));
  function check() { save.disabled = !name.value.trim(); }
  const dialog: HTMLDialogElement = h('dialog.sheet.camera-edit', null,
    h('form', { onsubmit: (event) => { event.preventDefault(); if (name.value.trim()) dialog.close('save'); } },
      h('header', null, h('h2', null, title), name),
      h('div.sheet-body', null, panel.groups, h('p.note', null, t('camEditNote'))),
      h('footer', null, canDelete && h('button.quiet', { onclick: () => dialog.close('delete') }, icon('trash'), t('camDelete')), h('span.space'),
        h('button', { onclick: () => dialog.close() }, t('cancel')), save)));
  for (const button of dialog.querySelectorAll('button')) if (button !== save) button.type = 'button';
  dialog.querySelector<HTMLOptionElement>('option[value="as-shot"]')!.textContent = t('camKeeps');
  panel.update({ edits: look, asShot: NOTHING });
  check();
  const closed = openDialog(dialog);
  name.select();
  const answer = await closed;
  return answer === 'delete' ? 'delete' : answer === 'save' ? { name: name.value.trim(), look } : null;
}
