import { expect, test } from 'vitest';
import { readPlace } from '../src/main/window-place.ts';

const main = { x: 0, y: 0, width: 1920, height: 1040 };
const left = { x: -1280, y: 0, width: 1280, height: 984 };
const place = { x: 200, y: 100, width: 900, height: 700, maximized: false };

test('brings back a saved place', () => {
  expect(readPlace(JSON.stringify(place), [main])).toEqual(place);
  expect(readPlace(JSON.stringify({ ...place, maximized: true }), [main])?.maximized).toBe(true);
});

test('ignores a place on a monitor that is gone', () => {
  const onLeft = { ...place, x: -1000 };
  expect(readPlace(JSON.stringify(onLeft), [main, left])).toEqual(onLeft);
  expect(readPlace(JSON.stringify(onLeft), [main])).toBeNull();
});

test('ignores a place whose title bar can’t be reached', () => {
  expect(readPlace(JSON.stringify({ ...place, y: -60 }), [main])).toBeNull();
  expect(readPlace(JSON.stringify({ ...place, y: 1030 }), [main])).toBeNull();
  expect(readPlace(JSON.stringify({ ...place, x: 1900 }), [main])).toBeNull();
});

test('ignores anything it can’t understand', () => {
  for (const saved of [undefined, null, '', 'nonsense', '5', '{}', '{"x":1,"y":1,"width":"9","height":9}']) {
    expect(readPlace(saved, [main])).toBeNull();
  }
});
