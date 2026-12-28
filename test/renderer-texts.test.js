'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { readdirSync, readFileSync } = require('node:fs');
const { pathToFileURL } = require('node:url');

/** The renderer's files are ES modules without a package.json that says so. */
const load = (name) => import(pathToFileURL(path.join(__dirname, '../src/renderer', name)));
const shape = (value) => (value && typeof value === 'object' && !Array.isArray(value)
  ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, shape(value[key])])) : Array.isArray(value) ? value.length : typeof value);

test('German and English have the same texts', async () => {
  for (const file of ['i18n-develop.js', 'i18n-flow.js']) {
    const { de, en } = await load(file);
    assert.deepEqual(shape(de), shape(en), file);
  }
});

test('every text the page asks for exists, and every command has a name in the menu', async () => {
  const dir = path.join(__dirname, '../src/renderer');
  const files = readdirSync(dir).filter((f) => f.endsWith('.js'));
  const source = (f) => readFileSync(path.join(dir, f), 'utf8');
  const { t, setLocale } = await load('i18n.js');
  for (const locale of ['de-DE', 'en-US']) {
    setLocaleQuietly(setLocale, locale);
    for (const file of files) {
      for (const [, key] of source(file).matchAll(/\bt\('([A-Za-z_]+)'[,)]/g)) assert.notEqual(t(key, 1, 1, 1), key, `${file}: ${key}`);
    }
    for (const name of ['cull', 'develop', 'share', 'backup']) for (const key of [`flow_${name}`, `flow_${name}Text`]) assert.notEqual(t(key), key);
    for (const name of ['select', 'develop', 'share', 'backup']) for (const key of [`tour_${name}`, `tour_${name}Text`]) assert.notEqual(t(key), key);
  }
  const { stringsFor } = require('../src/main/strings');
  const menu = readFileSync(path.join(__dirname, '../src/main/menu.js'), 'utf8');
  const names = [...menu.slice(menu.indexOf('const COMMANDS'), menu.indexOf('const isCommand')).matchAll(/^  ([a-zA-Z]+): \{/gm)].map((m) => m[1]);
  assert.ok(names.length > 40);
  const defined = files.map(source).join('\n');
  for (const name of names) {
    assert.match(defined, new RegExp(`^    ${name}: (\\{|walk|zoomBy)`, 'm'), `command ${name} does nothing`);
    for (const locale of ['de', 'en']) assert.ok(stringsFor(locale).commands[name], `${locale}: ${name}`);
  }
});

/** setLocale() also notes the language in the page, which does not exist here. */
function setLocaleQuietly(setLocale, locale) {
  globalThis.document = { documentElement: {} };
  setLocale(locale);
  delete globalThis.document;
}

test('every setting, option, tag and stop code has a text', async () => {
  const { de } = await load('i18n-develop.js');
  const { SETTINGS, valuesOf } = await import('../src/core/look.mjs');
  for (const key of Object.keys(SETTINGS)) {
    assert.ok(de.settings[key], `setting ${key}`);
    if (key === 'film' || key === 'wb-shift') continue;
    for (const value of valuesOf(key)) assert.ok(Number.isFinite(Number(value)) || de.options[value], `option ${value} of ${key}`);
  }
  const recipes = JSON.parse(readFileSync(path.join(__dirname, '../src/core/recipe-library.json'), 'utf8'));
  for (const tag of (recipes.recipes || recipes).flatMap((r) => r.tags)) assert.ok(de.tags[tag], `tag ${tag}`);
  for (const code of ['apps', 'busy', 'noCamera', 'severalCameras', 'open', 'model', 'firmware', 'mode', 'raf', 'photo', 'disk', 'space', 'folder', 'refused', 'lost', 'helper', 'platform', 'screenshot'])
    assert.ok(de.problems[code], `problem ${code}`);
});
