import test from 'node:test';
import assert from 'node:assert/strict';

test('the histogram counts every pixel once per colour and by its brightness, and pure black and white do not flatten the rest', async () => {
  Object.assign(globalThis, { document: { documentElement: { lang: 'en' } } });
  const { countLevels, peakOf } = await import('../src/renderer/histogram.js');
  const pixels = new Uint8ClampedArray([0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255, 255, 10, 20, 30, 255]);
  const [red, green, blue, light] = countLevels(pixels);
  assert.deepEqual([red![0], red![10], red![255], green![20], blue![30]], [3, 1, 1, 1, 1]);
  assert.deepEqual([light![0], light![255], light![19]], [3, 1, 1], '0.2126 r + 0.7152 g + 0.0722 b');
  assert.equal(peakOf([red!, green!, blue!, light!]), 1, 'three black pixels do not count');
});
