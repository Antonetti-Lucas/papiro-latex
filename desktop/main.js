// The desktop app: opening it starts the server, closing the window stops everything.
import { app, BrowserWindow, dialog, Menu, shell } from 'electron';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { tsImport } from 'tsx/esm/api';
import { APP_ID, ICON, NAME } from './identity.js';

const webRoot = path.join(import.meta.dirname, '..', 'web', 'dist');
// Fixed, because the page's saved settings belong to this address.
const PORT = Number(process.env.PAPIRO_PORT ?? 3211);
const ORIGIN = `http://127.0.0.1:${PORT}`;

app.setName(NAME);
app.setAppUserModelId(APP_ID);

let window = null;
let server = null;

function createWindow() {
  window = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 700,
    minHeight: 480,
    title: NAME,
    icon: ICON,
    show: false,
    backgroundColor: '#1b222c',
    webPreferences: { sandbox: true, contextIsolation: true, spellcheck: false },
  });
  window.once('ready-to-show', () => {
    window.maximize();
    window.show();
  });

  window.webContents.setWindowOpenHandler(({ url }) => {
    // "View full log" opens in a second app window; web links go to the browser.
    if (url.startsWith(`${ORIGIN}/`)) {
      return { action: 'allow', overrideBrowserWindowOptions: { icon: ICON, autoHideMenuBar: true } };
    }
    if (url.startsWith('https://')) void shell.openExternal(url);
    return { action: 'deny' };
  });
  window.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith(`${ORIGIN}/`)) event.preventDefault();
  });

  // The page delays closing while it saves, so try again shortly afterwards.
  let attempts = 0;
  window.webContents.on('will-prevent-unload', (event) => {
    if (attempts++ < 3) {
      setTimeout(() => window?.close(), 400);
      return;
    }
    const choice = dialog.showMessageBoxSync(window, {
      type: 'warning',
      message: 'Some changes could not be saved.',
      buttons: ['Keep editing', 'Close anyway'],
      cancelId: 0,
    });
    if (choice === 1) event.preventDefault();
    else attempts = 0;
  });

  // Closing the main window also closes any log window.
  window.on('closed', () => {
    window = null;
    app.quit();
  });
  return window.loadURL(`${ORIGIN}/`);
}

async function start() {
  Menu.setApplicationMenu(null);
  if (!existsSync(path.join(webRoot, 'index.html'))) {
    throw new Error('The app has not been built yet. Run "npm run build" in the project folder.');
  }
  const { startServer } = await tsImport('../server/src/start.ts', import.meta.url);
  server = await startServer({ port: PORT, webRoot, trash: (dir) => shell.trashItem(dir) });
  await createWindow();
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  // Opening the icon again brings the running window forward.
  app.on('second-instance', () => {
    if (window?.isMinimized()) window.restore();
    window?.focus();
  });

  app
    .whenReady()
    .then(start)
    .catch((error) => {
      const message = error.code === 'EADDRINUSE' ? `Port ${PORT} is already in use by another program.` : error.message;
      dialog.showErrorBox(NAME, message);
      app.quit();
    });

  // Stops any running compile and takes the last snapshot before the process ends.
  app.once('will-quit', (event) => {
    if (!server) return;
    event.preventDefault();
    const timeout = new Promise((resolve) => setTimeout(resolve, 15000));
    void Promise.race([server.close(), timeout]).finally(() => app.exit());
  });
}
