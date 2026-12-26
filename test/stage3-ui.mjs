import {Store} from '../desktop/store.mjs';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {run} from '../desktop/process.mjs';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
export async function seedStage3(profile,withRunner){
  const root=join(profile,'workspace');
  await mkdir(root);
  if(withRunner){
    await run('git',['init','-q'],{cwd:root});
    await run('git',['-c','user.name=Fixture','-c','user.email=fixture@localhost','commit','--allow-empty','-qm','fixture'],{cwd:root});
    await mkdir(join(profile,'codex-runner'));
    await writeFile(join(profile,'codex-runner','auth.json'),'{}');
    const compiler=join(process.env.SystemRoot,'Microsoft.NET','Framework64','v4.0.30319','csc.exe');
    await run(compiler,['/nologo','/out:'+join(profile,'codex-fixture.exe'),fileURLToPath(new URL('./fixtures/CodexUiFixture.cs',import.meta.url))],{cwd:profile});
  }
  const store=new Store(join(profile,'triodock.sqlite'));
  if(withRunner)store.set('executables',Object.fromEntries(['claude','codex','antigravity'].map(agent=>[agent,{cli:join(profile,'codex-fixture.exe')}])));
  const ws={id:randomUUID(),name:'UI fixture',path:root,shared:[],knowledge:['README.md']};
  store.set('workspaces',[ws,{id:randomUUID(),name:'Second project',path:profile,shared:[],manualAgents:['antigravity']}]);
  const data={
    claude:{kind:'artifact',format:'react',version:1,artifactId:'preview',content:{text:`import React from 'react'; export default function App(){React.useEffect(()=>{parent.postMessage({testedPreview:document.querySelector('h1')?.textContent, isolated:!window.triodock && typeof window.require==='undefined' && !window.process?.versions?.node},'*')},[]);return <h1>Fixture preview</h1>}`}},
    antigravity:{kind:'diff',change:'edited',path:'index.ts',patch:{text:[
      '--- a/index.ts', '+++ b/index.ts', '@@ -1,2 +1,2 @@', '-old', '+new', ' const context = "unchanged";',
      '@@ -6 +6 @@', '-const previous = 10;', '+const next = "updated";',
    ].join('\n')}},
    codex:{kind:'terminal',stream:'stdout',terminalId:'command',content:{text:'fixture output'}}
  };
  const flowchart=await readFile(new URL('./fixtures/routing-diagram.mmd',import.meta.url),'utf8');
  const deliveryTable=await readFile(new URL('./fixtures/delivery-table.md',import.meta.url),'utf8');
  const markdown='Test result\n\n'+deliveryTable+'\n\n```mermaid\n'+flowchart+'\n```\n\n```mermaid\nflowchart TD\nX[\n```\n\n```js\nconst value = 1;\n\n'+deliveryTable+'\n```';
  for(const [agent,block] of Object.entries(data)){
    const job=store.create({workspaceId:ws.id,workspaceName:ws.name,cwd:ws.path,agent,title:'Fixture '+agent,prompt:'Test',state:'done',output:agent==='claude'?markdown:'Test result'});
    store.append(job,'block',{op:'put',blockId:'block',block});
  }
  for (let index = 1; index <= 24; index++) {
    store.create({ workspaceId: ws.id, workspaceName: ws.name, cwd: ws.path, agent: 'codex', state: 'done',
      title: `Layout check ${index} ${'需要截断的长标题'.repeat(25)}`, prompt: '较长的测试消息，用来确认对话仍然能滚动。'.repeat(300), output: 'Test result' });
  }
  const relay = { workspaceId: ws.id, workspaceName: ws.name, cwd: ws.path, state: 'done' };
  const first = store.create({ ...relay, agent: 'codex', title: 'Standalone chat' });
  const second = store.create({ ...relay, agent: 'codex', title: 'Same-engine continuation', conversationId: first.conversationId, parentId: first.id });
  const source = store.create({ ...relay, agent: 'codex', title: 'Delegating turn', conversationId: first.conversationId, parentId: second.id });
  store.create({ ...relay, agent: 'antigravity', title: 'Delegated review', parentId: source.id });
  store.create({ ...relay, agent: 'codex', title: 'MCP delegation', source: 'claude' });
  store.db.close();
}
// Executed in the real Electron renderer by the portable smoke test.
export async function verifyStage3(withRunner, compactLayout){
  const wait = async fn=>{for(let i=0;i<420;i++){const hit=fn();if(hit)return hit;await new Promise(r=>setTimeout(r,75))}throw Error('Missing UI: '+fn.toString()+' · '+document.querySelector('.engine-controls button')?.title+' · '+JSON.stringify((await window.triodock.snapshot()).connections.codex))};
  const clickText=async text=>{console.info('UI check',text);(await wait(()=>[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===text))).click()};
  const engine=async name=>{console.info('UI check',name);(await wait(()=>document.querySelector('[aria-label="切换到 '+name+'"]'))).click()};
  const modelOption=(name,text)=>wait(()=>[...document.querySelectorAll('[aria-label="'+name+' 模型"] [role="menuitemradio"]')].find(button=>button.textContent.trim()===text));
  const modelTitle=()=>document.querySelector('[aria-label="选择模型"]')?.title;
  const permissionMode=()=>document.querySelector('[aria-label="执行权限"]')?.dataset.permission;
  await engine('Claude');
  await wait(()=>document.querySelector('.claude-workspace .agent-composer textarea'));
  if(document.querySelector('.claude-code-terminal') || [...document.querySelectorAll('button')].some(button=>button.textContent==='本机 Claude Code'))
    throw Error('Claude should open its chat composer by default');
  const initialClaude = (await window.triodock.discover()).claude;
  let registered;
  for (let attempt=0; attempt<60; attempt++) {
    registered = (await window.triodock.snapshot()).mcpRegistration;
    if (registered?.codex && registered?.antigravity) break;
    await new Promise(resolve=>setTimeout(resolve,80));
  }
  if (withRunner && (![registered?.codex, registered?.antigravity].every(state=>['added','registered'].includes(state)) ||
    (initialClaude.desktop && !['added','registered'].includes(registered?.claude))))
    throw Error('Native MCP initialization did not register detected clients: '+JSON.stringify(registered));
  const desktopLabel = initialClaude.desktopAutomation ? '发送到 Claude Desktop' : '在 Claude Desktop 打开草稿';
  if(initialClaude.desktop && !initialClaude.automatic) {
    await wait(()=>document.querySelector('[aria-label="'+desktopLabel+'"]'));
    const draft = document.querySelector('.agent-composer textarea');
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(draft),'value').set.call(draft,'Desktop draft fixture');
    draft.dispatchEvent(new Event('input',{bubbles:true}));
    await wait(()=>document.querySelector('[aria-label="'+desktopLabel+'"]:enabled'));
    if(![...document.querySelectorAll('.claude-workspace > .agent-workspace-header button')].some(button=>button.textContent==='打开 Claude Desktop'))
      throw Error('The installed Claude Desktop must be reachable without using the terminal');
    if (initialClaude.cli) {
      await window.triodock.claudeKey('isolated-test-fixture');
      await clickText('改用工作台执行');
      await wait(()=>document.querySelector('[aria-label="选择模型"]'));
    }
  }
  await clickText('Fixture claude');
  const tables=await wait(()=>{
    const found=document.querySelectorAll('.chat-answer .markdown-table-scroll table');
    return found.length===2&&found;
  });
  const [recovered, standard]=tables;
  if(recovered.tHead.rows[0].cells.length!==4||recovered.tBodies[0].rows.length!==2||
    !recovered.querySelector('td strong')?.textContent.includes('Webview')||
    recovered.querySelector('td code')?.textContent!=='http://localhost:PORT')throw Error('Collapsed delivery table lost cells or inline formatting');
  if(standard.tBodies[0].rows[0].cells[1].textContent!=='a | b')throw Error('GFM table cell lost a literal pipe');
  if(!document.querySelector('.task-list-item input:checked')||!document.querySelector('blockquote del')||
    !document.querySelector('.footnotes')?.textContent.includes('表格脚注'))throw Error('Markdown GFM elements did not render');
  const diagram=await wait(()=>document.querySelector('.mermaid-diagram .mermaid-frame')?.clientHeight>80 && document.querySelector('.mermaid-frame'));
  if(diagram.getAttribute('sandbox')!=='allow-scripts')throw Error('Diagram preview must have an opaque sandbox');
  await wait(()=>document.querySelector('.mermaid-diagram details pre')?.textContent.includes('智能路由自动判定'));
  await wait(()=>[...document.querySelectorAll('.mermaid-diagram p')].some(node=>node.textContent==='暂时无法渲染此图表。'));
  if(!document.querySelector('.prose pre code.language-js')?.textContent.includes(String.fromCharCode(92)+'| 呈现形态'))
    throw Error('Ordinary code was changed by Markdown repair');
  const toolbar=await wait(()=>document.querySelector('.composer-toolbar'));
  const order=Array.from(toolbar.querySelectorAll('button[aria-label]')).map(button=>button.getAttribute('aria-label')).join(',');
  const desktopOnly = initialClaude.desktop && !initialClaude.cli;
  if(order!==(desktopOnly ? '添加附件,'+desktopLabel : '添加附件,执行权限,选择模型,发送'))throw Error('Unexpected composer controls: '+order);
  toolbar.querySelector('[aria-label="添加附件"]').click();
  await wait(()=>document.querySelector('[aria-label="附件操作"] button'));
  if (!desktopOnly) {
    toolbar.querySelector('[aria-label="选择模型"]').click();
    await modelOption('Claude','Claude Sonnet');
    const start=await wait(()=>document.activeElement.matches('[aria-label="Claude 模型"] [aria-checked="true"]')&&document.activeElement);
    start.dispatchEvent(new KeyboardEvent('keydown',{key:'End',bubbles:true,cancelable:true}));
    if(document.activeElement.textContent.trim()!=='Claude Haiku'||document.querySelector('[aria-label="调整推理档位"]'))
      throw Error('Claude model menu keyboard navigation or effort availability is incorrect');
    document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
    await wait(()=>!document.querySelector('.composer-popover'));
    if(document.activeElement!==toolbar.querySelector('[aria-label="选择模型"]'))throw Error('Model menu should return focus on Escape');
    toolbar.querySelector('[aria-label="选择模型"]').click();
    (await modelOption('Claude','Claude Opus')).click();
    await wait(()=>modelTitle()==='Claude Opus');
    if (toolbar.querySelector('[aria-label="执行权限"]').textContent.trim() !== '只读') throw Error('Claude only supports read-only execution');
  }
  let preview;
  window.addEventListener('message',e=>{if(e.data?.testedPreview)preview=e.data});
  (await wait(()=>document.querySelector('.artifact-link'))).click();
  await wait(()=>document.querySelector('.artifact-panel iframe'));
  await wait(()=>preview);
  if(preview.testedPreview!=='Fixture preview'||!preview.isolated)throw Error('React preview failed: '+JSON.stringify(preview));
  await clickText('新对话');
  await wait(()=>document.querySelector('.claude-workspace .agent-composer textarea'));
  if (document.querySelector('.claude-code-terminal')) throw Error('A new Claude chat must stay in the chat interface');
  await engine('Antigravity');await clickText('Fixture antigravity');
  if (permissionMode() !== 'request-review' || modelTitle() === 'Claude Opus') throw Error('Antigravity should default to approval and use its own model');
  document.querySelector('[aria-label="执行权限"]').click();
  await wait(()=>document.querySelector('.permission-menu [aria-label="完全访问权限"]'));
  document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
  await wait(()=>!document.querySelector('.permission-menu'));
  (await wait(()=>document.querySelector('.chat-execution summary'))).click();
  (await wait(()=>document.querySelector('.run-block.diff summary'))).click();
  await wait(()=>document.querySelector('.diff-code')?.textContent.includes('+new'));
  const diff = await wait(()=>document.querySelector('.conversation-changes .diff-code:has(.diff-token)'));
  const changedLine = [...diff.querySelectorAll('.ins')].find(line=>line.textContent.includes('const next'));
  const keyword = [...changedLine.querySelectorAll('.diff-token')].find(token=>token.textContent==='const');
  const string = [...changedLine.querySelectorAll('.diff-token')].find(token=>token.textContent==='"updated"');
  const colors = () => [getComputedStyle(keyword).color, getComputedStyle(string).color, getComputedStyle(changedLine).backgroundColor];
  const font = getComputedStyle(diff);
  if (!font.fontFamily.includes('Cascadia Mono') || parseFloat(font.fontSize)<13 || Number(font.fontWeight)<500)
    throw Error('Diff font is missing the requested size or weight');
  if (!diff.querySelector('.del .diff-token') || diff.querySelector('.meta.ins,.meta.del') || diff.querySelectorAll('.diff-line.hunk').length!==2)
    throw Error('Unified diff should highlight deleted code and keep headers separate');
  const app = diff.closest('.app-shell');
  const previousTheme = app.dataset.theme;
  try {
    app.dataset.theme = 'light';
    const light = colors();
    app.dataset.theme = 'dark';
    const dark = colors();
    if (light[0]===light[1] || dark[0]===dark[1] || light.some((color,index)=>color===dark[index]))
      throw Error('Diff syntax and row colors must adapt to both themes');
  } finally { app.dataset.theme = previousTheme; }
  const type=(el,value)=>{Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value').set.call(el,value);el.dispatchEvent(new Event('input',{bubbles:true}))};
  const inputBox = document.querySelector('.agent-composer textarea');
  const oneLine = inputBox.getBoundingClientRect().height;
  const style = getComputedStyle(inputBox);
  const lineHeight = parseFloat(style.lineHeight);
  if (style.resize !== 'none') throw Error('The composer still exposes manual resizing');
  type(inputBox, '第一行\n第二行');
  await wait(() => Math.abs(inputBox.getBoundingClientRect().height - oneLine - lineHeight) < 1);
  type(inputBox, '自动换行测试'.repeat(42));
  await wait(() => inputBox.getBoundingClientRect().height > oneLine);
  type(inputBox, '长草稿\n'.repeat(30));
  await wait(() => inputBox.scrollHeight > inputBox.clientHeight && inputBox.clientHeight <= oneLine + lineHeight * 7 + 1);
  type(inputBox,'保留草稿');
  await wait(() => Math.abs(inputBox.getBoundingClientRect().height - oneLine) < 1);
  await clickText('Second project');
  await wait(()=>document.querySelector('.chat-projects [aria-pressed="true"]')?.textContent==='Second project');
  await wait(()=>document.querySelector('.chat-projects [aria-pressed="true"]')?.getAttribute('aria-expanded')==='false');
  await clickText('UI fixture');
  await wait(()=>!Array.from(document.querySelectorAll('.chat-project-disclosure:not([inert]) button')).some(button=>button.textContent==='Fixture antigravity'));
  const closedProject=document.querySelector('.chat-projects [aria-pressed="true"]');
  const disclosure=document.getElementById(closedProject.getAttribute('aria-controls'));
  await wait(()=>disclosure.getBoundingClientRect().height<1);
  await clickText('UI fixture');
  await clickText('Fixture antigravity');
  await wait(()=>document.querySelector('.chat-projects [aria-pressed="true"]')?.textContent==='UI fixture');
  await wait(()=>document.querySelector('.agent-composer textarea')?.value==='保留草稿');
  await engine('Codex');
  const longTitle=(await wait(()=>document.querySelector('.chat-title[title^="Layout check 24 "]')));
  longTitle.click();
  const heading=await wait(()=>document.querySelector('.conversation-heading h1[title^="Layout check 24 "]'));
  const sidebar=document.querySelector('.chat-tree');
  const body=document.querySelector('.agent-workspace-body');
  await wait(()=>body.scrollHeight - body.clientHeight - body.scrollTop < 3);
  const composer=document.querySelector('.agent-composer');
  const dock=composer.parentElement;
  const checkDock = () => {
    const inputBounds=composer.getBoundingClientRect();
    const threadBounds=body.querySelector('.engine-thread').getBoundingClientRect();
    if(dock.parentElement!==body.parentElement || Math.abs(inputBounds.left-threadBounds.left)>1 || Math.abs(inputBounds.right-threadBounds.right)>1)
      throw Error('The input and scrollable transcript must share the same column and margins');
    return inputBounds;
  };
  const composerBeforeScroll=checkDock();
  for(const title of [longTitle.querySelector('span'),heading]){
    const overflow=getComputedStyle(title).textOverflow;
    if(overflow!=='ellipsis'||title.scrollWidth<=title.clientWidth||title.getBoundingClientRect().right>window.innerWidth)
      throw Error(`Long title ${title.tagName} did not fit its column (${overflow}, ${title.clientWidth}/${title.scrollWidth})`);
  }
  for(const scroller of [sidebar,body]){
    if(getComputedStyle(scroller).scrollbarWidth!=='none'||scroller.scrollHeight<=scroller.clientHeight)
      throw Error('Expected scrollable content with no visible scrollbar: '+scroller.className);
    scroller.scrollTop=70;
    if(scroller.scrollTop<1)throw Error('Hidden scrollbar disabled content scrolling');
  }
  if(Math.abs(checkDock().top-composerBeforeScroll.top)>1)throw Error('Scrolling the transcript moved the input dock');
  const toggle=document.querySelector('.sidebar-toggle');
  const slot=document.getElementById(toggle.getAttribute('aria-controls'));
  toggle.click();
  await wait(()=>slot.inert&&slot.getBoundingClientRect().width<1);
  toggle.click();
  await wait(()=>!slot.inert&&slot.getBoundingClientRect().width>175);
  const changesButton=document.querySelector('.agent-workspace-header [aria-controls="conversation-changes-slot"]');
  changesButton.click();
  const changesSlot=document.getElementById('conversation-changes-slot');
  await wait(()=>!changesSlot.inert&&changesSlot.getBoundingClientRect().width>200);
  if((getComputedStyle(changesSlot).position==='absolute')!==compactLayout)throw Error('Unexpected responsive changes panel layout');
  const diffBounds=changesSlot.getBoundingClientRect();
  const dockBounds=dock.getBoundingClientRect();
  checkDock();
  if(compactLayout ? diffBounds.bottom>dockBounds.top+1 :
    diffBounds.left<dockBounds.right-1 || Math.abs(diffBounds.bottom-dockBounds.bottom)>1 || dockBounds.width>=body.parentElement.clientWidth-100)
    throw Error('The changes panel overlapped the input or failed to share the full height of the split');
  changesSlot.querySelector('[aria-label="关闭变更"]').click();
  await wait(()=>changesSlot.inert);
  await clickText('Fixture codex');
  if(document.querySelector('.chat-projects button[title]') && Array.from(document.querySelectorAll('.chat-projects button')).some(b=>b.textContent==='Second project'))
    throw Error('Antigravity-only project is visible in Codex');
 await clickText('终端');
  await wait(()=>document.querySelector('.terminal-panel'));
  if(withRunner){
    const projectButton=await wait(()=>document.querySelector('[aria-label="在 UI fixture 新建对话"]'));
    projectButton.click();
    await wait(()=>document.querySelector('[aria-label="选择模型"]'));
    let preloaded;
    let latest;
    for(let i=0;i<250&&!preloaded;i++){
      latest=await window.triodock.snapshot();
      preloaded=latest.modelCatalogs.codex?.models?.some(model=>model.id==='model-1');
      if(!preloaded&&!latest.modelCatalogs.codex?.error)await new Promise(resolve=>setTimeout(resolve,80));
      else break;
    }
    if(!preloaded)throw Error('Codex workspace did not preload models: '+JSON.stringify({ catalog: latest.modelCatalogs.codex, ready: latest.connections.codex.automatic }));
    document.querySelector('[aria-label="选择模型"]').click();
    (await modelOption('Codex','model-1')).click();
    await wait(()=>document.querySelector('[aria-label="选择模型"]')?.textContent.trim()==='model-1');
    document.querySelector('[aria-label="选择模型"]').click();
    const selectedModel=await modelOption('Codex','model-1');
    if(selectedModel.getAttribute('aria-checked')!=='true'||!selectedModel.querySelector('svg'))throw Error('Selected Codex model should show a check mark');
    document.querySelector('[aria-label="调整推理档位"]').click();
    const lowOption = await wait(()=>[...document.querySelectorAll('.effort-menu [role="menuitemradio"]')]
      .find(button=>button.textContent.trim().startsWith('低')));
    lowOption.click();
    await wait(()=>document.querySelector('[aria-label="调整推理档位"]')?.textContent.trim()==='低');
    await clickText('Fixture codex');
    await wait(()=>document.querySelector('.conversation-heading h1')?.title==='Fixture codex' && modelTitle()==='model-1');
    if (permissionMode()!=='request-review') throw Error('Older read-only Codex chats should default to request-review for their next message');
    await clickText('新对话');
    await wait(()=>modelTitle()==='model-1' && document.querySelector('[aria-label="调整推理档位"]')?.textContent.trim()==='低');
    document.querySelector('[aria-label="执行权限"]').click();
    const permissions=await wait(()=>document.querySelector('.permission-menu'));
    const modes=[...permissions.querySelectorAll('button[data-permission]')];
    if(modes.map(button=>button.getAttribute('aria-label')).join(',')!=='请求批准,帮我批准,完全访问权限')
      throw Error('Permission menu should show the three executor modes');
    if (permissionMode()!=='request-review' || modes[0].getAttribute('aria-pressed')!=='true') throw Error('New Codex chats must start in request-review mode');
    document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
    type(document.querySelector('.agent-composer textarea'),'Interactive fixture');
    (await wait(()=>document.querySelector('button[aria-label="发送"]:enabled'))).click();
    await wait(()=>document.querySelector('.inline-approval'));
    await clickText('终端');await clickText('打开沙箱终端');
    const input=await wait(()=>document.querySelector('.terminal-host .xterm-helper-textarea'));
    const dt=new DataTransfer();dt.setData('text/plain','terminal-ui-probe');
    input.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:dt}));
    let echoed=false;
    for(let n=0;n<70&&!echoed;n++){
      const current=(await window.triodock.snapshot()).jobs.find(j=>j.prompt==='Interactive fixture');
      echoed=current?.modelId==='model-1'&&(await window.triodock.replay(current.id)).items.filter(item=>item.data.op==='append').map(item=>item.data.text).join('').includes('terminal-ui-probe');
      if(!echoed)await new Promise(r=>setTimeout(r,100));
    }
    if(!echoed)throw Error('PTY input was not returned by fixture');
    await clickText('结束终端');
    await clickText('仅允许本次');
    await wait(()=>!document.querySelector('.inline-approval'));
    await clickText('会话');await wait(()=>document.querySelector('.run-block.diff'));
    await wait(()=>document.querySelector('.conversation-changes .diff-code')?.textContent.includes('+new'));
    await wait(()=>document.querySelector('.chat-request')?.textContent==='Interactive fixture');
    (await wait(()=>document.querySelector('.chat-change-summary button'))).click();
    await wait(()=>document.querySelector('.conversation-changes .diff-code')?.textContent.includes('+new'));
    type(document.querySelector('.agent-composer textarea'),'Follow up fixture');
    (await wait(()=>document.querySelector('button[aria-label="发送"]:enabled'))).click();
    await wait(()=>document.querySelector('.inline-approval'));
    await clickText('仅允许本次');
    await wait(()=>!document.querySelector('.inline-approval') && document.querySelectorAll('.chat-turn').length===2 &&
      Array.from(document.querySelectorAll('.chat-turn')).at(-1)?.textContent.includes('BUILT'));
    const rounds=await wait(()=>document.querySelector('select[aria-label="选择变更轮次"]:has(option:nth-child(2))'));
    rounds.value=rounds.options[1].value;
    rounds.dispatchEvent(new Event('change',{bubbles:true}));
    await wait(()=>document.querySelector('.conversation-changes .diff-code')?.textContent.includes('+followed up'));
    rounds.value=rounds.options[0].value;
    rounds.dispatchEvent(new Event('change',{bubbles:true}));
    await wait(()=>document.querySelector('.conversation-changes .diff-code')?.textContent.includes('+new'));
    const after=await window.triodock.snapshot();
    const first=after.jobs.find(j=>j.prompt==='Interactive fixture'),second=after.jobs.find(j=>j.prompt==='Follow up fixture');
    if(!first||!second||first.conversationId!==second.conversationId||first.sessionId!==second.resumeSessionId||first.cwd!==second.cwd)
      throw Error('Follow-up lost its context or workspace');
    if (!first.write || first.review!=='request-review' || first.modelId!=='model-1' || first.effort!=='low' ||
      after.preferences.composerModels.claude.modelId!=='opus' || after.preferences.composerModels.codex.effort!=='low')
      throw Error('Default permission or saved per-agent model and effort did not reach the executor');
    (await wait(()=>document.querySelector('[aria-label="归档对话 Interactive fixture"]'))).click();
    await wait(()=>document.querySelector('.chat-history [title="Interactive fixture"]'));
    if(document.querySelector('.chat-projects [title="Interactive fixture"]'))throw Error('Archived thread remained below the project');
    const openArchive = async () => {
      document.querySelector('[aria-label="设置"]').click();
      (await wait(()=>document.querySelector('.archive-entry'))).click();
      return await wait(()=>document.querySelector('.archive-settings'));
    };
    let archive = await openArchive();
    const filter = archive.querySelector('[aria-label="按 Agent 筛选"]');
    filter.value = 'claude';
    filter.dispatchEvent(new Event('change',{bubbles:true}));
    await wait(()=>!archive.querySelector('.archive-conversation'));
    filter.value = 'codex';
    filter.dispatchEvent(new Event('change',{bubbles:true}));
    type(archive.querySelector('[aria-label="搜索归档对话"]'),'missing conversation');
    await wait(()=>archive.textContent.includes('没有匹配的归档对话'));
    type(archive.querySelector('[aria-label="搜索归档对话"]'),'UI fixture');
    (await wait(()=>archive.querySelector('.archive-conversation[title="Interactive fixture"]'))).click();
    await wait(()=>document.querySelector('.chat-turn')?.textContent.includes('Interactive fixture'));
    archive = await openArchive();
    archive.querySelector('[aria-label="恢复对话 Interactive fixture"]').click();
    await wait(()=>archive.textContent.includes('暂无归档对话'));
    await clickText('返回设置');
    await engine('Codex');
    await wait(()=>document.querySelector('.chat-projects [aria-label="归档对话 Interactive fixture"]'));
  }
  await engine('Antigravity');await wait(()=>document.querySelector('.agent-composer textarea')?.value==='保留草稿');
  await clickText('工作流');
  const handoffs = await wait(()=>document.querySelector('.flow-runs'));
  const titles = [...handoffs.querySelectorAll('.flow-node strong')].map(node => node.textContent).sort();
  const review = handoffs.querySelector(':scope > li > ul .flow-node');
  if (titles.join(',') !== 'Delegated review,Delegating turn,MCP delegation' ||
    !review?.textContent.includes('Codex → Antigravity') ||
    !handoffs.textContent.includes('Claude → Codex') || document.querySelector('[aria-label="筛选任务"]'))
    throw Error('Workflow tasks must show cross-agent handoffs only: '+handoffs.textContent);
  review.click();
  await wait(()=>document.querySelector('.modal-title h2')?.textContent==='Delegated review');
  document.querySelector('.modal [aria-label="关闭"]').click();
  await clickText('编辑流水线');
  type(await wait(()=>document.querySelector('.pipeline-editor header input')),'ui-test');
  type(document.querySelector('[aria-label="节点指令"]'),'Read notes');
  await clickText('添加节点');type(document.querySelectorAll('[aria-label="节点指令"]')[1],'Review');
  await clickText('保存新版本');
  for(let n=0;n<40;n++){
    if((await window.triodock.pipelines()).some(g=>g.id==='ui-test'&&g.nodes.length===2&&g.edges.length===1))return true;
    await new Promise(r=>setTimeout(r,70));
  }
  throw Error('Template was not saved');
}
