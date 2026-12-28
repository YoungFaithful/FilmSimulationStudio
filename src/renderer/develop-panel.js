// The controls of the "Develop" view. Everything offered comes from the look model; what the photo does not allow is locked.
import { filmById, FILMS, isAllowed, lockOf, valueOf, valuesOf } from '../core/look.mjs';
import { h, icon } from './dom.js';
import { canister } from './films.js';
import { t } from './i18n.js';
import { GROUPS, settingName, valueText } from './look-text.js';

const LOCK_TEXT = { rangePriority: 'lockRange', mono: 'lockMono' };
const closed = new Set(); // groups the user folded

/**
 * @param {(key: string, value: string | null) => void} onChange null = back to as shot
 * @returns {{ groups: Element[], update: (shot: { edits: object, asShot: object | null }) => void }}
 */
export function createPanel(onChange) {
  const updates = [];
  const builders = {
    film: filmTiles, 'push-pull': slider, 'dynamic-range': segments, wb: whiteBalance, kelvin: slider, 'wb-shift': shiftPad, highlight: slider, shadow: slider,
    colour: slider, 'colour-chrome': segments, 'fx-blue': segments, sharpness: slider, nr: slider, clarity: slider, grain, 'smooth-skin': segments,
    'lens-optimizer': segments, 'colour-space': segments,
  };
  const control = (key) => {
    const { element, update } = builders[key](key, (value) => onChange(key, value));
    element.dataset.setting = key;
    updates.push((shot) => {
      const lock = shot.asShot ? lockOf(key, shot.edits, shot.asShot) : null;
      const off = !shot.asShot || Boolean(lock);
      element.classList.toggle('off', off);
      element.classList.toggle('changed', shot.edits[key] !== undefined);
      element.title = '';
      if (lock) element.dataset.lock = t(LOCK_TEXT[lock]);
      else delete element.dataset.lock;
      element.inert = off;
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
  const body = h('div.group-body', { hidden: closed.has(name) }, content);
  const toggle = h('button.quiet.group-title', {
    onclick: () => {
      body.hidden = !body.hidden;
      toggle.ariaExpanded = String(!body.hidden);
      if (body.hidden) closed.add(name);
      else closed.delete(name);
    },
  }, icon('back'), t(name));
  toggle.ariaExpanded = String(!body.hidden);
  return h('section.group', null, h('header', null, toggle, extra), body);
}

const row = (key, value, ...content) => h('div.setting', null, h('span.setting-name', null, settingName(key)), content, value);

function slider(key, change) {
  const values = valuesOf(key);
  const input = h('input', { type: 'range', min: 0, max: values.length - 1, step: 1, title: t('resetHint'), aria: settingName(key) });
  const output = h('span.setting-value');
  input.addEventListener('input', () => change(values[input.value]));
  input.addEventListener('pointerup', () => input.blur()); // so the arrow keys move between photos again
  const element = row(key, output, input);
  element.addEventListener('dblclick', () => change(null));
  if (key === 'kelvin') element.classList.add('kelvin');
  return {
    element,
    update({ edits, asShot }) {
      if (key === 'kelvin') element.hidden = !edits.kelvin;
      const value = valueOf(edits, asShot, key);
      input.value = String(Math.max(0, values.indexOf(value ?? '0')));
      output.textContent = valueText(key, value);
    },
  };
}

function options(names, label, choose, texts = valueText) {
  const buttons = names.map((name) => {
    const button = h('button', { onclick: () => choose(name) }, texts(label, name));
    button.dataset.value = name;
    return button;
  });
  const box = h('div.segments', { role: 'group', aria: label }, buttons);
  return {
    box,
    select(value, allowed = () => true) {
      for (const button of buttons) {
        button.classList.toggle('active', button.dataset.value === value);
        button.ariaPressed = String(button.dataset.value === value);
        button.disabled = !allowed(button.dataset.value);
      }
    },
  };
}

function segments(key, change) {
  const { box, select } = options(valuesOf(key), key, change);
  const element = row(key, null, box);
  return {
    element,
    update({ edits, asShot }) {
      select(valueOf(edits, asShot, key), (value) => isAllowed(key, value, asShot));
      if (key === 'dynamic-range' && !element.title) element.title = t('rangeLimit', asShot.range);
    },
  };
}

function grain(key, change) {
  let size = 'small';
  let strength = 'off';
  const send = () => change(strength === 'off' ? 'off' : `${strength}-${size}`);
  const word = (_key, name) => t('options')[name];
  const first = options(['off', 'weak', 'strong'], settingName(key), (value) => { strength = value; send(); }, word);
  const second = options(['small', 'large'], settingName(key), (value) => { size = value; send(); }, word);
  return {
    element: row(key, null, h('div.stacked', null, first.box, second.box)),
    update({ edits, asShot }) {
      const value = valueOf(edits, asShot, key) || 'off';
      [strength, size] = value === 'off' ? ['off', size] : value.split('-');
      first.select(strength);
      second.select(strength === 'off' ? null : size, () => strength !== 'off');
    },
  };
}

function whiteBalance(key, change) {
  const select = h('select', { aria: settingName(key), onchange: () => { change(select.value); select.blur(); } },
    [...valuesOf(key), 'kelvin'].map((name) => h('option', { value: name }, name === 'kelvin' ? t('kelvinMode') : valueText(key, name))));
  return {
    element: row(key, null, select),
    update({ edits }) { select.value = edits.kelvin ? 'kelvin' : edits.wb || 'as-shot'; },
  };
}

/** Red to the right, blue to the top, like in the camera. */
function shiftPad(key, change) {
  const dot = h('i.pad-dot');
  const start = h('i.pad-start');
  const pad = h('div.pad', { tabIndex: 0, role: 'application', title: t('resetHint') }, h('i.pad-x'), h('i.pad-y'), start, dot, h('span.pad-r', null, 'R'), h('span.pad-b', null, 'B'));
  const output = h('span.setting-value');
  let current = [0, 0];
  const limit = (v) => Math.max(-9, Math.min(9, v));
  const place = (el, [red, blue]) => {
    el.style.left = `${((red + 9.5) / 19) * 100}%`;
    el.style.top = `${((9.5 - blue) / 19) * 100}%`;
  };
  const at = (event) => {
    const box = pad.getBoundingClientRect();
    const red = limit(Math.floor(((event.clientX - box.left) / box.width) * 19) - 9);
    const blue = limit(9 - Math.floor(((event.clientY - box.top) / box.height) * 19));
    if (red !== current[0] || blue !== current[1]) change(`${red}:${blue}`);
  };
  pad.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    pad.setPointerCapture(event.pointerId);
    at(event);
  });
  pad.addEventListener('pointermove', (event) => { if (pad.hasPointerCapture(event.pointerId)) at(event); });
  pad.addEventListener('dblclick', () => change(null));
  pad.addEventListener('keydown', (event) => {
    const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[event.key];
    if (!step) return;
    event.preventDefault();
    event.stopPropagation();
    change(`${limit(current[0] + step[0])}:${limit(current[1] + step[1])}`);
  });
  const element = h('div.setting.shift', null, h('div.shift-text', null, h('span.setting-name', null, settingName(key)), output), pad);
  return {
    element,
    update({ edits, asShot }) {
      const value = valueOf(edits, asShot, key) || '0:0';
      current = value.split(':').map(Number);
      place(dot, current);
      place(start, (asShot.look[key] || '0:0').split(':').map(Number));
      output.textContent = valueText(key, value);
    },
  };
}

function filmTiles(_key, change) {
  const tiles = FILMS.map(({ id, label, sub }) => {
    const tile = h('button.film-tile', { onclick: () => change(id), title: [label, sub].filter(Boolean).join(' / ') }, canister(id), h('span', null, label));
    tile.dataset.film = id;
    return tile;
  });
  const note = h('p.note');
  return {
    element: h('div.films-setting', null, h('div.film-tiles', null, tiles), note),
    update({ edits, asShot }) {
      const film = valueOf(edits, asShot, 'film');
      for (const tile of tiles) {
        const { film: id } = tile.dataset;
        tile.classList.toggle('active', id === film);
        tile.classList.toggle('as-shot', id === asShot.look.film);
        tile.ariaPressed = String(id === film);
        tile.disabled = !isAllowed('film', id, asShot);
      }
      note.hidden = Boolean(filmById(asShot.look.film)) && !asShot.tinted;
      note.textContent = asShot.tinted ? t('lockTinted') : t('asShotFilm', asShot.filmName);
    },
  };
}
