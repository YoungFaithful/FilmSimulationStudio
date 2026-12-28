// The controls of the "Develop" view. Everything offered comes from the look model; what the photo does not allow is locked.
import { filmById, FILMS, isAllowed, lockOf, valueOf, valuesOf } from '../core/look.mjs';
import { h, icon, onDrag } from './dom.js';
import { canister } from './films.js';
import { t } from './i18n.js';
import { GROUPS, settingName, valueText } from './look-text.js';

const LOCK_TEXT = { rangePriority: 'lockRange', mono: 'lockMono' };
const BUILDERS = { film: filmTiles, wb: whiteBalance, 'wb-shift': shiftPad, grain };

/**
 * @param {(key: string, value: string | null) => void} onChange null = back to as shot
 * @returns {{ groups: Element[], update: (shot: { edits: object, asShot: object | null }) => void }}
 */
export function createPanel(onChange) {
  const updates = [];
  const control = (key) => {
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
      if (shot.asShot) update(shot);
    });
    return element;
  };
  const groups = GROUPS.map(([name, keys]) => {
    const reset = h('button.quiet.icon-only.group-reset', { title: t('resetGroup'), aria: t('resetGroup'), onclick: () => keys.forEach((key) => onChange(key, null)) }, icon('reset'));
    updates.push((shot) => { reset.hidden = !keys.some((key) => shot.edits[key] !== undefined); });
    return panelGroup(name, reset, keys.map(control));
  });
  return { groups, control, update: (shot) => updates.forEach((update) => update(shot)) };
}

export function panelGroup(name, extra, ...content) {
  const body = h('div.group-body', null, content);
  const toggle = h('button.quiet.group-title', {
    ariaExpanded: 'true',
    onclick: () => {
      body.hidden = !body.hidden;
      toggle.ariaExpanded = String(!body.hidden);
    },
  }, icon('back'), t(name));
  return h('section.group', null, h('header', null, toggle, extra), body);
}

const nameOf = (key) => h('span.setting-name', null, settingName(key));

function slider(key, change) {
  const values = valuesOf(key);
  const input = h('input', {
    type: 'range', min: 0, max: values.length - 1, step: 1, title: t('resetHint'), aria: settingName(key),
    oninput: () => change(values[input.value]),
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

function mark(button, isActive, isEnabled) {
  button.classList.toggle('active', isActive);
  button.ariaPressed = String(isActive);
  button.disabled = !isEnabled;
}

function options(names, label, text, choose) {
  const buttons = names.map((name) => h('button', { onclick: () => choose(name) }, text(name)));
  return {
    box: h('div.segments', { role: 'group', aria: label }, buttons),
    select: (value, allowed = () => true) => buttons.forEach((button, i) => mark(button, names[i] === value, allowed(names[i]))),
  };
}

function segments(key, change) {
  const { box, select } = options(valuesOf(key), key, (name) => valueText(key, name), change);
  return {
    element: h('div.setting', null, nameOf(key), box),
    update: ({ edits, asShot }) => select(valueOf(edits, asShot, key), (value) => isAllowed(key, value, asShot)),
  };
}

function grain(key, change) {
  let size = 'small';
  let strength = 'off';
  const send = () => change(strength === 'off' ? 'off' : `${strength}-${size}`);
  const word = (name) => t('options')[name];
  const first = options(['off', 'weak', 'strong'], settingName(key), word, (value) => { strength = value; send(); });
  const second = options(['small', 'large'], settingName(key), word, (value) => { size = value; send(); });
  return {
    element: h('div.setting', null, nameOf(key), h('div.stacked', null, first.box, second.box)),
    update({ edits, asShot }) {
      [strength, size = size] = (valueOf(edits, asShot, key) || 'off').split('-');
      first.select(strength);
      second.select(strength === 'off' ? null : size, () => strength !== 'off');
    },
  };
}

function whiteBalance(key, change) {
  const select = h('select', { aria: settingName(key), onchange: () => { change(select.value); select.blur(); } },
    [...valuesOf(key), 'kelvin'].map((name) => h('option', { value: name }, name === 'kelvin' ? t('kelvinMode') : valueText(key, name))));
  return {
    element: h('div.setting', null, nameOf(key), select),
    update({ edits }) { select.value = edits.kelvin ? 'kelvin' : edits.wb || 'as-shot'; },
  };
}

/** Red to the right, blue to the top, like in the camera. */
function shiftPad(key, change) {
  const dot = h('i.pad-dot');
  const start = h('i.pad-start');
  const output = h('span.setting-value');
  let current = [0, 0];
  const set = (...shift) => change(shift.map((v) => Math.max(-9, Math.min(9, v))).join(':'));
  const place = (el, [red, blue]) => {
    el.style.left = `${((red + 9.5) / 19) * 100}%`;
    el.style.top = `${((9.5 - blue) / 19) * 100}%`;
  };
  const pad = h('div.pad', {
    tabIndex: 0, role: 'application', title: t('resetHint'),
    ondblclick: () => change(null),
    onkeydown: (event) => {
      const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[event.key];
      if (!step) return;
      event.preventDefault();
      event.stopPropagation();
      set(current[0] + step[0], current[1] + step[1]);
    },
  }, h('i.pad-x'), h('i.pad-y'), start, dot, h('span.pad-r', null, 'R'), h('span.pad-b', null, 'B'));
  onDrag(pad, (press) => {
    const move = (event) => {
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
      current = value.split(':').map(Number);
      place(dot, current);
      place(start, (asShot.look[key] || '0:0').split(':').map(Number));
      output.textContent = valueText(key, value);
    },
  };
}

function filmTiles(key, change) {
  const tiles = FILMS.map(({ id, label, sub }) => h('button.film-tile', { onclick: () => change(id), title: [label, sub].filter(Boolean).join(' / ') }, canister(id), h('span', null, label)));
  const note = h('p.note');
  return {
    element: h('div.films-setting', null, h('div.film-tiles', null, tiles), note),
    update({ edits, asShot }) {
      FILMS.forEach(({ id }, i) => {
        mark(tiles[i], id === valueOf(edits, asShot, key), isAllowed(key, id, asShot));
        tiles[i].classList.toggle('as-shot', id === asShot.look.film);
      });
      note.hidden = Boolean(filmById(asShot.look.film)) && !asShot.tinted;
      note.textContent = asShot.tinted ? t('lockTinted') : t('asShotFilm', asShot.filmName);
    },
  };
}
