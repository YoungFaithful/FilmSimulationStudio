/**
 * The camera's custom settings C1 to C7: their fields, how a look becomes a slot and a slot a look, and what a write would
 * change. One model for the page, the main process and the tests. The camera helper has its own table and checks everything
 * again (`filmsimulationstudio-develop --slot-table`); a test compares the two.
 *
 * Values are the camera's own 16-bit numbers. A slot can hold more than a look, so nothing is ever converted back and forth
 * on the way: what a look does not mention stays exactly as it is in the slot.
 */
import type { CameraSlot, SlotContent, SlotProven, SlotValues } from '../shared/types.js';
import { cleanLook, FILMS, SETTINGS, type Look, type SettingKey } from './look.mjs';

/** In the order of their numbers in the camera, 0xD18E to 0xD1A4. */
export const SLOT_FIELDS = [
  'imageSize', 'quality', 'dynamicRange', 'rangePriority', 'film', 'monoWarmCool', 'monoMagentaGreen', 'grain', 'colourChrome', 'chromeBlue', 'smoothSkin',
  'whiteBalance', 'wbShiftRed', 'wbShiftBlue', 'kelvin', 'highlight', 'shadow', 'colour', 'sharpness', 'noiseReduction', 'clarity', 'lensOptimizer', 'colourSpace',
] as const;
export type SlotField = (typeof SLOT_FIELDS)[number];
const FIRST_PROPERTY = 0xd18e;
export const propertyOf = (field: SlotField) => FIRST_PROPERTY + SLOT_FIELDS.indexOf(field);
export const fieldOf = (property: number): SlotField | undefined => SLOT_FIELDS[property - FIRST_PROPERTY];

export const WB_KELVIN = 0x8007;
/** 0xFFF6 -> -10 */
export const signedValue = (raw: number) => (raw > 0x7fff ? raw - 0x10000 : raw);
const rawValue = (value: number) => (value < 0 ? value + 0x10000 : value);

const steps = (from: number, to: number, step: number) => Array.from({ length: (to - from) / step + 1 }, (_, i) => rawValue(from + i * step));
/** The only values that can be written; none for CAMERA_FIELDS. The camera can hold others: they are shown and kept. */
export const SLOT_VALUES: Record<SlotField, readonly number[]> = {
  imageSize: [], quality: [], dynamicRange: [100, 200, 400, 0xffff], rangePriority: [0, 1, 2, 0x8000], film: steps(1, 20, 1),
  monoWarmCool: steps(-180, 180, 10), monoMagentaGreen: steps(-180, 180, 10), grain: steps(1, 5, 1), colourChrome: [1, 2, 3], chromeBlue: [1, 2, 3], smoothSkin: [1, 2, 3],
  whiteBalance: [2, 4, 6, 8, 0x8001, 0x8002, 0x8003, 0x8006, WB_KELVIN, 0x8020, 0x8021], wbShiftRed: steps(-9, 9, 1), wbShiftBlue: steps(-9, 9, 1),
  kelvin: [...SETTINGS.kelvin.keys()].map(Number), highlight: steps(-20, 40, 5), shadow: steps(-20, 40, 5), colour: steps(-40, 40, 10), sharpness: steps(-40, 40, 10),
  noiseReduction: [0x8000, 0x7000, 0x4000, 0x3000, 0x2000, 0x1000, 0, 0x6000, 0x5000], clarity: steps(-50, 50, 10), lensOptimizer: [], colourSpace: [],
};
const GRAIN_OFF = [1, 6, 7];
/** The camera has three numbers for "grain off". */
export const isSameValue = (field: SlotField, a: number, b: number) => a === b || (field === 'grain' && GRAIN_OFF.includes(a) && GRAIN_OFF.includes(b));

const isTintable = (film: number) => (film >= 6 && film <= 9) || (film >= 12 && film <= 15);
const isColour = (film: number) => film <= 5 || film === 11 || film >= 16;
/** Whether the other values of the slot leave this one without effect: then it can be neither shown as meant nor written. */
export function isIdle(field: SlotField, values: SlotValues) {
  if (field === 'monoWarmCool' || field === 'monoMagentaGreen') return !isTintable(values.film);
  if (field === 'colour') return !isColour(values.film);
  if (field === 'dynamicRange' || field === 'highlight' || field === 'shadow') return values.rangePriority !== 0;
  if (field === 'kelvin') return values.whiteBalance !== WB_KELVIN;
  return false;
}

// ---- Look <-> slot -----------------------------------------------------------------------------------------------

/** One field that holds the same as one setting. The cell numbers of the conversion profile are the camera's own, so the values are the same. */
const SAME: [SlotField, SettingKey][] = [
  ['dynamicRange', 'dynamic-range'], ['grain', 'grain'], ['colourChrome', 'colour-chrome'], ['chromeBlue', 'fx-blue'], ['smoothSkin', 'smooth-skin'], ['highlight', 'highlight'],
  ['shadow', 'shadow'], ['colour', 'colour'], ['sharpness', 'sharpness'], ['noiseReduction', 'nr'], ['clarity', 'clarity'], ['lensOptimizer', 'lens-optimizer'], ['colourSpace', 'colour-space'],
];
const numberOf = (key: SettingKey, value: string) => rawValue(Object.values(SETTINGS[key].get(value)!)[0]!);
const WB_MODES = new Map([...SETTINGS.wb].filter(([name]) => name !== 'as-shot').map(([name, cells]) => [name, cells[0x22d]!]));

/** The setting value a slot value stands for, `null` when a look has no word for it. */
export function settingOf(field: SlotField, values: SlotValues): [SettingKey, string] | null {
  const raw = field === 'grain' && GRAIN_OFF.includes(values.grain) ? 1 : values[field];
  if (field === 'film') {
    const film = FILMS.find((f) => f.code === raw);
    return film ? ['film', film.id] : null;
  }
  if (field === 'whiteBalance') {
    const mode = [...WB_MODES].find(([, code]) => code === raw);
    return mode ? ['wb', mode[0]] : null;
  }
  if (field === 'kelvin') return SETTINGS.kelvin.has(String(raw)) ? ['kelvin', String(raw)] : null;
  const key = SAME.find(([name]) => name === field)?.[1];
  const value = key && [...SETTINGS[key].keys()].find((name) => numberOf(key, name) === raw);
  return key && value ? [key, value] : null;
}

/** Belong to the camera, not to a look. They are read and backed up, and never written, not even when a backup is put back. */
export const CAMERA_FIELDS: readonly SlotField[] = ['imageSize', 'quality', 'lensOptimizer', 'colourSpace'];

/**
 * The look a slot stands for.
 * @returns lost: what the slot has and a look cannot hold, without the fields that never belong to a look
 */
export function lookFromSlot(values: SlotValues): { look: Look; lost: SlotField[] } {
  const look: Look = {};
  const lost: SlotField[] = [];
  for (const field of SLOT_FIELDS) {
    if (CAMERA_FIELDS.includes(field) || field === 'wbShiftBlue') continue;
    if (field === 'rangePriority' || field === 'monoWarmCool' || field === 'monoMagentaGreen') {
      if (values[field] !== 0 && !isIdle(field, values)) lost.push(field);
      continue;
    }
    if (isIdle(field, values) || (field === 'whiteBalance' && values.whiteBalance === WB_KELVIN)) continue;
    if (field === 'wbShiftRed') {
      const shift = `${signedValue(values.wbShiftRed)}:${signedValue(values.wbShiftBlue)}`;
      if (SETTINGS['wb-shift'].has(shift)) look['wb-shift'] = shift;
      else lost.push('wbShiftRed', 'wbShiftBlue');
      continue;
    }
    const setting = settingOf(field, values);
    if (setting) look[setting[0]] = setting[1];
    else lost.push(field);
  }
  return { look: cleanLook(look), lost };
}

/** A look cannot hold these, so they never make a look and a slot differ. */
const NOT_IN_A_LOOK: readonly SlotField[] = ['monoWarmCool', 'monoMagentaGreen'];
/**
 * Where a custom setting is not what this look would make of it: somebody changed the one or the other since.
 * What the look does not mention, what has no effect and what belongs to the camera does not count.
 * @returns target: the slot after the look was written into it
 */
export function differences(look: Look, current: SlotValues): { target: SlotValues; fields: SlotField[] } {
  const target = slotFromLook(look, current).values;
  const fields = SLOT_FIELDS.filter((field) => !CAMERA_FIELDS.includes(field) && !NOT_IN_A_LOOK.includes(field) && !isIdle(field, target) && !isSameValue(field, target[field], current[field]));
  return { target, fields };
}
/** The look after the slot was taken over into it: everything the slot says, and the rest of the look as it was. */
export function lookWithSlot(look: Look, values: SlotValues): Look {
  const { look: fromSlot } = lookFromSlot(values);
  const next: Look = { ...look, ...fromSlot };
  if (fromSlot.kelvin) delete next.wb; // a colour temperature is a white balance of its own
  else if (fromSlot.wb) delete next.kelvin;
  return cleanLook(next);
}

/** Why a setting of a look does not get into the slot. */
export type LeftOut = { key: SettingKey; reason: 'photoOnly' };

/**
 * The slot after a look was written into it. What the look does not mention stays as it is.
 * A look that sets the tones or the dynamic range means exactly those, so it ends the D-range priority that would override them.
 * @returns left: settings of the look that a slot does not have
 */
export function slotFromLook(look: Look, current: SlotValues): { values: SlotValues; left: LeftOut[] } {
  const clean = cleanLook(look);
  const values = { ...current };
  const left: LeftOut[] = [];
  if (clean['push-pull']) left.push({ key: 'push-pull', reason: 'photoOnly' });
  if (clean.wb === 'as-shot') left.push({ key: 'wb', reason: 'photoOnly' });
  else if (clean.wb) values.whiteBalance = WB_MODES.get(clean.wb)!;
  if (clean.kelvin) Object.assign(values, { whiteBalance: WB_KELVIN, kelvin: Number(clean.kelvin) });
  if (clean.film) values.film = FILMS.find((f) => f.id === clean.film)!.code;
  if (clean.film === 'acros') Object.assign(values, { monoWarmCool: 0, monoMagentaGreen: 0 }); // the plain ACROS, see SETTINGS.film
  if (clean['dynamic-range'] || clean.highlight || clean.shadow) values.rangePriority = 0;
  if (clean['wb-shift']) {
    const [red, blue] = clean['wb-shift'].split(':').map(Number) as [number, number];
    Object.assign(values, { wbShiftRed: rawValue(red), wbShiftBlue: rawValue(blue) });
  }
  for (const [field, key] of SAME) {
    if (clean[key] === undefined || CAMERA_FIELDS.includes(field)) continue;
    const value = numberOf(key, clean[key]!);
    if (!isSameValue(field, value, values[field])) values[field] = value;
  }
  return { values, left };
}

// ---- What a write would do ---------------------------------------------------------------------------------------

/** Why a changed field is not written: never (CAMERA_FIELDS), not tried on a real camera yet, a value that cannot be written, no effect with the other values. */
export type Blocked = 'camera' | 'unproven' | 'value' | 'idle';
export interface SlotRow { field: SlotField; from: number; to: number; isChanged: boolean; blocked: Blocked | null }
export interface SlotPlan {
  rows: SlotRow[];
  /** What the slot will hold. Everything that is blocked stays as it is. */
  result: SlotContent;
  writes: SlotField[];
  name: { from: string; to: string; isChanged: boolean; blocked: 'unproven' | 'value' | null };
  /** Why nothing at all can be written. */
  refused: 'selected' | null;
}

/** 1 to 25 printable ASCII characters. */
export const isSlotName = (name: string) => /^[\x21-\x7e]([\x20-\x7e]{0,23}[\x21-\x7e])?$/.test(name);
export const MAX_SLOT_NAME = 25;
/** The closest name a slot can have: "Grüner Hügel" -> "Gruener Huegel". May be empty. */
export function slotNameOf(name: string) {
  const letters: Record<string, string> = { ä: 'ae', ö: 'oe', ü: 'ue', Ä: 'Ae', Ö: 'Oe', Ü: 'Ue', ß: 'ss', '’': "'", '–': '-', '—': '-' };
  return name.normalize('NFC').replace(/[äöüÄÖÜß’–—]/g, (c) => letters[c]!).normalize('NFD').replace(/[^\x20-\x7e]/g, '').replace(/ +/g, ' ').trim().slice(0, MAX_SLOT_NAME).trim();
}

/**
 * Compares and decides what is written. The helper decides again, from its own table.
 * @param selected the slot the camera is on
 */
export function planWrite(slot: number, current: SlotContent, target: SlotContent, proven: SlotProven, selected: number): SlotPlan {
  const isProven = (field: SlotField) => proven.fields.includes(propertyOf(field));
  const refused = slot === selected && !proven.selectedSlot ? 'selected' : null;
  const rows: SlotRow[] = SLOT_FIELDS.map((field) => {
    const [from, to] = [current.values[field], target.values[field]];
    const isChanged = !isSameValue(field, from, to);
    return { field, from, to, isChanged, blocked: !isChanged ? null : CAMERA_FIELDS.includes(field) ? 'camera' : !SLOT_VALUES[field].includes(to) ? 'value' : isIdle(field, target.values) ? 'idle' : isProven(field) ? null : 'unproven' };
  });
  // A new white balance or Kelvin value takes both shifts along, so they have to be possible too.
  const values = { ...current.values };
  const shift = rows.filter((r) => r.field === 'wbShiftRed' || r.field === 'wbShiftBlue');
  if (!shift.every((r) => isProven(r.field) && SLOT_VALUES[r.field].includes(r.to))) for (const row of rows) if (row.isChanged && (row.field === 'whiteBalance' || row.field === 'kelvin')) row.blocked ??= 'unproven';
  for (const row of rows) if (row.isChanged && !row.blocked) values[row.field] = row.to;
  // A field can depend on another one that is not written: then it cannot be written either.
  for (let again = true; again;) {
    again = false;
    for (const row of rows) {
      const needsKelvin = row.field === 'whiteBalance' && row.to === WB_KELVIN && !SLOT_VALUES.kelvin.includes(values.kelvin);
      if (!row.isChanged || row.blocked || !(isIdle(row.field, values) || needsKelvin)) continue;
      row.blocked = needsKelvin ? 'value' : 'idle';
      values[row.field] = row.from;
      again = true;
    }
  }
  const isRenamed = target.name !== current.name;
  const nameBlocked = !isRenamed ? null : !isSlotName(target.name) ? 'value' : proven.name ? null : 'unproven';
  const writes = refused ? [] : rows.filter((r) => r.isChanged && !r.blocked).map((r) => r.field);
  return {
    rows, writes, refused, result: refused ? current : { name: isRenamed && !nameBlocked ? target.name : current.name, values },
    name: { from: current.name, to: target.name, isChanged: isRenamed, blocked: nameBlocked },
  };
}
/** Whether a plan writes anything. */
export const hasWrites = (plan: SlotPlan) => !plan.refused && (plan.writes.length > 0 || (plan.name.isChanged && !plan.name.blocked));

// ---- Checks for what comes from outside ----------------------------------------------------------------------------

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
/** Exactly the 23 fields; anything else is dropped. @throws {TypeError} */
export function cleanContent(content: unknown): SlotContent {
  if (!isObject(content) || !isObject(content.values) || typeof content.name !== 'string' || content.name.length > MAX_SLOT_NAME) throw new TypeError('not a slot');
  const given = content.values;
  const values = Object.fromEntries(SLOT_FIELDS.map((field) => {
    const value = given[field];
    if (!Number.isInteger(value) || (value as number) < 0 || (value as number) > 0xffff) throw new TypeError(`not a slot: ${field}`);
    return [field, value];
  })) as SlotValues;
  return { name: content.name, values };
}
/** C1 to C7, each once and in this order. @throws {TypeError} */
export function cleanSlots(slots: unknown): CameraSlot[] {
  if (!Array.isArray(slots) || slots.length !== 7) throw new TypeError('not seven slots');
  return slots.map((slot: unknown, i) => {
    if (!isObject(slot) || slot.slot !== i + 1) throw new TypeError('not seven slots');
    return { slot: i + 1, ...cleanContent(slot) };
  });
}
export const isSameContent = (a: SlotContent, b: SlotContent) => a.name === b.name && SLOT_FIELDS.every((field) => a.values[field] === b.values[field]);
