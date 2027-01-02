import React, { useEffect, useMemo, useState } from 'react';
import { AlertCircle, ArrowDown, ArrowUp, CheckCircle2, GitBranch, Link2, Play, Plus, Save, Trash2 } from 'lucide-react';
import { api } from '../client/api';
import { PipelineMap } from './PipelineMap';

const names: Record<string, string> = {
  claude: 'Claude',
  codex: 'Codex',
  antigravity: 'Antigravity',
  opencode: 'OpenCode',
  codebuddy: 'CodeBuddy',
  deepseek: 'DeepSeek',
  approval: '人工审批',
};

function agentNode(engine: string, id = crypto.randomUUID(), instruction = '', write = false): any {
  if (engine === 'approval') return { id, kind: 'approval', label: instruction || '确认上游结果' };
  const allowWrite = engine !== 'claude' && write;
  return {
    id,
    kind: 'agent',
    engine,
    instruction,
    policy: {
      access: allowWrite ? 'workspace-write' : 'read-only',
      commands: engine === 'codex' || allowWrite ? 'sandboxed' : 'deny',
      review: 'request-review',
      network: 'deny',
    },
  };
}

function chainEdges(nodes: any[]) {
  const edges: { from: string; to: string }[] = [];
  for (let i = 1; i < nodes.length; i++) {
    edges.push({ from: nodes[i - 1].id, to: nodes[i].id });
  }
  return edges;
}

function isLinearChain(nodes: any[], edges: { from: string; to: string }[]) {
  if (edges.length !== Math.max(0, nodes.length - 1)) return false;
  for (let i = 1; i < nodes.length; i++) {
    if (!edges.some(e => e.from === nodes[i - 1].id && e.to === nodes[i].id)) return false;
  }
  return true;
}

function buildPreset(kind: 'plan-build-review' | 'build-confirm-verify' | 'parallel-review') {
  if (kind === 'plan-build-review') {
    const n1 = agentNode('claude', crypto.randomUUID(), '拆解需求、边界条件和修改方案（只读）。');
    const n2 = agentNode('codex', crypto.randomUUID(), '按上游方案实现改动并运行相关测试。', true);
    const n3 = agentNode('antigravity', crypto.randomUUID(), '只读复核代码质量、回归风险与遗漏。');
    const nodes = [n1, n2, n3];
    return { id: 'plan-build-review', version: 1, nodes, edges: chainEdges(nodes) };
  }
  if (kind === 'build-confirm-verify') {
    const n1 = agentNode('codex', crypto.randomUUID(), '完成代码实现并列出变更摘要。', true);
    const n2 = agentNode('approval', crypto.randomUUID(), '人工确认改动后再进入验证');
    const n3 = agentNode('antigravity', crypto.randomUUID(), '只读执行验证并给出结论。');
    const nodes = [n1, n2, n3];
    return { id: 'build-confirm-verify', version: 1, nodes, edges: chainEdges(nodes) };
  }
  const n1 = agentNode('codex', crypto.randomUUID(), '实现需求并运行单元测试。', true);
  const n2 = agentNode('claude', crypto.randomUUID(), '只读审查架构与边界条件。');
  const n3 = agentNode('deepseek', crypto.randomUUID(), '只读审查性能、安全与潜在 Bug。');
  return {
    id: 'parallel-review',
    version: 1,
    nodes: [n1, n2, n3],
    edges: [{ from: n1.id, to: n2.id }, { from: n1.id, to: n3.id }],
  };
}

const blank = () => ({ id: '', version: 1, nodes: [agentNode('claude')], edges: [] as { from: string; to: string }[] });

export function PipelineEditor({ snapshot, workspace, perform }: { snapshot: any; workspace: string; perform: any }) {
  const [list, setList] = useState<any[]>([]);
  const [graph, setGraph] = useState<any>(blank);
  const [saved, setSaved] = useState<any>(null);
  const [selected, setSelected] = useState('');
  const [ws, setWs] = useState(workspace || snapshot.workspaces[0]?.id || '');
  const [prompt, setPrompt] = useState('');
  const [busy, setBusy] = useState(false);
  const [request, setRequest] = useState(() => crypto.randomUUID());

  useEffect(() => {
    let active = true;
    api.pipelines().then((items: any[]) => {
      if (active) setList(items);
    }).catch((e: any) => perform(() => Promise.reject(e)));
    return () => { active = false; };
  }, [perform]);

  useEffect(() => {
    if (!ws && workspace) setWs(workspace);
  }, [workspace, ws]);

  const change = (next: any) => {
    setGraph(next);
    setSaved(null);
    setRequest(crypto.randomUUID());
  };

  const update = (id: string, patch: any) => change({
    ...graph,
    nodes: graph.nodes.map((n: any) => (n.id === id ? { ...n, ...patch } : n)),
  });

  function load(key: string) {
    setSelected(key);
    const item = list.find(g => JSON.stringify([g.id, g.version]) === key);
    setGraph(item ? structuredClone(item) : blank());
    setSaved(item || null);
    setRequest(crypto.randomUUID());
  }

  function applyPreset(kind: 'plan-build-review' | 'build-confirm-verify' | 'parallel-review') {
    const preset = buildPreset(kind);
    setSelected('');
    setGraph(preset);
    setSaved(null);
    setRequest(crypto.randomUUID());
  }

  async function save(): Promise<any | null> {
    const version = Math.max(0, ...list.filter(g => g.id === graph.id.trim()).map(g => g.version)) + 1;
    const next = await perform(() => api.savePipeline({ ...graph, id: graph.id.trim(), version }), '已保存模板版本');
    if (next) {
      setGraph(next);
      setList(prev => [next, ...prev.filter(item => !(item.id === next.id && item.version === next.version))]);
      setSelected(JSON.stringify([next.id, next.version]));
      setSaved(next);
      return next;
    }
    return null;
  }

  async function runTemplate(target: any) {
    const run = await perform(() => api.startPipeline({
      template: { id: target.id, version: target.version },
      workspaceId: ws,
      prompt,
      requestId: request,
    }), '流水线已启动');
    if (run) {
      setPrompt('');
      setRequest(crypto.randomUUID());
    }
  }

  function move(index: number, offset: number) {
    const linear = isLinearChain(graph.nodes, graph.edges);
    const nodes = [...graph.nodes];
    [nodes[index], nodes[index + offset]] = [nodes[index + offset], nodes[index]];
    change({ ...graph, nodes, edges: linear ? chainEdges(nodes) : graph.edges });
  }

  const saveIssue = useMemo(() => {
    if (!graph.id.trim()) return '请先填写模板名称';
    if (!graph.nodes.length) return '请至少添加一个节点';
    if (!graph.nodes.some((n: any) => n.kind === 'agent')) return '至少需要一个 Agent 节点';
    const emptyIdx = graph.nodes.findIndex((n: any) => !(n.instruction ?? n.label)?.trim());
    if (emptyIdx >= 0) return `节点 ${emptyIdx + 1}（${names[graph.nodes[emptyIdx].engine || 'approval']}）尚未填写说明`;
    return '';
  }, [graph]);

  const runIssue = useMemo(() => {
    if (!ws) return '请选择要运行的工程工作区';
    if (!prompt.trim()) return '请输入本次运行的需求说明';
    return '';
  }, [ws, prompt]);

  return <section className="pipeline-editor">
    <div className="pipeline-step-head">
      <span className="pipeline-step-num">1</span>
      <strong>选择模板或套用预设</strong>
      {saved && <span className="pipeline-saved-pill"><CheckCircle2 size={12} />已保存 v{saved.version}</span>}
    </div>
    <header>
      <select aria-label="已保存的模板" value={selected} onChange={e => load(e.target.value)}>
        <option value="">新建模板</option>
        {list.map(g => <option key={JSON.stringify([g.id, g.version])} value={JSON.stringify([g.id, g.version])}>{g.id} · v{g.version}</option>)}
      </select>
      <label className="pipeline-name-field">
        <span>模板名称</span>
        <input maxLength={100} placeholder="例如：plan-build-review" value={graph.id} onChange={e => change({ ...graph, id: e.target.value })} />
      </label>
      <div className="pipeline-presets" role="group" aria-label="快速预设">
        <button type="button" onClick={() => applyPreset('plan-build-review')}>规划→实现→审查</button>
        <button type="button" onClick={() => applyPreset('build-confirm-verify')}>实现→确认→验证</button>
        <button type="button" onClick={() => applyPreset('parallel-review')}>双路并行审查</button>
      </div>
    </header>

    <div className="pipeline-step-head">
      <span className="pipeline-step-num">2</span>
      <strong>编排协作节点（{graph.nodes.length}）</strong>
      <div className="pipeline-step-actions">
        {graph.nodes.length > 1 && (
          <button type="button" onClick={() => change({ ...graph, edges: chainEdges(graph.nodes) })} title="按当前顺序串行连接 1→2→3">
            <Link2 size={13} />串行重连
          </button>
        )}
        <button type="button" onClick={() => {
          const n = agentNode('codex');
          const prev = graph.nodes.at(-1);
          change({ ...graph, nodes: [...graph.nodes, n], edges: prev ? [...graph.edges, { from: prev.id, to: n.id }] : graph.edges });
        }}>
          <Plus size={13} />添加节点
        </button>
      </div>
    </div>

    <PipelineMap
      nodes={graph.nodes}
      edges={graph.edges}
      onSelect={(id: string) => {
        const el = document.getElementById('edit-node-' + id);
        el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        el?.focus();
      }}
    />

    <ol className="graph-nodes">{graph.nodes.map((n: any, i: number) => {
      const isWrite = n.kind === 'agent' && n.policy?.access === 'workspace-write';
      const upstreamCount = graph.edges.filter((e: any) => e.to === n.id).length;
      return <li key={n.id} className={`pipeline-node-card${n.kind === 'approval' ? ' is-approval' : isWrite ? ' is-write' : ''}`}>
        <div className="node-line">
          <GitBranch size={15} />
          <select aria-label={'节点 ' + (i + 1) + ' 类型'} value={n.engine || 'approval'} onChange={e => change({ ...graph, nodes: graph.nodes.map((v: any) => (v.id === n.id ? agentNode(e.target.value, n.id) : v)) })}>
            {Object.entries(names).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
          <span className={`pipeline-role-tag${n.kind === 'approval' ? ' is-approval' : isWrite ? ' is-write' : ''}`}>
            {n.kind === 'approval' ? '人工审批' : isWrite ? '隔离写' : '只读'}
          </span>
          <button type="button" disabled={!i} aria-label="上移" title="上移" onClick={() => move(i, -1)}><ArrowUp size={13} /></button>
          <button type="button" disabled={i === graph.nodes.length - 1} aria-label="下移" title="下移" onClick={() => move(i, 1)}><ArrowDown size={13} /></button>
          <button type="button" disabled={graph.nodes.length <= 1} aria-label="删除节点" title="删除节点" onClick={() => change({ ...graph, nodes: graph.nodes.filter((v: any) => v !== n), edges: graph.edges.filter((e: any) => e.from !== n.id && e.to !== n.id) })}><Trash2 size={13} /></button>
        </div>
        <textarea
          id={'edit-node-' + n.id}
          aria-label={n.kind === 'approval' ? '审批说明' : '节点指令'}
          placeholder={n.kind === 'approval' ? '告诉审核人需要确认什么内容…' : '此节点需要完成什么？'}
          value={n.label ?? n.instruction}
          onChange={e => update(n.id, { [n.kind === 'approval' ? 'label' : 'instruction']: e.target.value })}
        />
        <div className="pipeline-node-meta">
          {n.kind === 'agent' && n.engine !== 'claude' && (
            <label>
              <input
                type="checkbox"
                checked={isWrite}
                onChange={e => update(n.id, { policy: { ...n.policy, access: e.target.checked ? 'workspace-write' : 'read-only', commands: n.engine === 'codex' || e.target.checked ? 'sandboxed' : 'deny' } })}
              />
              允许在独立工作树修改
            </label>
          )}
          {n.kind === 'agent' && n.engine === 'claude' && (
            <span className="muted small-text">Claude 节点当前固定为只读模式</span>
          )}
          {graph.nodes.length > 1 && (
            <details className="pipeline-upstream">
              <summary>上游依赖 · {upstreamCount}</summary>
              <div className="edge-options">{graph.nodes.map((v: any, j: number) => v.id !== n.id && (
                <label key={v.id}>
                  <input
                    type="checkbox"
                    checked={graph.edges.some((e: any) => e.from === v.id && e.to === n.id)}
                    onChange={e => change({
                      ...graph,
                      edges: e.target.checked
                        ? [...graph.edges, { from: v.id, to: n.id }]
                        : graph.edges.filter((edge: any) => edge.from !== v.id || edge.to !== n.id),
                    })}
                  />
                  {j + 1} · {names[v.engine || 'approval']}
                </label>
              ))}</div>
            </details>
          )}
        </div>
      </li>;
    })}</ol>

    <div className="pipeline-step-head">
      <span className="pipeline-step-num">3</span>
      <strong>选择工程并运行</strong>
    </div>
    <footer>
      <select aria-label="流水线工程" value={ws} onChange={e => { setWs(e.target.value); setRequest(crypto.randomUUID()); }}>
        <option value="">选择工程</option>
        {snapshot.workspaces.map((w: any) => <option key={w.id} value={w.id}>{w.name}</option>)}
      </select>
      <textarea aria-label="流水线需求" value={prompt} maxLength={8000} placeholder="输入本次要跑的任务需求（将作为初始上下文传给上游节点）…" onChange={e => { setPrompt(e.target.value); setRequest(crypto.randomUUID()); }} />
      {(saveIssue || runIssue || !saved) && (
        <div className="pipeline-hint" role="status">
          <AlertCircle size={13} />
          <span>{saveIssue || (!saved ? '有未保存的改动：可点「保存并运行」一步到位' : runIssue)}</span>
        </div>
      )}
      <div className="pipeline-footer-actions">
        <button type="button" disabled={busy || Boolean(saveIssue)} onClick={async () => { setBusy(true); try { await save(); } finally { setBusy(false); } }}>
          <Save size={13} />保存新版本
        </button>
        {saved ? (
          <button type="button" className="is-primary" disabled={busy || Boolean(runIssue)} onClick={async () => { setBusy(true); try { await runTemplate(saved); } finally { setBusy(false); } }}>
            <Play size={13} />运行 v{saved.version}
          </button>
        ) : (
          <button type="button" className="is-primary" disabled={busy || Boolean(saveIssue) || Boolean(runIssue)} onClick={async () => {
            setBusy(true);
            try {
              const next = await save();
              if (next) await runTemplate(next);
            } finally {
              setBusy(false);
            }
          }}>
            <Play size={13} />保存并运行
          </button>
        )}
      </div>
    </footer>
  </section>;
}
