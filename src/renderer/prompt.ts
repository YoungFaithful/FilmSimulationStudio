import { h, openDialog } from './dom.js';
import { t } from './i18n.js';

/** Asks for a name. @returns empty when cancelled */
export function askName(title: string, initial = ''): Promise<string> {
  const input = h('input', { type: 'text', value: initial, maxLength: 60, aria: t('lookName'), oninput: check });
  const ok = h('button.primary', { type: 'submit' }, t('save'));
  function check() {
    ok.disabled = !input.value.trim();
  }
  const dialog: HTMLDialogElement = h('dialog.sheet.prompt', null,
    h('form', {
      onsubmit: (event) => {
        event.preventDefault();
        if (input.value.trim()) dialog.close(input.value.trim());
      },
    },
    h('header', null, h('h2', null, title)),
    h('div.sheet-body', null, input),
    h('footer', null, h('button', { type: 'button', onclick: () => dialog.close() }, t('cancel')), ok)));
  check();
  const name = openDialog(dialog);
  input.select();
  return name;
}
