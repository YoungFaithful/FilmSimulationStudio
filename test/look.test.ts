import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import * as look from '../src/core/look.mjs';
import type { SettingKey } from '../src/core/look.mjs';
import library from '../src/core/recipe-library.json';

const HELPER = path.join(__dirname, '../../native/macos/build/filmsimulationstudio-develop');
const { change, cleanLook, fitLook, heifProblem, isAllowed, lockOf, lookText, readAsShot, styleOf, SETTINGS, valuesOf } = look;

/** Cells of a photo; `changes` replaces single ones. PROVIA, DR400, everything neutral. */
const cells = (changes = {}) => Object.entries({
  0x201: 2, 0x205: 7, 0x209: 7, 0x20d: 2, 0x211: 0, 0x215: 400, 0x219: 0, 0x21d: 1, 0x221: 1, 0x225: 1, 0x229: 1, 0x22d: 0, 0x231: 0, 0x235: 0,
  0x239: 0, 0x23d: 0, 0x241: 0, 0x245: 0, 0x249: 0, 0x24d: 0x2000, 0x251: 1, 0x255: 1, 0x259: 0, 0x25d: 1, 0x261: 1, 0x265: 0, 0x269: 0, 0x26d: 2, ...changes,
}).map(([c, v]): [cell: number, value: number] => [Number(c), v]);
const photo = (changes?: Record<number, number>) => readAsShot(cells(changes));

test('every value has the numbers the camera was tested with', () => {
  const value = (key: SettingKey, name: string) => SETTINGS[key].get(name);
  assert.equal(Object.keys(SETTINGS).length, 18);
  assert.deepEqual([value('film', 'provia'), value('film', 'reala-ace')], [{ 0x21d: 1 }, { 0x21d: 20 }]);
  assert.deepEqual(value('film', 'acros'), { 0x21d: 12, 0x245: 0, 0x259: 0, 0x265: 0 });
  assert.deepEqual([...SETTINGS['push-pull']].map(([n, c]) => [n, c[0x211]]), [
    ['-2', -2000], ['-1.67', -1667], ['-1.33', -1333], ['-1', -1000], ['-0.67', -667], ['-0.33', -333], ['0', 0], ['0.33', 333], ['0.67', 667], ['1', 1000],
    ['1.33', 1333], ['1.67', 1667], ['2', 2000], ['2.33', 2333], ['2.67', 2667], ['3', 3000]]);
  assert.deepEqual([value('highlight', '-1.5'), value('shadow', '4')], [{ 0x23d: -15 }, { 0x241: 40 }]);
  assert.deepEqual(valuesOf('nr').map((v) => value('nr', v)![0x24d]), [0x8000, 0x7000, 0x4000, 0x3000, 0x2000, 0x1000, 0, 0x6000, 0x5000]);
  assert.deepEqual(value('wb', 'shade'), { 0x229: 2, 0x22d: 0x8006, 0x239: 0 });
  assert.deepEqual(value('kelvin', '5600'), { 0x229: 2, 0x22d: 0x8007, 0x239: 5600 });
  assert.deepEqual(value('wb-shift', '-9:4'), { 0x231: -9, 0x235: 4 });
  assert.equal(valuesOf('wb-shift').length, 361);
  assert.equal(valuesOf('kelvin').length, 31);
});

test('the camera helper has the same table', { skip: !fs.existsSync(HELPER) && 'helper not built' }, () => {
  const table: Record<string, Record<string, [cell: number, value: number][]>> = JSON.parse(execFileSync(HELPER, ['--table'], { encoding: 'utf8' }));
  const own = Object.fromEntries(Object.entries(SETTINGS).map(([key, values]) => [key, Object.fromEntries(values)]));
  const helper = Object.fromEntries(Object.entries(table).map(([key, values]) =>
    [key, Object.fromEntries(Object.entries(values).map(([name, list]) => [name, Object.fromEntries(list)]))]));
  assert.deepEqual(helper, own);
});

test('the self-test of the camera helper passes', { skip: !fs.existsSync(HELPER) && 'helper not built' }, () => {
  assert.match(execFileSync(HELPER, ['--selftest'], { encoding: 'utf8' }), /SELF-TEST: \d+ passed, 0 failed\./);
});

test('looks from outside are checked', () => {
  assert.deepEqual(cleanLook({ highlight: -0.5, film: 'velvia' }), { film: 'velvia', highlight: '-0.5' });
  for (const bad of [null, [], 'x', { film: 'sepia' }, { highlight: 4.5 }, { highlight: -2.5 }, { clarity: 6 }, { kelvin: 6500 }, { 'wb-shift': '10:0' }, { 'push-pull': 0.5 },
    { 'dynamic-range': 800 }, { quality: 2 }, { wb: 'auto', kelvin: 5000 }, { film: 'acros', colour: 0 }, { film: '__proto__' }]) {
    assert.throws(() => cleanLook(bad), TypeError, JSON.stringify(bad));
  }
  assert.throws(() => cleanLook(JSON.parse('{"__proto__": {"film": "velvia"}, "x": 1}')), TypeError);
  assert.equal(lookText({ film: 'velvia', wb: 'as-shot', 'wb-shift': '1:-1' }), 'film=velvia,wb-shift=1:-1');
});

test('the as-shot values are read from the cells', () => {
  const shot = photo({ 0x21d: 19, 0x221: 7, 0x23d: -5, 0x24d: 0x8000, 0x231: 2, 0x235: -3 });
  assert.equal(shot.look.film, 'nostalgic-neg');
  assert.deepEqual([shot.look.grain, shot.look.highlight, shot.look.nr, shot.look['wb-shift'], shot.look.wb, shot.look.kelvin], ['off', '-0.5', '-4', '2:-3', 'as-shot', null]);
  assert.deepEqual([shot.mono, shot.tinted, shot.rangePriority, shot.range], [false, false, false, 400]);
  const mono = photo({ 0x21d: 14, 0x259: 20, 0x219: 1 });
  assert.deepEqual([mono.look.film, mono.filmName, mono.mono, mono.tinted, mono.rangePriority], [null, 'ACROS + R', true, true, true]);
});

test('ACROS on a tinted ACROS photo is a change, because it removes the tint', () => {
  const shot = photo({ 0x21d: 12, 0x259: 20 });
  assert.deepEqual([shot.look.film, shot.filmName, shot.tinted], [null, 'ACROS', true]);
  assert.deepEqual(change({}, shot, 'film', 'acros'), { film: 'acros' });
  assert.deepEqual(fitLook({ film: 'acros' }, shot), { look: { film: 'acros' }, notes: [] });
  assert.equal(styleOf({}, shot).film, undefined, 'the tint of the photo itself stays');
  assert.equal(photo({ 0x21d: 12 }).look.film, 'acros');
});

test('a change back to the as-shot value is no change', () => {
  const shot = photo();
  let edits = change({}, shot, 'highlight', '2');
  assert.deepEqual(edits, { highlight: '2' });
  edits = change(edits, shot, 'highlight', '0');
  assert.deepEqual(edits, {});
  assert.deepEqual(change({ wb: 'shade' }, shot, 'kelvin', '5000'), { kelvin: '5000' });
  assert.deepEqual(change({ kelvin: '5000' }, shot, 'wb', 'as-shot'), {});
  assert.deepEqual(change({ colour: '3' }, shot, 'film', 'acros'), { film: 'acros' });
  assert.throws(() => change({}, shot, 'highlight', '9'), TypeError);
});

test('what a photo does not allow is locked', () => {
  const priority = photo({ 0x219: 2 });
  for (const key of ['dynamic-range', 'highlight', 'shadow'] as const) assert.equal(lockOf(key, {}, priority), 'rangePriority');
  assert.equal(lockOf('colour', {}, priority), null);
  assert.equal(lockOf('colour', { film: 'acros' }, photo()), 'mono');
  assert.equal(lockOf('colour', {}, photo({ 0x21d: 12 })), 'mono');
  assert.equal(lockOf('colour', { film: 'velvia' }, photo({ 0x21d: 12 })), null);
  assert.deepEqual(valuesOf('dynamic-range').map((v) => isAllowed('dynamic-range', v, photo({ 0x215: 200 }))), [true, true, false]);
  assert.equal(isAllowed('film', 'velvia', photo({ 0x21d: 12, 0x265: 10 })), false);
});

test('a look is adapted to the photo, and says how', () => {
  const recipe = { film: 'velvia', 'dynamic-range': 400, highlight: -1, colour: 2 };
  assert.deepEqual(fitLook(recipe, photo({ 0x215: 200 })), {
    look: { film: 'velvia', highlight: '-1', colour: '2' }, notes: [{ key: 'dynamic-range', reason: 'range', from: '400', to: '200' }] });
  assert.deepEqual(fitLook(recipe, photo({ 0x219: 1 })).notes.map((n) => [n.key, n.reason]),
    [['dynamic-range', 'rangePriority'], ['highlight', 'rangePriority']]);
  assert.deepEqual(fitLook({ colour: 2 }, photo({ 0x21d: 12 })), { look: {}, notes: [{ key: 'colour', reason: 'mono', from: '2' }] });
  assert.deepEqual(fitLook(recipe, photo({ 0x21d: 12, 0x259: 10 })).look, { highlight: '-1' });
  assert.deepEqual(recipe['dynamic-range'], 400);
});

test('a style contains the look, and of the photo itself only what was changed', () => {
  const shot = photo({ 0x21d: 11, 0x23d: 10, 0x215: 200 });
  const style = styleOf({ shadow: '2' }, shot);
  assert.deepEqual([style.film, style.highlight, style.shadow, style.clarity], ['classic-chrome', '1', '2', '0']);
  for (const key of ['dynamic-range', 'push-pull', 'wb', 'kelvin', 'lens-optimizer', 'colour-space'] as const) assert.equal(style[key], undefined);
  assert.equal(styleOf({ kelvin: '5000' }, shot).kelvin, '5000');
  assert.equal(styleOf({ film: 'acros' }, shot).colour, undefined);
  assert.equal(styleOf({}, photo({ 0x21d: 7 })).film, undefined);
  assert.equal(styleOf({}, photo({ 0x219: 1, 0x23d: 10 })).highlight, undefined);
});

test('HEIF needs clarity 0 and sRGB', () => {
  assert.equal(heifProblem({}, photo()), null);
  assert.equal(heifProblem({ clarity: '1' }, photo()), 'clarity');
  assert.equal(heifProblem({}, photo({ 0x269: 20 })), 'clarity');
  assert.equal(heifProblem({ clarity: '0' }, photo({ 0x269: 20 })), null);
  assert.equal(heifProblem({}, photo({ 0x255: 2 })), 'colour-space');
});

test('every recipe of the library is a valid look', () => {
  assert.ok(library.length >= 12);
  assert.equal(new Set(library.map((r) => r.id)).size, library.length);
  assert.equal(new Set(library.map((r) => r.name)).size, library.length);
  assert.deepEqual(new Set(library.map((r) => r.film)), new Set(look.FILMS.map((f) => f.id)));
  for (const recipe of library) {
    assert.match(recipe.id, /^[a-z0-9-]+$/);
    assert.ok(recipe.name && recipe.description_de && recipe.description_en && recipe.exposure_hint_de && recipe.exposure_hint_en && recipe.tags.length, recipe.id);
    assert.doesNotThrow(() => cleanLook({ film: recipe.film, ...recipe.settings }), recipe.id);
  }
});

test('every film simulation has its canister picture', () => {
  const pictures = fs.readdirSync(path.join(__dirname, '../../assets/films')).map((name) => path.parse(name).name);
  assert.deepEqual(pictures.sort(), look.FILMS.map((film) => film.id).sort());
});
