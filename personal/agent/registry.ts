import * as workspace from '../workspace/gateway.ts'
import { call } from '../workspace/services.ts'
import { formats, report, attachment, type Format } from './office.ts'
import { z } from 'zod'
import { existsSync } from 'node:fs'
import { convert } from '../docs.ts'
import { googleStatus, readGoogle, requestGoogle } from '../google.ts'
import { search } from '../workers.ts'
import type { Input, Personal } from '../runtime.ts'
import { artifact, browse, sandbox, sandboxReady } from './tools.ts'
import { preferences } from './controller.ts'
import { files, policy, hash } from './adaptive-store.ts'

export type Context = { app: Personal; q: Input; worker: string; signal: AbortSignal }
type Effect = 'remote' | 'local' | 'network' | 'sandbox' | 'approval'
const empty = z.object({}).strict(),
  text = z.string().trim().min(1).max(16000)
const key = z.string().regex(/^[\w-]{1,200}$/)
type Entry = {
  version: number
  effect: Effect
  usage: string
  schema: z.ZodType
  deadline: number
  available: (ctx: Context) => boolean
  execute: (ctx: Context, args: any, id: string) => Promise<string>
  scope?: (ctx: Context, args: any) => boolean
}
export const registry = new Map<string, Entry>()
function register<S extends z.ZodType>(
  name: string,
  usage: string,
  effect: Effect,
  schema: S,
  available: Entry['available'],
  execute: (ctx: Context, args: z.infer<S>, id: string) => Promise<string>,
  scope?: Entry['scope'],
) {
  if (registry.has(name)) throw Error('Duplicate tool')
  registry.set(name, {
    usage,
    effect,
    schema,
    available,
    execute,
    scope,
    version: 1,
    deadline: effect === 'sandbox' ? 135000 : effect === 'network' ? 175000 : 90000,
  })
}
export const outputSchema = z.string().max(24000)
export const denied = () => {
  throw Error('Permission denied')
}
register(
  'document.read',
  'Read attached text {source:"source-1",page?:number}',
  'local',
  z
    .object({ source: z.string().regex(/^source-[1-6]$/), page: z.number().int().positive().optional() })
    .strict(),
  ({ q }) => files(q).length > 0,
  async ({ app, q }, a) => {
    const f = policy(app, q).sources.find((s: any) => s.handle === a.source)
    if (!f || /\.zip$/i.test(f.name)) return denied()
    const body: string = app.one('select body from personal_search where id=?', f.id)?.body || ''
    const data = a.page
      ? body.split(/(?=^Page \d+ )/m).find((x) => x.startsWith('Page ' + a.page + ' '))
      : body
    if (!data?.trim()) throw Error('Unreadable')
    return data.slice(0, 16000)
  },
)
register(
  'memory.lookup',
  'Read applicable project preferences {}',
  'local',
  empty,
  ({ q }) => !q.private,
  async ({ app, q }) => JSON.stringify(preferences(app, q)).slice(0, 4000),
)
register(
  'skill.load',
  'Read selected approved skill {}',
  'local',
  empty,
  ({ q }) => !!q.skill,
  async ({ app, q }) =>
    app.one("select body from personal_note where kind='skill' and id=?", q.skill)?.body ?? denied(),
)
const hints = {
  xlsx: 'Use a Markdown table with header. Numeric cells and =SUM(B2:B4), COUNT, MIN, MAX, AVERAGE over earlier rows supported.',
  pdf: 'Create a PDF report.',
  docx: 'Create Word with # headings and - bullets.',
  pptx: 'Create 1-25 slides separated by a line of three dashes. Each slide has title then 1-7 short lines, max 850 characters.',
}
for (const kind of Object.keys(formats) as Format[]) {
  register(
    kind + '.create',
    hints[kind] + ' {body:string}',
    'local',
    z.object({ body: text }).strict(),
    () => true,
    async ({ app, q, signal }, a, id) => report(app, q, signal, id, kind, a.body),
  )
}
const handle = z.string().regex(/^source-[1-6]$/)
register(
  'document.convert',
  'Convert selected text into PDF, DOCX, XLSX or PPTX {source,format}. Layout is rebuilt.',
  'local',
  z.object({ source: handle, format: z.enum(['pdf', 'docx', 'xlsx', 'pptx']) }).strict(),
  ({ q }) => files(q).length > 0,
  async ({ app, q, signal }, a, id) => {
    const f = attachment(app, q, a.source)
    if (!f.body.trim() || f.body.length > 32000 || /\.zip$/i.test(f.name)) return denied()
    return report(app, q, signal, id, a.format, f.body)
  },
)
register(
  'docx.edit',
  'Edit Word text in a new document using literal replacements {source,find,replace}. Formatting rebuilt.',
  'local',
  z.object({ source: handle, find: text.max(500), replace: z.string().max(1000) }).strict(),
  ({ q }) => files(q).length > 0,
  async ({ app, q, signal }, a, id) => {
    const f = attachment(app, q, a.source)
    if (!/\.docx$/i.test(f.name) || !f.body.includes(a.find) || f.body.length > 32000) return denied()
    const result = f.body.replaceAll(a.find, () => a.replace)
    if (result.length > 64000) return denied()
    return report(app, q, signal, id, 'docx', result)
  },
)
register(
  'image.inspect',
  'Analyze screenshot text and position, size and colors. {source,page?} for PNG, JPEG or PDF.',
  'local',
  z.object({ source: handle, page: z.number().int().positive().max(500).default(1) }).strict(),
  ({ q }) => files(q).length > 0,
  async ({ app, q }, a) => {
    const f = attachment(app, q, a.source)
    if (!/\.(jpe?g|png|pdf)$/i.test(f.name)) return denied()
    const data = /\.pdf$/i.test(f.name) ? await convert('preview-' + a.page, f.data) : f.data
    return (await convert('inspect', data)).toString().slice(0, 16000)
  },
)
register(
  'web.search',
  'Public search {query?:string}, default uses owner prompt. A changed query requires approval.',
  'network',
  z.object({ query: text.max(400).optional() }).strict(),
  ({ q }) => q.research && !!process.env.BRAVE_SEARCH_KEY,
  async ({ signal, q }, a) => search(a.query ?? q.prompt.slice(0, 400), signal, true),
  ({ q }, a) => !!a.query && a.query !== q.prompt.slice(0, 400),
)
register(
  'web.read',
  'Read selected public URL or a returned search link {url:string}',
  'network',
  z.object({ url: z.string().url().startsWith('https://').max(2000) }).strict(),
  ({ q }) => !!(q.url || q.research) && existsSync(process.env.RAJ_BROWSER_PYTHON || '.venv/bin/python'),
  async ({ app, q, worker, signal }, a) => {
    const urls = app.all(
      "select output from tool_operation where worker=? and tool='web.search' and status='succeeded'",
      worker,
    )
    if (q.url !== a.url && !urls.some((r) => JSON.parse(r.output).some((link: any) => link.url === a.url)))
      return denied()
    return browse(app, { ...q, url: a.url, linked: q.linked && q.url === a.url }, signal)
  },
)
for (const [tool, service] of Object.entries({
  'gmail.search': 'gmail',
  'calendar.list': 'calendar',
  'drive.search': 'drive',
  'drive.read': 'file',
})) {
  register(
    tool,
    'Read authorized Google source {query?:string}. Changing query requires approval.',
    'network',
    z.object({ query: text.max(300).optional() }).strict(),
    ({ app, q }) => q.google?.service === service && googleStatus(app).email === q.google?.email,
    async ({ app, q, signal }, a) =>
      readGoogle(app, { ...q.google!, query: a.query ?? q.google!.query }, signal),
    ({ q }, a) => !!a.query && a.query !== q.google?.query,
  )
}
for (const kind of ['python', 'terminal']) {
  register(
    kind + '.run',
    kind === 'python'
      ? 'Offline Python {code:string}, print output'
      : 'Offline bash {code:string,tests:string}',
    'sandbox',
    z.object({ code: text, tests: text.optional() }).strict(),
    ({ q }) => q.terminal && process.env.RAJ_SANDBOX === '1',
    async ({ app, q, signal }, a, id) => {
      if (!(await sandboxReady())) return denied()
      const project = q.file
        ? app.one("select data from personal_file where id=? and lower(name) like '%.zip'", q.file)
        : null
      const script =
        kind === 'python'
          ? 'python3 -I -c "$(printf %s ' + Buffer.from(a.code).toString('base64') + ' | base64 -d)"'
          : a.code
      if (kind === 'terminal' && !a.tests) return denied()
      const r = await sandbox(
        script,
        project ? Buffer.from(project.data).toString('base64') : '',
        signal,
        a.tests ?? 'true',
      )
      signal.throwIfAborted()
      const links: string[] = []
      if (!r.exit && r.zip) {
        links.push(
          artifact(app, q.id, 'Project-' + id.slice(0, 8) + '.zip', Buffer.from(r.zip, 'base64'), 'Project'),
        )
        links.push(artifact(app, q.id, 'Changes-' + id.slice(0, 8) + '.diff', Buffer.from(r.diff), r.diff))
      }
      return JSON.stringify({ exit: r.exit, output: r.output.slice(-10000), artifacts: links })
    },
  )
}
const mail = z.object({ to: z.string().email(), subject: text.max(250), body: text }).strict()
const event = z
  .object({ subject: text.max(250), start: z.string().datetime(), end: z.string().datetime() })
  .strict()
const writes: [string, string, string, z.ZodType<Record<string, string | undefined>>][] = [
  ['gmail.send', 'send', '{to,subject,body}', mail],
  ['gmail.draft', 'draft', '{to,subject,body}', mail],
  [
    'drive.upload',
    'upload',
    '{file:taskArtifactId,folder?:id}',
    z.object({ file: z.string().uuid(), folder: key.optional() }).strict(),
  ],
  [
    'drive.share',
    'share',
    '{file:selectedDriveFileId,to:email}',
    z.object({ file: key, to: z.string().email() }).strict(),
  ],
  ['calendar.create', 'event', '{subject,start,end} ISO UTC', event],
  ['calendar.update', 'event', '{subject,start,end,eventId} ISO UTC', event.extend({ eventId: key })],
]
for (const [tool, type, usage, schema] of writes) {
  register(
    tool,
    'Owner approval required ' + usage,
    'approval',
    schema,
    ({ app, q }) => !!q.scope?.writes && googleStatus(app).email === q.scope.writes,
    async ({ app, q, worker }, a, id) => {
      if (
        type === 'upload' &&
        !app.one('select file from agent_artifact where task=? and file=?', q.id, a.file)
      )
        return denied()
      if (
        type === 'share' &&
        (q.google?.service !== 'file' || q.google.query !== a.file || q.google.email !== q.scope?.writes)
      )
        return denied()
      if (type === 'upload' && q.driveFolder && a.folder !== q.driveFolder) return denied()
      return requestGoogle(
        app,
        { ...a, type },
        { task: q.id, worker, operation: id, tool, version: 1, inputHash: hash(a) },
      )
    },
  )
}
export function catalog(ctx: Context) {
  return Object.fromEntries([...registry].filter(([, v]) => v.available(ctx)).map(([k, v]) => [k, v.usage]))
}

import { chosen, invoke, pluginCall } from './plugins.ts'
register(
  'plugin.call',
  'Propose a selected connector call {grant:allowedId,args:object}. Every request needs owner approval.',
  'remote',
  pluginCall,
  ({ app, q }) => chosen(app, q).length > 0,
  ({ app, q, signal }, a, id) => invoke(app, q, signal, id, a),
  () => true,
)
register(
  'web.tables',
  'Extract rows and columns from the owner URL {}',
  'network',
  empty,
  ({ q }) => !!q.url,
  ({ app, q, signal }) => browse(app, q, signal, false, true),
)

register(
  'web.follow',
  'Follow a same-origin link in candidates from web.read or web.follow after approval {url}',
  'network',
  z.object({ url: z.string().url().startsWith('https://').max(500) }).strict(),
  ({ q }) => !!q.url,
  async ({ app, q, worker, signal }, a) => {
    if (!q.url || new URL(q.url).origin !== new URL(a.url).origin) return denied()
    const links = app.all(
      "select output from tool_operation where worker=? and tool in ('web.read','web.follow') and status='succeeded'",
      worker,
    )
    if (!links.some((r) => JSON.parse(r.output).candidates?.includes(a.url))) return denied()
    return browse(app, { ...q, url: a.url, linked: false }, signal, false, false, true)
  },
  () => true,
)

register(
  'workspace.call',
  'Call a listed Google Workspace tool {tool:exactQualifiedName,args:object}. Identity is set by the controller. Writes require owner approval.',
  'remote',
  call,
  ({ app, q, worker }) => workspace.selected(app, q, worker).length > 0,
  ({ app, q, worker, signal }, args, id) => workspace.invoke(app, q, worker, id, args, signal),
  ({ app, q, worker }, args) =>
    workspace.selected(app, q, worker).find((t) => t.tool === args.tool)?.mode !== 'read',
)
