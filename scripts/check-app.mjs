// Opens the real app with made-up files and uses it like a person would.
// Nothing here touches the real library: everything is in a temporary folder.
import { execFileSync, spawn } from 'node:child_process';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const root = path.resolve(import.meta.dirname, '..');
const base = mkdtempSync(path.join(os.tmpdir(), 'smc-check-'));
const data = path.join(base, 'data');
const small = path.join(base, 'small');
const large = path.join(base, 'large');
const PORT = 9377;
const wait = (ms) => new Promise((done) => setTimeout(done, ms));

const failures = [];
function check(name, ok, detail) {
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${name}${ok ? '' : `: ${JSON.stringify(detail)}`}`);
  if (!ok) failures.push(name);
}

/** A short sound. The seed makes every file different. */
function sound(seed, bytes = 16_000) {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + bytes, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(8000, 24);
  header.writeUInt32LE(8000, 28);
  header.writeUInt16LE(1, 32);
  header.writeUInt16LE(8, 34);
  header.write('data', 36);
  header.writeUInt32LE(bytes, 40);
  const samples = Buffer.alloc(bytes);
  for (let at = 0; at < bytes; at++) samples[at] = (at * (seed + 3) + (at >> 8) * seed) & 255;
  return Buffer.concat([header, samples]);
}

/** Starts the app and drives its page through Chromium's debugging connection. */
async function launch(folder) {
  // Otherwise a page that is covered by another window says it has no size.
  const uncovered = '--disable-features=CalculateNativeWinOcclusion';
  const child = spawn(process.execPath, ['scripts/start.mjs', `--remote-debugging-port=${PORT}`, uncovered], {
    cwd: root,
    env: {
      ...process.env,
      SMC_DATA_DIR: data,
      SMC_TEST_FOLDER: folder,
      // Ends at once, so no player opens.
      SMC_TEST_PLAYER: path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'where.exe'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', (text) => (log += text));
  child.stderr.on('data', (text) => (log += text));
  let ended = false;
  const exit = new Promise((done) => child.once('exit', (code) => ((ended = true), done(code))));

  const until = Date.now() + 60_000;
  let target;
  while (!target) {
    if (ended || Date.now() > until) throw new Error(`The app did not open. ${log}`);
    await wait(150);
    target = await fetch(`http://127.0.0.1:${PORT}/json`)
      .then((response) => response.json())
      .then((pages) => pages.find((page) => page.type === 'page' && page.url.startsWith('app://')))
      .catch(() => undefined);
  }

  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((done) => (socket.onopen = done));
  const waiting = new Map();
  const problems = [];
  let lastId = 0;
  socket.onmessage = ({ data: text }) => {
    const message = JSON.parse(text);
    if (message.id) {
      waiting.get(message.id)?.(message);
      waiting.delete(message.id);
    } else if (message.method === 'Runtime.exceptionThrown') {
      problems.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
    }
  };
  const send = (method, params = {}) =>
    new Promise((done, fail) => {
      lastId += 1;
      waiting.set(lastId, ({ result, error }) => (error ? fail(new Error(`${method}: ${error.message}`)) : done(result)));
      socket.send(JSON.stringify({ id: lastId, method, params }));
    });
  await send('Runtime.enable');

  const run = async (expression) => {
    const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  };
  const state = () => run('window.media.getState()');
  const app = {
    run,
    send,
    state,
    problems,
    /** Waits until something is true, and answers whether it ever was. */
    async until(test, ms = 15_000) {
      const end = Date.now() + ms;
      while (Date.now() < end) {
        if (await test()) return true;
        await wait(100);
      }
      return false;
    },
    async click(find) {
      const place = await run(`(() => {
        const box = (${find})?.getBoundingClientRect();
        return box && { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      })()`);
      if (!place) throw new Error(`Not on screen: ${find}`);
      for (const type of ['mousePressed', 'mouseReleased']) {
        await send('Input.dispatchMouseEvent', { type, ...place, button: 'left', clickCount: 1 });
      }
      await wait(250);
    },
    async press(key, code, number, modifiers = 0) {
      for (const type of ['keyDown', 'keyUp']) {
        await send('Input.dispatchKeyEvent', { type, key, code, windowsVirtualKeyCode: number, modifiers });
      }
      await wait(250);
    },
    /** Asks the window to close, the same as clicking its X. Only the app started here is asked. */
    async close() {
      const find = `(Get-CimInstance Win32_Process -Filter 'ParentProcessId=${child.pid} AND Name="electron.exe"').ProcessId`;
      const electron = execFileSync('powershell', ['-NoProfile', '-Command', find], { encoding: 'utf8' }).trim();
      execFileSync('taskkill', ['/pid', electron], { stdio: 'ignore' });
      const code = await Promise.race([exit, wait(15_000).then(() => 'still open')]);
      socket.close();
      return code;
    },
    stop() {
      if (!ended) spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore' });
    },
  };
  running = app;
  // The window can be found before its page has finished opening.
  if (!(await app.until(() => run(ready).catch(() => false)))) throw new Error(`The page did not open. ${log}`);
  return app;
}

const sidebar = (name) => `[...document.querySelectorAll('nav button')].find((button) => button.textContent.trim().startsWith('${name}'))`;
const ready = `Boolean(window.media && document.querySelector('nav button'))`;
const rowsShown = `document.querySelectorAll('[id^=row-]').length`;

const PLACE = { x: 60, y: 40, width: 820, height: 560, maximized: false };
const windowPlace = '[outerWidth, outerHeight, screenX, screenY].join()';

let running;

async function checkSmallLibrary() {
  mkdirSync(small);
  for (let song = 1; song <= 4; song++) writeFileSync(path.join(small, `song ${song}.wav`), sound(song));

  const app = await launch(small);
  await app.run('window.media.addFolder()');
  await app.until(async () => !(await app.state()).scanning);
  let state = await app.state();
  check('adding a folder shows its files at once', state.items.length === 4, state.items.length);
  const ids = [1, 2, 3, 4].map((song) => state.items.find((item) => item.fileName === `song ${song}.wav`).id);

  // Playing a list
  const played = await app.run(`window.media.playList([${ids.slice(0, 2)}], false)`);
  state = await app.state();
  check('playing a list is remembered in the history', played.ok && state.history.length === 1 && state.history[0].itemIds.length === 2, { played, history: state.history });
  await app.click(sidebar('History'));
  const closed = await app.run(rowsShown);
  await app.click(`document.querySelector('[data-action=list]')`);
  const opened = await app.run(rowsShown);
  check('a played list is one line that opens', closed === 1 && opened === 3, { closed, opened });

  // Removing from a playlist, and undoing it
  await app.run(`window.media.createPlaylist('Mix', [${ids}])`);
  const order = async () => (await app.state()).playlists[0].entries.map((entry) => entry.itemId).join();
  await app.until(() => app.run(`Boolean(${sidebar('Mix')})`));
  await app.click(sidebar('Mix'));
  for (const undo of ['button', 'keyboard']) {
    await app.click(`document.querySelector('#row-1')`);
    await app.press('Delete', 'Delete', 46);
    const without = await order();
    if (undo === 'button') await app.click(`[...document.querySelectorAll('button')].find((button) => button.textContent.trim() === 'Undo')`);
    else await app.press('z', 'KeyZ', 90, 2);
    const back = await app.until(async () => (await order()) === ids.join(), 3000);
    check(`a removed song comes back to its place with the ${undo}`, without === [ids[0], ids[2], ids[3]].join() && back, { without, now: await order() });
  }

  // Hidden files and the numbers in the sidebar
  await app.run(`window.media.setFavorite([${ids[0]}, ${ids[3]}], true)`);
  rmSync(path.join(small, 'song 4.wav'));
  const gone = await app.until(async () => (await app.state()).items.find((item) => item.id === ids[3])?.availability === 'gone');
  check('a deleted file is noticed', gone);
  await app.run('window.media.setHideUnavailable(true)');
  await app.click(sidebar('Favorites'));
  const label = await app.run(`${sidebar('Favorites')}.textContent`);
  const rows = await app.run(rowsShown);
  check('the sidebar number matches what is shown', rows === 1 && /\D1$/.test(label.trim()), { label, rows });
  await app.until(async () => !(await app.state()).scanning);

  // Files that aren't media
  await app.run(`window.scans = 0; window.media.onStateChanged((state) => { if (state.scanning) window.scans += 1; })`);
  writeFileSync(path.join(small, 'notes.txt'), 'made up');
  await wait(4000);
  check('a text file doesn’t start a scan', (await app.run('window.scans')) === 0, await app.run('window.scans'));

  writeFileSync(path.join(small, 'story.aax'), 'made up');
  const skipped = await app.until(() => app.run(`document.querySelector('.info').textContent.includes('1 file skipped')`)
    .then(async (shown) => shown || (await app.click(sidebar('All')), false)));
  check('a file it can’t list is mentioned', skipped, (await app.state()).unsupported);

  // A crash of the page
  void app.send('Page.crash').catch(() => {});
  await wait(1000);
  const recovered = await app.until(
    () => Promise.race([app.run(`Boolean(${sidebar('Mix')})`).catch(() => false), wait(1000).then(() => false)]), 10_000);
  check('a crashed window comes back by itself', recovered);

  // A file that arrives slowly
  const slow = sound(9, 120_000);
  const target = path.join(small, 'slow.wav');
  writeFileSync(target, '');
  for (let part = 0; part < 12; part++) {
    appendFileSync(target, slow.subarray((slow.length * part) / 12, (slow.length * (part + 1)) / 12));
    await wait(part % 4 === 3 ? 3000 : 300);
  }
  const arrived = await app.until(async () => (await app.state()).items.some((item) => item.fileName === 'slow.wav' && item.size === slow.length));
  const db = new DatabaseSync(path.join(data, 'library.db'), { readOnly: true });
  const records = db.prepare("SELECT id, size FROM items WHERE file_name = 'slow.wav'").all();
  db.close();
  check('a slowly copied file ends up as one item', arrived && records.length === 1, records);

  const place = await app.run(windowPlace);
  check('the page has no errors', app.problems.length === 0, app.problems);
  check('the app closes cleanly', (await app.close()) === 0);

  // Only this made-up library is changed: the page can't move its own window.
  const settings = new DatabaseSync(path.join(data, 'library.db'));
  const saved = JSON.parse(settings.prepare("SELECT value FROM settings WHERE key = 'window'").get()?.value ?? 'null');
  check('closing saves the window’s place', [saved?.width, saved?.height, saved?.x, saved?.y].join() === place, { saved, place });
  settings.prepare("UPDATE settings SET value = ? WHERE key = 'window'").run(JSON.stringify(PLACE));
  // A player that was chosen once and then uninstalled
  settings.prepare("INSERT INTO settings VALUES ('playerPath', ?)").run(path.join(base, 'gone', 'player.exe'));
  settings.close();
}

async function checkAfterRestart() {
  mkdirSync(large);
  for (let song = 0; song < 2500; song++) writeFileSync(path.join(large, `many ${song}.wav`), sound(song + 20, 3000 + song));

  const app = await launch(large);
  const now = await app.run(windowPlace);
  check('the window opens where it was', now === [PLACE.width, PLACE.height, PLACE.x, PLACE.y].join(), now);
  await app.until(async () => !(await app.state()).scanning);
  check('the playlist is still there', (await app.state()).playlists[0]?.entries.length === 4);
  const tried = await app.run(`window.media.playList([${(await app.state()).playlists[0].entries.map((entry) => entry.itemId)}], false)`);
  check('a player that is gone is named plainly', !tried.ok && tried.message.includes('player.exe, is no longer on this PC'), tried);
  await app.run('window.media.resetPlayer()');

  // Removing a folder while it is being read
  await app.run('void window.media.addFolder().then((result) => (window.added = result))');
  await app.until(async () => (await app.state()).folders.length === 2);
  await wait(700);
  const folder = (await app.state()).folders.find(({ path: where }) => where.endsWith('large'));
  const scanning = (await app.state()).scanning;
  const start = Date.now();
  const removed = await app.run(`window.media.removeFolder(${folder.id})`);
  const took = Date.now() - start;
  check('a folder can be removed while it is being read', scanning && removed.ok && took < 2500, { scanning, removed, took });
  await app.until(async () => !(await app.state()).scanning);
  const state = await app.state();
  const available = state.items.filter((item) => item.availability === 'available').length;
  check('the other folder is still complete', state.folders.length === 1 && available === 4, { folders: state.folders, available });
  check('stopping that scan shows no error', (await app.run('window.added?.ok')) === true, await app.run('window.added'));
  check('the page has no errors after restarting', app.problems.length === 0, app.problems);

  // The error screen. Searching breaks on purpose, until the page is loaded again.
  // Only the searched word breaks, so a library update just before it can't show the error early.
  await app.run(`{
    const normalize = String.prototype.normalize;
    String.prototype.normalize = function (...form) {
      if (String(this) === 'many') throw new Error('made up');
      return normalize.apply(this, form);
    };
  }`);
  await app.click(`document.querySelector('input[type=search]')`);
  await app.send('Input.insertText', { text: 'many' });
  const broken = await app.until(() => app.run(`Boolean(document.querySelector('.broken[role=alert]'))`), 3000);
  check('a display error shows a message', broken);
  if (broken) {
    await app.click(`[...document.querySelectorAll('button')].find((button) => button.textContent.trim() === 'Reload')`);
    const back = await app.until(() => app.run(`!document.querySelector('.broken') && Boolean(${sidebar('Mix')})`).catch(() => false), 8000);
    check('Reload brings the library back', back);
  }
  await app.run(`void (location.href = 'https://example.invalid/')`);
  await wait(500);
  check('the window can’t leave the app', (await app.run('location.href')).startsWith('app://library/'));
  check('the app closes cleanly again', (await app.close()) === 0);
}

try {
  await checkSmallLibrary();
  await checkAfterRestart();
} catch (error) {
  failures.push('stopped early');
  console.error(error);
  running?.stop();
  await wait(1500);
}
rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
console.log(failures.length ? `\n${failures.length} failed` : '\nEverything worked');
process.exit(failures.length ? 1 : 0);
