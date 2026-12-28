/**
 * The look of an in-camera development: which settings exist, their values, and what a photo allows.
 * One model for the page, the main process and the tests. The camera helper has its own table and checks everything
 * again (`filmsimulationstudio-develop --table`); a test compares the two.
 *
 * A look is a plain object { [setting]: value as text }. A setting that is missing stays as the photo was taken.
 */

/** Base films offered. Black and white is ACROS only; tinted or filtered versions are not. */
export const FILMS = [
  { id: 'provia', label: 'PROVIA', sub: 'Standard', code: 1 },
  { id: 'velvia', label: 'Velvia', sub: 'Vivid', code: 2 },
  { id: 'astia', label: 'ASTIA', sub: 'Soft', code: 3 },
  { id: 'classic-chrome', label: 'Classic Chrome', sub: '', code: 11 },
  { id: 'reala-ace', label: 'REALA ACE', sub: '', code: 20 },
  { id: 'pro-neg-hi', label: 'PRO Neg. Hi', sub: '', code: 4 },
  { id: 'pro-neg-std', label: 'PRO Neg. Std', sub: '', code: 5 },
  { id: 'classic-neg', label: 'Classic Neg.', sub: '', code: 17 },
  { id: 'nostalgic-neg', label: 'Nostalgic Neg.', sub: '', code: 19 },
  { id: 'eterna', label: 'ETERNA', sub: 'Cinema', code: 16 },
  { id: 'eterna-bleach-bypass', label: 'ETERNA Bleach Bypass', sub: '', code: 18 },
  { id: 'acros', label: 'ACROS', sub: '', code: 12 },
];
// Films a photo can have been taken with, but that cannot be asked for.
const OTHER_FILMS = { 6: 'Monochrome', 7: 'Monochrome + Ye', 8: 'Monochrome + R', 9: 'Monochrome + G', 10: 'Sepia', 13: 'ACROS + Ye', 14: 'ACROS + R', 15: 'ACROS + G' };

const steps = (from, to, step) => Array.from({ length: Math.round((to - from) / step) + 1 }, (_, i) => from + i * step);
const at = (cell, entries) => new Map(entries.map(([name, value]) => [String(name), { [cell]: value }]));
const tens = (cell, from, to, step = 1) => at(cell, steps(from, to, step).map((v) => [v, v * 10]));
const levels = (cell) => at(cell, [['off', 1], ['weak', 2], ['strong', 3]]);

const SOURCE = 0x229;
const MODE = 0x22d;
const KELVIN = 0x239;
const RANGE_PRIORITY = 0x219;
const WHITE_BALANCES = {
  auto: 2, 'auto-white-priority': 0x8020, 'auto-ambience-priority': 0x8021, daylight: 4, shade: 0x8006,
  'fluorescent-1': 0x8001, 'fluorescent-2': 0x8002, 'fluorescent-3': 0x8003, incandescent: 6, underwater: 8,
};
const KELVINS = [
  2500, 2550, 2650, 2700, 2800, 2850, 2950, 3000, 3100, 3200, 3300, 3400, 3600, 3700, 3800, 4000, 4200, 4300, 4500, 4800, 5000, 5300,
  5600, 5900, 6300, 6700, 7100, 7700, 8300, 9100, 10000,
];
const NOISE = [0x8000, 0x7000, 0x4000, 0x3000, 0x2000, 0x1000, 0x0000, 0x6000, 0x5000];

/** Setting -> (value -> { cell of the camera's conversion profile: number }), values in display order. */
export const SETTINGS = {
  film: new Map(FILMS.map(({ id, code }) => [id, id === 'acros' ? { 0x21d: 12, 0x245: 0, 0x259: 0, 0x265: 0 } : { 0x21d: code }])),
  'push-pull': at(0x211, steps(-6, 9, 1).map((n) => [Number((n / 3).toFixed(2)), Math.round((n * 1000) / 3)])),
  'dynamic-range': at(0x215, [100, 200, 400].map((v) => [v, v])),
  highlight: tens(0x23d, -2, 4, 0.5),
  shadow: tens(0x241, -2, 4, 0.5),
  colour: tens(0x245, -4, 4),
  sharpness: tens(0x249, -4, 4),
  nr: at(0x24d, NOISE.map((v, i) => [i - 4, v])),
  clarity: tens(0x269, -5, 5),
  grain: at(0x221, ['off', 'weak-small', 'strong-small', 'weak-large', 'strong-large'].map((name, i) => [name, i + 1])),
  'colour-chrome': levels(0x225),
  'fx-blue': levels(0x261),
  'smooth-skin': levels(0x25d),
  wb: new Map([['as-shot', {}], ...Object.entries(WHITE_BALANCES).map(([name, mode]) => [name, { [SOURCE]: 2, [MODE]: mode, [KELVIN]: 0 }])]),
  kelvin: new Map(KELVINS.map((k) => [String(k), { [SOURCE]: 2, [MODE]: 0x8007, [KELVIN]: k }])),
  'wb-shift': new Map(steps(-9, 9, 1).flatMap((r) => steps(-9, 9, 1).map((b) => [`${r}:${b}`, { 0x231: r, 0x235: b }]))),
  'lens-optimizer': at(0x251, [['on', 1], ['off', 2]]),
  'colour-space': at(0x255, [['srgb', 1], ['adobe-rgb', 2]]),
};
const KEYS = Object.keys(SETTINGS);
/** Belong to the single photo rather than to a style: part of a saved look only when the user changed them. */
const PHOTO_KEYS = new Set(['push-pull', 'dynamic-range', 'wb', 'kelvin', 'lens-optimizer', 'colour-space']);
const TONE_KEYS = ['dynamic-range', 'highlight', 'shadow'];

export const valuesOf = (key) => [...SETTINGS[key].keys()];
export const filmById = (id) => FILMS.find((f) => f.id === id);

/**
 * Checks a look from outside (a file, the page, the recipe library). Numbers are accepted and become text.
 * @returns {object} a clean copy in a fixed order @throws {TypeError} naming the first thing that is wrong
 */
export function cleanLook(look) {
  if (typeof look !== 'object' || look === null || Array.isArray(look)) throw new TypeError('not a look');
  const unknown = Object.keys(look).find((key) => !KEYS.includes(key));
  if (unknown !== undefined) throw new TypeError(`unknown setting: ${unknown}`);
  const clean = {};
  for (const key of KEYS) {
    if (!Object.hasOwn(look, key)) continue;
    const value = String(look[key]);
    if (!SETTINGS[key].has(value)) throw new TypeError(`${key} cannot be ${value.slice(0, 40)}`);
    clean[key] = value;
  }
  if (clean.wb && clean.kelvin) throw new TypeError('wb and kelvin exclude each other');
  if (clean.film === 'acros' && clean.colour) throw new TypeError('colour has no meaning for acros');
  return clean;
}

/** { cell: number } of a look, for comparison with the helper's table. */
export const cellsOf = (look) => Object.assign({}, ...Object.entries(look).map(([key, value]) => SETTINGS[key].get(value)));

/** The text the helper takes: "film=velvia,highlight=1". Empty = as shot. */
export const lookText = (look) => Object.entries(look).filter(([, value]) => value !== 'as-shot').map(([key, value]) => `${key}=${value}`).join(',');

/**
 * What the camera says about the photo.
 * @param {[number, number][]} cells all cells of the as-shot profile
 * @returns {{ look: object, filmName: string, mono: boolean, tinted: boolean, rangePriority: boolean, range: number }}
 *   look: value per setting, null when the camera reports something that is not offered
 */
export function readAsShot(cells) {
  const cell = new Map(cells);
  const look = Object.fromEntries(KEYS.map((key) => {
    const found = [...SETTINGS[key]].find(([, wanted]) => Object.entries(wanted).every(([c, v]) => cell.get(Number(c)) === v));
    return [key, found ? found[0] : null];
  }));
  const code = cell.get(0x21d);
  look.film = FILMS.find((f) => f.code === code)?.id ?? null;
  if ([6, 7].includes(cell.get(0x221))) look.grain = 'off'; // two more codes for "off"
  look.wb = 'as-shot'; // the camera does not tell which mode was used
  look.kelvin = null;
  const mono = isMonoCode(code);
  return {
    look,
    filmName: filmById(look.film)?.label ?? OTHER_FILMS[code] ?? '',
    mono,
    tinted: mono && (cell.get(0x259) !== 0 || cell.get(0x265) !== 0),
    rangePriority: cell.get(RANGE_PRIORITY) !== 0,
    range: cell.get(0x215),
  };
}
const isMonoCode = (code) => code >= 6 && code <= 15 && code !== 11;

/** The value that counts in the end: the changed one, otherwise the photo's own. */
export const valueOf = (edits, asShot, key) => {
  if (key === 'wb' && edits.kelvin) return null;
  return edits[key] ?? asShot.look[key];
};
export const isMono = (edits, asShot) => (edits.film ? edits.film === 'acros' : asShot.mono);

/** @returns {string | null} why the photo does not allow this setting to be changed: 'rangePriority' | 'mono' */
export function lockOf(key, edits, asShot) {
  if (asShot.rangePriority && TONE_KEYS.includes(key)) return 'rangePriority';
  if (key === 'colour' && isMono(edits, asShot)) return 'mono';
  return null;
}
/** Can this value be chosen for this photo? */
export function isAllowed(key, value, asShot) {
  if (key === 'dynamic-range') return Number(value) <= asShot.range;
  if (key === 'film') return !asShot.tinted || value === 'acros';
  return true;
}

/** One change by the user. Values equal to the photo's own are not kept, so "changed" always means changed. */
export function change(edits, asShot, key, value) {
  const next = { ...edits, [key]: value };
  if (key === 'wb') delete next.kelvin;
  if (key === 'kelvin') delete next.wb;
  if (value === null || value === asShot.look[key]) delete next[key];
  if (isMono(next, asShot)) delete next.colour;
  return cleanLook(next);
}

/**
 * Adapts a look to one photo.
 * @returns {{ look: object, notes: { key: string, reason: string, from: string, to?: string }[] }}
 *   look: only what differs from the photo's own values; notes: what had to be left out or lowered
 */
export function fitLook(look, asShot) {
  const next = cleanLook(look);
  const notes = [];
  const drop = (key, reason) => {
    notes.push({ key, reason, from: next[key] });
    delete next[key];
  };
  if (asShot.rangePriority) for (const key of TONE_KEYS) if (next[key]) drop(key, 'rangePriority');
  if (Number(next['dynamic-range']) > asShot.range) {
    notes.push({ key: 'dynamic-range', reason: 'range', from: next['dynamic-range'], to: String(asShot.range) });
    delete next['dynamic-range'];
  }
  if (next.film && !isAllowed('film', next.film, asShot)) drop('film', 'tinted');
  if (next.colour && isMono(next, asShot)) drop('colour', 'mono');
  for (const key of Object.keys(next)) if (next[key] === asShot.look[key]) delete next[key];
  return { look: next, notes };
}

/** The complete style of a developed photo, to be saved or used on other photos. */
export function styleOf(edits, asShot) {
  const style = {};
  for (const key of KEYS) {
    const value = PHOTO_KEYS.has(key) ? edits[key] : valueOf(edits, asShot, key);
    if (value && value !== 'as-shot' && !lockOf(key, edits, asShot)) style[key] = value;
  }
  return cleanLook(style);
}

/** Why this cannot become a HEIF: 'clarity' | 'colour-space' | null. The camera's HEIF files are only reliable without both. */
export function heifProblem(edits, asShot) {
  if (valueOf(edits, asShot, 'clarity') !== '0') return 'clarity';
  if (valueOf(edits, asShot, 'colour-space') !== 'srgb') return 'colour-space';
  return null;
}
