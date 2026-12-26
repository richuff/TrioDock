import { cp, mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const root = join(import.meta.dirname, '..');
const release = join(root, 'release');
const bundle = join(release, 'TrioDock-portable');
const runtime = dirname(require('electron'));

await mkdir(bundle, { recursive: true });
await Promise.all([
  cp(runtime, join(bundle, 'runtime'), { recursive: true }),
  cp(join(release, 'win-unpacked', 'resources', 'app'), join(bundle, 'app'), { recursive: true }),
]);
const launcher = [
  '@echo off',
  'setlocal',
  'set "ELECTRON_RUN_AS_NODE="',
  'set "TRIODOCK_PORTABLE=1"',
  'pushd "%~dp0" || exit /b 1',
  'start "" "%~dp0runtime\\electron.exe" "%~dp0app" %*',
  'popd',
  '',
].join('\r\n');
await writeFile(join(bundle, 'TrioDock.cmd'), launcher);
console.log(bundle);
