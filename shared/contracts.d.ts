/** TrioDock 领域契约。主进程验证所有外来数据。日期为 UTC ISO 8601。 */
export type Engine = 'claude' | 'antigravity' | 'codex' | 'opencode' | 'codebuddy' | 'deepseek'
export type ID = string
export type Json = null | string | number | boolean | Json[] | { [key: string]: Json }
export type RunState = 'queued' | 'permission' | 'manual' | 'running' | 'approval' |
  'blocked' | 'gate' | 'skipped' | 'stopping' | 'done' | 'failed' | 'canceled' | 'interrupted'
export type Capability = 'stream' | 'resume' | 'models' | 'effort' | 'tools' |
  'summary' | 'patch' | 'approval' | 'pty' | 'write' | 'command' | 'mcp' |
  'subagents' | 'artifacts' | 'historyRead' | 'nativeRename' | 'nativeArchive'
export type Availability = { state: 'ready' } |
  { state: 'unverified' | 'unavailable' | 'needsSetup'; reason: string }
export interface Model {
  id: string
  label: string
  efforts: readonly string[]
  defaultEffort?: string
}
export interface Runtime<E extends Engine = Engine> {
  engine: E
  profileId: ID
  version: string | null
  availability: Availability
  features: Record<Capability, Availability>
}
export interface Workspace {
  id: ID
  name: string
  canonicalRoot: string | null // null 表示历史工程已解绑
  sharedWith: Engine[]
}
export interface Worktree {
  id: ID
  workspaceId: ID
  root: string
  baseCommit: string
  branch: string | null // detached HEAD
}
export interface NativeRef<E extends Engine = Engine> {
  engine: E
  profileId: ID
  nativeId: string
}
export interface Session {
  id: ID
  workspaceId: ID | null // 未归属的导入会话
  engine: Engine
  native: NativeRef | null
  origin: 'managed' | 'native' | 'import' | 'legacy'
  nativeTitle: string | null
  localTitle: string | null
  pinned: boolean
  hiddenAt: string | null
  parentSessionId: ID | null
  lastReadSeq: number
  createdAt: string
  updatedAt: string
}
export interface Policy {
  access: 'read-only' | 'workspace-write' | 'full-access'
  review: 'request-review' | 'auto' | 'full-access'
  commands: 'deny' | 'sandboxed' | 'unrestricted'
  network: 'deny' | 'allow'
}
export interface Run {
  id: ID
  sessionId: ID
  turnId: ID
  workspaceId: ID
  worktreeId: ID | null
  parentRunId: ID | null
  attempt: number
  state: RunState
  policy: Policy
  modelId?: string
  effort?: string
}
export type TextValue = { text: string } | { blobId: ID; bytes: number }
export type Action =
  | { kind: 'patch'; files: string[]; diff?: TextValue }
  | { kind: 'command'; display: string; cwd: string }
  | { kind: 'tool'; name: string; arguments: Json }
  | { kind: 'workflow-gate'; label: string }
export type Decision = 'approve' | 'reject'
export type Block =
  | { kind: 'message'; role: 'user' | 'assistant'; content: TextValue }
  | { kind: 'summary'; content: TextValue }
  | { kind: 'tool'; callId: ID; name: string; input: Json; output?: TextValue; failed?: boolean }
  | { kind: 'terminal'; terminalId: ID; stream: 'stdout' | 'stderr' | 'pty'; content: TextValue }
  | { kind: 'diff'; aggregate?: boolean; path: string; oldPath?: string; change: 'created' | 'edited' | 'removed' | 'renamed'; patch?: TextValue; before?: string; after?: string; binary: boolean }
  | { kind: 'artifact'; artifactId: ID; version: number; format: 'code' | 'html' | 'react' | 'markdown'; content: TextValue }
  | { kind: 'approval'; requestId: ID; action: Action; state: 'pending' | 'expired' | Decision }
  | { kind: 'handoff'; childRunId: ID; engine: Engine; state: RunState; resultBlockIds: ID[] }
  | { kind: 'notice'; code: string; content: TextValue }
export type StreamOp =
  | { op: 'put'; blockId: ID; block: Block }
  | { op: 'append'; blockId: ID; text: string } // 已创建的消息、摘要或终端块
  | { op: 'seal'; blockId: ID }
  | { op: 'bind'; native: NativeRef; nativeTurnId?: string }
  | { op: 'state'; state: RunState; detail?: string }
export interface TimelineEvent {
  schemaVersion: 1
  id: ID
  seq: number // 主库提交顺序，游标排他
  sourceKey: string // 会话内稳定去重键
  sessionId: ID
  turnId: ID | null
  runId: ID | null // 导入历史可没有 TrioDock 运行
  time: string
  data: StreamOp
}
export interface Turn {
  id: ID
  sessionId: ID
  nativeTurnId: string | null
  ordinal: number
  createdAt: string
}
export interface ContextPacket {
  sourceSessionId: ID
  sourceTurnId: ID
  throughSeq: number
  blockIds: ID[]
  instruction: string
}
export interface StartTurn<E extends Engine> {
  engine: E
  run: Run
  cwd: string // 经过主进程解析的 worktree 或工程根
  text: string
  resume: NativeRef<E> | null
  context?: ContextPacket
}
export interface AdapterEvent {
  sourceKey: string
  data: StreamOp
}
export interface LiveTurn {
  events: AsyncIterable<AdapterEvent>
  decide(requestId: ID, decision: Decision): Promise<void>
  interrupt(): Promise<void>
  close(): Promise<void>
}
export interface Terminal {
  id: ID
  output: AsyncIterable<Uint8Array>
  write(bytes: Uint8Array): Promise<void>
  resize(columns: number, rows: number): Promise<void>
  close(): Promise<void>
}
export interface NativeHeader<E extends Engine> {
  ref: NativeRef<E>
  title: string | null
  cwd: string | null
  revision: string
}
export interface HistoryRecord {
  nativeTurnKey: string
  time: string
  event: AdapterEvent
}
export interface Page<T> { items: T[]; next: string | null }
export type MetadataChange = { kind: 'rename'; title: string } | { kind: 'archive' }
export interface HistoryPort<E extends Engine> {
  list(cursor: string | null, signal: AbortSignal): Promise<Page<NativeHeader<E>>>
  read(ref: NativeRef<E>, cursor: string | null, signal: AbortSignal): Promise<Page<HistoryRecord>>
  apply?(ref: NativeRef<E>, expectedRevision: string, change: MetadataChange): Promise<NativeHeader<E>>
}
export interface EngineAdapter<E extends Engine> {
  readonly engine: E
  probe(signal: AbortSignal): Promise<Runtime<E>>
  listModels?(signal: AbortSignal): Promise<Model[]>
  start(turn: StartTurn<E>, signal: AbortSignal): Promise<LiveTurn>
  history?: HistoryPort<E>
}
export interface CodexAdapter extends EngineAdapter<'codex'> {
  openTerminal?(runId: ID, argv: readonly string[], columns: number, rows: number): Promise<Terminal>
}
export interface ClaudeAdapter extends EngineAdapter<'claude'> {
  inspectDesktopMcp(): Promise<{ name: string; transport: 'stdio' | 'http' | 'unknown' }[]>
}
export interface AntigravityAdapter extends EngineAdapter<'antigravity'> {
  transport: 'stream-json' | 'acp'
}
export interface Delegation {
  requestId: ID
  engine: Engine
  workspaceId: ID
  input: { kind: 'linked'; context: ContextPacket } | { kind: 'standalone'; instruction: string }
  requestedPolicy: Policy
}
export type Principal = { kind: 'user' } |
  { kind: 'client'; engine: Engine } |
  { kind: 'run'; engine: Engine; runId: ID }
export interface Pipeline {
  id: ID
  version: number
  nodes: (
    | { id: ID; kind: 'agent'; engine: Engine; instruction: string; policy: Policy }
    | { id: ID; kind: 'approval'; label: string }
  )[]
  edges: { from: ID; to: ID }[]
}
export interface Orchestrator {
  delegate(principal: Principal, request: Delegation): Promise<{ runId: ID; sessionId: ID }>
  startPipeline(principal: Principal, pipelineId: ID, version: number, workspaceId: ID, context: ContextPacket, requestId: ID): Promise<ID>
  decide(principal: Principal, requestId: ID, decision: Decision): Promise<void>
  cancel(principal: Principal, runId: ID): Promise<void>
}
/** Renderer 只接收可结构化克隆的值。文件通过系统选择器和已验证 ID 寻址。 */
export interface WorkspaceHistoryApi {
  chooseWorkspace(mode: 'create' | 'import'): Promise<Workspace | null>
  activate(workspaceId: ID): Promise<void>
  listSessions(query: { engine?: Engine; workspaceId?: ID; search?: string; cursor?: string }): Promise<Page<Session>>
  replay(sessionId: ID, afterSeq: number, limit: number): Promise<Page<TimelineEvent>>
  onCommitted(listener: (sessionId: ID, throughSeq: number) => void): () => void
  updateLocal(id: ID, patch: { localTitle?: string; pinned?: boolean; hidden?: boolean; lastReadSeq?: number }): Promise<Session>
  exportSession(id: ID, format: 'json' | 'markdown'): Promise<'saved' | 'canceled'>
}
