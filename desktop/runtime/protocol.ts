import type { Block, StreamOp, Json } from '../../shared/contracts.js'

type Fields = { [key: string]: Json }
const record = (value: unknown): Fields => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Fields : {}
const list = (value: unknown): Fields[] => Array.isArray(value) ? value.map(record) : []
const str = (value: unknown): string => typeof value === 'string' ? value : ''
const display = (value: Json | undefined): string => typeof value === 'string' ? value : JSON.stringify(value ?? '')
const content = (text: string) => ({ text })

/** One instance per attempt. Native item identifiers are scoped by the store to that attempt. */
export class ProtocolStream {
  private opened = new Set<string>()
  private toolInputs = new Map<string, { name: string; input: Json }>()
  private messageId = 'response'
  private textBlocks = new Map<string, string>()
  constructor(private readonly publish: (op: StreamOp) => void) {}

  put(blockId: string, block: Block) {
    this.publish({ op: 'put', blockId, block })
    this.opened.add(blockId)
  }

  private append(id: string, block: Block, delta: unknown) {
    if (typeof delta !== 'string' || !delta) return
    if (!this.opened.has(id)) this.put(id, block)
    this.publish({ op: 'append', blockId: id, text: delta })
  }

  terminal(id: string, text: string) {
    this.append(id, { kind: 'terminal', terminalId: id, stream: 'pty', content: content('') }, text)
  }

  text(id: string, delta: unknown) {
    this.append(id, { kind: 'message', role: 'assistant', content: content('') }, delta)
  }

  private tool(id: string, name: string, input?: Json, output?: Json, failed?: boolean) {
    const previous = this.toolInputs.get(id)
    const call = { name: name || previous?.name || 'tool', input: input ?? previous?.input ?? null }
    this.toolInputs.set(id, call)
    this.put('tool:' + id, { kind: 'tool', callId: id, ...call, ...(output == null ? {} : { output: content(display(output)) }), failed })
  }

  message(id: string, text: string) {
    this.put(id, { kind: 'message', role: 'assistant', content: content(text) })
    let index = 0
    for (const match of text.matchAll(/^`{3}(html|jsx|tsx|react|md|markdown|typescript|javascript|ts|js|python|css|json)\s*\r?\n([\s\S]*?)^`{3}[ \t]*\r?$/gmi)) {
      const lang = match[1].toLowerCase()
      const format = ['jsx', 'tsx', 'react'].includes(lang) ? 'react' : ['md', 'markdown'].includes(lang) ? 'markdown' : lang === 'html' ? 'html' : 'code'
      const artifactId = id + ':artifact:' + index++
      this.put(artifactId, { kind: 'artifact', artifactId, version: 1, format, content: content(match[2]) })
    }
  }

  codex(method: string, params: Fields) {
    if (method === 'turn/diff/updated' && typeof params.diff === 'string') {
      this.put('turn-diff', { kind: 'diff', aggregate: true, path: '本轮补丁', change: 'edited', binary: false, patch: content(params.diff) });
      return;
    }
    if (method === 'item/completed' && ['failed', 'declined'].includes(str(record(params.item).status)) && record(params.item).type === 'fileChange') return;
    const item = record(params.item)
    const id = str(item.id || params.itemId)
    if (!id) return
    if (method === 'item/agentMessage/delta') this.text(id, params.delta)
    if (method === 'item/reasoning/summaryTextDelta') this.append(id + ':summary:' + (params.summaryIndex ?? 0), { kind: 'summary', content: content('') }, params.delta)
    if (method === 'item/commandExecution/outputDelta') {
      this.append(id + ':output', { kind: 'terminal', terminalId: id, stream: 'stdout', content: content('') }, params.delta)
    }
    if (method !== 'item/started' && method !== 'item/completed') return
    if (item.type === 'agentMessage' && method === 'item/completed' && typeof item.text === 'string') this.message(id, item.text)
    if (item.type === 'commandExecution' || item.type === 'mcpToolCall' || item.type === 'dynamicToolCall') {
      this.tool(id, str(item.tool || item.type), item.arguments ?? item.command, item.result ?? item.aggregatedOutput ?? item.error, item.status === 'failed')
    }
    if (item.type === 'fileChange') {
      for (const change of list(item.changes)) {
        const kind = record(change.kind)
        const path = str(change.path)
        if (!path) continue
        const moved = str(kind.move_path || kind.movePath)
        this.put(id + ':' + path, { kind: 'diff', path: moved || path, ...(moved ? { oldPath: path } : {}),
          change: moved ? 'renamed' : kind.type === 'add' ? 'created' : kind.type === 'delete' ? 'removed' : 'edited',
          binary: false, ...(typeof change.diff === 'string' ? { patch: content(change.diff) } : {}) })
      }
    }
  }

  claude(message: Fields) {
    const event = record(message.event)
    const parent = str(message.parent_tool_use_id) || 'root'
    if (message.type === 'stream_event') {
      if (event.type === 'message_start') this.textBlocks.set(parent, str(record(event.message).id) || this.messageId)
      const id = (this.textBlocks.get(parent) || this.messageId) + ':' + (event.index ?? 0)
      const delta = record(event.delta)
      if (delta.type === 'text_delta') this.text(id, delta.text)
    }
    if (message.type !== 'assistant' && message.type !== 'user') return
    const msg = record(message.message)
    for (const [index, part] of list(msg.content).entries()) {
      const id = (str(msg.id) || this.textBlocks.get(parent) || this.messageId) + ':' + index
      if (message.type === 'assistant' && part.type === 'text') this.message(id, str(part.text))
      if (part.type === 'tool_use') this.tool(str(part.id), str(part.name), part.input)
      if (part.type === 'tool_result') this.tool(str(part.tool_use_id), '', undefined, part.content, part.is_error === true)
      if (part.type === 'summary' && typeof part.text === 'string') this.put(id, { kind: 'summary', content: content(part.text) })
    }
  }

  antigravity(message: Fields) {
    if (message.event !== 'step_update') return
    const step = record(message.step_update)
    const id = 'step:' + (step.step_index ?? 0)
    if (step.step_type === 'agent_response') this.text(id, step.text_delta)
    if (step.step_type === 'tool') {
      const info = record(step.tool_info)
      this.tool(id, str(step.tool_name || info.name), info.parameters, info.output ?? info.error, Boolean(info.error))
    }
    if (message.event === 'step_update' && step.step_type === 'artifact') {
      const artifact = record(step.artifact)
      const format = str(artifact.format)
      if ((format === 'code' || format === 'react' || format === 'html' || format === 'markdown') && typeof artifact.content === 'string') {
        this.put(id, { kind: 'artifact', artifactId: str(artifact.id) || id, version: Number(artifact.version) || 1, format, content: content(artifact.content) })
      }
    }
    if (typeof step.summary === 'string') this.put(id + ':summary', { kind: 'summary', content: content(step.summary) })
  }

  opencode(message: Fields) {
    const type = str(message.type)
    const part = record(message.part)
    const partId = str(part.id || message.sessionID) || this.messageId
    if (type === 'text') {
      const text = str(part.text) || str(part.delta)
      if (text) this.text(partId, text)
    } else if (type === 'reasoning') {
      const text = str(part.text) || str(part.delta)
      if (text) this.append(partId + ':summary', { kind: 'summary', content: content('') }, text)
    } else if (type === 'tool_use') {
      const state = record(part.state)
      const callId = str(part.callID || part.id) || partId
      const toolOutput = state.error ?? state.output ?? state.content
      this.tool(callId, str(part.tool || part.name), state.input, toolOutput, state.status === 'error' || Boolean(state.error))
    } else if (type === 'error') {
      const err = record(message.error)
      const text = str(err.message) || str(message.error)
      if (text) this.put(partId + ':error', { kind: 'notice', code: str(err.type) || 'opencode.error', content: content(text) })
    }
  }
}
