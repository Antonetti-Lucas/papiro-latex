// Takes the README screenshots in docs/images from a running dev server.
// Start the server with `npm run dev`, have a project named "Demo paper"
// with at least one labelled snapshot, then run:
//   npx electron scripts/screenshots.cjs
const { app, BrowserWindow } = require('electron');
const path = require('node:path');
const fs = require('node:fs');

const url = 'http://localhost:5173/#/p/Demo%20paper';
const out = path.join(__dirname, '..', 'docs', 'images');

const settings = (editorTheme) => ({
  autoCompile: true, stopOnFirstError: false, timeLimitSec: 0, historyIdleMinutes: 20, toolbar: true, editorTheme,
});

// Each step is a CSS selector to wait for and click, or { text } for a button by its label.
const shots = [
  { name: 'editor', dark: false, theme: 'default', steps: ['[aria-label="Toggle file sidebar"]'] },
  { name: 'dark', dark: true, theme: 'one-dark', steps: ['[aria-label="Toggle file sidebar"]'] },
  { name: 'history', dark: false, theme: 'default', steps: [{ text: 'History' }, 'button.snapshot.labelled'] },
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitAndClick(win, step) {
  const find = typeof step === 'string'
    ? `document.querySelector(${JSON.stringify(step)})`
    : `[...document.querySelectorAll('button')].find(b => b.textContent.trim() === ${JSON.stringify(step.text)})`;
  for (let i = 0; i < 50; i++) {
    if (await win.webContents.executeJavaScript(`(() => { const el = ${find}; el?.click(); return !!el; })()`)) return;
    await sleep(200);
  }
  throw new Error(`Not found: ${JSON.stringify(step)}`);
}

async function waitFor(win, selector) {
  for (let i = 0; i < 100; i++) {
    if (await win.webContents.executeJavaScript(`!!document.querySelector(${JSON.stringify(selector)})`)) return;
    await sleep(200);
  }
  throw new Error(`Not found: ${selector}`);
}

app.whenReady().then(async () => {
  fs.mkdirSync(out, { recursive: true });
  const win = new BrowserWindow({ width: 1440, height: 900, show: false, useContentSize: true });

  // Compile once so the PDF matches the source.
  await win.loadURL(url);
  await waitAndClick(win, { text: 'Recompile' });
  await waitFor(win, '.cm-editor');
  await sleep(10000);

  for (const shot of shots) {
    // Let the app write its own defaults first, then overwrite them and reload.
    await win.loadURL(url);
    await waitFor(win, '.cm-editor');
    await sleep(500);
    await win.webContents.executeJavaScript(`
      localStorage.setItem('latexapp.dark', ${JSON.stringify(JSON.stringify(shot.dark))});
      localStorage.setItem('latexapp.zoom', '"fit"');
      localStorage.setItem('latexapp.settings', ${JSON.stringify(JSON.stringify(settings(shot.theme)))});`);
    await win.loadURL('about:blank');
    await win.loadURL(url);
    await waitFor(win, '.cm-editor');
    await waitFor(win, 'canvas');
    await sleep(1500);
    for (const step of shot.steps) {
      await waitAndClick(win, step);
      await sleep(800);
    }
    await sleep(1000);
    const image = await win.webContents.capturePage();
    fs.writeFileSync(path.join(out, `${shot.name}.png`), image.toPNG());
    console.log('saved', shot.name);
  }
  app.quit();
}).catch((err) => {
  console.error(err);
  app.exit(1);
});
