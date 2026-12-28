// Maps and place names from OpenStreetMap are only used after the user agreed here. The main process checks that again.
import { h, openDialog } from './dom.js';
import { t } from './i18n.js';
import { emit, state } from './state.js';

export const isOnline = () => state.settings.openStreetMap === true;

async function save(patch: { openStreetMap?: boolean; dragWithoutLocation?: boolean }) {
  Object.assign(state.settings, await window.ft.setSettings(patch));
  emit('settings');
}

/** Explains what is sent to whom. Closing it is a no. @returns whether the user agreed */
export async function askOnline() {
  const dialog: HTMLDialogElement = h('dialog.sheet.explain.online', null,
    h('header', null, h('h2', null, t('onlineTitle'))),
    h('div.sheet-body', null, h('p', null, t('onlineSent')), h('p.note', null, t('onlineNote'))),
    h('footer', null, h('button', { onclick: () => dialog.close() }, t('onlineNo')), h('button.primary', { onclick: () => dialog.close('yes') }, t('onlineYes'))));
  const isYes = (await openDialog(dialog)) === 'yes';
  await save({ openStreetMap: isYes });
  return isYes;
}

/** For the settings. @param redraw called after a change */
export const onlineChoice = (redraw: () => void) => [
  h('h3', null, t('location')),
  h('label.choice', null, h('input', { type: 'checkbox', checked: isOnline(), onchange: async (e) => {
    if (e.target.checked) await askOnline();
    else await save({ openStreetMap: false });
    redraw();
  } }), h('span', null, h('strong', null, t('onlineSetting')), h('span.dim', null, t('onlineSettingText')))),
];

/** Where dragging is explained, and in the settings. */
export const dragLocationChoice = (redraw: () => void) => h('label.choice', null,
  h('input', { type: 'checkbox', checked: Boolean(state.settings.dragWithoutLocation), onchange: (e) => save({ dragWithoutLocation: e.target.checked }).then(redraw) }),
  h('span', null, h('strong', null, t('dragWithoutLocation')), h('span.dim', null, t(state.settings.dragOriginals ? 'dragWithoutLocationSwitch' : 'dragWithoutLocationText'))));
