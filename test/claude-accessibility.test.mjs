import assert from 'node:assert/strict';
import { test } from 'node:test';
import { submitPrefilledClaudeDraft } from '../desktop/claude-accessibility.mjs';

const prompt = '跨窗口测试\n第二行';
const composer = { role: 'textfield', ref: '@s1:e1', value: prompt };
const send = { role: 'button', ref: '@s1:e2', name: 'Send message' };
const document = (...children) => ({ role: 'document', children });
const windowInfo = { accessible: true, app_name: 'claude.exe', id: 'w-1', visible: true };
const ok = data => ({ ok: true, data });

function fixture({ tree = document(composer, send), lateTree, afterTree, windows = [windowInfo], current = prompt, click = ok({}), complete = true } = {}) {
  const calls = [];
  let invoked = false;
  let snapshots = 0;
  const invoke = async args => {
    calls.push(args);
    switch (args[0]) {
      case 'list-windows': return ok(windows);
      case 'snapshot': {
        const observed = snapshots++ ? lateTree ?? tree : tree;
        return ok({ complete, window: windowInfo, tree: invoked && afterTree ? afterTree : observed });
      }
      case 'get': return ok({ value: invoked && !afterTree ? '' : current });
      case 'click': invoked = true; return click;
      default: throw new Error('Unexpected automation command');
    }
  };
  return { calls, run: () => submitPrefilledClaudeDraft(invoke, prompt, { attempts: 2, pause: async () => {} }) };
}

test('Claude auto-send checks the prefilled text and invokes a single scoped accessibility button', async () => {
  const { calls, run } = fixture({ current: '跨窗口测试\r\n第二行' });
  assert.equal(await run(), 'submitted');
  assert.deepEqual(calls.map(args => args[0]), ['list-windows', 'snapshot', 'get', 'snapshot', 'get', 'click', 'get']);
  assert.equal(calls[1][calls[1].indexOf('--window-id') + 1], windowInfo.id);
  assert.deepEqual(calls[5].slice(0, 2), ['click', send.ref]);
  assert.ok(calls.every(args => !args.includes('--headed') && !args.includes(prompt)));
  const liveOnly = fixture({ tree: document({ ...composer, value: undefined }, send) });
  assert.equal(await liveOnly.run(), 'submitted');
});

test('Claude safety banners and modal confirmations leave external drafts for manual review', async () => {
  const warning = document(composer, send, { role: 'text', name: 'Use caution before running this prompt.' });
  const modal = document(composer, send, { role: 'alertdialog' });
  for (const setup of [{ tree: warning }, { lateTree: warning }, { tree: modal }]) {
    const { calls, run } = fixture(setup);
    assert.equal(await run(), 'review-required');
    assert.ok(calls.every(args => args[0] !== 'click'));
    assert.ok(calls.filter(args => args[0] === 'snapshot').every(args => !args.includes('-i')));
  }
  const { calls, run } = fixture({ afterTree: warning });
  assert.equal(await run(), 'review-required');
  assert.equal(calls.filter(args => args[0] === 'click').length, 1);
});

test('Claude preserves the prefilled draft when window identity, text, or button ownership is unclear', async () => {
  for (const setup of [
    { windows: [windowInfo, { ...windowInfo, id: 'w-2' }] },
    { complete: false },
    { tree: document(composer, send, { ...send, ref: '@s1:e3' }) },
    { tree: document(composer, document(send)) },
    { current: '已被其他操作改动' },
  ]) {
    const { calls, run } = fixture(setup);
    assert.equal(await run(), 'prefilled');
    assert.equal(calls.filter(args => args[0] === 'click').length, 0);
  }
});

test('Claude never repeats the send action after delivery becomes uncertain', async () => {
  const { calls, run } = fixture({ click: null });
  assert.equal(await run(), 'unverified');
  assert.equal(calls.filter(args => args[0] === 'click').length, 1);
});
