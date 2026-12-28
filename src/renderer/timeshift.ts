// "Adjust capture time…": corrects a camera clock that was set wrong. Only the app remembers the correction; the
// card stays as it is and the corrected time is written into the copies.
import { h } from './dom.js';
import { dayKey, formatMinute, shiftClock } from './format.js';
import { t } from './i18n.js';
import { changeShifts, state, targetPhotos, type PagePhoto } from './state.js';

const MAX_MINUTES = 14 * 24 * 60;
const dialog = h('dialog.sheet.timeshift');
let onChanged: (count: number, minutes: number) => void = () => {};
let onFailed = () => {};

/**
 * @param changed called after a correction was applied
 * @param failed called when it could not be applied
 */
export function initTimeShift(changed: typeof onChanged, failed: () => void) {
  onChanged = changed;
  onFailed = failed;
  document.body.append(dialog);
}

const cameraTime = (photo: PagePhoto) => shiftClock(photo.time, -photo.shiftMin);

/** Neighbours of the photo without a pause longer than the group setting, within the same day. */
function groupOf(photo: PagePhoto) {
  const { photos } = state;
  const gap = state.settings.groupGapMinutes * 60_000;
  const joined = (a: PagePhoto, b: PagePhoto) => dayKey(a.time) === dayKey(b.time) && Math.abs(a.time - b.time) <= gap;
  let from = photos.indexOf(photo);
  let to = from;
  while (from > 0 && joined(photos[from - 1]!, photos[from]!)) from--;
  while (to < photos.length - 1 && joined(photos[to]!, photos[to + 1]!)) to++;
  return photos.slice(from, to + 1);
}

/** @param chosen what the command is about, @param photo the one among them that group and day are taken from */
function scopesFor(chosen: PagePhoto[], photo: PagePhoto): [name: 'selection' | 'photo' | 'group' | 'day' | 'all', photos: PagePhoto[]][] {
  return [
    [chosen.length > 1 ? 'selection' : 'photo', chosen],
    ['group', groupOf(photo)],
    ['day', state.photos.filter((p) => dayKey(p.time) === dayKey(photo.time))],
    ['all', state.photos],
  ];
}

/** @param ofDay opened from the heading of a day: about that day at first, given by one of its photos */
export function openTimeShift(ofDay?: PagePhoto) {
  const inDay = ofDay && [state.current, ofDay].find((p) => p && dayKey(p.time) === dayKey(ofDay.time));
  const chosen = inDay && !state.selection.size ? [inDay] : targetPhotos();
  if (!chosen.length || dialog.open) return;
  const scopes = scopesFor(chosen, inDay ?? (chosen.includes(state.current!) ? state.current! : chosen[0]!));
  const first = Math.max(0, scopes.findIndex(([name]) => ofDay && name === 'day'));
  let photos = scopes[first]![1];
  let minutes = commonShift(photos);

  const sign = h('button.sign', { type: 'button', onclick: () => set(-minutes || 0, !negative) });
  const hours = h('input', { type: 'number', min: 0, max: 336, step: 1, aria: t('hours'), oninput: read });
  const mins = h('input', { type: 'number', min: 0, max: 59, step: 1, aria: t('minutes'), oninput: read });
  const preview = h('div.shift-preview');
  const apply = h('button.primary', { type: 'submit' }, t('apply'));
  const reset = h('button', { type: 'button', onclick: () => finish(0) }, t('shiftReset'));
  let negative = minutes < 0;

  function read() {
    const value = Math.round(Number(hours.value) || 0) * 60 + Math.round(Number(mins.value) || 0);
    minutes = Math.min(MAX_MINUTES, Math.max(0, value)) * (negative ? -1 : 1);
    draw();
  }

  function set(value: number, isNegative = value < 0) {
    minutes = Math.max(-MAX_MINUTES, Math.min(MAX_MINUTES, value));
    negative = isNegative;
    hours.value = String(Math.floor(Math.abs(minutes) / 60));
    mins.value = String(Math.abs(minutes) % 60);
    draw();
  }

  function draw() {
    sign.textContent = negative ? '−' : '+';
    const ordered = [...photos].sort((a, b) => cameraTime(a) - cameraTime(b));
    const ends = ordered.length > 1 ? [ordered[0]!, ordered.at(-1)!] : ordered;
    preview.replaceChildren(
      h('span.dim', null), h('span.dim', null, t('shiftCamera')), h('span'), h('span.dim', null, t('shiftCorrected')),
      ...ends.flatMap((p) => [
        h('span.name', null, p.name), h('span', null, formatMinute(cameraTime(p))), h('span.dim', null, '→'),
        h('strong', null, formatMinute(shiftClock(cameraTime(p), minutes))),
      ]));
    apply.disabled = photos.every((p) => p.shiftMin === (minutes || 0));
    reset.disabled = !photos.some((p) => p.shiftMin);
  }

  async function finish(value: number) {
    dialog.close();
    const changed = photos.filter((p) => p.shiftMin !== value);
    try {
      await changeShifts(changed.map((p) => ({ id: p.id, minutes: value })));
    } catch {
      return onFailed();
    }
    onChanged(changed.length, value);
  }

  const scopeList = scopes.map(([name, members], i) => h('label.check', null,
    h('input', {
      type: 'radio', name: 'scope', checked: i === first,
      onchange: () => {
        photos = members;
        draw();
      },
    }),
    h('span', null, t(`scope_${name}`)), h('span.dim', null, t('photos', members.length))));

  dialog.replaceChildren(h('form', { method: 'dialog', onsubmit: (e) => { e.preventDefault(); finish(minutes || 0); } },
    h('header', null, h('h2', null, t('shiftTitle')), h('p.dim', null, t('shiftLead'))),
    h('div.sheet-body', null,
      h('div.shift-scopes', null, scopeList),
      state.view.length < state.photos.length && h('p.note', null, t('shiftHidden')),
      h('div.shift-value', null,
        h('button', { type: 'button', onclick: () => set(minutes - 60) }, '−1 h'),
        sign, hours, h('span', null, 'h'), mins, h('span', null, 'min'),
        h('button', { type: 'button', onclick: () => set(minutes + 60) }, '+1 h')),
      preview),
    h('footer', null, h('p.note', null, t('shiftNote')),
      reset, h('button', { type: 'button', onclick: () => dialog.close() }, t('cancel')), apply)));
  set(minutes);
  dialog.showModal();
  hours.focus();
  hours.select();
}

const commonShift = (photos: PagePhoto[]) => {
  const first = photos[0]!.shiftMin;
  return photos.every((p) => p.shiftMin === first) ? first : 0;
};
