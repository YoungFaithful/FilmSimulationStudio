'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { readFileSync } = require('node:fs');
const { pathToFileURL } = require('node:url');

/** The renderer's files are ES modules without a package.json that says so. */
const load = (name) => import(pathToFileURL(path.join(__dirname, '../src/renderer', name)));
const shape = (value) => (value && typeof value === 'object' && !Array.isArray(value)
  ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, shape(value[key])])) : Array.isArray(value) ? value.length : typeof value);

test('German and English have the same texts for Develop and the library', async () => {
  const { de, en } = await load('i18n-develop.js');
  assert.deepEqual(shape(de), shape(en));
});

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
