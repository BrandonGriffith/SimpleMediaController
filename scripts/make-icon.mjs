// Turns build/icon.svg into the icon files: build/icon.ico for the program and the
// installer, build/icon.png, and src/renderer/public/icon.png for the window.
// Run with npm run make-icon after changing the SVG. It draws with the Electron already
// in node_modules, so nothing is downloaded.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');

if (!process.versions.electron) {
  // Started by Node: run this same file again inside Electron, which can draw the SVG.
  const { electronPath } = await import('./electron-path.mjs');
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const { status } = spawnSync(electronPath(), [import.meta.filename], { stdio: 'inherit', env });
  process.exit(status ?? 1);
}

const { app, BrowserWindow } = await import('electron');
// Keeps Electron's own settings out of the user's folders.
app.setPath('userData', mkdtempSync(path.join(os.tmpdir(), 'smc-icon-')));

/** An .ico file holding PNG pictures, which Windows has read since Vista. */
function ico(pictures) {
  const head = Buffer.alloc(6 + 16 * pictures.length);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(pictures.length, 4);
  let offset = head.length;
  pictures.forEach(({ size, png }, index) => {
    const at = 6 + 16 * index;
    head.writeUInt8(size >= 256 ? 0 : size, at);
    head.writeUInt8(size >= 256 ? 0 : size, at + 1);
    head.writeUInt16LE(1, at + 4);
    head.writeUInt16LE(32, at + 6);
    head.writeUInt32LE(png.length, at + 8);
    head.writeUInt32LE(offset, at + 12);
    offset += png.length;
  });
  return Buffer.concat([head, ...pictures.map(({ png }) => png)]);
}

// Electron is only ready once this file has finished loading, so the drawing waits in a
// function instead of at the top level.
async function makeIcons() {
  const window = new BrowserWindow({ show: false, webPreferences: { sandbox: true, javascript: true } });
  await window.loadURL('about:blank');
  const svg = readFileSync(path.join(root, 'build/icon.svg'), 'utf8');
  const draw = async (size) => {
    const data = await window.webContents.executeJavaScript(`new Promise((done, fail) => {
      const image = new Image();
      image.onload = () => {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = ${size};
        const context = canvas.getContext('2d');
        context.imageSmoothingQuality = 'high';
        context.drawImage(image, 0, 0, ${size}, ${size});
        done(canvas.toDataURL('image/png').split(',')[1]);
      };
      image.onerror = () => fail(new Error('The SVG could not be drawn'));
      image.src = 'data:image/svg+xml;base64,' + ${JSON.stringify(Buffer.from(svg).toString('base64'))};
    })`);
    return Buffer.from(data, 'base64');
  };

  const sizes = [16, 20, 24, 32, 40, 48, 64, 128, 256];
  const pictures = [];
  for (const size of sizes) pictures.push({ size, png: await draw(size) });
  writeFileSync(path.join(root, 'build/icon.ico'), ico(pictures));
  writeFileSync(path.join(root, 'build/icon.png'), await draw(512));
  writeFileSync(path.join(root, 'src/renderer/public/icon.png'), pictures.at(-1).png);
  console.log(`Made build/icon.ico (${sizes.join(', ')} pixels), build/icon.png and src/renderer/public/icon.png.`);
}

app.whenReady().then(makeIcons).then(
  () => app.quit(),
  (error) => {
    console.error(error.message);
    app.exit(1);
  },
);
