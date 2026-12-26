import assert from 'node:assert/strict';
import test from 'node:test';
import { createModelCatalog } from '../desktop/model-catalog.mjs';

test('model catalogs survive reopening and share each background refresh', async () => {
  const store = new Map();
  const models = [{ id: 'default', label: 'Fixture', efforts: ['low', 'high'] }];
  const ready = Promise.withResolvers();
  let reads = 0;
  const load = () => { reads++; return ready.promise; };
  const catalog = createModelCatalog(store, () => {});
  const first = catalog.refresh('codex', 'cli.exe', load);
  assert.equal(catalog.refresh('codex', 'cli.exe', load), first);
  assert.equal(catalog.snapshot('codex', 'cli.exe').loading, true);
  ready.resolve(models);
  assert.deepEqual(await first, models);
  const reopened = createModelCatalog(store, () => {});
  assert.deepEqual(reopened.snapshot('codex', 'cli.exe').models, models);
  assert.deepEqual(await reopened.refresh('codex', 'cli.exe', load), models);
  assert.equal(reads, 1);
  assert.equal(reopened.snapshot('codex', 'other.exe').models, null);
});

test('a failed refresh keeps the last list, and an invalidated request cannot restore it', async () => {
  const store = new Map();
  const models = [{ id: 'fixture' }];
  store.set('modelCatalog:codex', { source: 'cli.exe', models, loadedAt: 0 });
  const catalog = createModelCatalog(store, () => {});
  const unavailable = async () => { throw new Error('offline'); };
  await assert.rejects(catalog.refresh('codex', 'cli.exe', unavailable), /offline/);
  assert.deepEqual(await catalog.refresh('codex', 'cli.exe', unavailable), models);

  const old = Promise.withResolvers();
  const started = Promise.withResolvers();
  const request = catalog.refresh('codex', 'cli.exe', signal => {
    started.resolve(signal);
    return old.promise;
  }, true);
  const signal = await started.promise;
  catalog.invalidate('codex');
  assert.equal(signal.aborted, true);
  old.resolve([{ id: 'old' }]);
  await assert.rejects(request, { name: 'AbortError' });
  assert.equal(catalog.snapshot('codex', 'cli.exe').models, null);
});
