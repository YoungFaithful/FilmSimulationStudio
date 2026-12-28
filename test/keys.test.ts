import test from 'node:test';
import assert from 'node:assert/strict';

const load = () => import('../src/renderer/keys.js');
/** An element inside of something that matches one of these selectors. */
const inside = (...selectors: string[]) => ({ closest: (list: string) => (list.split(', ').some((s) => selectors.includes(s)) ? {} : null) }) as unknown as Element;
const photo = inside();
const MARK_KEYS = ['Backspace', 'Delete', 'x', 'r'];

test('keys that mark a photo do nothing while a control has the focus', async () => {
  const { belongsToControl } = await load();
  for (const key of MARK_KEYS) {
    assert.equal(belongsToControl(photo, key), false, `${key} means the photo`);
    assert.equal(belongsToControl(null, key), false);
    for (const control of ['input', 'select', 'textarea', '[role="slider"]', '[role="application"]', 'button', 'summary', '[role="button"]', '[role^="menu"]', '[popover]']) {
      assert.equal(belongsToControl(inside(control), key), true, `${key} on ${control}`);
    }
  }
});

test('a field keeps every key but Escape, a button only the ones that press it', async () => {
  const { belongsToControl } = await load();
  for (const key of ['ArrowLeft', 'Home', 's', '0', ' ']) assert.equal(belongsToControl(inside('input'), key), true, key);
  assert.equal(belongsToControl(inside('input'), 'Escape'), false);
  assert.deepEqual(['Enter', ' ', 'ArrowLeft', 's', 'Escape'].map((key) => belongsToControl(inside('button'), key)), [true, true, false, false, false]);
});
