// The bar below the grid and the single photo: at the left what it is about, then what can be done with it, at the right the
// next step. It stays on one line: when it gets narrow, the drag field gives way (style.css). What it offers is decided in visible.ts.
import type { CommandName, MenuEntry } from '../shared/ipc.js';
import { isPossible, run, syncMenu } from './commands.js';
import { h, type Child } from './dom.js';
import { createTray } from './drag-tray.js';
import { hotkey } from './format.js';
import { t } from './i18n.js';
import { icon } from './icons.js';
import { canPasteTo } from './location-state.js';
import { photoLine } from './loupe.js';
import { hintDone, markOf, needsHint, on, selectedPhotos, state, type PagePhoto } from './state.js';
import { hasExtraRaw, isTakenBack } from './decision.js';
import { barContent } from './visible.js';

export const PHOTO_MENU: MenuEntry[] = [
  'single', 'toggleSelect', '-', 'drop', 'keepRaw', '-', 'develop', 'pasteLook', '-', 'shift', 'locationSet', 'reveal', '-', 'selectAll', 'selectNone',
];

export interface CommandButton extends HTMLButtonElement { action: CommandName }

/** A button that runs a command. The key is only a hint. @param tag classes */
export function commandButton(name: CommandName, tag: '' | `.${string}`, content: Child, hint: string, key?: string) {
  const button = h(`button${tag}`, { onclick: () => run(name), title: key ? `${hint} (${hotkey(key)})` : hint, aria: hint }, content) as CommandButton;
  button.action = name; // 'command' is taken by HTML
  return button;
}

export function initActionBar() {
  const bar = document.getElementById('actionbar')!;
  const count = h('strong.selected-count');
  const hint = h('span.dim.select-hint', null, t('selectHint'));
  const all = commandButton('selectAll', '.quiet', t('selectAll'), t('selectAll'), '⌘A');
  const none = commandButton('selectNone', '.quiet', t('selectNone'), t('selectNone'), 'Esc');
  // One decision: kept unless one of these is pressed. The keys are about the photo with the frame, so they are only named there.
  const key = (name: string) => h('kbd', { ariaHidden: 'true' }, hotkey(name));
  const drop = commandButton('drop', '.mark-drop', [icon('drop'), t('drop'), key('⌫')], t('dropHint'));
  const raw = commandButton('keepRaw', '.mark-raw', [icon('save'), t('keepRaw'), key('R')], t('keepRawHint'));
  const paste = commandButton('locationPaste', '', [icon('pin'), h('span.is-long'), h('span.is-short', null, t('locationPasteShort'))], t('locationPasteHint'));
  /** In the overview the selection, in the single photo the one on the screen, whatever is selected: for the whole bar. */
  const meant = () => (state.mode === 'loupe' ? [state.current].filter(Boolean) as PagePhoto[] : selectedPhotos());
  const tray = createTray(meant, () => state.mode === 'grid');
  const finish = commandButton('finish', '', t('finish'), t('finishHint'), '⌘↩');
  const develop = commandButton('develop', '', h('span'), t('developKey'), 'D');
  const developHint = develop.title;
  const canDevelop = state.env.platform === 'darwin';
  const buttons = [all, none, drop, raw, paste, finish, develop];
  bar.append(h('div.ab-select', null, count, none, all, hint, photoLine), h('div.ab-next', null, drop, raw, paste, tray.element, canDevelop ? [finish, develop] : [develop, finish]));

  function draw() {
    const isSingle = state.mode === 'loupe';
    bar.hidden = !state.source || !(isSingle || state.mode === 'grid');
    if (bar.hidden) return;
    const selected = state.selection.size;
    if (selected) hintDone('select');
    const about = meant();
    const { actions, primary } = barContent(about, state.settings.flow, isSingle && state.photos.some(hasExtraRaw), canDevelop, !isSingle && canPasteTo(about));
    count.textContent = selected ? t('selected', selected) : '';
    count.hidden = none.hidden = isSingle || !selected;
    all.hidden = isSingle || selected > 0;
    hint.hidden = isSingle || selected > 0 || !needsHint('select');
    photoLine.hidden = !isSingle;
    bar.classList.toggle('is-single', isSingle);
    drop.hidden = !actions.includes('drop');
    raw.hidden = !actions.includes('keepRaw');
    paste.hidden = !actions.includes('pasteLocation');
    paste.querySelector('.is-long')!.textContent = t('locationPasteTo', about.length);
    tray.element.hidden = !actions.includes('drag');
    finish.hidden = !actions.includes('finish');
    develop.hidden = !actions.includes('develop');
    finish.classList.toggle('primary', primary === 'finish');
    develop.classList.toggle('primary', primary === 'develop');
    const raws = about.filter(hasExtraRaw);
    drop.ariaPressed = String(isTakenBack(about.map(markOf), 'dropped'));
    raw.ariaPressed = String(isTakenBack(raws.map(markOf), 'raw'));
    tray.update();
    finish.textContent = t(isSingle ? 'finishCard' : 'finish'); // beside buttons about one photo
    develop.lastChild!.textContent = about.length > 1 ? t('developThese', about.length) : t('developThis');
    for (const button of buttons) button.disabled = !isPossible(button.action);
    raw.disabled ||= !raws.length;
    develop.disabled ||= !about.some((photo) => photo.raw);
    develop.title = develop.disabled ? t('noRaw') : developHint;
    raw.title = raws.length ? `${t('keepRawHint')} (R)` : about[0] ? t(about[0].raw ? 'rawAnyway' : 'noRaw') : '';
    drop.title = `${t('dropHint')} (${hotkey('⌫')})`;
    syncMenu();
  }
  for (const event of ['photos', 'view', 'marks', 'selection', 'current', 'mode', 'versions', 'settings', 'shifts', 'copied'] as const) on(event, draw);
  return draw;
}
