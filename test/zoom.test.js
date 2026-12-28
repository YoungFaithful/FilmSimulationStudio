'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = () => import(pathToFileURL(path.join(__dirname, '../src/renderer/zoom.js')));
const room = { width: 1200, height: 800 };
const size = { width: 3864, height: 2576 }; // 7728 x 5152 on a screen with two pixels per point
const near = (actual, expected, message) => assert.ok(Math.abs(actual - expected) < 1e-9, `${message ?? ''} ${actual} is not ${expected}`);
/** Where a point of the picture is on the stage, in pixels from its centre. */
const onStage = (view, x) => (x - view.x) * size.width * view.scale;

test('the fitting scale follows the tighter side and leaves the margin', async () => {
  const { fitScale } = await load();
  near(fitScale(room, size), 800 / 2576);
  near(fitScale({ width: 600, height: 800 }, size), 600 / 3864);
  near(fitScale(room, size, 40), 760 / 2576);
  assert.ok(fitScale({ width: 0, height: 0 }, size, 40) > 0, 'a hidden stage');
});

test('zooming keeps the point under the pointer', async () => {
  const { zoomAt } = await load();
  const from = { scale: 0.5, x: 0.4, y: 0.6 };
  const offset = { x: 300, y: -200 };
  const under = from.x + offset.x / size.width / from.scale;
  const to = zoomAt(from, 1.7, offset, size);
  near(to.scale, 1.7);
  near(onStage(to, under), 300);
  const back = zoomAt(to, 0.5, offset, size);
  near(back.x, from.x);
  near(back.y, from.y);
});

test('the scale stays between fit and the maximum', async () => {
  const { limitScale, MAX_SCALE } = await load();
  assert.ok(MAX_SCALE >= 2);
  assert.equal(limitScale(0.1, 0.3), 0.3);
  assert.equal(limitScale(99, 0.3), MAX_SCALE);
  assert.equal(limitScale(1, 0.3), 1);
  assert.equal(limitScale(1, 6), 6, 'a tiny photo that fits only when enlarged');
});

test('the picture cannot be pushed off the stage', async () => {
  const { clampView } = await load();
  const left = clampView({ scale: 1, x: -5, y: 9 }, room, size);
  near(onStage(left, 0), -600, 'left edge');
  near((1 - left.y) * size.height, 400, 'bottom edge');
  const narrow = clampView({ scale: 0.3, x: 0.9, y: 0.1 }, room, size);
  assert.deepEqual([narrow.x, narrow.y], [0.5, 0.5], 'smaller than the stage: centred');
  const inside = { scale: 1, x: 0.4, y: 0.6 };
  assert.deepEqual(clampView(inside, room, size), inside);
});

test('a pinch follows the fingers, a mouse wheel does not jump', async () => {
  const { wheelFactor } = await load();
  near(wheelFactor(-100 * Math.log(1.1)), 1.1);
  near(wheelFactor(12) * wheelFactor(-12), 1);
  assert.equal(wheelFactor(-1000), wheelFactor(-50));
});

test('the animation ends where it should and keeps the fixed point fixed', async () => {
  const { between, zoomAt } = await load();
  const from = { scale: 0.3, x: 0.5, y: 0.5 };
  const to = zoomAt(from, 1, { x: 250, y: 100 }, size);
  assert.deepEqual(between(from, to, 0), from);
  near(between(from, to, 1).x, to.x);
  near(onStage(between(from, to, 0.4), 0.5 + 250 / size.width / 0.3), 250);
  near(between(from, { ...from, x: 0.7 }, 0.5).x, 0.6, 'the same scale');
});

test('keys do not skip 100 %', async () => {
  const { stepScale } = await load();
  assert.equal(stepScale(0.8, 1), 1);
  assert.equal(stepScale(1.2, -1), 1);
  assert.equal(stepScale(1, 1), 1.5);
  near(stepScale(1, -1), 1 / 1.5);
  near(stepScale(0.3, 1), 0.45);
});
