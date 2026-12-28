import { h } from './dom.js';
import { t } from './i18n.js';
import { icon } from './icons.js';
import { state } from './state.js';
import { showTour } from './tour.js';

const dialog = h('dialog.sheet.help');

export function initHelp() {
  document.body.append(dialog);
  dialog.addEventListener('click', () => dialog.close());
}

export function toggleHelp() {
  if (dialog.open) return dialog.close();
  const key = t('key');
  const mac = state.env.platform === 'darwin';
  const mod = mac ? '⌘' : key.ctrl;
  const shift = mac ? '⇧' : key.shift;
  const table = (title: string, rows: [keys: string[], label: string][]) => h('section', null, h('h3', null, title),
    h('dl', null, rows.map(([keys, label]) => [
      h('dt', null, keys.map((k) => h('kbd', null, k))), h('dd', null, label)])));
  dialog.replaceChildren(
    h('header', null, h('h2', null, t('helpTitle'))),
    h('div.sheet-body', null,
      h('ul.tips', null, t('helpTips', mod, shift).map((tip) => h('li', null, tip))),
      h('div.columns', null,
      table(t('helpMark'), [
        [[mac ? '⌫' : key.delete], t('drop')], [['R'], t('keepRaw')], [['T'], t('kShift')],
        [[`${mod} Z`], t('kUndo')], [[`${mod} ${shift} Z`], t('kRedo')]]),
      h('div', null,
        table(t('helpBrowse'), [
          [['←', '→'], t('kArrows')], [['↑', '↓'], t('kRows')], [[key.home, key.end], t('kHome')],
          [['S'], t('kTick')], [[`${mod} ${key.click}`], t('kSelect')], [[`${shift} ${key.click}`], t('kRange')],
          [[`${mod} A`, key.esc], t('kSelectAll')]]),
        table(t('helpView'), [
          [[key.enter, key.esc], t('kEnter')], [[key.space, 'Z'], t('kZoom')], [['+', '−', '0'], t('kZoomKeys')],
          [[key.pinch], t('kPinch')], [[`${mod} ${key.scroll}`], t('kWheel')], [['I'], t('kInfo')],
          [['D'], t('kDevelop')], [[`${mod} 3`, `${mod} 4`], t('kPanel')], [['↑', '↓'], t('kRecipes')], [['L'], t('kLibrary')], [['B'], t('kBefore')],
          [[`${mod} 5`], t('kCamera')], [[`${mod} ${key.enter}`], t('kFinish')], [['?'], t('kHelp')]])))),
    h('footer', null, h('p.note', null, t('helpNote')), h('button', { onclick: () => { dialog.close(); showTour(); } }, icon('help'), t('tourAgain')), h('button.primary', null, t('done'))));
  dialog.showModal();
}
