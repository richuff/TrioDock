import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseMarkdownFileHref, safeMarkdownUrl } from '../src/state/file-links.js';
import { createTrioDockService } from '../server/service.mjs';

test('safeMarkdownUrl preserves local file and web URLs while blocking dangerous schemes', () => {
  assert.equal(safeMarkdownUrl('file:///D:/Mycode/PrivacyScreenSettings.cs'), 'file:///D:/Mycode/PrivacyScreenSettings.cs');
  assert.equal(safeMarkdownUrl('D:/Mycode/MainWindow.xaml'), 'D:/Mycode/MainWindow.xaml');
  assert.equal(safeMarkdownUrl('src/foo.cs'), 'src/foo.cs');
  assert.equal(safeMarkdownUrl('https://example.com/docs'), 'https://example.com/docs');
  assert.equal(safeMarkdownUrl('#section-1'), '#section-1');
  assert.equal(safeMarkdownUrl('javascript:alert(1)'), '');
  assert.equal(safeMarkdownUrl('data:text/html,<script>alert(1)</script>'), '');
  assert.equal(safeMarkdownUrl('vbscript:msgbox(1)'), '');
});

test('parseMarkdownFileHref handles file:// URLs, Windows paths, #L and :line suffixes, and bare C#/XAML filenames', () => {
  assert.deepEqual(
    parseMarkdownFileHref('file:///D:/Mycode/PrivacyScreenSettings.cs'),
    { path: 'D:/Mycode/PrivacyScreenSettings.cs', line: null },
  );
  assert.deepEqual(
    parseMarkdownFileHref('file:///D:/Mycode/MainWindow.xaml#L12-L34'),
    { path: 'D:/Mycode/MainWindow.xaml', line: 12 },
  );
  assert.deepEqual(
    parseMarkdownFileHref('/D:/Mycode/App.cs:42:5'),
    { path: '/D:/Mycode/App.cs', line: 42 },
  );
  assert.deepEqual(
    parseMarkdownFileHref('D:/Mycode/My%20File.cs'),
    { path: 'D:/Mycode/My File.cs', line: null },
  );
  assert.deepEqual(
    parseMarkdownFileHref('PrivacyScreenSettings.cs'),
    { path: 'PrivacyScreenSettings.cs', line: null },
  );
  assert.deepEqual(
    parseMarkdownFileHref('src/App.tsx'),
    { path: 'src/App.tsx', line: null },
  );
  assert.equal(parseMarkdownFileHref('https://example.com/test.cs'), null);
  assert.equal(parseMarkdownFileHref('mailto:a@b.com'), null);
  assert.equal(parseMarkdownFileHref('#anchor'), null);
});

test('service.readFile resolves nested workspace files, file:// URLs with #L, and :line:col suffixes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'triodock-file-links-'));
  const dataDir = join(root, 'data');
  const wsDir = join(root, 'ws');
  mkdirSync(join(wsDir, 'SubDir'), { recursive: true });
  const target = join(wsDir, 'SubDir', 'PrivacyScreenSettings.cs');
  writeFileSync(target, 'public class PrivacyScreenSettings { }\n', 'utf8');

  const service = createTrioDockService({
    dataDir,
    mode: 'server',
    autoDiscover: false,
    env: { ...process.env, TRIODOCK_NATIVE_HISTORY_HOME: dataDir },
  });
  await service.start();
  try {
    const ws = await service.invoke('pickWorkspace', undefined, wsDir);
    const byBare = await service.invoke('readFile', 'PrivacyScreenSettings.cs', ws.id);
    assert.ok(byBare);
    assert.match(byBare.content, /PrivacyScreenSettings/);

    const fileUrl = `${pathToFileURL(target).href}#L1`;
    const byUrl = await service.invoke('readFile', fileUrl, ws.id);
    assert.ok(byUrl);
    assert.match(byUrl.content, /PrivacyScreenSettings/);

    const byLineCol = await service.invoke('readFile', `${target}:1:5`, ws.id);
    assert.ok(byLineCol);
    assert.match(byLineCol.content, /PrivacyScreenSettings/);
  } finally {
    await service.stop();
    rmSync(root, { recursive: true, force: true });
  }
});
