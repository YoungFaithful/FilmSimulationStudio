// The model of the camera's custom settings: the same table as the helper, looks to slots and back, and what a write may do.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { cleanLook, SETTINGS, valuesOf, type Look, type SettingKey } from '../src/core/look.mjs';
import {
  CAMERA_FIELDS, cleanContent, cleanSlots, fieldOf, hasWrites, isIdle, isSameValue, isSlotName, lookFromSlot, planWrite, propertyOf, signedValue, SLOT_FIELDS, SLOT_VALUES, slotFromLook, slotNameOf, WB_KELVIN,
  type SlotField,
} from '../src/core/slots.mjs';
import type { Recipe, SlotContent, SlotProven, SlotValues } from '../src/shared/types.js';

const BINARY = path.join(__dirname, '../../native/macos/build/filmsimulationstudio-develop');
const options = { skip: !existsSync(BINARY) && 'helper not built' };
const RECIPES = JSON.parse(readFileSync(path.join(__dirname, '../../src/core/recipe-library.json'), 'utf8')) as Recipe[];
const neutral: SlotValues = {
  imageSize: 7, quality: 4, dynamicRange: 100, rangePriority: 0, film: 1, monoWarmCool: 0, monoMagentaGreen: 0, grain: 1, colourChrome: 1, chromeBlue: 1, smoothSkin: 1, whiteBalance: 2,
  wbShiftRed: 0, wbShiftBlue: 0, kelvin: 5000, highlight: 0, shadow: 0, colour: 0, sharpness: 0, noiseReduction: 0x2000, clarity: 0, lensOptimizer: 1, colourSpace: 1,
};
const only: SlotProven = { fields: [0xd1a0], name: false, selectedSlot: false };
/** What the helper allows after the tests on a real camera: everything a look has but clarity. */
const onCamera: SlotProven = { fields: SLOT_FIELDS.filter((f) => !CAMERA_FIELDS.includes(f) && f !== 'clarity').map(propertyOf), name: true, selectedSlot: true };
const everything: SlotProven = { fields: SLOT_FIELDS.map(propertyOf), name: true, selectedSlot: true };
const slot = (values: Partial<SlotValues> = {}, name = 'TEST'): SlotContent => ({ name, values: { ...neutral, ...values } });
const s16 = (v: number) => (v < 0 ? v + 0x10000 : v);

test('the helper has the same fields and values', options, () => {
  const table = JSON.parse(execFileSync(BINARY, ['--slot-table'], { encoding: 'utf8' })) as { proven: SlotProven; values: Record<string, number[]>; order: number[] };
  assert.deepEqual(Object.keys(table.values).sort(), SLOT_FIELDS.map((f) => propertyOf(f).toString(16).toUpperCase()));
  for (const field of SLOT_FIELDS) assert.deepEqual([...SLOT_VALUES[field]].sort((a, b) => a - b), table.values[propertyOf(field).toString(16).toUpperCase()], field);
  assert.deepEqual(table.proven, onCamera, 'what is proven changes only after a test on a real camera, together with this test and the docs');
  assert.deepEqual([...table.order].sort(), SLOT_FIELDS.filter((f) => !CAMERA_FIELDS.includes(f)).map(propertyOf));
});

test('fields have the numbers 0xD18E to 0xD1A4', () => {
  assert.equal(SLOT_FIELDS.length, 23);
  assert.deepEqual([propertyOf('imageSize'), propertyOf('sharpness'), propertyOf('colourSpace')], [0xd18e, 0xd1a0, 0xd1a4]);
  assert.deepEqual([fieldOf(0xd18d), fieldOf(0xd18e), fieldOf(0xd1a4), fieldOf(0xd1a5)], [undefined, 'imageSize', 'colourSpace', undefined]);
  assert.deepEqual([signedValue(0xfff6), signedValue(10), signedValue(0x7fff)], [-10, 10, 0x7fff]);
});

test('every value of every setting survives the way into a slot and back', () => {
  for (const key of Object.keys(SETTINGS) as SettingKey[]) {
    if (key === 'push-pull' || key === 'lens-optimizer' || key === 'colour-space') continue; // not in a slot, or the camera's own
    for (const value of valuesOf(key)) {
      if (value === 'as-shot') continue;
      const { values, left } = slotFromLook({ [key]: value }, neutral);
      assert.deepEqual(left, []);
      assert.equal(lookFromSlot(values).look[key], value, `${key} ${value}`);
      for (const field of SLOT_FIELDS) assert.ok(SLOT_VALUES[field].includes(values[field]) || values[field] === neutral[field], `${key} ${value}: ${field}`);
    }
  }
});

test('all recipes survive the way into a slot and back', () => {
  for (const recipe of RECIPES) {
    const look = cleanLook({ film: recipe.film, ...recipe.settings });
    const back = lookFromSlot(slotFromLook(look, neutral).values);
    assert.deepEqual(back.lost, []);
    for (const [key, value] of Object.entries(look)) assert.equal(back.look[key as SettingKey], value, `${recipe.name}: ${key}`);
  }
});

test('a slot becomes a look and the same slot again', () => {
  const values = slot({ film: 17, dynamicRange: 400, lensOptimizer: 2, colourSpace: 2, grain: 4, whiteBalance: 0x8006, wbShiftRed: s16(-3), wbShiftBlue: 7, highlight: s16(-15), colour: s16(-40), noiseReduction: 0, clarity: 50, quality: 5 }).values;
  const { look, lost } = lookFromSlot(values);
  assert.deepEqual(lost, []);
  assert.deepEqual([look.highlight, look['wb-shift'], look.nr, look.wb], ['-1.5', '-3:7', '2', 'shade']);
  assert.deepEqual(slotFromLook(look, values).values, values);
  assert.deepEqual(slotFromLook(look, neutral).values, { ...values, quality: 4, lensOptimizer: 1, colourSpace: 1 }, 'four fields belong to the camera');
});

test('what a look cannot hold is reported', () => {
  const lost = (values: Partial<SlotValues>) => lookFromSlot({ ...neutral, ...values }).lost;
  assert.deepEqual(lost({ dynamicRange: 0xffff }), ['dynamicRange']);
  assert.deepEqual(lost({ rangePriority: 0x8000 }), ['rangePriority']);
  assert.deepEqual(lost({ film: 7 }), ['film']);
  assert.deepEqual(lost({ film: 10, monoWarmCool: 20 }), ['film'], 'Sepia has no toning');
  assert.deepEqual(lost({ film: 12, monoWarmCool: 20, monoMagentaGreen: s16(-10) }), ['monoWarmCool', 'monoMagentaGreen']);
  assert.deepEqual(lost({ film: 1, monoWarmCool: 20 }), [], 'without effect');
  assert.deepEqual(lost({ whiteBalance: 0x8009 }), ['whiteBalance']);
  assert.deepEqual(lost({ whiteBalance: WB_KELVIN, kelvin: 5010 }), ['kelvin']);
  assert.deepEqual(lost({ imageSize: 3, quality: 1, lensOptimizer: 2, colourSpace: 2 }), [], 'never part of a look');
  assert.equal(lookFromSlot({ ...neutral, rangePriority: 1, highlight: 20 }).look.highlight, undefined, 'the priority decides about the tones');
  assert.equal(lookFromSlot({ ...neutral, film: 12, colour: 20 }).look.colour, undefined);
});

test('what a slot cannot hold is reported, and the rest stays as it is', () => {
  const { values, left } = slotFromLook({ 'push-pull': '0.67', wb: 'as-shot', sharpness: '2' }, neutral);
  assert.deepEqual(left.map((l) => l.key), ['push-pull', 'wb']);
  assert.deepEqual(values, { ...neutral, sharpness: 20 });
  assert.equal(slotFromLook({ highlight: '1' }, { ...neutral, rangePriority: 2 }).values.rangePriority, 0, 'tones have no effect with a priority');
  assert.equal(slotFromLook({ sharpness: '1' }, { ...neutral, rangePriority: 2 }).values.rangePriority, 2);
  assert.equal(slotFromLook({ grain: 'off' }, { ...neutral, grain: 7 }).values.grain, 7, 'off is off');
  assert.deepEqual(slotFromLook({ film: 'acros' }, { ...neutral, film: 7, monoWarmCool: 30 }).values, { ...neutral, film: 12 });
});

test('only what is proven is written, the rest is named', () => {
  const current = slot();
  const plan = planWrite(1, current, slot({ film: 11, sharpness: 20, clarity: s16(-20) }, 'NEW'), only, 5);
  assert.deepEqual(plan.writes, ['sharpness']);
  assert.deepEqual(plan.rows.filter((r) => r.blocked).map((r) => [r.field, r.blocked]), [['film', 'unproven'], ['clarity', 'unproven']]);
  assert.deepEqual(plan.name, { from: 'TEST', to: 'NEW', isChanged: true, blocked: 'unproven' });
  assert.deepEqual(plan.result, slot({ sharpness: 20 }));
  const all = planWrite(1, current, slot({ film: 11, sharpness: 20, clarity: s16(-20) }, 'NEW'), everything, 5);
  assert.deepEqual([all.writes, all.name.blocked, all.result], [['film', 'sharpness', 'clarity'], null, slot({ film: 11, sharpness: 20, clarity: s16(-20) }, 'NEW')]);
});

test('image size, quality, lens optimizer and colour space are never written, not when a backup is put back either', () => {
  const own = { imageSize: 1, quality: 5, lensOptimizer: 2, colourSpace: 2 };
  assert.deepEqual(CAMERA_FIELDS, Object.keys(own));
  const plan = planWrite(1, slot(), slot({ ...own, sharpness: 10 }), everything, 5);
  assert.deepEqual([plan.writes, plan.result], [['sharpness'], slot({ sharpness: 10 })]);
  assert.deepEqual(plan.rows.filter((r) => r.blocked).map((r) => [r.field, r.blocked]), CAMERA_FIELDS.map((field) => [field, 'camera']));
  assert.deepEqual(slotFromLook({ 'lens-optimizer': 'off', 'colour-space': 'adobe-rgb' }, neutral), { values: neutral, left: [] });
  assert.deepEqual(CAMERA_FIELDS.flatMap((field) => SLOT_VALUES[field]), []);
});

test('nothing goes into the slot the camera is on, until that is proven', () => {
  const plan = planWrite(5, slot(), slot({ sharpness: 10 }), only, 5);
  assert.deepEqual([plan.refused, plan.writes, hasWrites(plan), plan.result], ['selected', [], false, slot()]);
  assert.equal(hasWrites(planWrite(5, slot(), slot({ sharpness: 10 }), everything, 5)), true);
});

test('a field that needs another one is not written without it', () => {
  const some = (...fields: SlotField[]): SlotProven => ({ fields: fields.map(propertyOf), name: false, selectedSlot: false });
  const blocked = (from: Partial<SlotValues>, to: Partial<SlotValues>, proven: SlotProven) => {
    const plan = planWrite(1, slot(from), slot({ ...from, ...to }), proven, 5);
    return [plan.writes, Object.fromEntries(plan.rows.filter((r) => r.blocked).map((r) => [r.field, r.blocked]))];
  };
  assert.deepEqual(blocked({ film: 12 }, { film: 1, colour: 20 }, some('colour')), [[], { film: 'unproven', colour: 'idle' }]);
  assert.deepEqual(blocked({ film: 12 }, { film: 1, colour: 20 }, some('colour', 'film')), [['film', 'colour'], {}]);
  assert.deepEqual(blocked({ rangePriority: 1 }, { rangePriority: 0, highlight: 10 }, some('highlight')), [[], { rangePriority: 'unproven', highlight: 'idle' }]);
  assert.deepEqual(blocked({}, { whiteBalance: 4 }, some('whiteBalance')), [[], { whiteBalance: 'unproven' }], 'the shifts are written along with it');
  assert.deepEqual(blocked({}, { whiteBalance: 4 }, some('whiteBalance', 'wbShiftRed', 'wbShiftBlue')), [['whiteBalance'], {}]);
  assert.deepEqual(blocked({}, { whiteBalance: 0x8008, imageSize: 3 }, everything), [[], { imageSize: 'camera', whiteBalance: 'value' }]);
  assert.deepEqual(blocked({ kelvin: 0 }, { whiteBalance: WB_KELVIN }, everything), [[], { whiteBalance: 'value' }]);
  assert.deepEqual(blocked({ grain: 7 }, { grain: 1 }, everything), [[], {}]);
});

test('the page never plans what the helper would refuse', () => {
  // Every recipe and every invented slot onto every other one, with everything allowed.
  const slots = [neutral, { ...neutral, film: 12, monoWarmCool: 30 }, { ...neutral, rangePriority: 0x8000, dynamicRange: 0xffff, whiteBalance: 0x8008 }, { ...neutral, whiteBalance: WB_KELVIN, kelvin: 5010, grain: 6 }];
  for (const from of slots) {
    for (const target of [...slots, ...RECIPES.map((r) => slotFromLook(cleanLook({ film: r.film, ...r.settings }), from).values)]) {
      const plan = planWrite(1, slot(from), slot(target), everything, 5);
      for (const field of plan.writes) {
        assert.ok(SLOT_VALUES[field].includes(plan.result.values[field]), field);
        assert.ok(!isIdle(field, plan.result.values), field);
      }
      for (const { field, from: a, to: b, isChanged } of plan.rows) assert.equal(isChanged, !isSameValue(field, a, b));
    }
  }
});

test('names of slots', () => {
  assert.deepEqual(['ST', 'A', 'W'.repeat(25), 'a~!#'].map(isSlotName), [true, true, true, true]);
  assert.deepEqual(['', ' A', 'A ', 'W'.repeat(26), 'Grün', 'A\n'].map(isSlotName), [false, false, false, false, false, false]);
  assert.deepEqual(['Grüner Hügel', 'Straße – Café', '東京', `${'Sommer'.repeat(4)} Abend`].map(slotNameOf), ['Gruener Huegel', 'Strasse - Cafe', '', `${'Sommer'.repeat(4)}`]);
  for (const recipe of RECIPES) assert.ok(isSlotName(slotNameOf(recipe.name)), recipe.name);
});

test('slots from a file are checked, and nothing else comes along', () => {
  const list = Array.from({ length: 7 }, (_, i) => ({ slot: i + 1, ...slot(), serial: '12345678', values: { ...neutral, serial: 1 } }));
  assert.deepEqual(cleanSlots(list)[0], { slot: 1, ...slot() });
  assert.ok(!JSON.stringify(cleanSlots(list)).includes('serial'));
  for (const wrong of [null, [], list.slice(1), [...list].reverse(), [...list, list[0]], list.map((s) => ({ ...s, values: {} }))]) assert.throws(() => cleanSlots(wrong), TypeError);
  for (const wrong of [-1, 65536, 1.5, '1', null]) assert.throws(() => cleanContent({ name: 'X', values: { ...neutral, film: wrong } }), TypeError);
  assert.throws(() => cleanContent({ name: 'W'.repeat(26), values: neutral }), TypeError);
  const look: Look = lookFromSlot(neutral).look;
  assert.equal(look.film, 'provia');
});

test('a look and a custom setting of the same name: where they differ, and the look after the camera was taken over', async () => {
  const { differences, lookWithSlot, lookFromSlot } = await import('../src/core/slots.mjs');
  const inCamera = slot({ film: 11, highlight: s16(-20), colour: 30, grain: 5, whiteBalance: 0x8007, kelvin: 6300, lensOptimizer: 2 }).values;
  const saved = lookFromSlot(inCamera).look;
  assert.deepEqual(differences(saved, inCamera).fields, [], 'a look saved from the slot is the slot');
  assert.deepEqual(differences({ ...saved, colour: '4', grain: 'off' }, inCamera).fields, ['grain', 'colour'], 'changed in the app');
  const later = { ...inCamera, highlight: 10, whiteBalance: 2, imageSize: 3, monoWarmCool: 20 };
  assert.deepEqual(differences(saved, later).fields, ['whiteBalance', 'highlight'], 'changed in the camera; image size is the camera\'s, a tint is nothing a look has, and the colour temperature has no effect any more');
  const taken = lookWithSlot({ ...saved, 'push-pull': '-1.67' }, later);
  assert.deepEqual(differences(taken, later).fields, [], 'after taking over nothing differs');
  assert.deepEqual([taken.wb, taken.kelvin, taken.highlight, taken['push-pull']], ['auto', undefined, '1', '-1.67'], 'what only the look has stays');
  assert.deepEqual(differences({ film: 'velvia' }, inCamera).fields, ['film'], 'what the look does not mention does not count');
});
