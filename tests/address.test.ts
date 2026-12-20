import { expect, test } from 'vitest';
import { pathOf } from '../src/main/address.ts';

test('an address the page asks for is read, and a broken one is refused instead of failing', () => {
  expect(pathOf('app://library/assets/main.js')).toBe('/assets/main.js');
  expect(pathOf('app://library/thumb/1/2?v=3')).toBe('/thumb/1/2');
  expect(pathOf('app://library/a%20b.css')).toBe('/a b.css');
  expect(pathOf('app://library/%E0%A4%A')).toBeNull();
  expect(pathOf('not an address')).toBeNull();
});
