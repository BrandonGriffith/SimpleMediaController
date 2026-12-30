// Opens the real app with made-up files and uses it like a person would.
// Nothing here touches the real library: everything is in a temporary folder.
// With SMC_CHECK_EXE set to a packaged program, such as the one npm run dist builds
// in release/win-unpacked, it checks that program instead of running from the code.
import { execFileSync, spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const root = path.resolve(import.meta.dirname, '..');
const base = mkdtempSync(path.join(os.tmpdir(), 'smc-check-'));
const data = path.join(base, 'data');
const savedList = path.join(base, 'saved.m3u8');
const draggedList = path.join(base, 'dragged.json');
const importList = path.join(base, 'old list.m3u');
/** The first profile's library. */
// Each profile's folder is named after it.
const libraryFile = path.join(data, 'profiles', 'Mine', 'library.db');
const small = path.join(base, 'small');
const large = path.join(base, 'large');
const PORT = 9377;
/** A packaged program to check, instead of npm start. */
const packaged = process.env.SMC_CHECK_EXE;
const wait = (ms) => new Promise((done) => setTimeout(done, ms));

const failures = [];
let checks = 0;
const verbose = process.argv.includes('--verbose');
function check(name, ok, detail) {
  checks += 1;
  if (!ok || verbose) console.log(`${ok ? 'ok  ' : 'FAIL'}  ${name}${ok ? '' : `: ${JSON.stringify(detail)}`}`);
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
  const flags = [`--remote-debugging-port=${PORT}`, uncovered];
  const child = spawn(packaged ?? process.execPath, packaged ? flags : ['scripts/start.mjs', ...flags], {
    cwd: root,
    env: {
      ...process.env,
      SMC_DATA_DIR: data,
      SMC_TEST_FOLDER: folder,
      // Where "Save as playlist file" writes, as there is no save window to answer.
      SMC_TEST_SAVE_TO: savedList,
      SMC_TEST_IMPORT_FROM: importList,
      // Which files would have been dragged out, as no mouse button can be held down.
      SMC_TEST_DRAG_TO: draggedList,
      // Looks for drives every two seconds.
      SMC_TEST_CHECK_MS: '2000',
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
  const state = () => run('window.media.getState().then((full) => full.state)');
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
        const target = ${find};
        // A real mouse can only click what is in sight.
        target?.scrollIntoView({ block: 'nearest' });
        const box = target?.getBoundingClientRect();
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
      // A packaged program is started directly, so it is the one to ask.
      const electron = packaged ? String(child.pid) : execFileSync('powershell', ['-NoProfile', '-Command', find], { encoding: 'utf8' }).trim();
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
const ready = `Boolean(window.media && document.querySelector('nav button, .start'))`;
const button = (name) => `[...document.querySelectorAll('button, [role=menuitem]')].find((each) => each.textContent.trim().startsWith('${name}'))`;
const rowsShown = `document.querySelectorAll('[id^=row-]').length`;

const PLACE = { x: 60, y: 40, width: 820, height: 560, maximized: false };
const windowPlace = '[outerWidth, outerHeight, screenX, screenY].join()';

let running;

async function checkSmallLibrary() {
  mkdirSync(small);
  for (let song = 1; song <= 4; song++) writeFileSync(path.join(small, `song ${song}.wav`), sound(song));

  const app = await launch(small);
  // Making the first profile
  check('the first start asks for a profile', (await app.state()).profile === null && (await app.run(`Boolean(document.querySelector('.start input'))`)));
  await app.click(`document.querySelector('.start input')`);
  await app.send('Input.insertText', { text: 'Mine' });
  await app.click(button('Create profile'));
  const made = await app.until(() => app.run(`Boolean(${sidebar('All')})`));
  check('a profile can be made', made && (await app.state()).profile?.name === 'Mine', (await app.state()).profile);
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

  // Clearing the history, and undoing it
  const historyBefore = JSON.stringify((await app.state()).history.map((entry) => entry.itemIds));
  await app.click(button('Clear history'));
  const emptied = await app.until(async () => (await app.state()).history.length === 0, 3000);
  await app.click(button('Undo'));
  await app.until(async () => (await app.state()).history.length > 0, 3000);
  const historyAfter = JSON.stringify((await app.state()).history.map((entry) => entry.itemIds));
  check('clearing the history can be undone', emptied && historyAfter === historyBefore, { historyBefore, historyAfter });
  const playsNow = async () => JSON.stringify((await app.state()).history.map((entry) => entry.itemIds));
  await app.click(`document.querySelector('#row-0')`);
  await app.press('Delete', 'Delete', 46);
  const lessHistory = await app.until(async () => (await playsNow()) !== historyBefore, 3000);
  await app.click(button('Undo'));
  const sameHistory = await app.until(async () => (await playsNow()) === historyBefore, 3000);
  check('a line can be removed from the history, and put back', lessHistory && sameHistory, await playsNow());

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

  // Deleting a playlist, and undoing it
  const mix = (await app.state()).playlists[0];
  await app.run(`${sidebar('Mix')}.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 60, clientY: 200 }))`);
  await app.click(button('Delete playlist'));
  const deleted = await app.until(async () => (await app.state()).playlists.length === 0, 3000);
  await app.click(button('Undo'));
  await app.until(async () => (await app.state()).playlists.length === 1, 3000);
  const putBack = (await app.state()).playlists[0];
  check('deleting a playlist can be undone', deleted && putBack.id === mix.id && putBack.name === 'Mix' &&
    putBack.entries.map((entry) => entry.itemId).join() === ids.join(), putBack);
  await app.click(sidebar('Mix'));

  // Saving a playlist as a file, and the total time
  await app.run(`${sidebar('Mix')}.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 60, clientY: 200 }))`);
  const menu = await app.run(`[...document.querySelectorAll('[role=menuitem]')].map((each) => each.textContent.trim()).join('|')`);
  check('a playlist can be played from the sidebar', menu.startsWith('Play|Shuffle|Save as playlist file'), menu);
  await app.click(button('Save as playlist file'));
  // The file appears before it is written, so it is read until it is all there.
  const pathsSaved = () => (existsSync(savedList) ? readFileSync(savedList, 'utf8').split('\r\n').filter((line) => line && !line.startsWith('#')) : []);
  await app.until(() => pathsSaved().length >= 4, 3000);
  const savedLines = pathsSaved();
  const named = readFileSync(savedList, 'utf8').includes('#EXTINF:2,song 1\r\n');
  check('a saved playlist names each song and its length', named, readFileSync(savedList, 'utf8').slice(0, 120));
  check('a playlist can be saved as a file', savedLines.length === 4 && savedLines.every((line, at) => line === path.join(small, `song ${at + 1}.wav`)), savedLines);
  const info = await app.run(`document.querySelector('.amount').textContent`);
  check('the total time is shown', /^4 items, 1 min$/.test(info), info);
  const twin = await app.run(`window.media.createPlaylist(' MIX ', [])`);
  check('two playlists can’t have one name', !twin.ok && twin.message.includes('already a playlist called “Mix”'), twin);

  // Adding what is already in a playlist, and playing what can't be reached
  const again = await app.run(`window.media.addToPlaylist(${mix.id}, [${ids[0]}, ${ids[0]}])`);
  check('adding songs already in a playlist leaves them out', again.ok && again.added === 0 && again.skipped === 2 && (await order()) === ids.join(), again);
  const partly = await app.run(`window.media.playList([${ids[0]}, 987654321], false)`);
  check('playing says how many files were left out', partly.ok && partly.left === 1, partly);

  // Importing a playlist file: a relative path, a file address, and a file that isn't in the library
  writeFileSync(importList, ['#EXTM3U', 'small\\song 2.wav', pathToFileURL(path.join(small, 'song 3.wav')).href, 'C:\\nowhere\\gone.mp3', ''].join('\r\n'));
  await app.click(`document.querySelector('[aria-label="New playlist"]')`);
  const newMenu = await app.run(`[...document.querySelectorAll('[role=menuitem]')].map((each) => each.textContent.trim()).join('|')`);
  await app.click(button('Import playlist file'));
  await app.until(async () => (await app.state()).playlists.length === 2, 3000);
  const imported = (await app.state()).playlists.find((each) => each.name === 'old list');
  const importSaid = await app.until(() => app.run(`document.body.textContent.includes('Imported 2 items. 1 line isn’t in the library')`), 3000);
  check('a playlist file can be imported', newMenu === 'New playlist…|Import playlist file…' && importSaid &&
    imported?.entries.map((entry) => entry.itemId).join() === [ids[1], ids[2]].join(), { newMenu, importSaid, imported });
  check('an imported playlist is opened', await app.run(`Boolean(document.querySelector('[aria-current=page]')?.textContent.includes('old list'))`));
  const addAll = await app.run(`Boolean(${button('Add all to playlist')})`);
  check('everything shown can be added to a playlist at once', addAll);
  await app.click(sidebar('Mix'));

  // F5 looks for changes, and doesn't reload the page
  await app.run(`window.stayed = true; window.media.onStateChanged((update) => JSON.stringify(update).includes('"scanning":true') && (window.scanned = true))`);
  await app.click(`document.querySelector('#row-1')`);
  await app.press('F5', 'F5', 116);
  const looked = await app.until(() => app.run('window.scanned === true'), 3000);
  check('F5 looks for changes without reloading', looked && (await app.run('window.stayed === true')), looked);
  await app.until(async () => !(await app.state()).scanning);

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
  await app.run('location.reload()');
  await wait(500);
  const reopened = await app.until(() => app.run(`${sidebar('Favorites')}?.getAttribute('aria-current') === 'page'`).catch(() => false), 10_000);
  check('the window opens again on the view it was left on', reopened);
  await app.until(async () => !(await app.state()).scanning);

  // Forgetting a file that is gone asks nothing, and can be undone.
  await app.run('window.media.setHideUnavailable(false)');
  const goneRow = `[...document.querySelectorAll('[id^=row-]')].find((row) => row.textContent.includes('song 4'))`;
  await app.until(() => app.run(`Boolean(${goneRow})`), 3000);
  await app.run(`${goneRow}.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 300, clientY: 200 }))`);
  await app.click(button('Forget'));
  const forgotten = await app.until(async () => !(await app.state()).items.some((item) => item.id === ids[3]), 3000);
  await app.click(button('Undo'));
  const remembered = await app.until(async () => (await app.state()).items.find((item) => item.id === ids[3])?.favorite === true, 3000);
  check('forgetting a file can be undone', forgotten && remembered);
  await app.run('window.media.setHideUnavailable(true)');

  // Shuffle with one row chosen plays everything, that one first.
  await app.click(sidebar('All'));
  await app.until(async () => (await app.run(rowsShown)) === 3, 3000);
  await app.click(`document.querySelector('#row-1')`);
  const chosenTitle = await app.run(`document.querySelector('#row-1 .title').textContent`);
  const listsBeforeOne = (await app.state()).history.length;
  await app.click(`document.querySelector('button.shuffle')`);
  const playedOn = await app.until(async () => {
    const { history } = await app.state();
    return history.length === listsBeforeOne + 1 && history[0].itemIds.length === 3;
  }, 5000);
  const afterOne = await app.state();
  check('Shuffle with one row chosen plays the whole list', playedOn, afterOne.history[0]);
  const firstPlayed = afterOne.items.find((item) => item.id === afterOne.history[0].itemIds[0])?.title;
  check('Shuffle begins with the chosen row', firstPlayed === chosenTitle, { firstPlayed, chosenTitle });

  // Enter with several rows chosen plays them as a list.
  await app.click(`document.querySelector('#row-0')`);
  await app.press('a', 'KeyA', 65, 2);
  const listsBefore = (await app.state()).history.length;
  await app.press('Enter', 'Enter', 13);
  const playedChosen = await app.until(async () => {
    const { history } = await app.state();
    return history.length === listsBefore + 1 && history[0].itemIds.length === 3;
  }, 5000);
  check('Enter with several rows chosen plays them as one list', playedChosen, (await app.state()).history[0]);
  await app.run(`document.querySelector('#row-0').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 300, clientY: 200 }))`);
  const severalMenu = await app.run(`[...document.querySelectorAll('[role=menuitem]')].map((each) => each.textContent.trim()).join('|')`);
  check('several chosen files can be played from the menu', severalMenu.startsWith('Play|Shuffle|'), severalMenu);
  await app.press('Escape', 'Escape', 27);
  await app.press('Escape', 'Escape', 27);

  // Dragging a row hands its file to Windows.
  await app.click(`document.querySelector('#row-1')`);
  const draggable = await app.run(`document.querySelector('#row-1').draggable`);
  await app.run(`document.querySelector('#row-1').dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true }))`);
  const draggedFiles = () => {
    try {
      return JSON.parse(readFileSync(draggedList, 'utf8'));
    } catch {
      // Not there yet, or not all written yet.
      return null;
    }
  };
  await app.until(() => draggedFiles() !== null, 3000);
  const dragged = draggedFiles() ?? [];
  check('a file can be dragged out of the window', draggable && dragged.length === 1 && path.dirname(dragged[0]) === small, { draggable, dragged });
  await app.press('Escape', 'Escape', 27);

  // A folder's own menu
  await app.run(`document.querySelector('li.folder').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 60, clientY: 400 }))`);
  const folderMenu = await app.run(`[...document.querySelectorAll('[role=menuitem]')].map((each) => each.textContent.trim()).join('|')`);
  await app.click(button('Open in File Explorer'));
  await wait(300);
  const shownFolder = !(await app.run(`Boolean(document.querySelector('.banner.problem'))`));
  await app.run(`document.querySelector('li.folder').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 60, clientY: 400 }))`);
  await app.run(`window.checked = false; window.media.onStateChanged((update) => JSON.stringify(update).includes('"scanning":true') && (window.checked = true))`);
  await app.click(button('Check this folder for changes'));
  const checkedOne = await app.until(() => app.run('window.checked === true'), 3000);
  check('a folder has a menu to open it and check it', folderMenu === 'Open in File Explorer|Check this folder for changes|Remove folder' && shownFolder && checkedOne, { folderMenu, shownFolder, checkedOne });
  await app.until(async () => !(await app.state()).scanning);

  // Searching by the name of the folder the files are in
  await app.click(`document.querySelector('input[type=search]')`);
  await app.send('Input.insertText', { text: path.basename(small) });
  const byFolder = await app.until(async () => (await app.run(rowsShown)) === 3, 3000);
  check('searching finds files by the name of their folder', byFolder, await app.run(rowsShown));
  await app.press('Escape', 'Escape', 27);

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
  const db = new DatabaseSync(libraryFile, { readOnly: true });
  const records = db.prepare("SELECT id, size FROM items WHERE file_name = 'slow.wav'").all();
  db.close();
  check('a slowly copied file ends up as one item', arrived && records.length === 1, records);

  await checkProfiles(app);

  const place = await app.run(windowPlace);
  check('the page has no errors', app.problems.length === 0, app.problems);
  check('the app closes cleanly', (await app.close()) === 0);

  // Only this made-up library is changed: the page can't move its own window.
  const index = path.join(data, 'profiles.json');
  const shared = JSON.parse(readFileSync(index, 'utf8'));
  const saved = JSON.parse(shared.window ?? 'null');
  check('closing saves the window’s place', [saved?.width, saved?.height, saved?.x, saved?.y].join() === place, { saved, place });
  writeFileSync(index, JSON.stringify({ ...shared, window: JSON.stringify(PLACE) }));
  const settings = new DatabaseSync(libraryFile);
  // A player that was chosen once and then uninstalled
  settings.prepare("INSERT INTO settings VALUES ('playerPath', ?)").run(path.join(base, 'gone', 'player.exe'));
  settings.close();
}

/** A second profile shares nothing with the first, even the same folder, and deleting it leaves nothing behind. */
async function checkProfiles(app) {
  const mine = await app.state();
  const created = await app.run(`window.media.createProfile('Other')`);
  await app.until(() => app.run(`Boolean(${sidebar('All')})`));
  let other = await app.state();
  check('a new profile starts empty', created.ok && other.profile.name === 'Other' &&
    [other.folders, other.items, other.playlists, other.history].every((list) => list.length === 0), other);
  check('a new profile’s folder has its name', existsSync(path.join(data, 'profiles', 'Other', 'profile.json')));
  // Pictures instead of a list, so this profile has options of its own saved in the window.
  await app.click(`document.querySelector('[aria-label=Pictures]')`);
  await app.run('window.media.addFolder()');
  await app.until(async () => !(await app.state()).scanning && (await app.state()).items.length > 0);
  other = await app.state();
  const tileWidth = () => app.run(`document.querySelector('.tile')?.getBoundingClientRect().width ?? 0`);
  await app.until(async () => (await tileWidth()) > 0);
  const small = await tileWidth();
  await app.click(`document.querySelector('[aria-label="Big pictures"]')`);
  await app.until(async () => (await tileWidth()) > small * 1.5);
  const big = await tileWidth();
  check('big pictures are about twice the size of pictures', small >= 150 && big >= 300 && big > small * 1.5, { small, big });
  check('the same folder in another profile has none of the first one’s favorites, playlists or history',
    other.items.length > 0 && other.items.every((item) => !item.favorite) && other.playlists.length === 0 && other.history.length === 0, other);

  await app.click(`document.querySelector('.nav-item.profile')`);
  await app.click(button('Mine'));
  await app.until(async () => (await app.state()).profile?.name === 'Mine');
  const back = await app.state();
  check('switching back shows the first profile as it was', back.playlists[0]?.name === 'Mix' &&
    back.items.filter((item) => item.favorite).length === mine.items.filter((item) => item.favorite).length && back.history.length === mine.history.length,
    { now: back.playlists, favorites: back.items.filter((item) => item.favorite).length });
  check('the first profile’s folder is named after it, as the check of its library file needs', existsSync(libraryFile));
  check('each profile keeps its own list or pictures choice',
    (await app.run(`document.querySelector('[aria-label=List]')?.getAttribute('aria-pressed')`)) === 'true');

  check('the window title names the profile', (await app.run('document.title')) === 'Mine – Simple Media Controller');

  // As if a newer version of the app had saved it.
  const otherId = other.profile.id;
  let otherFolder = path.join(data, 'profiles', 'Other');
  const hadFiles = existsSync(path.join(otherFolder, 'library.db'));
  const newer = new DatabaseSync(path.join(otherFolder, 'library.db'));
  newer.exec('PRAGMA user_version = 99');
  newer.close();
  const refused = await app.run(`window.media.switchProfile(${otherId})`);
  await wait(300);
  check('a profile that can’t be opened leaves you where you were', !refused.ok && refused.message.includes('newer version') &&
    (await app.state()).profile?.name === 'Mine', refused);

  // Deleting the open profile goes to the last one used, here one that can't be opened.
  await app.run(`window.media.renameProfile(${otherId}, 'Broken')`);
  check('renaming a profile renames its folder', existsSync(path.join(data, 'profiles', 'Broken', 'library.db')) && !existsSync(otherFolder));
  otherFolder = path.join(data, 'profiles', 'Broken');
  await app.run(`window.media.createProfile('Spare')`);
  await app.until(async () => (await app.state()).profile?.name === 'Spare');
  // The open one too: it is closed for a moment while its folder is renamed, then opened again.
  const renamed = await app.run(`window.media.renameProfile(${(await app.state()).profile.id}, 'Spare: room')`);
  await app.until(async () => (await app.state()).profile?.name === 'Spare: room');
  check('the open profile can be renamed, folder and all, and stays open', renamed.ok &&
    existsSync(path.join(data, 'profiles', 'Spare_ room', 'library.db')) && !existsSync(path.join(data, 'profiles', 'Spare')) &&
    (await app.state()).profile?.name === 'Spare: room', { renamed, folders: readdirSync(path.join(data, 'profiles')) });
  const index = path.join(data, 'profiles.json');
  writeFileSync(index, JSON.stringify({ ...JSON.parse(readFileSync(index, 'utf8')), last: otherId }));
  await app.click(`document.querySelector('.nav-item.profile')`);
  await app.click(button('Delete profile'));
  await app.click(`document.querySelector('dialog button.danger')`);
  await app.until(() => app.run(`Boolean(document.querySelector('.start'))`));
  const stuck = await app.state();
  check('then the start screen says why', stuck.profile === null && stuck.notice?.includes('“Broken” could not be opened') &&
    stuck.profiles.map((profile) => profile.name).join() === 'Broken,Mine', stuck);
  check('the window title is plain without a profile', (await app.run('document.title')) === 'Simple Media Controller');

  await app.click(`document.querySelector('[aria-label="More for Broken"]')`);
  await app.click(button('Delete profile'));
  await app.click(`document.querySelector('dialog button.danger')`);
  await app.until(async () => (await app.state()).profiles.length === 1);
  const keys = await app.run('Object.keys(localStorage)');
  check('a profile that can’t be opened can be deleted, leaving nothing behind', hadFiles && !existsSync(otherFolder) &&
    !keys.includes(`view-options:${otherId}`), { left: existsSync(otherFolder), keys });

  await app.click(button('Mine'));
  await app.until(async () => (await app.state()).profile?.name === 'Mine');
  check('the first profile still has its playlist', (await app.state()).playlists[0]?.name === 'Mix');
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

  // Removing a folder asks nothing, and can be undone.
  await app.click(`document.querySelector('[aria-label^="Remove folder"]')`);
  const gone = await app.until(async () => (await app.state()).folders.length === 0, 3000);
  await app.click(button('Undo'));
  const putBack = await app.until(async () => {
    const now = await app.state();
    return !now.scanning && now.folders.length === 1 && now.items.filter((item) => item.availability === 'available').length === 4;
  }, 8000);
  check('removing a folder can be undone', gone && putBack, (await app.state()).folders);

  // Folders dragged from File Explorer
  const dropped = path.join(base, 'dropped');
  mkdirSync(dropped);
  for (const at of [1, 2]) writeFileSync(path.join(dropped, `dropped ${at}.wav`), sound(900 + at));
  const lone = path.join(base, 'lone.wav');
  writeFileSync(lone, sound(950));
  const drag = async (files) => {
    const data = { items: [], files, dragOperationsMask: 1 };
    for (const type of ['dragEnter', 'dragOver', 'drop']) await app.send('Input.dispatchDragEvent', { type, x: 500, y: 300, data });
  };
  await drag([dropped]);
  const added = await app.until(async () => {
    const now = await app.state();
    return !now.scanning && now.folders.some((folder) => folder.path === dropped) && now.items.some((item) => item.fileName === 'dropped 2.wav');
  }, 10000);
  check('a folder dragged onto the window is added', added, (await app.state()).folders);
  await drag([lone]);
  const said = await app.until(() => app.run(`document.body.textContent.includes('Only folders can be added')`), 3000);
  check('a file dragged onto the window is explained, not added', said && !(await app.state()).items.some((item) => item.fileName === 'lone.wav'));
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
  const asked = await app.run(`navigator.permissions.query({ name: 'notifications' }).then((answer) => answer.state)`);
  check('the page is refused permissions', asked === 'denied', asked);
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
console.log(failures.length ? `\n${failures.length} failed` : `Everything worked (${checks} checks)`);
process.exit(failures.length ? 1 : 0);
