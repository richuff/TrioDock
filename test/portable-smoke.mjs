import { seedNativeHistory } from './fixtures/native-history.mjs';
import { Store } from '../desktop/store.mjs';
// Usage: node test/portable-smoke.mjs <portable directory>
import {seedStage3,verifyStage3} from './stage3-ui.mjs';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';

if (!process.argv[2]) throw new Error('请提供便携版目录');
const bundle = resolve(process.argv[2]);
const profile = await mkdtemp(join(tmpdir(), 'triodock-ui-'));
const stage3=process.argv.includes('--stage3');
const settings=process.argv.includes('--settings');
const nativeHistory=process.argv.includes('--native-history');
const compactLayout=process.argv.includes('--compact-layout');
const withRunner=settings||process.argv.includes('--with-runner');
if(stage3||settings)await seedStage3(profile,withRunner);
if (nativeHistory) {
  await seedNativeHistory(profile, true);
  const store = new Store(join(profile, 'triodock.sqlite'));
  store.set('preferences', { composerModels: {
    claude: { modelId: 'opus', effort: '' },
    codex: { modelId: 'saved-codex-model', effort: 'low' },
    antigravity: { modelId: 'saved-antigravity-model', effort: '' },
  } });
  store.db.close();
}
if(settings)await rm(join(profile,'codex-runner','auth.json'));
const appPath = process.argv.includes('--source') ? resolve('.') : join(bundle,'app');
const env = { ...process.env, TRIODOCK_PORTABLE: '1', TRIODOCK_NATIVE_HISTORY_HOME: profile, TRIODOCK_UI_TEST_APP: appPath };
if(withRunner){env.TRIODOCK_FIXTURE_NODE=process.execPath;env.TRIODOCK_FIXTURE_CHILD=resolve('test/fixtures/protocol-child.mjs')}
if(settings)env.TRIODOCK_FIXTURE_AUTH_URL='http://127.0.0.1/fixture';
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(join(bundle,'runtime','electron.exe'), [fileURLToPath(new URL('./fixtures/background-main.mjs',import.meta.url)), '--user-data-dir=' + profile, '--remote-debugging-port=0','--disable-background-timer-throttling','--disable-renderer-backgrounding'], {
  cwd:bundle, env, windowsHide:true, stdio:'ignore',
});
const exited = new Promise((resolve,reject)=>{child.once('exit',resolve);child.once('error',reject)});
exited.catch(()=>{});
let socket;
try {
  let page;
  const deadline = Date.now()+35000;
  while (!page && Date.now()<deadline && child.exitCode===null) {
    try {
      const [port] = (await readFile(join(profile,'DevToolsActivePort'),'utf8')).split(/\r?\n/);
      page = (await (await fetch('http://127.0.0.1:'+port+'/json/list')).json()).find(entry=>entry.type==='page' && entry.url.startsWith('file:'));
    } catch { /* DevTools may start before the first window loads. */ }
    if (!page) await delay(150);
  }
  assert.ok(page,'packaged renderer must open (exit '+child.exitCode+')');
  socket=new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve,reject)=>{socket.onopen=resolve;socket.onerror=reject});
  // Electron exposes the target before the initial file navigation has committed.
  let ready=false;
  for(let attempt=0;attempt<120&&!ready;attempt++){
    const id=100+attempt;
    const result=new Promise((ok,fail)=>{
      const timer=setTimeout(()=>fail(Error('DevTools readiness timeout')),4000);
      socket.onmessage=event=>{const msg=JSON.parse(event.data);if(msg.id===id){clearTimeout(timer);ok(msg.result?.result?.value)}};
    });
    socket.send(JSON.stringify({id,method:'Runtime.evaluate',params:{expression:"document.readyState==='complete' && !!window.triodock && !!document.querySelector('.feature-card')",returnByValue:true}}));
    ready=await result;
    if(!ready)await delay(100);
  }
  assert.ok(ready,'workbench must finish initial navigation');
  if(compactLayout){
    const resized=new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(Error('DevTools resize timeout')),4000);
      socket.onmessage=event=>{const msg=JSON.parse(event.data);if(msg.id===93){clearTimeout(timer);msg.error?reject(Error(msg.error.message)):resolve()}};
    });
    socket.send(JSON.stringify({id:93,method:'Emulation.setDeviceMetricsOverride',params:{width:900,height:640,deviceScaleFactor:1,mobile:false}}));
    await resized;
  }
  const expression = nativeHistory ? `(async () => {
    async function wait(fn) {
      for (let i=0;i<250;i++) {
        const value = await fn();
        if (value) return value;
        await new Promise(resolve => setTimeout(resolve, 75));
      }
      throw Error('Native history check timed out: ' + fn);
    }
    const api = window.triodock;
    const initial = await wait(async () => {
      const snapshot = await api.snapshot();
      return !snapshot.nativeImport.running && snapshot.nativeChats.length === 3 && snapshot;
    });
    if (initial.jobs.length || initial.workspaces.length !== 2) throw Error('Native records altered managed tasks or created duplicate projects');
    for (const [engine, title, answer, model] of [
      ['Codex','Imported Codex conversation','Codex read it.','saved-codex-model'],
      ['Claude','Imported Claude Code conversation','Claude reply','Claude Opus'],
      ['Antigravity','Imported Antigravity conversation','Agy reply','saved-antigravity-model'],
    ]) {
      document.querySelector('[aria-label="切换到 ' + engine + '"]').click();
      (await wait(() => Array.from(document.querySelectorAll('.chat-tree .chat-title')).find(item => item.textContent === title))).click();
      const reply = await wait(() => [...document.querySelectorAll('.chat-answer')].find(node => node.textContent.includes(answer)));
      if (document.querySelector('.agent-composer')?.textContent.includes('发送后会将可读历史带入 TrioDock 的执行会话'))
        throw Error('Imported chat still shows the removed handoff hint');
      if (engine === 'Claude' && initial.connections.claude.desktop) {
        await wait(() => document.querySelector('[aria-label="在 Claude Desktop 打开草稿"],[aria-label="发送到 Claude Desktop"]'));
      } else {
        await wait(() => document.querySelector('[aria-label="选择模型"]')?.title === model);
        const permission = document.querySelector('[aria-label="执行权限"]');
        if (engine === 'Claude' ? permission?.textContent.trim() !== '只读' : permission?.dataset.permission !== 'request-review')
          throw Error('Imported chats should restore the model and use the supported default permission');
      }
      const bubble = document.querySelector('.chat-request');
      if (!bubble || bubble.getBoundingClientRect().left <= reply.getBoundingClientRect().left) throw Error('Expected a right-aligned user bubble');
      if (engine === 'Antigravity') {
        const scroller = reply.closest('.agent-workspace-body');
        await wait(() => scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop < 3);
        if (scroller.querySelectorAll('.imported-messages .chat-message').length !== 40 || scroller.textContent.includes('Archived question 0'))
          throw Error('Opening an imported chat should initially show only the newest page');
        scroller.scrollTop = 0;
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const anchor = scroller.querySelector('.imported-messages .chat-message');
        const position = anchor.getBoundingClientRect().top;
        scroller.querySelector('.history-pagination button').click();
        await wait(() => scroller.textContent.includes('Archived question 0'));
        if (!anchor.isConnected || Math.abs(anchor.getBoundingClientRect().top - position) > 2)
          throw Error('Loading older messages moved the transcript away from the reading position');
      }
      if (engine === 'Codex') {
        const card = await wait(() => document.querySelector('.chat-change-summary'));
        if (card.querySelectorAll('li').length !== 3 || !reply.querySelector('li strong')) throw Error('Expected a Markdown reply and a collapsed file list');
        card.querySelector('.chat-changes-more').click();
        await wait(() => card.querySelectorAll('li').length === 4);
        card.querySelector('header button').click();
        await wait(() => document.querySelector('.conversation-changes .diff-code')?.textContent.includes('+new'));
      }
    }
    const claude = '[aria-label="切换到 Claude"]';
    const title = 'Imported Claude Code conversation';
    document.querySelector(claude).click();
    (await wait(() => document.querySelector('[aria-label="归档对话 ' + title + '"]'))).click();
    await wait(() => document.querySelector('.chat-history [title="' + title + '"]'));
    document.querySelector('[aria-label="设置"]').click();
    (await wait(() => document.querySelector('.archive-entry'))).click();
    const restore = await wait(() => document.querySelector('.archive-settings [aria-label="恢复对话 ' + title + '"]'));
    restore.click();
    await wait(() => document.querySelector('.archive-settings')?.textContent.includes('暂无归档对话'));
    document.querySelector(claude).click();
    await wait(() => document.querySelector('.chat-projects [title="' + title + '"]'));
    await api.refreshNativeHistory();
    const rescanned = await api.snapshot();
    return rescanned.nativeChats.length === 3 && rescanned.workspaces[0].id === initial.workspaces[0].id;
  })()` : settings ? `(async()=>{
    const wait = async fn => {
      for (let i=0;i<350;i++) {
        const value=fn();
        if(value)return value;
        await new Promise(resolve=>setTimeout(resolve,80));
      }
      throw Error('Settings check timed out: '+fn);
    };
    document.querySelector('button[aria-label="设置"]').click();
    const page=await wait(()=>document.querySelector('.settings-page'));
    const main=page.closest('main');
    if(main.scrollHeight<=main.clientHeight)throw Error('Settings overflow has no scroll space');
    main.scrollTo(0, main.scrollHeight);
    if(main.scrollTop<=0)throw Error('Settings could not be scrolled');
    main.scrollTo(0,0);
    const row=await wait(()=>Array.from(page.querySelectorAll('.connection')).find(el=>el.querySelector('strong')?.textContent==='Codex'&&el.textContent.includes('手动选择')));
    const button=label=>Array.from(row.querySelectorAll('button')).find(b=>b.textContent===label);
    button('测试').click();
    await wait(()=>button('测试中…'));
    await wait(()=>row.textContent.includes('检测到 CLI'));
    (await wait(()=>button('登录执行器'))).click();
    await wait(()=>row.textContent.includes('登录失败'));
    return row.textContent.includes('不受支持的授权地址');
  })()` : stage3 ? '('+verifyStage3.toString()+')('+JSON.stringify(withRunner)+','+JSON.stringify(compactLayout)+')' : `(async()=>{
    for(let i=0;i<100 && !document.querySelector('.feature-card');i++) await new Promise(r=>setTimeout(r,100));
    const api=window.triodock, snapshot=await api.snapshot();
    if(snapshot.jobs.length||snapshot.workspaces.length) throw Error('Expected a fresh userData directory');
    const template=[...document.querySelectorAll('button')].find(b=>b.textContent.includes('三引擎流水线'));
    template.click();
    await new Promise(r=>setTimeout(r,120));
    return {
      modal: document.body.innerText.includes('启动三引擎流水线'),
      nodes:(await api.pipelines()).find(p=>p.id==='design-build-review').nodes.length,
      events:(await api.replay(crypto.randomUUID())).items.length
    };
  })()`;
  const response=new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('renderer IPC timeout')),75000);
    socket.onmessage=event=>{const data=JSON.parse(event.data);if(data.method==='Runtime.consoleAPICalled' && data.params.args?.[0]?.value==='UI check')console.log(data.params.args[1].value);if(data.id===1){clearTimeout(timer);resolve(data)}};
  });
  if(withRunner)socket.send(JSON.stringify({id:90,method:'Runtime.enable'}));
  socket.send(JSON.stringify({id:1,method:'Runtime.evaluate',params:{expression,awaitPromise:true,returnByValue:true}}));
  const message=await response;
  assert.deepEqual(message.result?.result?.value,(stage3||settings||nativeHistory)?true:{modal:true,nodes:4,events:0},JSON.stringify(message));
  console.log(nativeHistory?'Startup imports three native histories, opens transcript bodies and deduplicates a refresh':settings?'Settings scrolling, per-button test progress and visible login errors passed':stage3?'Three engine views, isolated React preview, diff, terminal tab, draft retention and pipeline editing passed':'Portable UI, isolated store, pipeline modal and IPC passed');
} finally {
  if(socket?.readyState===WebSocket.OPEN){
    socket.send(JSON.stringify({id:2,method:'Runtime.evaluate',params:{expression:"window.triodock.chrome('close')"}}));
    socket.close();
  }
  if(child.exitCode===null){
    await Promise.race([exited,delay(4000,undefined,{ref:false})]).catch(()=>{});
    if(child.exitCode===null && child.pid) child.kill();
  }
  await exited.catch(()=>{});
  await rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:150});
}
