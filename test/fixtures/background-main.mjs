import { app } from 'electron';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

app.on('browser-window-created', (_event, window) => {
  // Keep renderer tests from taking over the user's Windows desktop.
  window.show = () => {};
});

await import(pathToFileURL(join(process.env.TRIODOCK_UI_TEST_APP, 'desktop', 'main.mjs')).href);
