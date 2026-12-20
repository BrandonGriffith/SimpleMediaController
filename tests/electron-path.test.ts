import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
// @ts-expect-error Plain JavaScript, because it runs before anything is built.
import { findElectron } from '../scripts/electron-path.mjs';

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(path.join(os.tmpdir(), 'smc-electron-'));
  mkdirSync(path.join(folder, 'dist'));
  writeFileSync(path.join(folder, 'package.json'), '{"version":"1.2.3"}');
  writeFileSync(path.join(folder, 'dist/electron.exe'), '');
  writeFileSync(path.join(folder, 'dist/version'), '1.2.3');
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

test('finds the installed program file', () => {
  expect(findElectron(folder)).toBe(path.join(folder, 'dist', 'electron.exe'));
});

test('stops when the program file is missing, instead of downloading it', () => {
  rmSync(path.join(folder, 'dist/electron.exe'));
  expect(() => findElectron(folder)).toThrow(/missing.*1\.2\.3/);
});

test('stops when the program file is another version', () => {
  writeFileSync(path.join(folder, 'dist/version'), '1.0.0');
  expect(() => findElectron(folder)).toThrow(/version 1\.0\.0.*1\.2\.3/);
});

test('says when the packages aren’t installed', () => {
  expect(() => findElectron(path.join(folder, 'nothing'))).toThrow(/aren't installed/);
});
