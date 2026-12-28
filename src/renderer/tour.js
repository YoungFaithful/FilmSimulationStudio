// A short round through the app: at most four pages, each about something that is on the screen right now.
import { h, icon, openDialog } from './dom.js';
import { t } from './i18n.js';
import { hasStep, state } from './state.js';

const PAGES = [
  ['select', null, 'keep', '#area-select'], ['develop', 'develop', 'film', '#area-lab'], ['share', 'share', 'cloud', '.ab-next .tray'], ['backup', 'backup', 'disk', '#actionbar .ab-next'],
];

export async function showTour() {
  const pages = PAGES.filter(([, step]) => !step || hasStep(step));
  let index = 0;
  let lit = null;
  const dialog = h('dialog.sheet.tour');
  const light = (element) => {
    lit?.classList.remove('lit');
    lit = element;
    lit?.classList.add('lit');
  };
  const draw = () => {
    const [name, , sign, target] = pages[index];
    const isLast = index === pages.length - 1;
    light(document.querySelector(target));
    dialog.replaceChildren(
      h('div.tour-page', null, h('span.tour-icon', null, icon(sign)), h('div', null, h('h2', null, t(`tour_${name}`)), h('p', null, t(`tour_${name}Text`)))),
      h('footer', null, h('button.quiet', { onclick: () => dialog.close() }, t('tourSkip')),
        h('span.tour-dots', { aria: t('items', index + 1, pages.length) }, pages.map((_page, i) => h(`i${i === index ? '.active' : ''}`))),
        index > 0 && h('button', { onclick: () => { index -= 1; draw(); } }, t('tourBack')),
        h('button.primary', { onclick: () => { if (isLast) return dialog.close(); index += 1; draw(); } }, t(isLast ? 'tourEnd' : 'tourNext'))));
    dialog.querySelector('footer .primary').focus();
  };
  draw();
  await openDialog(dialog);
  light(null);
  if (!state.settings.tourDone) Object.assign(state.settings, await window.ft.setSettings({ tourDone: true }));
}
