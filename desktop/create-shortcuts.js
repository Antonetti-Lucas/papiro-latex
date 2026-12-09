// Puts the app's icon on the desktop and in the Start menu (npm run shortcut).
import { app, shell } from 'electron';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { APP_ID, ICON, NAME } from './identity.js';

app.whenReady().then(() => {
  const folders = [
    app.getPath('desktop'),
    path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
  ];
  let failed = false;
  for (const folder of folders) {
    const link = path.join(folder, `${NAME}.lnk`);
    const written = shell.writeShortcutLink(link, existsSync(link) ? 'replace' : 'create', {
      target: process.execPath,
      args: `"${import.meta.dirname}"`,
      cwd: import.meta.dirname,
      icon: ICON,
      iconIndex: 0,
      appUserModelId: APP_ID,
      description: 'Offline LaTeX editor',
    });
    console.log(`${written ? 'Created' : 'FAILED to create'} ${link}`);
    failed ||= !written;
  }
  app.exit(failed ? 1 : 0);
});
