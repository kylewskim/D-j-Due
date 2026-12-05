import { config } from '../config'

// Calls go to /api/grok, which the dev server forwards to the xAI API with the key attached
// (see vite.config.ts), so the key never reaches the browser.
//
// Two APIs are wrapped here:
// - chat / chatStream: the legacy chat-completions API (plain text in, text out).
// - respond / runAgent: the Responses API (/v1/responses). Use it for images, JSON schemas,
//   function calling and the built-in web_search / x_search tools.
//   Docs: https://docs.grok.com/developers/tools/overview

let base = ''
/** For scripts run outside the browser: the dev server's origin, e.g. http://localhost:5173. */
export function setGrokBase(origin: string) {
  base = origin.replace(/\/$/, '')
}

async function post(path: string, body: unknown, signal?: AbortSignal): Promise<Response> {
  const res = await fetch(`${base}/api/grok${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal,
    body: JSON.stringify(body),
  })
  if (!res.ok) {
    const text = await res.text()
    let message = text
    try {
      const parsed = JSON.parse(text)
      message = typeof parsed.error === 'string' ? parsed.error : (parsed.error?.message ?? text)
    } catch {
      // keep the raw text
    }
    throw new Error(`Grok request failed (${res.status}): ${message}`)
  }
  return res
}

// ---------------------------------------------------------------------------
// Chat completions (legacy): simple text chat, used by GrokPanel.
// ---------------------------------------------------------------------------

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant'
  content: string
}

export interface ChatOptions {
  model?: string
  temperature?: number
  /** Ask for a JSON object back (the prompt must also mention JSON). */
  json?: boolean
  signal?: AbortSignal
}

function chatRequest(messages: ChatMessage[], opts: ChatOptions, stream: boolean): Promise<Response> {
  return post(
    '/chat/completions',
    {
      model: opts.model ?? config.grokModel,
      messages,
      stream,
      temperature: opts.temperature,
      response_format: opts.json ? { type: 'json_object' } : undefined,
    },
    opts.signal,
  )
}

/** Send a conversation and get the full reply as one string. */
export async function chat(messages: ChatMessage[], opts: ChatOptions = {}): Promise<string> {
  const res = await chatRequest(messages, opts, false)
  const body = await res.json()
  return body.choices?.[0]?.message?.content ?? ''
}

/** Send a conversation and get the reply piece by piece as it is generated. */
export async function* chatStream(messages: ChatMessage[], opts: ChatOptions = {}): AsyncGenerator<string> {
  const res = await chatRequest(messages, opts, true)
  const reader = res.body!.getReader()
  const decoder = new TextDecoder()
  let buffer = ''

  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    const lines = buffer.split('\n')
    buffer = lines.pop() ?? ''
    for (const line of lines) {
      const data = line.startsWith('data:') ? line.slice(5).trim() : ''
      if (!data || data === '[DONE]') continue
      try {
        const delta = JSON.parse(data).choices?.[0]?.delta?.content
        if (delta) yield delta
      } catch {
        // ignore keep-alive or partial lines
      }
    }
  }
}

/** List the model ids your key can use. Handy for picking config.grokModel. */
export async function listModels(): Promise<string[]> {
  const res = await fetch('/api/grok/models')
  if (!res.ok) throw new Error(`Could not list models (${res.status}): ${await res.text()}`)
  const body = await res.json()
  return (body.data ?? []).map((m: { id: string }) => m.id)
}

// ---------------------------------------------------------------------------
// Responses API: images, JSON schema output, function calling, web / X search.
// ---------------------------------------------------------------------------

export type JsonSchema = Record<string, unknown>

/** One piece of a message. Images can be an https URL or a data URL (data:image/png;base64,...). */
export type InputPart =
  | { type: 'input_text'; text: string }
  | { type: 'input_image'; image_url: string; detail?: 'auto' | 'low' | 'high' }
  | { type: 'input_file'; file_id: string }

export interface InputMessage {
  role: 'system' | 'user' | 'assistant'
  content: string | InputPart[]
}

/** A tool call result sent back to Grok, matched to the call by call_id. */
export interface FunctionCallOutput {
  type: 'function_call_output'
  call_id: string
  output: string
}

/** Anything that can go in the `input` list: messages, plus items echoed back from earlier output. */
export type InputItem = InputMessage | FunctionCallOutput | OutputItem

export type Tool =
  | { type: 'function'; name: string; description?: string; parameters: JsonSchema }
  | {
      type: 'web_search'
      /** At most 5. Use either allowed_domains or excluded_domains, not both. */
      allowed_domains?: string[]
      excluded_domains?: string[]
    }
  | {
      type: 'x_search'
      /** Handles without "@", at most 20. Use either allowed or excluded, not both. */
      allowed_x_handles?: string[]
      excluded_x_handles?: string[]
      /** YYYY-MM-DD. to_date is exclusive. */
      from_date?: string
      to_date?: string
      enable_image_understanding?: boolean
    }

export type ToolChoice = 'auto' | 'required' | 'none' | { type: 'function'; name: string }

export interface RespondOptions {
  model?: string
  tools?: Tool[]
  toolChoice?: ToolChoice
  /** Ask for JSON that matches this schema. The reply is parsed into `json`. */
  schema?: { name: string; schema: JsonSchema }
  temperature?: number
  signal?: AbortSignal
}

/** A raw item from the response's `output` list (message, function_call, tool call, reasoning...). */
export interface OutputItem {
  type: string
  [key: string]: unknown
}

export interface FunctionCall {
  callId: string
  name: string
  /** Parsed JSON arguments; {} if they could not be parsed. */
  args: Record<string, unknown>
}

export interface GrokResult<T = unknown> {
  id: string
  /** All text the model wrote, joined. */
  text: string
  /** The text parsed as JSON when a schema was given, otherwise undefined. */
  json?: T
  /** Function calls the model wants us to run. */
  calls: FunctionCall[]
  /** Source URLs returned by web_search / x_search. */
  citations: string[]
  /** The raw output items, to send back on the next turn of a tool loop. */
  output: OutputItem[]
  raw: unknown
}

/** One call to the Responses API. */
export async function respond<T = unknown>(input: string | InputItem[], opts: RespondOptions = {}): Promise<GrokResult<T>> {
  const res = await post(
    '/responses',
    {
      model: opts.model ?? config.grokModel,
      input,
      tools: opts.tools,
      tool_choice: opts.toolChoice,
      temperature: opts.temperature,
      text: opts.schema
        ? { format: { type: 'json_schema', name: opts.schema.name, schema: opts.schema.schema, strict: true } }
        : undefined,
    },
    opts.signal,
  )
  const body = await res.json()
  return parseResult<T>(body, Boolean(opts.schema))
}

function parseResult<T>(body: Record<string, unknown>, wantJson: boolean): GrokResult<T> {
  const output = (Array.isArray(body.output) ? body.output : []) as OutputItem[]
  const texts: string[] = []
  const calls: FunctionCall[] = []
  const citations = new Set<string>()

  for (const item of output) {
    if (item.type === 'message' && Array.isArray(item.content)) {
      for (const part of item.content as Record<string, unknown>[]) {
        if (typeof part.text === 'string') texts.push(part.text)
        for (const a of (part.annotations ?? []) as Record<string, unknown>[]) {
          if (typeof a.url === 'string') citations.add(a.url)
        }
      }
    }
    if (item.type === 'function_call') {
      let args: Record<string, unknown> = {}
      try {
        args = JSON.parse(String(item.arguments ?? '{}'))
      } catch {
        // leave args empty; the handler can report the problem back to the model
      }
      calls.push({ callId: String(item.call_id ?? item.id ?? ''), name: String(item.name ?? ''), args })
    }
  }
  for (const c of (body.citations ?? []) as unknown[]) {
    if (typeof c === 'string') citations.add(c)
    else if (c && typeof (c as { url?: unknown }).url === 'string') citations.add((c as { url: string }).url)
  }

  const text = texts.length ? texts.join('\n') : typeof body.output_text === 'string' ? body.output_text : ''
  let json: T | undefined
  if (wantJson && text) {
    try {
      json = JSON.parse(text) as T
    } catch {
      // the caller sees json === undefined and can show `text`
    }
  }
  return { id: String(body.id ?? ''), text, json, calls, citations: [...citations], output, raw: body }
}

/** A function Grok may call, with the code that runs it. */
export interface AgentTool {
  name: string
  description: string
  parameters: JsonSchema
  /** Return anything JSON-serializable; it is sent back to Grok as the call's output. */
  run: (args: Record<string, unknown>) => unknown | Promise<unknown>
}

export interface AgentStep {
  call: FunctionCall
  result: unknown
}

/**
 * Tool loop: Grok calls our functions until it writes a final answer (or maxTurns is reached).
 * Built-in tools (web_search, x_search) can be passed in opts.tools and run on xAI's side.
 * `onStep` fires after each function runs, so the UI can show the agent's work as it happens.
 */
export async function runAgent<T = unknown>(
  input: string | InputItem[],
  tools: AgentTool[],
  opts: RespondOptions & {
    maxTurns?: number
    onStep?: (step: AgentStep) => void
    /** Tool choice for the first turn only, e.g. 'required' so Grok looks things up before answering. */
    firstTurnToolChoice?: ToolChoice
  } = {},
): Promise<GrokResult<T> & { steps: AgentStep[] }> {
  const byName = new Map(tools.map((t) => [t.name, t]))
  const toolDefs: Tool[] = [
    ...tools.map((t) => ({ type: 'function' as const, name: t.name, description: t.description, parameters: t.parameters })),
    ...(opts.tools ?? []),
  ]
  let items: InputItem[] = typeof input === 'string' ? [{ role: 'user', content: input }] : [...input]
  const steps: AgentStep[] = []

  for (let turn = 0; turn < (opts.maxTurns ?? 8); turn++) {
    const toolChoice = turn === 0 && opts.firstTurnToolChoice ? opts.firstTurnToolChoice : opts.toolChoice
    const result = await respond<T>(items, { ...opts, tools: toolDefs, toolChoice })
    if (!result.calls.length) return { ...result, steps }

    const outputs: FunctionCallOutput[] = []
    for (const call of result.calls) {
      const tool = byName.get(call.name)
      let value: unknown
      try {
        value = tool ? await tool.run(call.args) : { error: `Unknown tool: ${call.name}` }
      } catch (e) {
        value = { error: (e as Error).message }
      }
      const step = { call, result: value }
      steps.push(step)
      opts.onStep?.(step)
      outputs.push({ type: 'function_call_output', call_id: call.callId, output: JSON.stringify(value) })
    }
    items = [...items, ...result.output, ...outputs]
  }
  throw new Error(`Grok agent stopped after ${opts.maxTurns ?? 8} turns without a final answer.`)
}
