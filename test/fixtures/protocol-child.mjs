import { createInterface } from 'node:readline';

const [engine, scenario] = process.argv.slice(2);
const send = frame => process.stdout.write(JSON.stringify(frame) + '\n');
const reply = (id, result) => send({ id, result });
const notify = (method, params) => send({ method, params });
let testPrompt = '';
const source = createInterface({ input: process.stdin });
let promptId;
let terminalRequest;
let acpMode = 'default';
for await (const line of source) {
  const frame = JSON.parse(line);
  if (scenario === 'invalid') {
    process.stdout.write('{malformed\n');
    continue;
  }
  if (scenario === 'hang') continue;
  if (engine === 'claude') {
    send({ type: 'system', subtype: 'init', session_id: 'fixture-claude' });
    const text = 'PLAN\n```html\n<h1>demo</h1>\n```';
    send({ type: 'assistant', message: { id: 'msg1', content: [{ type: 'text', text }, { type: 'tool_use', id: 'call', name: 'Read', input: { file_path: 'README' } }] } });
    send({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'call', content: 'read result' }] } });
    send({ type: 'result', subtype: 'success', result: text });
  } else if (engine === 'antigravity' && scenario !== 'acp') {
    send({ event: 'init', init: { conversation_id: 'fixture-agy' } });
    send({ event: 'step_update', step_update: { step_type: 'agent_response', step_index: 1, text_delta: 'REVIEW' } });
    if (scenario === 'softdeny') process.stderr.write('permission denied for command\n');
    send({ event: 'result', result: { conversation_id: 'fixture-agy', status: 'SUCCESS', response: 'REVIEW' } });
  } else if (scenario === 'acp') {
    if (frame.method === 'initialize') reply(frame.id, { protocolVersion: 1, agentCapabilities: { loadSession: true } });
    if (['session/new','session/load'].includes(frame.method)) reply(frame.id, { sessionId: 's', modes: { currentModeId: acpMode, availableModes: [{ id:'default' }, { id:'accept-edits' }] } });
    if (frame.method === 'session/set_mode') { acpMode = frame.params.modeId; reply(frame.id, {}); }
    if (frame.method === 'session/prompt') {
      if (process.env.TRIODOCK_FIXTURE_FULL_ACCESS === 'true') {
        reply(frame.id, { stopReason: 'end_turn' });
        continue;
      }
      promptId = frame.id;
      send({ method: 'session/request_permission', id: 'review', params: { sessionId:'s', toolCall: acpMode === 'accept-edits'
        ? { kind:'execute', title:'run fixture check' } : { kind:'edit', title:'edit note' },
        options:[{ optionId:'yes', kind:'allow_once' }, { optionId:'no', kind:'reject_once' }] } });
    }
    if (frame.id === 'review') {
      if (frame.result.outcome.optionId === 'yes') notify('session/update', { sessionId:'s', update:{ sessionUpdate:'agent_message_chunk', content:{type:'text',text:'Applied'} } });
      reply(promptId, { stopReason: 'end_turn' });
    }
  } else {
    if (frame.method === 'initialize') reply(frame.id, {});
    if (frame.method === 'account/login/start') {
      reply(frame.id, { loginId: 'login-probe', authUrl: process.env.TRIODOCK_FIXTURE_AUTH_URL || 'https://auth.openai.com/fixture' });
      notify('account/login/completed', { loginId: 'login-probe', success: true });
    }
    if (frame.method === 'account/login/cancel') reply(frame.id, {});
    if (frame.method === 'model/list') reply(frame.id, { data:[{ id: frame.params.cursor || 'model-1', supportedReasoningEfforts:[{reasoningEffort:'low'},{reasoningEffort:'high'}],defaultReasoningEffort:'high' }], nextCursor:frame.params.cursor ? null : 'model-2' });
    if (frame.method === 'command/exec') {
      if (!frame.params.tty || frame.params.sandboxPolicy.type !== 'workspaceWrite') throw new Error('sandbox mismatch');
      terminalRequest = frame.id;
    }
    if (frame.method === 'command/exec/write') {
      const bytes = Buffer.from(frame.params.deltaBase64,'base64');
      for (const part of [bytes.subarray(0,1),bytes.subarray(1)]) notify('command/exec/outputDelta',{processId:frame.params.processId,deltaBase64:part.toString('base64')});
      reply(frame.id,{});
    }
    if (frame.method === 'command/exec/resize') reply(frame.id,{});
    if (frame.method === 'command/exec/terminate') { reply(terminalRequest,{exitCode:0}); reply(frame.id,{}); }
    if (frame.method?.startsWith('thread/')) reply(frame.id, { thread: { id: 'fixture-thread' } });
    if (frame.method === 'turn/start') {
      testPrompt = frame.params.input?.[0]?.text || '';
      reply(frame.id, { turn: { id:'turn' } });
      if (scenario === 'codex-permissions') {
        if (frame.params.sandboxPolicy.type === 'dangerFullAccess') {
          notify('turn/completed', {turn:{status:'completed'}});
        } else send({ id:'permissions', method:'item/permissions/requestApproval', params: {
          itemId:'request', reason:'Network request to fixture.invalid', permissions: { network: { enabled:true }, fileSystem:null },
        } });
        continue;
      }
      notify('item/reasoning/summaryTextDelta', { itemId:'r', summaryIndex:0, delta:'public summary' });
      notify('item/commandExecution/outputDelta', { itemId:'cmd', delta:'x'.repeat(9600) });
      send({ id:'approval', method:'item/fileChange/requestApproval', params:{ itemId:'change', reason:'validate fixture patch' } });
    }
    if (frame.id === 'permissions') notify('turn/completed', {turn:{status:'completed'}});
    if (frame.id === 'approval') {
      const ok = frame.result.decision === 'accept';
      if (ok) notify('item/completed', { item:{ id:'change', type:'fileChange', changes:[{path:'note',kind:{type:'update'},diff:'@@ -1 +1 @@\n-old\n+'+(testPrompt === 'Follow up fixture' ? 'followed up' : 'new')}] } });
      notify('turn/completed', { turn:{ status:ok?'completed':'failed', items:[{type:'agentMessage',text:'BUILT'}] } });
    }
    if (frame.method === 'turn/interrupt') {
      reply(frame.id, {});
      notify('turn/completed', {turn:{status:'interrupted'}});
    }
  }
}
