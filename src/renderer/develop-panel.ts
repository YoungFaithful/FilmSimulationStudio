// The controls of the "Develop" view. Everything offered comes from the look model; what the photo does not allow is locked.
import { filmById, FILMS, isAllowed, lockOf, valueOf, valuesOf, type Look, type SettingKey } from '../core/look.mjs';
import type { AsShot } from '../shared/types.js';
import { h, onDrag, type Child } from './dom.js';
import { canister } from './films.js';
import { t } from './i18n.js';
import { icon } from './icons.js';
import { GROUPS, groupSummary, settingName, valueText, type GroupName } from './look-text.js';

/** What the panel shows: a photo, and the changes to it. */
export interface PanelShot { edits: Look; asShot: AsShot | null }
/** `null` = back to as shot. */
type Change = (value: string | null) => void;
/** One setting on the panel; `update` is only called for a photo whose values are known. */
type Build = (key: SettingKey, change: Change) => { element: HTMLElement; update: (shot: { edits: Look; asShot: AsShot }) => void };
export type Panel = ReturnType<typeof createPanel>;

const LOCK_TEXT = { rangePriority: 'lockRange', mono: 'lockMono' } as const;
const BUILDERS: Partial<Record<SettingKey, Build>> = { film: filmTiles, wb: whiteBalance, 'wb-shift': shiftPad, grain };

export interface PanelOptions {
  /** `null` = back to as shot. */
  onChange: (key: SettingKey, value: string | null) => void;
  /** What a group has above its settings, and says before them when closed. */
  before: Partial<Record<GroupName, HTMLElement[]>>;
  summary: Partial<Record<GroupName, () => string>>;
  /** The open groups; the panel keeps it up to date. */
  open: Set<GroupName>;
  onToggle: () => void;
}

export function createPanel(options: PanelOptions) {
  const { onChange } = options;
  const updates: ((shot: PanelShot) => void)[] = [];
  const control = (key: SettingKey) => {
    const build = BUILDERS[key] || (valuesOf(key).length > 3 ? slider : segments);
    const { element, update } = build(key, (value) => onChange(key, value));
    element.dataset.setting = key;
    updates.push((shot) => {
      const lock = shot.asShot && lockOf(key, shot.edits, shot.asShot);
      element.inert = !shot.asShot || Boolean(lock);
      element.classList.toggle('off', element.inert);
      element.classList.toggle('changed', shot.edits[key] !== undefined);
      if (lock) element.dataset.lock = t(LOCK_TEXT[lock]);
      else delete element.dataset.lock;
      if (key === 'dynamic-range') element.title = shot.asShot ? t('rangeLimit', shot.asShot.range) : '';
      if (shot.asShot) update(shot as { edits: Look; asShot: AsShot });
    });
    return element;
  };
  const parts = GROUPS.map(([name, keys]) => {
    const { element, update } = panelGroup(name, keys, keys.map(control), options);
    updates.push(update);
    return element;
  });
  return { groups: parts, update: (shot: PanelShot) => updates.forEach((update) => update(shot)) };
}

/** Closed, a group says its values in one line; a dot says that something in it was changed. The films are pictures, so their name stays. */
function panelGroup(name: GroupName, keys: SettingKey[], controls: Child[], { onChange, before, summary, open, onToggle }: PanelOptions) {
  const body = h('div.group-body', { hidden: !open.has(name) }, before[name], controls);
  const line = h('span.group-summary');
  const toggle: HTMLButtonElement = h('button.quiet.group-title', { onclick: () => {
    body.hidden = !body.hidden;
    if (body.hidden) open.delete(name);
    else open.add(name);
    draw();
    onToggle();
  } }, icon('forward'), h('span.group-name', null, t(name)), h('i.group-dot', { title: t('chipLook') }), line);
  const reset = h('button.quiet.icon-only.group-reset', { title: t('resetGroup'), aria: t('resetGroup'), onclick: () => keys.forEach((key) => onChange(key, null)) }, icon('reset'));
  let isChanged = false;
  const draw = () => {
    toggle.ariaExpanded = String(!body.hidden);
    line.hidden = !body.hidden && name !== 'gFilm';
    reset.hidden = body.hidden || !isChanged;
  };
  draw();
  return {
    element: h('section.group', null, h('header', null, toggle, reset), body),
    update({ edits, asShot }: PanelShot) {
      isChanged = keys.some((key) => edits[key] !== undefined);
      toggle.classList.toggle('changed', isChanged);
      line.textContent = [summary[name]?.(), asShot && groupSummary(keys, edits, asShot)].filter(Boolean).join(' · ');
      draw();
    },
  };
}

const nameOf = (key: SettingKey) => h('span.setting-name', null, settingName(key));

function slider(key: SettingKey, change: Change): ReturnType<Build> {
  const values = valuesOf(key);
  const input: HTMLInputElement = h('input', {
    type: 'range', min: 0, max: values.length - 1, step: 1, title: t('resetHint'), aria: settingName(key),
    oninput: () => change(values[Number(input.value)]!),
    onpointerup: () => input.blur(), // so the arrow keys move between photos again
  });
  const output = h('span.setting-value');
  const element = h(`div.setting${key === 'kelvin' ? '.kelvin' : ''}`, { ondblclick: () => change(null) }, nameOf(key), input, output);
  return {
    element,
    update({ edits, asShot }) {
      element.hidden = key === 'kelvin' && !edits.kelvin;
      const value = valueOf(edits, asShot, key);
      input.value = String(Math.max(0, values.indexOf(value ?? '0')));
      output.textContent = valueText(key, value);
    },
  };
}

function mark(button: HTMLButtonElement, isActive: boolean, isEnabled: boolean) {
  button.classList.toggle('active', isActive);
  button.ariaPressed = String(isActive);
  button.disabled = !isEnabled;
}

function options(names: string[], label: string, text: (name: string) => Child, choose: (name: string) => void) {
  const buttons = names.map((name) => h('button', { onclick: () => choose(name) }, text(name)));
  return {
    box: h('div.segments', { role: 'group', aria: label }, buttons),
    select: (value: string | null, allowed: (name: string) => boolean = () => true) => buttons.forEach((button, i) => mark(button, names[i] === value, allowed(names[i]!))),
  };
}

function segments(key: SettingKey, change: Change): ReturnType<Build> {
  const { box, select } = options(valuesOf(key), key, (name) => valueText(key, name), change);
  return {
    element: h('div.setting', null, nameOf(key), box),
    update: ({ edits, asShot }) => select(valueOf(edits, asShot, key), (value) => isAllowed(key, value, asShot)),
  };
}

function grain(key: SettingKey, change: Change): ReturnType<Build> {
  let size = 'small';
  let strength = 'off';
  const send = () => change(strength === 'off' ? 'off' : `${strength}-${size}`);
  const word = (name: string) => t('options')[name];
  const first = options(['off', 'weak', 'strong'], settingName(key), word, (value) => { strength = value; send(); });
  const second = options(['small', 'large'], settingName(key), word, (value) => { size = value; send(); });
  return {
    element: h('div.setting', null, nameOf(key), h('div.stacked', null, first.box, second.box)),
    update({ edits, asShot }) {
      [strength, size = size] = (valueOf(edits, asShot, key) || 'off').split('-') as [string, string?];
      first.select(strength);
      second.select(strength === 'off' ? null : size, () => strength !== 'off');
    },
  };
}

function whiteBalance(key: SettingKey, change: Change): ReturnType<Build> {
  const select: HTMLSelectElement = h('select', { aria: settingName(key), onchange: () => { change(select.value); select.blur(); } },
    [...valuesOf(key), 'kelvin'].map((name) => h('option', { value: name }, name === 'kelvin' ? t('kelvinMode') : valueText(key, name))));
  return {
    element: h('div.setting', null, nameOf(key), select),
    update({ edits }) { select.value = edits.kelvin ? 'kelvin' : edits.wb || 'as-shot'; },
  };
}

/** Red to the right, blue to the top, like in the camera. */
type Shift = [red: number, blue: number];
function shiftPad(key: SettingKey, change: Change): ReturnType<Build> {
  const dot = h('i.pad-dot');
  const start = h('i.pad-start');
  const output = h('span.setting-value');
  let current: Shift = [0, 0];
  const set = (...shift: Shift) => change(shift.map((v) => Math.max(-9, Math.min(9, v))).join(':'));
  const place = (el: HTMLElement, [red, blue]: Shift) => {
    el.style.left = `${((red + 9.5) / 19) * 100}%`;
    el.style.top = `${((9.5 - blue) / 19) * 100}%`;
  };
  const pad = h('div.pad', {
    tabIndex: 0, role: 'application', title: t('resetHint'),
    ondblclick: () => change(null),
    onkeydown: (event) => {
      const step = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] } as Record<string, Shift>)[event.key];
      if (!step) return;
      event.preventDefault();
      event.stopPropagation();
      set(current[0] + step[0], current[1] + step[1]);
    },
  }, h('i.pad-x'), h('i.pad-y'), start, dot, h('span.pad-r', null, 'R'), h('span.pad-b', null, 'B'));
  onDrag(pad, (press) => {
    const move = (event: PointerEvent) => {
      const box = pad.getBoundingClientRect();
      set(Math.floor(((event.clientX - box.left) / box.width) * 19) - 9, 9 - Math.floor(((event.clientY - box.top) / box.height) * 19));
    };
    if (press.button === 0) move(press);
    return move;
  });
  return {
    element: h('div.setting.shift', null, h('div.shift-text', null, nameOf(key), output), pad),
    update({ edits, asShot }) {
      const value = valueOf(edits, asShot, key) || '0:0';
      current = value.split(':').map(Number) as Shift;
      place(dot, current);
      place(start, (asShot.look[key] || '0:0').split(':').map(Number) as Shift);
      output.textContent = valueText(key, value);
    },
  };
}

function filmTiles(key: SettingKey, change: Change): ReturnType<Build> {
  const tiles = FILMS.map(({ id, label, sub }) => h('button.film-tile', { onclick: () => change(id), title: [label, sub].filter(Boolean).join(' / '), aria: label }, canister(id), h('span.film-name', null, label)));
  const note = h('p.note');
  return {
    element: h('div.films-setting', null, h('div.film-tiles', null, tiles), note),
    update({ edits, asShot }) {
      FILMS.forEach(({ id }, i) => {
        mark(tiles[i]!, id === valueOf(edits, asShot, key), isAllowed(key, id, asShot));
        tiles[i]!.classList.toggle('as-shot', id === asShot.look.film);
      });
      note.hidden = Boolean(filmById(asShot.look.film)) && !asShot.tinted;
      note.textContent = asShot.tinted ? t('lockTinted') : t('asShotFilm', asShot.filmName);
    },
  };
}
