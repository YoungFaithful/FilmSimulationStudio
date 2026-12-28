// Developed pictures that could be saved nowhere: a small button in the app bar, in every area, until none is left.
import { keptItem } from './develop.js';
import { h, openDialog } from './dom.js';
import { t } from './i18n.js';
import { icon } from './icons.js';
import { on, state } from './state.js';

export function createUnsavedChip() {
  const chip = h('button.unsaved-chip', { title: t('unsavedLead'), onclick: openUnsaved });
  const draw = () => {
    chip.hidden = !state.unsaved.length;
    chip.replaceChildren(icon('warn'), t('unsaved', state.unsaved.length));
  };
  draw();
  on('unsaved', draw);
  return chip;
}

function openUnsaved() {
  const dialog: HTMLDialogElement = h('dialog.sheet.unsaved', null,
    h('header', null, h('h2', null, t('unsaved', state.unsaved.length)), h('p.dim', null, t('unsavedLead'))),
    h('div.sheet-body', null, h('ul', null, state.unsaved.map(keptItem))),
    h('footer', null, h('button', { onclick: () => dialog.close() }, t('done'))));
  return openDialog(dialog);
}
