// The bar below the grid and the single photo: what is selected, what to do with it, and the next step at the right.
import type { CommandName, MenuEntry } from '../shared/ipc.js';
import { isPossible, popupMenu, run, syncMenu } from './commands.js';
import { h, icon, type Child } from './dom.js';
import { createTray } from './drag-tray.js';
import { hotkey } from './format.js';
import { t } from './i18n.js';
import { hasStep, isSelected, markOf, on, selectedPhotos, state, type PagePhoto } from './state.js';

export const PHOTO_MENU: MenuEntry[] = [
  'single', 'toggleSelect', '-', 'keep', 'reject', 'clearMarks', 'takeRaw', '-', 'develop', 'pasteLook', '-', 'shift', 'locationSet', 'reveal', '-', 'selectAll', 'selectNone',
];

export interface CommandButton extends HTMLButtonElement { action: CommandName }

/** A button that runs a command. The key is only a hint. @param tag classes */
export function commandButton(name: CommandName, tag: '' | `.${string}`, content: Child, hint: string, key?: string) {
  const button = h(`button${tag}`, { onclick: () => run(name), title: key ? `${hint} (${hotkey(key)})` : hint }, content) as CommandButton;
  button.action = name; // 'command' is taken by HTML
  return button;
}

export function initActionBar() {
  const bar = document.getElementById('actionbar')!;
  const count = h('strong.selected-count');
  const hint = h('span.dim.select-hint', null, t('selectHint', hotkey('⌘'), hotkey('⇧')));
  const all = commandButton('selectAll', '', t('selectAll'), t('selectAll'), '⌘A');
  const none = commandButton('selectNone', '', t('selectNone'), t('selectNone'), 'Esc');
  const box = h('i.box', null, icon('keep'));
  const tick = commandButton('toggleSelect', '.select-this', [box, h('span')], t('selectPhoto'), 'S');
  const previous = commandButton('previous', '.icon-only.big', icon('back'), t('previous'), '←');
  const next = commandButton('next', '.icon-only.big', icon('forward'), t('next'), '→');
  const reject = commandButton('reject', '.big.mark-reject', [icon('reject'), t('doReject')], t('kReject'), 'X');
  const keep = commandButton('keep', '.big.mark-keep', [icon('keep'), t('doKeep')], t('kKeep'), 'P');
  const raw = commandButton('takeRaw', '.mark-raw', 'RAW', t('takeRawHint'), 'F');
  const more = h('button.icon-only', { title: t('more'), aria: t('more'), onclick: () => popupMenu(PHOTO_MENU, null) }, icon('more'));
  const tray = createTray(() => (state.selection.size ? selectedPhotos() : [state.current].filter(Boolean) as PagePhoto[]), () => state.selection.size > 0);
  const finish = commandButton('finish', '.big', [icon('disk'), t('finish')], t('finishHint'), '⌘↩');
  const develop = commandButton('develop', '.big', h('span'), t('developKey'), 'D');
  const buttons = [all, none, tick, previous, next, reject, keep, raw, finish, develop];
  bar.append(h('div.ab-select', null, tick, count, all, none, hint), h('div.ab-marks', null, previous, reject, keep, raw, next, more), h('div.ab-next', null, tray.element, finish, develop));

  function draw() {
    const isSingle = state.mode === 'loupe';
    bar.hidden = !state.source || !(isSingle || state.mode === 'grid');
    if (bar.hidden) return;
    const selected = state.selection.size;
    count.textContent = selected ? t('selected', selected) : '';
    count.hidden = !selected;
    none.hidden = !selected || isSingle;
    hint.hidden = selected > 0 || isSingle;
    tick.hidden = !isSingle;
    all.hidden = isSingle;
    if (isSingle && state.current) {
      tick.classList.toggle('active', isSelected(state.current));
      tick.lastChild!.textContent = t(isSelected(state.current) ? 'isSelected' : 'doSelect');
    }
    for (const button of [previous, next]) button.hidden = !isSingle;
    for (const button of [reject, keep, raw]) button.hidden = !hasStep('cull');
    const about = isSingle || !selected ? [state.current].filter(Boolean) as PagePhoto[] : selectedPhotos();
    const every = (flag: 'reject' | 'keep' | 'raw') => about.length > 0 && about.every((photo) => markOf(photo)[flag]);
    reject.classList.toggle('active', every('reject'));
    keep.classList.toggle('active', every('keep'));
    raw.classList.toggle('active', every('raw'));
    tray.element.hidden = !hasStep('share');
    tray.update();
    finish.hidden = !hasStep('backup');
    develop.hidden = !hasStep('develop');
    develop.lastChild!.textContent = !isSingle && selected > 1 ? t('developThese', selected) : t('developThis');
    develop.classList.toggle('primary', hasStep('develop'));
    finish.classList.toggle('primary', !hasStep('develop'));
    for (const button of buttons) button.disabled = !isPossible(button.action);
    more.disabled = !state.current;
    syncMenu();
  }
  for (const event of ['photos', 'view', 'marks', 'selection', 'current', 'mode', 'versions', 'settings'] as const) on(event, draw);
  return draw;
}
