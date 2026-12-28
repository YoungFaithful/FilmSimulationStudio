import { h } from './dom.js';
import { t } from './i18n.js';

/** Asks for a name. @returns {Promise<string | null>} null when cancelled */
export function askName(title, initial = '') {
  return new Promise((resolve) => {
    let answer = null;
    const input = h('input', { type: 'text', value: initial, maxLength: 60, aria: t('lookName') });
    const ok = h('button.primary', { type: 'submit' }, t('save'));
    const check = () => { ok.disabled = !input.value.trim(); };
    const dialog = h('dialog.sheet.prompt', { onclose: () => { dialog.remove(); resolve(answer); } },
      h('form', {
        onsubmit: (event) => {
          event.preventDefault();
          answer = input.value.trim();
          if (answer) dialog.close();
        },
      },
      h('header', null, h('h2', null, title)),
      h('div.sheet-body', null, input),
      h('footer', null, h('button', { type: 'button', onclick: () => dialog.close() }, t('cancel')), ok)));
    input.addEventListener('input', check);
    check();
    document.body.append(dialog);
    dialog.showModal();
    input.select();
  });
}
