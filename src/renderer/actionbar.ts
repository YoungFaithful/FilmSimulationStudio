// The bar below the grid and the single photo: at the left what it is about, then what can be done with it, at the right the
// next step. What it offers is decided in visible.ts.
import type { CommandName, MenuEntry } from '../shared/ipc.js';
import { isPossible, run, syncMenu } from './commands.js';
import { h, icon, type Child } from './dom.js';
import { createTray } from './drag-tray.js';
import { hotkey } from './format.js';
import { t } from './i18n.js';
import { photoLine } from './loupe.js';
import { hintDone, markOf, needsHint, on, selectedPhotos, state, type PagePhoto } from './state.js';
import { allMarked, barContent } from './visible.js';

export const PHOTO_MENU: MenuEntry[] = [
  'single', 'toggleSelect', '-', 'keep', 'reject', 'clearMarks', 'takeRaw', '-', 'develop', 'pasteLook', '-', 'shift', 'reveal', '-', 'selectAll', 'selectNone',
];

export interface CommandButton extends HTMLButtonElement { action: CommandName }

/** A button that runs a command. The key is only a hint. @param tag classes */
export function commandButton(name: CommandName, tag: '' | `.${string}`, content: Child, hint: string, key?: string) {
  const button = h(`button${tag}`, { onclick: () => run(name), title: key ? `${hint} (${hotkey(key)})` : hint, aria: hint }, content) as CommandButton;
  button.action = name; // 'command' is taken by HTML
  return button;
}

/** @param unmark takes one mark off again: what a click on a pressed button does */
export function initActionBar(unmark: (name: 'keep' | 'reject') => void) {
  const bar = document.getElementById('actionbar')!;
  const count = h('strong.selected-count');
  const hint = h('span.dim.select-hint', null, t('selectHint'));
  const all = commandButton('selectAll', '.quiet', t('selectAll'), t('selectAll'), '⌘A');
  const none = commandButton('selectNone', '.quiet', t('selectNone'), t('selectNone'), 'Esc');
  /** One decision with two answers. A second click on the same answer takes it back. */
  const answer = (name: 'keep' | 'reject', label: string, title: string, key: string) => {
    const button = commandButton(name, `.mark-${name}`, [icon(name), label], title, key);
    button.addEventListener('click', (event) => {
      if (button.ariaPressed !== 'true') return;
      event.stopImmediatePropagation();
      unmark(name);
    }, { capture: true });
    return button;
  };
  const reject = answer('reject', t('doReject'), t('kReject'), 'X');
  const keep = answer('keep', t('doKeep'), t('kKeep'), 'P');
  const decide = h('div.segments.decide', { role: 'group', aria: t('decision') }, reject, keep);
  const raw = commandButton('takeRaw', '.mark-raw', [icon('disk'), h('span.short', null, 'RAW'), h('span.long', null, t('doTakeRaw'))], t('takeRawHint'), 'F');
  const tray = createTray(() => (state.selection.size ? selectedPhotos() : [state.current].filter(Boolean) as PagePhoto[]), () => state.selection.size > 0);
  const finish = commandButton('finish', '.primary', t('finish'), t('finishHint'), '⌘↩');
  const develop = commandButton('develop', '.primary', h('span'), t('developKey'), 'D');
  const buttons = [all, none, reject, keep, raw, finish, develop];
  bar.append(h('div.ab-select', null, count, none, all, hint, photoLine), h('div.ab-next', null, decide, raw, tray.element, finish, develop));

  function draw() {
    const isSingle = state.mode === 'loupe';
    bar.hidden = !state.source || !(isSingle || state.mode === 'grid');
    if (bar.hidden) return;
    const selected = state.selection.size;
    if (selected) hintDone('select');
    const about = isSingle ? [state.current].filter(Boolean) as PagePhoto[] : selectedPhotos();
    const { actions } = barContent(about, state.settings.flow);
    count.textContent = selected ? t('selected', selected) : '';
    count.hidden = none.hidden = isSingle || !selected;
    all.hidden = isSingle || selected > 0;
    hint.hidden = isSingle || selected > 0 || !needsHint('select');
    photoLine.hidden = !isSingle;
    decide.hidden = !actions.includes('decide');
    raw.hidden = !actions.includes('takeRaw');
    tray.element.hidden = !actions.includes('drag');
    finish.hidden = !actions.includes('finish');
    develop.hidden = !actions.includes('develop');
    const marks = about.map(markOf);
    reject.ariaPressed = String(allMarked(marks, 'reject'));
    keep.ariaPressed = String(allMarked(marks, 'keep'));
    raw.ariaPressed = String(allMarked(about.filter((p) => p.raw && p.image).map(markOf), 'raw'));
    tray.update();
    develop.lastChild!.textContent = about.length > 1 ? t('developThese', about.length) : t('developThis');
    for (const button of buttons) button.disabled = !isPossible(button.action);
    syncMenu();
  }
  for (const event of ['photos', 'view', 'marks', 'selection', 'current', 'mode', 'versions', 'settings'] as const) on(event, draw);
  return draw;
}
