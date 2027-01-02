import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_RIGHT_SIDEBAR_STATES,
  RIGHT_SIDEBAR_STATE_KEY,
  isExistingTask,
  readLastTask,
  readSavedRightSidebarState,
  resolveCarriedRightSidebarPatch,
  resolveRightSidebarKey,
  writeLastTask,
  writeRightSidebarState,
} from '../src/state/right-sidebar.js';

function createMemoryStorage() {
  const data = new Map();
  return {
    getItem: key => (data.has(key) ? data.get(key) : null),
    setItem: (key, val) => data.set(key, String(val)),
    removeItem: key => data.delete(key),
    _raw: data,
  };
}

test('resolveRightSidebarKey uses conversationId across turns and falls back cleanly', () => {
  const snapshot = {
    jobs: [
      { id: 'turn-2', agent: 'deepseek', conversationId: 'thread-1' },
      { id: 'turn-1', agent: 'deepseek', conversationId: 'thread-1' },
      { id: 'solo', agent: 'codex' },
    ],
    nativeChats: [{ id: 'native-abc', agent: 'codex' }],
  };
  assert.equal(resolveRightSidebarKey('deepseek', snapshot, 'ws-1', 'turn-2'), 'deepseek:thread-1');
  assert.equal(resolveRightSidebarKey('deepseek', snapshot, 'ws-1', 'turn-1'), 'deepseek:thread-1');
  assert.equal(resolveRightSidebarKey('codex', snapshot, 'ws-1', 'solo'), 'codex:solo');
  assert.equal(resolveRightSidebarKey('codex', snapshot, 'ws-1', 'native-abc'), 'codex:native-abc');
  assert.equal(resolveRightSidebarKey('deepseek', snapshot, 'ws-9', null), 'deepseek:ws-9');
  assert.equal(resolveRightSidebarKey('deepseek', snapshot, '', null), 'deepseek:new');
});

test('writeRightSidebarState preserves true, explicit false, and valid tab across reloads', () => {
  const storage = createMemoryStorage();
  writeRightSidebarState('deepseek:thread-1', { changesOpen: true, rightSidebarTab: 'browser' }, storage);
  assert.deepEqual(readSavedRightSidebarState('deepseek:thread-1', storage), {
    changesOpen: true,
    rightSidebarTab: 'browser',
  });

  // Closing sidebar keeps saved tab and explicitly stores changesOpen: false
  writeRightSidebarState('deepseek:thread-1', { changesOpen: false }, storage);
  assert.deepEqual(readSavedRightSidebarState('deepseek:thread-1', storage), {
    changesOpen: false,
    rightSidebarTab: 'browser',
  });

  // Invalid tab names are ignored
  writeRightSidebarState('deepseek:thread-1', { rightSidebarTab: 'unknown-tab' }, storage);
  assert.deepEqual(readSavedRightSidebarState('deepseek:thread-1', storage), {
    changesOpen: false,
    rightSidebarTab: 'browser',
  });

  // Independent conversation stays null until set
  assert.equal(readSavedRightSidebarState('deepseek:thread-2', storage), null);
});

test('writeRightSidebarState trims oldest entries past MAX_RIGHT_SIDEBAR_STATES', () => {
  const storage = createMemoryStorage();
  const base = {};
  for (let i = 0; i < MAX_RIGHT_SIDEBAR_STATES + 5; i += 1) {
    base[`codex:t-${i}`] = { changesOpen: true, updatedAt: i + 1 };
  }
  storage.setItem(RIGHT_SIDEBAR_STATE_KEY, JSON.stringify(base));
  writeRightSidebarState('codex:newest', { changesOpen: false }, storage);
  const parsed = JSON.parse(storage.getItem(RIGHT_SIDEBAR_STATE_KEY));
  assert.equal(Object.keys(parsed).length, MAX_RIGHT_SIDEBAR_STATES);
  assert.equal(parsed['codex:t-0'], undefined);
  assert.equal(parsed['codex:newest'].changesOpen, false);
});

test('last task persistence stores, clears on null, and validates existence', () => {
  const storage = createMemoryStorage();
  writeLastTask('deepseek/ws-1', 'job-123', storage);
  assert.equal(readLastTask('deepseek/ws-1', storage), 'job-123');
  writeLastTask('deepseek/ws-1', null, storage);
  assert.equal(readLastTask('deepseek/ws-1', storage), null);

  const snapshot = {
    jobs: [{ id: 'job-123', agent: 'deepseek' }],
    nativeChats: [{ id: 'native-9', agent: 'codex' }],
  };
  assert.equal(isExistingTask('deepseek', 'job-123', snapshot), true);
  assert.equal(isExistingTask('codex', 'native-9', snapshot), true);
  assert.equal(isExistingTask('deepseek', 'deleted-job', snapshot), false);
  assert.equal(isExistingTask('codex', 'job-123', snapshot), false);
});

test('resolveCarriedRightSidebarPatch preserves sidebar open/closed and tab from native or new chat on send', () => {
  // Carries open state + tab from in-memory origin when sending from native chat
  assert.deepEqual(
    resolveCarriedRightSidebarPatch({ changesOpen: true, rightSidebarTab: 'context' }, null, { prompt: '', terminalTab: false }),
    { prompt: '', terminalTab: false, changesOpen: true, rightSidebarTab: 'context' },
  );
  // Falls back to persisted origin state when memory lacks it
  assert.deepEqual(
    resolveCarriedRightSidebarPatch({}, { changesOpen: true, rightSidebarTab: 'browser' }, { prompt: '' }),
    { prompt: '', changesOpen: true, rightSidebarTab: 'browser' },
  );
  // Also preserves explicit false so closed sidebar stays closed
  assert.deepEqual(
    resolveCarriedRightSidebarPatch({ changesOpen: false, rightSidebarTab: 'review' }, null, { prompt: '' }),
    { prompt: '', changesOpen: false, rightSidebarTab: 'review' },
  );
  // Never overrides explicit fields already present on destination patch
  assert.deepEqual(
    resolveCarriedRightSidebarPatch({ changesOpen: true, rightSidebarTab: 'context' }, null, { changesOpen: false, rightSidebarTab: 'browser' }),
    { changesOpen: false, rightSidebarTab: 'browser' },
  );
});
