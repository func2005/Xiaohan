import test from 'node:test';
import assert from 'node:assert/strict';
import { createDemandControls, adjustDemandPoint, series } from '../src/demandControls.js';

const key = n => ({ key: String(n), code: 'Digit' + n });

test('default, last click and clear leave no editable curve', () => {
  const c = createDemandControls();
  assert.deepEqual(c.selected.value, []);
  c.toggle('target');
  c.toggle('target');
  assert.deepEqual(c.selected.value, []);
  c.toggle('minimum');
  c.press(key(3));
  c.clear();
  c.press({ ...key(3), repeat: true });
  assert.deepEqual(c.selected.value, []);
});

test('hold multiple keys, ignore repeats, release individually or on blur', () => {
  const c = createDemandControls();
  c.toggle('target');
  c.press(key(1));
  c.press(key(2));
  c.press(key(3));
  c.press({ ...key(1), repeat: true });
  assert.deepEqual(c.selected.value, series);
  c.release({ ...key(2), target: { tagName: 'INPUT' } });
  assert.deepEqual(c.selected.value, ['minimum', 'maximum']);
  c.releaseKeys();
  assert.deepEqual(c.selected.value, []);
  c.toggle('maximum');
  c.press(key(1));
  c.releaseKeys();
  assert.deepEqual(c.selected.value, ['maximum']);
});

test('typing and modified shortcuts leave selection alone', () => {
  const c = createDemandControls();
  for (const flags of [{ ctrlKey: true }, { altKey: true }, { metaKey: true }, { shiftKey: true },
    { isComposing: true }, { target: { isContentEditable: true } },
    ...['INPUT', 'SELECT', 'TEXTAREA'].map(tagName => ({ target: { tagName } }))]) {
    assert.equal(c.press({ ...key(1), ...flags }), false);
  }
  assert.deepEqual(c.selected.value, []);
});

test('all eight selections keep unselected values unchanged and respect bounds', () => {
  const point = { minimum: 1, target: 2, maximum: 4 };
  for (let mask = 0; mask < 8; mask++) {
    const fields = series.filter((_, i) => mask & (1 << i));
    for (const delta of [-10, -1, 0, 1, 10]) {
      const patch = adjustDemandPoint(point, delta, fields);
      assert.deepEqual(Object.keys(patch), fields);
      const { minimum, target, maximum } = { ...point, ...patch };
      assert.ok(0 <= minimum && minimum <= target && target <= maximum);
      if (delta === 1) for (const field of fields) assert.equal(patch[field], point[field] + 1);
    }
  }
});
