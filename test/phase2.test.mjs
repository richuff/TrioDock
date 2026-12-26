import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { Store } from '../desktop/store.mjs';
import { listCodexModels, loginCodex } from '../desktop/adapters/codex.mjs';
import { Scheduler } from '../desktop/scheduler.mjs';
import { run, worker } from '../desktop/process.mjs';
import { orderNodes, reviewPipeline } from '../desktop/orchestration/pipeline.mjs';

const executable = fileURLToPath(new URL('./fixtures/protocol-child.mjs', import.meta.url));
async function until(probe) {
  const end = Date.now() + 10000;
  do {
    const value = probe();
    if (value) return value;
    await delay(15);
  } while (Date.now() < end);
  assert.fail('Timed out waiting for protocol fixture');
}
async function harness(t, scenario = '') {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'triodock-protocol-')));
  const cwd = join(dir, 'repo');
  await mkdir(cwd);
  await mkdir(join(dir,'codex'));
  const workspaceId = randomUUID();
  const db = join(dir, 'test.sqlite');
  const store = new Store(db);
  store.set('workspaces', [{ id:workspaceId, path:cwd, name:'test', shared:['claude','codex','antigravity'] }]);
  const launches = [];
  const options = {
    changed() {}, codexProfile: join(dir,'codex'), claudeProfile: join(dir,'claude'), worktreeRoot: join(dir,'worktrees'),
    commands: () => ({ codex:'codex', claude:'claude', antigravity:'antigravity', git:'git' }),
    claudeKey: () => 'fixture-no-account', releaseMcp() {}, taskMcp: () => null,
    launch(engine, args, params) {
      const commands = [];
      launches.push({ engine, args, cwd:params.cwd, commands });
      const child = worker(process.execPath, [executable, engine, scenario], { ...params,
        env: { ...process.env, ...(params.env || {}), TRIODOCK_FIXTURE_FULL_ACCESS: String(args.includes('--dangerously-skip-permissions')) } });
      return { ...child, send(frame) { commands.push(frame); child.send(frame); } };
    },
  };
  const scheduler = new Scheduler(store, options);
  t.after(async () => { await scheduler.stopAll(); store.db.close(); await rm(dir, { recursive:true,force:true,maxRetries:4 }); });
  async function gitRepo() {
    await run('git', ['init','-q'], {cwd});
    await writeFile(join(cwd,'note'),'old');
    await run('git',['add','note'],{cwd});
    await run('git',['-c','user.name=TrioDock test','-c','user.email=fixture@localhost','commit','-qm','fixture'],{cwd});
  }
  return { workspaceId, store, scheduler, options, db, launches, gitRepo };
}
const state = (store, id, wanted) => until(() => { const job = store.job(id); return job.state === wanted && job; });

test('protocol children run a persisted DAG across a human gate and a shared git worktree', async t => {
  const { workspaceId, scheduler, store, launches, gitRepo } = await harness(t);
  await gitRepo();
  const request = {workspaceId, requestId:randomUUID(), prompt:'Build the fixture', definition:reviewPipeline};
  const ticket = scheduler.startPipeline(request);
  assert.deepEqual(scheduler.startPipeline(request),ticket);
  assert.throws(() => scheduler.startPipeline({...request,prompt:'changed'}), /编号/);
  const nodes = Object.fromEntries(store.jobs().map(job => [job.nodeId,job]));
  const gate = await state(store,nodes.confirm.id,'gate');
  assert.match(gate.prompt,/PLAN/);
  assert.deepEqual(launches.map(e=>e.engine),['claude']);
  scheduler.approve(gate.id,true);
  const build = await state(store,nodes.build.id,'approval');
  assert.throws(() => scheduler.approve(build.id,true,'stale-request'), /审批已变更/);
  const {processId} = await scheduler.terminal(build.id,{kind:'open',argv:['fixture'],size:{rows:24,cols:80}});
  await scheduler.terminal(build.id,{kind:'write',processId,text:'测试终端'});
  await scheduler.terminal(build.id,{kind:'resize',processId,size:{rows:25,cols:90}});
  await scheduler.terminal(build.id,{kind:'stop',processId});
  assert.ok(store.replay(build.id).items.some(e=>e.data.text==='测试终端'));
  scheduler.approve(build.id,true,build.approval.requestId);
  const done = await state(store,nodes.review.id,'done');
  assert.equal(done.cwd,store.job(build.id).cwd);
  assert.equal(done.isolated,true);
  assert.match(done.prompt,/BUILT/);
  assert.equal(done.output,'REVIEW');
  assert.deepEqual(launches.map(e=>e.engine),['claude','codex','antigravity']);
  const plan = store.replay(nodes.plan.id).items.map(e=>e.data.block).filter(Boolean);
  assert.ok(plan.some(b=>b.kind==='artifact' && b.format==='html'));
  assert.ok(plan.some(b=>b.kind==='tool' && b.input.file_path==='README' && b.output?.text==='read result'));
  const timeline = [];
  let cursor = 0;
  do {
    const page = store.replay(build.id,cursor,2);
    timeline.push(...page.items);
    cursor = Number(page.next);
  } while (cursor);
  assert.equal(new Set(timeline.map(e=>e.seq)).size,timeline.length);
  assert.ok(timeline.some(e=>e.data.block?.kind==='diff' && e.data.block.patch.text.includes('+new')));
  assert.ok(timeline.some(e=>e.data.op==='append' && e.data.text.length===9600));
  assert.ok(timeline.some(e=>e.data.block?.state==='approve'));
  assert.ok(timeline.some(e=>e.data.block?.kind==='summary'));
});

test('gate survives reopening the database and rejection stops all downstream execution', async t => {
  const {scheduler,store,options,db,workspaceId,launches} = await harness(t);
  scheduler.startPipeline({workspaceId,requestId:'restart',prompt:'Design',definition:reviewPipeline});
  const gateId=store.jobs().find(j=>j.gate).id;
  await state(store,gateId,'gate');
  await scheduler.stopAll();
  const reopened = new Store(db);
  const recovered = new Scheduler(reopened,options);
  try {
    assert.equal(reopened.job(gateId).state,'gate');
    recovered.approve(gateId,false);
    assert.equal(reopened.jobs().filter(j=>j.state==='skipped').length,2);
    assert.deepEqual(launches.map(e=>e.engine),['claude']);
  } finally { await recovered.stopAll(); reopened.db.close(); }
});

test('ACP approval routes to the original child, rejection is recorded as failure', async t => {
  const {scheduler,store,workspaceId,gitRepo} = await harness(t,'acp');
  await gitRepo();
  const job=scheduler.submit({agent:'antigravity',workspaceId,title:'Review',prompt:'Edit fixture',write:true});
  const approval=await state(store,job.id,'approval');
  scheduler.approve(job.id,false,approval.approval.requestId);
  assert.match((await state(store,job.id,'failed')).error,/拒绝/);
  assert.ok(store.replay(job.id).items.some(e=>e.data.block?.state==='reject'));
});

test('changing Antigravity permissions keeps conversation history and works in non-Git projects', async t => {
  const {scheduler,store,workspaceId,launches} = await harness(t,'acp');
  const cwd = scheduler.workspace(workspaceId).path;
  const before = store.create({ agent:'antigravity', workspaceId, cwd, prompt:'First question', output:'First answer',
    state:'failed', write:false, resumable:true, resumeTransport:'stream-json', sessionId:'read-only-session' });
  const reviewed = scheduler.continueAgent(before.id,'Edit the fixture',undefined,{write:true,review:'auto'});
  const waiting = await state(store,reviewed.id,'approval');
  assert.equal(waiting.cwd,cwd);
  assert.equal(waiting.workspaceWriteInPlace,true);
  assert.equal(waiting.resumeSessionId,undefined);
  assert.equal(waiting.conversationId,before.id);
  assert.match(waiting.permissionNotice,/自动批准工作区编辑/);
  assert.equal(launches[0].commands.find(frame => frame.method === 'session/set_mode').params.modeId,'accept-edits');
  assert.match(launches[0].commands.find(frame => frame.method === 'session/prompt').params.prompt[0].text,/First answer/);
  scheduler.approve(waiting.id,true,waiting.approval.requestId);
  await state(store,reviewed.id,'done');

  const full = scheduler.continueAgent(reviewed.id,'Use full access',undefined,{review:'full-access'});
  const done = await state(store,full.id,'done');
  assert.equal(done.conversationId,before.id);
  assert.equal(done.resumeSessionId,'s');
  assert.equal(done.policy.access,'full-access');
  assert.ok(launches[1].args.includes('--sandbox=false'));
  assert.ok(launches[1].args.includes('--dangerously-skip-permissions'));
  assert.ok(!launches[1].args.includes('--sandbox'));
});

test('Codex sends automatic review and full access to the App Server on the same thread', async t => {
  const {scheduler,store,workspaceId,launches} = await harness(t,'codex-permissions');
  const input = {agent:'codex', workspaceId, title:'Review', prompt:'Review fixture', write:true, review:'auto'};
  assert.throws(()=>scheduler.submit({...input,review:'full-access'},{agent:'antigravity'}),/仅可由用户/);
  const initial = scheduler.submit(input);
  const waiting = await state(store,initial.id,'approval');
  assert.match(waiting.approval.reason,/fixture.invalid/);
  scheduler.approve(waiting.id,true,waiting.approval.requestId);
  await state(store,initial.id,'done');
  const full = scheduler.continueAgent(initial.id,'Continue with full access',undefined,{review:'full-access'});
  await state(store,full.id,'done');
  const firstTurn = launches[0].commands.find(frame => frame.method === 'turn/start').params;
  assert.equal(firstTurn.approvalsReviewer,'auto_review');
  assert.equal(firstTurn.sandboxPolicy.type,'workspaceWrite');
  assert.deepEqual(launches[0].commands.find(frame => frame.id === 'permissions').result,
    { permissions: { network: { enabled: true } }, scope: 'turn' });
  assert.equal(launches[1].commands.find(frame => frame.method === 'thread/resume').params.threadId,'fixture-thread');
  const secondTurn = launches[1].commands.find(frame => frame.method === 'turn/start').params;
  assert.equal(secondTurn.approvalPolicy,'never');
  assert.deepEqual(secondTurn.sandboxPolicy,{type:'dangerFullAccess'});
});

for (const [scenario, expected] of [['invalid',/JSON/],['softdeny',/permission denied/]]) {
  test('agy propagates '+scenario+' without a successful job result', async t=>{
    const {scheduler,store,workspaceId}=await harness(t,scenario);
    const job=scheduler.submit({workspaceId,agent:'antigravity',title:'Review',prompt:'Review fixture'});
    assert.match((await state(store,job.id,'failed')).error,expected);
  });
}

test('cancel closes a hung child and retry uses a distinct attempt', async t=>{
  const {scheduler,store,workspaceId,launches}=await harness(t,'hang');
  const job=scheduler.submit({workspaceId,agent:'antigravity',title:'Review',prompt:'Review'});
  await until(()=>launches.length===1);
  await scheduler.cancel(job.id);
  await state(store,job.id,'canceled');
  scheduler.retry(job.id);
  await until(()=>launches.length===2);
  await scheduler.cancel(job.id);
  await state(store,job.id,'canceled');
  assert.equal(store.job(job.id).attempt,1);
  assert.ok(store.replay(job.id).items.some(e=>e.runId.endsWith('/1')));
});

test('model discovery uses an isolated handshake and follows pagination',async t=>{
  const {options} = await harness(t);
  const models=await listCodexModels('codex',options.codexProfile,options.launch);
  assert.deepEqual(models.map(model=>model.id),['model-1','model-2']);
  assert.deepEqual(models[0].efforts,['low','high']);
});

test('inline handoff is atomic, scoped to the source turn and embeds its child result',async t=>{
  const {scheduler,store,workspaceId} = await harness(t);
  const request={agent:'codex',target:'claude',workspaceId,instruction:'Summarize',requestId:randomUUID()};
  const first=scheduler.startHandoff(request);
  assert.equal(scheduler.startHandoff(request).id,first.id);
  await state(store,first.id,'done');
  const parent=store.job(first.parentId);
  assert.ok(store.replay(parent.id).items.some(e=>e.data.block?.kind==='handoff' && e.data.block?.state==='done'));
  const artifact=store.replay(first.id).items.find(e=>e.data.block?.kind==='artifact');
  assert.throws(()=>scheduler.handoff(parent.id,'claude','Review artifact',randomUUID(),{blockIds:[artifact.data.blockId]}),/不属于/);
  const child=scheduler.handoff(first.id,'antigravity','Review artifact',randomUUID(),{blockIds:[artifact.data.blockId],throughSeq:artifact.seq});
  assert.match(child.prompt,/<h1>demo/);
  assert.equal(child.contextPacket.throughSeq,artifact.seq);
  await state(store,child.id,'done');
  scheduler.commands=()=>({});
  const count=store.jobs().length;
  assert.throws(()=>scheduler.startHandoff({...request,requestId:randomUUID()}),/执行器/);
  assert.equal(store.jobs().length,count);
});

test('DAG validation rejects cycles, missing nodes and duplicate IDs',()=>{
  const graph=reviewPipeline;
  assert.throws(()=>orderNodes({...graph,edges:[...graph.edges,{from:'review',to:'plan'}]}),/循环/);
  assert.throws(()=>orderNodes({...graph,edges:[{from:'missing',to:'plan'}]}),/不存在/);
  assert.throws(()=>orderNodes({...graph,nodes:[...graph.nodes,graph.nodes[0]]}),/唯一/);
});

test('Codex delivers the browser URL and handles completion from the private App Server', async t => {
  const { options } = await harness(t);
  const urls = [];
  const loggedIn = await loginCodex('codex', options.codexProfile, url => urls.push(url), new AbortController().signal, options.launch);
  assert.equal(loggedIn, true);
  assert.deepEqual(urls, ['https://auth.openai.com/fixture']);
});

