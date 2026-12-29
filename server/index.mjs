import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createPreviewStore } from './preview-builder.mjs';
import { createTrioDockService } from './service.mjs';
import { startHttpServer } from './http.mjs';

function parseArg(flag, fallback) {
  const index = process.argv.indexOf(flag);
  if (index >= 0 && process.argv[index + 1]) return process.argv[index + 1];
  return fallback;
}

const host = process.env.TRIODOCK_HOST || parseArg('--host', '127.0.0.1');
const port = Number(process.env.TRIODOCK_PORT || parseArg('--port', '3777'));
const dataDir = process.env.TRIODOCK_DATA_DIR || parseArg('--data-dir', join(homedir(), '.triodock-server'));
const distDir = process.env.TRIODOCK_DIST_DIR || join(import.meta.dirname, '../dist');
const allowedHosts = process.env.TRIODOCK_ALLOWED_HOSTS || parseArg('--allowed-hosts', '');
const allowTailscale = process.env.TRIODOCK_ALLOW_TAILSCALE !== '0';

let httpServer;
const preview = createPreviewStore({ scheme: 'http', baseUrl: '', distDir: new URL('./', pathToFileURL(distDir).href + '/') });
const service = createTrioDockService({
  dataDir,
  mode: 'server',
  preview,
  getServerInfo: () => ({
    mode: 'server',
    httpEnabled: Boolean(httpServer),
    httpUrl: httpServer?.url || null,
    host: httpServer?.host || null,
    port: httpServer?.port || null,
    allowedHosts: httpServer?.allowedHosts || [],
  }),
});

await service.start();
httpServer = await startHttpServer({ service, preview, distDir, host, port, allowedHosts, allowTailscale });

console.log(`TrioDock Backend Server running:`);
console.log(`  Web UI:     ${httpServer.accessUrl}`);
console.log(`  API Base:   ${httpServer.url}/api`);
console.log(`  MCP Pipe:   ${service.socketPath}`);
console.log(`  Data Dir:   ${dataDir}`);

let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  await httpServer.close();
  await service.stop();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
