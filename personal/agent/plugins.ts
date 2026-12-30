import { workspaceEndpoints, workspaceToken } from '../workspace.ts'
// Operators define fixed endpoints. Owners approve project + tool grants. A grant
// allows proposals only. Every invocation also requires an exact scope decision.
import { z } from 'zod'
import { randomUUID } from 'node:crypto'
import { hash } from './adaptive-store.ts'
import type { Personal, Input, Row } from '../runtime.ts'
import { project } from './team.ts'
const key = z.string().regex(/^[a-zA-Z0-9_.-]{1,80}$/)
const spec = z
  .object({
    name: key,
    kind: z.enum(['mcp', 'json']),
    url: z
      .string()
      .url()
      .refine((value) => {
        const u = new URL(value)
        return u.protocol === 'https:' && !u.username && !u.password && !u.search && !u.hash
      }),
    tokenEnv: z
      .string()
      .regex(/^RAJ_PLUGIN_[A-Z0-9_]+$/)
      .optional(),
    tools: z.array(key).min(1).max(40),
  })
  .strict()
type Spec = z.infer<typeof spec> & { account?: ReturnType<typeof workspaceEndpoints>[number]['account'] }
export function endpoints(home?: string): Spec[] {
  const list = z
    .array(spec)
    .max(24)
    .parse(JSON.parse(process.env.RAJ_CONNECTORS || '[]'))
  if (home) list.push(...workspaceEndpoints(home))
  if (new Set(list.map((s) => s.name)).size !== list.length) throw Error('Duplicate connector')
  return list
}
function server(name: string, home?: string) {
  const s = endpoints(home).find((x) => x.name === name)
  if (!s) throw Error('Permission denied')
  return s
}
function fingerprint(s: Spec) {
  return hash([s, s.tokenEnv ? process.env[s.tokenEnv] : null])
}
async function connection(s: Spec, signal: AbortSignal, home?: string) {
  const token = s.account
    ? await workspaceToken(home!, s.account)
    : s.tokenEnv
      ? process.env[s.tokenEnv]
      : undefined
  if (s.tokenEnv && !token) throw Error('Missing plugin credential')
  let session = '',
    protocol = '2025-06-18'
  async function request(body: Row, notification = false) {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    }
    if (token) headers.Authorization = 'Bearer ' + token
    if (session) headers['Mcp-Session-Id'] = session
    if (s.kind === 'mcp' && body.method !== 'initialize') headers['MCP-Protocol-Version'] = protocol
    const res = await fetch(s.url, {
      method: 'POST',
      headers,
      redirect: 'error',
      signal,
      body: JSON.stringify(body),
    })
    if (!res.ok) throw Error('Plugin unavailable')
    if (notification) {
      await res.body?.cancel()
      return
    }
    if (body.method === 'initialize') session = res.headers.get('mcp-session-id') || ''
    if (!res.body) throw Error('No plugin response')
    const stream = res.headers.get('content-type')?.includes('text/event-stream')
    const decoder = new TextDecoder()
    let text = '',
      size = 0
    const reader = res.body.getReader()
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        size += value.length
        if (size > 256000) throw Error('Plugin response too large')
        text += decoder.decode(value, { stream: true })
        if (stream) {
          const frames = text.split(/\r?\n\r?\n/)
          text = frames.pop()!
          for (const frame of frames) {
            const data = frame
              .split(/\r?\n/)
              .filter((l) => l.startsWith('data:'))
              .map((l) => l.slice(5))
              .join('\n')
            if (!data) continue
            const event = JSON.parse(data)
            if (event.id === body.id) return event
          }
        }
      }
      return JSON.parse(text + decoder.decode())
    } finally {
      await reader.cancel().catch(() => {})
    }
  }
  let seq = 0
  async function rpc(method: string, params: Row) {
    const id = ++seq
    const response = await request({ jsonrpc: '2.0', id, method, params })
    if (response?.jsonrpc !== '2.0' || response.id !== id || response.error || !response.result)
      throw Error('MCP protocol error')
    return response.result
  }
  if (s.kind === 'mcp') {
    const init = await rpc('initialize', {
      protocolVersion: protocol,
      capabilities: {},
      clientInfo: { name: 'raj', version: '5' },
    })
    if (!['2025-11-25', '2025-06-18', '2025-03-26'].includes(init.protocolVersion))
      throw Error('Unsupported MCP version')
    protocol = init.protocolVersion
    await request({ jsonrpc: '2.0', method: 'notifications/initialized' }, true)
  }
  return { request, rpc, redact: (text: string) => (token ? text.replaceAll(token, '[redacted]') : text) }
}
export async function discover(name: string, home?: string) {
  const s = server(key.parse(name), home)
  if (s.kind === 'json')
    return s.tools.map((name) => ({ name, description: 'JSON POST', inputSchema: { type: 'object' } }))
  const { rpc } = await connection(s, AbortSignal.timeout(12000), home)
  const rows: Row[] = []
  let cursor: string | undefined
  for (let i = 0; i < 5; i++) {
    const list = await rpc('tools/list', cursor ? { cursor } : {})
    for (const t of list.tools)
      if (
        s.tools.includes(t.name) &&
        t.inputSchema?.type === 'object' &&
        JSON.stringify(t.inputSchema).length <= (s.account ? 10000 : 4000)
      )
        rows.push({
          name: t.name,
          description: String(t.description || '').slice(0, 300),
          inputSchema: t.inputSchema,
        })
    cursor = list.nextCursor
    if (!cursor) break
  }
  return rows.slice(0, 40)
}
export async function proposePlugin(app: Personal, raw: unknown) {
  const b = z.object({ project, server: key, tool: key }).parse(raw)
  const s = server(b.server, app.home)
  const tool = (await discover(s.name, app.home)).find((t) => t.name === b.tool)
  if (!tool || app.config.paused) throw Error('Unavailable plugin')
  return {
    id: app.approval('plugin', {
      id: randomUUID(),
      project: b.project,
      server: s.name,
      url: s.url,
      tool,
      version: fingerprint(s),
    }),
  }
}
export function activatePlugin(app: Personal, p: Row) {
  const s = server(p.server, app.home)
  if (app.config.paused || p.version !== fingerprint(s) || !s.tools.includes(p.tool.name))
    throw Error('Plugin changed')
  app.run('insert into plugin_grant values(?,?,?)', p.project, p.id, JSON.stringify(p))
}
export function grants(app: Personal) {
  return app
    .all('select digest from plugin_grant')
    .map((r) => JSON.parse(r.digest))
    .filter((g) => endpoints(app.home).some((s) => s.name === g.server && fingerprint(s) === g.version))
}
export function chosen(app: Personal, q: Input) {
  const ids = q.scope?.plugins ?? []
  if (!ids.length) return []
  const chosen = grants(app).filter((g) => ids.includes(g.id) && g.project === q.project)
  if (chosen.length !== ids.length) throw Error('Permission denied')
  return chosen.map(({ id, server, tool, url }) => ({ id, server, tool, url }))
}
export const pluginCall = z
  .object({
    grant: z.string().uuid(),
    args: z.record(z.string().max(100), z.unknown()).refine((a) => JSON.stringify(a).length <= 8000),
  })
  .strict()
export function describe(app: Personal, q: Input, id: string) {
  const g = chosen(app, q).find((t) => t.id === id)
  if (!g) throw Error('Permission denied')
  return { server: g.server, url: g.url, tool: g.tool.name }
}
export async function invoke(
  app: Personal,
  q: Input,
  signal: AbortSignal,
  id: string,
  b: z.infer<typeof pluginCall>,
) {
  const target = describe(app, q, b.grant)
  const s = server(target.server, app.home)
  const c = await connection(s, signal, app.home)
  if (s.account && b.args.user_google_email !== undefined && b.args.user_google_email !== s.account.email)
    throw Error('Permission denied')
  describe(app, q, b.grant)
  if (
    app.config.paused ||
    app.one(
      'select 1 from team_hold h join role_instance r on r.task=h.task join tool_operation o on r.id=o.worker where o.id=? and h.n in (0,r.n)',
      id,
    ) ||
    !app.one(
      `select 1 from tool_operation o join personal_approval a on a.id=o.approval join agent_decision d on d.id=a.id
 where o.id=? and o.task=? and o.status='executing' and a.status='approved' and d.expires>?`,
      id,
      q.id,
      Date.now(),
    )
  )
    throw Error('Permission denied')
  signal.throwIfAborted()
  const response =
    s.kind === 'mcp'
      ? await c.rpc('tools/call', { name: target.tool, arguments: b.args })
      : await c.request({ tool: target.tool, arguments: b.args })
  if (response?.isError) throw Error('Plugin failed')
  const output = JSON.stringify(response)
  return c.redact(output).slice(0, 16000)
}
