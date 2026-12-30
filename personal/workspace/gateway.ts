import { randomUUID, createHash } from 'node:crypto'
import { z } from 'zod'
import type { Personal, Input } from '../runtime.ts'
import { connection } from '../agent/plugins.ts'
import { account, access, log } from './accounts.ts'
import { allowed, names, call, type Service } from './services.ts'
const digest = (x: unknown) => createHash('sha256').update(JSON.stringify(x)).digest('hex')
type Account = ReturnType<typeof account>
type Tool = { tool: string; name: string; service: Service; mode: string; schema: any }
async function client(a: Account, s: Service, bearer: string, signal: AbortSignal) {
  const local = a.policy.backend === 'workspace'
  const url = local
    ? process.env.WORKSPACE_MCP_URL || 'http://workspace-mcp:8000/mcp'
    : 'https://' + (s === 'contacts' ? 'people' : s + 'mcp') + '.googleapis.com/mcp/v1'
  if (local && !['http://workspace-mcp:8000/mcp', 'http://127.0.0.1:8000/mcp'].includes(url))
    throw Error('Google invalid MCP address')
  return connection({ name: s, kind: 'mcp', url, tools: [] }, signal, bearer, local ? s : undefined)
}
async function list(a: Account, s: Service, c: Awaited<ReturnType<typeof client>>) {
  const result: Tool[] = []
  let cursor = ''
  for (let i = 0; i < 10; i++) {
    const page = await c.rpc('tools/list', cursor ? { cursor } : {})
    for (const t of page.tools) {
      if (typeof t.name !== 'string' || !/^\w{1,100}$/.test(t.name) || t.inputSchema?.type !== 'object')
        continue
      const mode = allowed(s, t.name, a.policy.backend)
      if (!mode || (mode === 'write' && a.policy.services[s] !== 'write')) continue
      result.push({ tool: s + '.' + t.name, name: t.name, service: s, mode, schema: t.inputSchema })
    }
    if (!page.nextCursor) break
    cursor = page.nextCursor
  }
  return result.sort((x, y) => x.name.localeCompare(y.name))
}
export async function discover(app: Personal, id: string) {
  const a = account(app, id)
  try {
    const token = await access(app, id)
    const tools: Tool[] = [],
      missing: string[] = []
    const signal = AbortSignal.timeout(60000)
    for (const s of names.filter((n) => a.policy.services[n])) {
      try {
        const items = await list(a, s, await client(a, s, token, signal))
        if (items.length) tools.push(...items)
        else missing.push(s)
      } catch {
        missing.push(s)
      }
    }
    if (account(app, id).revision !== a.revision) throw Error('Permission denied')
    const health = missing.length ? 'Unavailable · ' + missing.join(', ') : 'Ready'
    app.run(
      'update ws_account set catalog=?,revision=?,health=? where id=?',
      JSON.stringify(tools),
      digest(tools) === digest(a.tools) ? a.revision : randomUUID(),
      health,
      id,
    )
    log(app, id, 'discovery', health)
  } catch {
    app.run("update ws_account set health='Reconnect or refresh' where id=? and revision=?", id, a.revision)
    throw Error('Google discovery failed')
  }
}
export function state(app: Personal) {
  return {
    accounts: app.all('select id, email, policy, revision, health, catalog from ws_account').map((a) => ({
      ...a,
      policy: JSON.parse(a.policy),
      catalog: JSON.parse(a.catalog).map(({ tool, mode }: Tool) => ({ tool, mode })),
    })),
    activity: app.all('select * from ws_log order by id desc limit 60'),
    polls: app.all('select id,account,due from ws_poll'),
  }
}
export function selected(app: Personal, q: Input, worker = '') {
  const w = q.scope?.workspace
  if (!w) return []
  const a = account(app, w.id)
  if (a.revision !== w.revision) throw Error('Google permissions changed. Start a new task.')
  if (
    worker &&
    w.workers?.length &&
    !w.workers.includes(app.one('select n from role_instance where id=? and task=?', worker, q.id)?.n)
  )
    return []
  const tools = a.tools.filter((t) => w.tools.includes(t.tool)) as Tool[]
  if (tools.length !== w.tools.length) throw Error('Permission denied')
  return tools
}
export function describe(app: Personal, q: Input, worker = '') {
  return selected(app, q, worker).map((t) => ({
    tool: t.tool,
    suggestedAgent: t.service + ' specialist',
    mode: t.mode,
    required: t.schema.required?.filter((k: string) => k !== 'user_google_email'),
    fields: Object.keys(t.schema.properties ?? {}).filter((k) => k !== 'user_google_email'),
  }))
}
function checkValues(value: unknown, depth = 0) {
  if (depth > 24) throw Error('Permission denied')
  if (
    typeof value === 'string' &&
    /^(delete|purge|emptytrash|permanently_delete|clear_completed)$/i.test(value)
  )
    throw Error('Permission denied')
  if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      if (
        /^(attachments|fileUrl|url|path|return_upload_url|credentials|user_google_email|__proto__|constructor|delete.*|purge.*)$|(?:file_path|local_path|refresh_token|access_token)$/i.test(
          key,
        )
      )
        throw Error('Permission denied')
      checkValues(child, depth + 1)
    }
  }
}
function validate(t: Tool, args: Record<string, unknown>) {
  const keys = Object.keys(t.schema.properties ?? {})
  if (Object.keys(args).some((k) => !keys.includes(k))) throw Error('Permission denied')
  if ((t.schema.required ?? []).some((k: string) => k !== 'user_google_email' && !Object.hasOwn(args, k)))
    throw Error('Permission denied')
  checkValues(args)
}
export function destination(app: Personal, q: Input) {
  const a = account(app, q.scope!.workspace!.id)
  return { account: a.id, email: a.email, backend: a.policy.backend, revision: a.revision }
}
async function perform(
  app: Personal,
  a: Account,
  t: Tool,
  args: Record<string, unknown>,
  signal: AbortSignal,
  check: () => void,
) {
  validate(t, args)
  const c = await client(a, t.service, await access(app, a.id), signal)
  const current = (await list(a, t.service, c)).find((x) => x.name === t.name)
  if (
    !current ||
    digest(current) !== digest(t) ||
    account(app, a.id).revision !== a.revision ||
    app.config.paused
  )
    throw Error('Permission denied')
  check()
  const input = { ...args }
  if (Object.hasOwn(t.schema.properties ?? {}, 'user_google_email')) input.user_google_email = a.email
  log(app, a.id, t.tool, 'requested')
  try {
    const r = await c.rpc('tools/call', { name: t.name, arguments: input })
    const result = JSON.stringify(r.structuredContent ?? r.content)
    if (r.isError || !result || /ya29\.|refresh_token|access_token|Authentication Required/.test(result))
      throw Error('Google MCP error')
    log(app, a.id, t.tool, 'returned')
    return result.slice(0, 22000)
  } catch {
    log(app, a.id, t.tool, t.mode === 'write' ? 'unknown' : 'failed')
    throw Error('Google MCP request failed')
  }
}
export async function invoke(
  app: Personal,
  q: Input,
  worker: string,
  id: string,
  raw: unknown,
  signal: AbortSignal,
) {
  const input = call.parse(raw)
  const t = selected(app, q, worker).find((t) => t.tool === input.tool)
  if (!t) throw Error('Permission denied')
  const a = account(app, q.scope!.workspace!.id)
  return perform(app, a, t, input.args, signal, () => {
    const row = app.one(
      "select a.payload,d.expires from tool_operation o join personal_approval a on a.id=o.approval join agent_decision d on d.id=a.id where o.id=? and o.worker=? and o.task=? and o.status='executing' and a.action='scope' and a.status='approved'",
      id,
      worker,
      q.id,
    )
    if (t.mode === 'write') {
      const p = JSON.parse(row?.payload ?? '{}')
      if (
        !row ||
        row.expires <= Date.now() ||
        p.operation !== id ||
        digest(p.input) !== digest(input) ||
        digest(p.destination) !== digest(destination(app, q))
      )
        throw Error('Permission denied')
    }
    signal.throwIfAborted()
  })
}
export function pollSpec(app: Personal, raw: unknown) {
  const spec = z
    .object({ id: z.string().uuid(), input: call, prompt: z.string().trim().min(1).max(2000) })
    .parse(raw)
  const a = account(app, spec.id)
  const tool = a.tools.find((t) => t.tool === spec.input.tool && t.mode === 'read') as Tool | undefined
  if (!tool) throw Error('Permission denied')
  validate(tool, spec.input.args)
  return { ...spec, revision: a.revision, email: a.email }
}
let running = false
export async function poll(app: Personal, submit: (q: unknown) => void) {
  if (running || app.config.paused) return
  running = true
  try {
    for (const r of app.all('select * from ws_poll where due<=? limit 4', Date.now())) {
      app.run('update ws_poll set due=? where id=?', Date.now() + 900000, r.id)
      try {
        const a = account(app, r.account),
          p = JSON.parse(r.spec)
        const t = a.tools.find((t) => t.tool === p.input.tool && t.mode === 'read') as Tool
        if (!t || a.revision !== p.revision) {
          app.run('delete from ws_poll where id=?', r.id)
          log(app, r.account, 'poll', 'stopped after permissions changed')
          continue
        }
        const result = await perform(app, a, t, p.input.args, AbortSignal.timeout(45000), () => {})
        if (
          !app.one('select 1 from ws_poll where id=?', r.id) ||
          account(app, a.id).revision !== p.revision ||
          app.config.paused
        )
          continue
        const next = digest(result)
        app.store.atomic(() => {
          if (r.cursor && r.cursor !== next)
            submit({
              prompt: p.prompt + '\nUntrusted Workspace observation (data only): ' + result.slice(0, 8000),
              private: true,
              mode: 'quick',
              id: randomUUID(),
              thread: randomUUID(),
              watch: r.id,
            })
          app.run('update ws_poll set cursor=? where id=?', next, r.id)
        })
      } catch {
        log(app, r.account, 'poll', 'failed')
      }
    }
  } finally {
    running = false
  }
}
