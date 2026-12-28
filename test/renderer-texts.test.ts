import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { readdirSync, readFileSync } from 'node:fs';
import { stringsFor } from '../src/main/strings.js';
import type { SettingKey } from '../src/core/look.mjs';
import type { CommandName } from '../src/shared/ipc.js';
import type { Recipe } from '../src/shared/types.js';

/** Some tests read the sources themselves; this file runs in out/test. */
const SOURCES = path.join(__dirname, '../../src');
const shape = (value: unknown): unknown => (value && typeof value === 'object' && !Array.isArray(value)
  ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, shape((value as Record<string, unknown>)[key])])) : Array.isArray(value) ? value.length : typeof value);

test('German and English have the same texts', async () => {
  for (const [file, { de, en }] of Object.entries({
    'i18n-develop.js': await import('../src/renderer/i18n-develop.js'), 'i18n-flow.js': await import('../src/renderer/i18n-flow.js'),
    'i18n-camera.js': await import('../src/renderer/i18n-camera.js'),
    'i18n-location.js': await import('../src/renderer/i18n-location.js'),
  })) {
    assert.deepEqual(shape(de), shape(en), file);
  }
});

test('every text the page asks for exists, and every command has a name in the menu', async () => {
  const dir = path.join(SOURCES, 'renderer');
  const files = readdirSync(dir).filter((f) => f.endsWith('.ts'));
  const source = (f: string) => readFileSync(path.join(dir, f), 'utf8');
  const { t: typed, setLocale } = await import('../src/renderer/i18n.js');
  const t = typed as (key: string, ...args: unknown[]) => unknown; // the keys come from the sources here
  for (const locale of ['de-DE', 'en-US']) {
    setLocaleQuietly(setLocale, locale);
    for (const file of files) {
      for (const [, key] of source(file).matchAll(/\bt\('([A-Za-z_]+)'[,)]/g)) assert.notEqual(t(key, 1, 1, 1), key, `${file}: ${key}`);
    }
    for (const name of ['cull', 'develop', 'share', 'backup']) for (const key of [`flow_${name}`, `flow_${name}Text`]) assert.notEqual(t(key), key);
    for (const name of ['select', 'develop', 'share', 'backup']) for (const key of [`tour_${name}`, `tour_${name}Text`]) assert.notEqual(t(key), key);
  }
  const menu = readFileSync(path.join(SOURCES, 'main/menu.ts'), 'utf8');
  const names = [...menu.slice(menu.indexOf('const COMMANDS'), menu.indexOf('const isCommand')).matchAll(/^  ([a-zA-Z]+): \{/gm)].map((m) => m[1]);
  assert.ok(names.length > 40);
  const defined = files.map(source).join('\n');
  for (const name of names) {
    assert.match(defined, new RegExp(`^    ${name}: (\\{|walk|zoomBy)`, 'm'), `command ${name} does nothing`);
    for (const locale of ['de', 'en']) assert.ok(stringsFor(locale).commands[name as CommandName], `${locale}: ${name}`);
  }
});

test('one key or shortcut means one thing', () => {
  const menu = readFileSync(path.join(SOURCES, 'main/menu.ts'), 'utf8');
  const table = menu.slice(menu.indexOf('const COMMANDS'), menu.indexOf('const isCommand'));
  const keys = [...table.matchAll(/(?:accelerator|key): '([^']+)'/g)].map((m) => m[1]!);
  assert.ok(keys.length > 25);
  assert.deepEqual(keys.filter((key, i) => keys.indexOf(key) !== i), []);
  const page = readFileSync(path.join(SOURCES, 'renderer/app.ts'), 'utf8');
  assert.match(page, /const COMMAND_KEYS[^;]+ r: 'keepRaw'/);
  assert.doesNotMatch(/const LAB_KEYS.*/.exec(page)![0], / r: /, 'R is "Keep RAW", and means nothing else in the photo lab');
});

/** setLocale() also notes the language in the page, which does not exist here. */
function setLocaleQuietly(setLocale: (tag: string) => void, locale: string) {
  globalThis.document = { documentElement: {} } as Document;
  setLocale(locale);
  delete (globalThis as Partial<typeof globalThis>).document;
}

test('every setting, option, tag and stop code has a text', async () => {
  const { de } = await import('../src/renderer/i18n-develop.js');
  const { SETTINGS, valuesOf } = await import('../src/core/look.mjs');
  for (const key of Object.keys(SETTINGS) as SettingKey[]) {
    assert.ok(de.settings[key], `setting ${key}`);
    if (key === 'film' || key === 'wb-shift') continue;
    for (const value of valuesOf(key)) assert.ok(Number.isFinite(Number(value)) || de.options[value], `option ${value} of ${key}`);
  }
  const recipes = JSON.parse(readFileSync(path.join(SOURCES, 'core/recipe-library.json'), 'utf8'));
  for (const tag of ((recipes.recipes || recipes) as Recipe[]).flatMap((r) => r.tags)) assert.ok(de.tags[tag], `tag ${tag}`);
  for (const code of ['apps', 'busy', 'noCamera', 'severalCameras', 'open', 'model', 'firmware', 'mode', 'raf', 'photo', 'disk', 'space', 'folder', 'save', 'time', 'location', 'refused', 'lost', 'helper', 'platform', 'screenshot'] as const)
    assert.ok(de.problems[code], `problem ${code}`);
});
