import test from 'node:test';
import assert from 'node:assert/strict';
import { conversationsFor, countUnreadThreads, getReadMarker, isThreadUnread, partitionInboxJobs } from '../src/state/conversations.js';

test('getReadMarker prefers live readIds over persisted savedMarkers', () => {
  assert.equal(getReadMarker('j1', { j1: 't2' }, { j1: 't1' }), 't2');
  assert.equal(getReadMarker('j1', { j1: '' }, { j1: 't1' }), '');
  assert.equal(getReadMarker('j1', null, { j1: 't1' }), 't1');
  assert.equal(getReadMarker('missing', null, {}), '');
});

test('isThreadUnread marks done/failed/interrupted managed threads unread until read marker matches updated', () => {
  for (const state of ['done', 'failed', 'interrupted']) {
    const thread = { id: 'j1', latestId: 'j1', agent: 'codebuddy', managed: true, archived: false, state, updated: '2026-12-27T01:00:00Z' };
    assert.equal(isThreadUnread(thread, null, {}), true, `${state} should start unread`);
    assert.equal(isThreadUnread(thread, null, { j1: '2026-12-27T00:59:00Z' }), true, `${state} with older marker stays unread`);
    assert.equal(isThreadUnread(thread, { j1: '2026-12-27T01:00:00Z' }, {}), false, `${state} clears when readIds matches`);
    assert.equal(isThreadUnread(thread, null, { j1: '2026-12-27T01:00:00Z' }), false, `${state} clears when savedMarkers matches`);
    assert.equal(isThreadUnread(thread, null, { j1: '2026-12-27T01:05:00Z' }), false, `${state} stays read when savedMarkers is newer`);
  }
  assert.equal(isThreadUnread({ id: 'j2', managed: true, archived: true, state: 'done', updated: '2026-12-27T01:00:00Z' }, null, {}), false);
  assert.equal(isThreadUnread({ id: 'n1', managed: false, archived: false, state: 'done', updated: '2026-12-27T01:00:00Z' }, null, {}), false);
  assert.equal(isThreadUnread({ id: 'j3', managed: true, archived: false, state: 'running', updated: '2026-12-27T01:00:00Z' }, null, {}), false);
});

test('countUnreadThreads deduplicates multi-turn conversations and clears after latest turn is viewed', () => {
  const jobs = [
    { id: 't2', conversationId: 'conv-1', agent: 'codebuddy', state: 'done', title: 'follow up', updated: '2026-12-27T02:00:00Z', created: '2026-12-27T01:55:00Z' },
    { id: 't1', conversationId: 'conv-1', agent: 'codebuddy', state: 'failed', title: 'first turn', updated: '2026-12-27T01:00:00Z', created: '2026-12-27T00:55:00Z' },
    { id: 'p1', conversationId: 'conv-2', agent: 'codebuddy', state: 'approval', title: 'needs approval', updated: '2026-12-27T02:10:00Z', created: '2026-12-27T02:05:00Z' },
  ];
  // Unread: conv-1 (done) + conv-2 (approval) = 2 (t1 must NOT double-count!)
  assert.equal(countUnreadThreads('codebuddy', jobs, [], {}, null, {}), 2);
  // Once t2 is viewed, conv-1 clears leaving only conv-2 (approval) = 1
  assert.equal(countUnreadThreads('codebuddy', jobs, [], {}, null, { t2: '2026-12-27T02:00:00Z' }), 1);
  // If a newer t3 finishes later, conv-1 becomes unread again = 2
  const withT3 = [
    { id: 't3', conversationId: 'conv-1', agent: 'codebuddy', state: 'done', title: 'turn 3', updated: '2026-12-27T03:00:00Z', created: '2026-12-27T02:55:00Z' },
    ...jobs,
  ];
  assert.equal(countUnreadThreads('codebuddy', withT3, [], {}, null, { t2: '2026-12-27T02:00:00Z' }), 2);
});

test('sideQuestion jobs stay isolated from conversations, unread badges, and inbox', () => {
  const jobs = [
    { id: 'main-1', conversationId: 'main-1', agent: 'codebuddy', state: 'done', title: 'main chat', updated: '2026-12-29T08:00:00Z', created: '2026-12-29T07:55:00Z' },
    { id: 'sq-1', conversationId: 'sq-1', agent: 'codebuddy', state: 'failed', title: '侧问：这是什么', sideQuestion: true, sideParentId: 'main-1', updated: '2026-12-29T08:10:00Z', created: '2026-12-29T08:05:00Z' },
  ];
  const threads = conversationsFor('codebuddy', jobs, [], {});
  assert.equal(threads.length, 1);
  assert.equal(threads[0].id, 'main-1');
  assert.equal(countUnreadThreads('codebuddy', jobs, [], {}, null, {}), 1);
  assert.equal(partitionInboxJobs(jobs, {}, null, {}).total, 0);
});
