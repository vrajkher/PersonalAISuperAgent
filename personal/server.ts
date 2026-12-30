import * as ws from './workspace/gateway.ts'
import * as accounts from './workspace/accounts.ts'
import { saveProfile, getProfile } from './providers/routing.ts'
import { checkRoute, modelKey, release, resolveRoute } from './providers/routing.ts'
import { responses } from './providers/responses.ts'
import { preview } from './agent/office.ts'
import { harnessVersion } from './agent/harness.ts'
import { controlTeam, searchHistory } from './agent/team.ts'
import { endpoints, proposePlugin, discover, grants } from './agent/plugins.ts'
import { adaptiveEnabled, answer, wake } from './agent/adaptive-store.ts'
import { proposeTemplate, receipts } from './agent/adaptive.ts'
import { snapshot } from './operations.ts'
import {
  connect,
  complete,
  googleStatus,
  disconnect,
  requestGoogle,
  deliver,
  source,
  readGoogle,
} from './google.ts'
import { binary } from './agent/harness.ts'
import { sandboxReady } from './agent/tools.ts'
import { Run, signature, validateNote, expire } from './agent/controller.ts'
import { createServer } from 'node:http'
import { readFileSync, mkdirSync } from 'node:fs'
import { join, extname } from 'node:path'
import { homedir } from 'node:os'
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import lock from 'proper-lockfile'
import { z } from 'zod'
import { Personal, task, now, india } from './runtime.ts'
import { convert } from './docs.ts'
import { infer } from './workers.ts'
import { telegram } from './telegram.ts'

process.umask(0o077)
const env = process.env
const home = env.RAJ_HOME || join(homedir(), '.raj-personal')
mkdirSync(home, { recursive: true, mode: 0o700 })
lock.lockSync(home)
const password = env.RAJ_PASSWORD || ''
if (password.length < 16) throw Error('Set RAJ_PASSWORD to at least 16 characters')
const app = new Personal(join(home, 'personal.sqlite'))
const sessions = new Map<string, number>()
const tg = !!(env.TELEGRAM_TOKEN && env.TELEGRAM_OWNER?.match(/^[1-9]\d+$/))
if (tg) void telegram(app, env.TELEGRAM_TOKEN!, env.TELEGRAM_OWNER!)
let sandbox = false
void sandboxReady().then((ok) => {
  sandbox = ok
})
const integrations = {
  harness: !!binary(),
  harnessVersion: harnessVersion(),
  deepseek: !!env.DEEPSEEK_API_KEY,
  telegram: tg,
  search: !!env.BRAVE_SEARCH_KEY,
}
const mime: Record<string, string> = {
  '/': 'text/html',
  '/app.js': 'text/javascript',
  '/app.css': 'text/css',
  '/icon.svg': 'image/svg+xml',
  '/sw.js': 'text/javascript',
  '/manifest.webmanifest': 'application/manifest+json',
}
function state() {
  expire(app)
  const tasks = app
    .all('select * from personal_task order by rowid desc limit 100')
    .map((r) => ({ ...r, input: JSON.parse(r.input), result: app.partial.get(r.id) ?? r.result }))
  return {
    tasks,
    workspace: ws.state(app),
    chatAccounts: app.accounts.list(),
    taskProfiles: app.all(
      "select task,data from ai_profile where task in (select id from personal_schedule union select id from personal_approval where status='pending')",
    ),
    holdsAI: app.all("select * from ai_hold where reason!=''").map((h) => ({
      ...h,
      manager: resolveRoute(app, h.task, '', 'manager'),
      review: resolveRoute(app, h.task, '', 'review'),
    })),
    teamModels: app.all(
      `select a.*,p.role,p.job,(select sum(charged) from personal_usage u where u.task=a.task and u.role='specialist:'||a.n) tokens from ai_assignment a left join agent_plan p on a.task=p.task and a.n=p.n where a.task in (select id from personal_task order by rowid desc limit 100) or a.task in (select task from ai_hold) order by a.n`,
    ),
    adaptiveEnabled: adaptiveEnabled(),
    connectors: endpoints().map(({ name, kind, url }) => ({ name, kind, url })),
    plugins: grants(app).map(({ version, ...g }) => g),
    mail: app.all('select * from team_mail order by seq desc limit 200'),
    holds: app.all('select * from team_hold'),
    priorities: app.all(
      "select j.* from job_priority j join personal_task t on t.id=j.task where t.status='queued'",
    ),
    analytics: app.all(
      'select model,role,sum(charged) tokens,count(*) calls,case when count(usd)=count(*) then sum(usd) end usd from personal_usage where day like ? group by model,role order by tokens desc',
      india().slice(0, 7) + '%',
    ),
    agents: app.all('select * from role_template order by at desc'),
    questions: app.all("select id,task,question from tool_operation where status='question'"),
    roles: app
      .all(
        `select r.*, (select sum(charged) from personal_usage where task=r.task and role='specialist:'||r.n) tokens,
     (select case when count(usd)=count(*) then sum(usd) end from personal_usage where task=r.task and role='specialist:'||r.n) cost
     from role_instance r where task in (select id from personal_task order by rowid desc limit 50) order by rowid desc`,
      )
      .map(({ answer, ...r }) => r),
    tools: app.all(
      'select id,task,worker,turn,tool,purpose,status,approval,at,ended from tool_operation order by rowid desc limit 250',
    ),
    notificationsEnabled: env.TELEGRAM_NOTIFICATIONS === '1',
    notifications: app.all('select * from notification order by rowid desc limit 50'),
    backups: app.all('select * from backup_log order by rowid desc limit 30'),
    backupConfig: {
      enabled: !!env.RAJ_BACKUP_KEY_FILE,
      drive: app.one("select value from personal_kv where id='backup.drive'")?.value,
    },
    integrations: { ...integrations, sandbox, google: googleStatus(app) },
    plans: app.all(
      'select * from agent_plan where task in (select id from personal_task order by rowid desc limit 50) order by rowid desc',
    ),
    leases: app.all('select * from agent_lease'),
    runs: app.all('select * from agent_run order by rowid desc limit 100'),
    workers: app.all(
      'select s.id,task,name,role,parent,status,started,ended,error,m.model from agent_step s left join ai_step m on m.id=s.id order by s.rowid desc limit 300',
    ),
    artifacts: app.all('select * from agent_artifact order by rowid desc limit 300'),
    skills: app.all(
      'select v.*,m.success,m.failure from skill_version v left join skill_metric m on v.id=m.id join personal_note n on n.id=v.id order by version desc',
    ),
    decisions: app.all(
      "select id,action,status,at from personal_approval where status!='pending' order by rowid desc limit 40",
    ),
    config: app.config,
    versions: app.all('select * from personal_config order by id desc limit 10'),
    notes: app.all(
      'select n.*,p.project,p.pinned,p.expires,p.kind category from personal_note n left join agent_profile p on n.id=p.id order by n.rowid desc',
    ),
    files: app.all('select id,name,at,length(data) bytes from personal_file order by rowid desc'),
    schedules: app.all('select * from personal_schedule order by rowid desc'),
    approvals: app.all(
      "select a.*,d.expires,d.digest from personal_approval a join agent_decision d on a.id=d.id where status='pending' order by a.rowid desc",
    ),
    events: app.all('select * from personal_event order by seq desc limit 100'),
    usage: app.all('select * from personal_usage order by rowid desc limit 100'),
    totals: app.all(
      'select day,sum(charged) tokens,sum(usd) usd,count(*)-count(usd) missing from personal_usage where day like ? group by day',
      india().slice(0, 7) + '%',
    ),
    day: india().slice(0, 10),
  }
}
const uuid = z.string().uuid()
const title = z.string().trim().min(1).max(120)
const note = z.object({ title, body: z.string().trim().min(1).max(4000) })
const schedule = task.extend({
  due: z
    .string()
    .regex(/^\d{4}-\d\d-\d\dT\d\d:\d\d$/)
    .refine((s) => new Date(s + 'Z').toISOString().slice(0, 16) === s),
  repeat: z.enum(['once', 'daily', 'weekly', 'custom']),
  everyDays: z.coerce.number().int().min(1).max(365).default(1),
  proactive: z.boolean().default(false),
})
let conversions = 0
async function action(route: string, b: any) {
  switch (route) {
    case 'workspace/status':
      return ws.state(app)
    case 'workspace/tools':
    case 'workspace/accounts':
      return ws.state(app).accounts
    case 'workspace/activity':
      return ws.state(app).activity
    case 'workspace/disconnect':
      return accounts.disconnect(app, uuid.parse(b.id))
    case 'workspace/discover':
      await ws.discover(app, uuid.parse(b.id))
      break
    case 'workspace/poll': {
      if (b.remove) {
        app.run('delete from ws_poll where id=?', uuid.parse(b.remove))
        break
      }
      const spec = ws.pollSpec(app, b)
      const id = randomUUID()
      app.store.atomic(() => {
        saveProfile(app, id, app.config)
        app.run("insert into ws_poll values(?,?,?,'',0)", id, spec.id, JSON.stringify(spec))
      })
      return { id }
    }
    case 'ai/resume':
      release(app, b)
      break
    case 'ai/catalog':
      await app.accounts.catalog(uuid.parse(b.id))
      break
    case 'ai/disconnect':
      return { revoked: await app.accounts.disconnect(uuid.parse(b.id)) }
    case 'ai/test': {
      const model = modelKey.parse(b.model)
      if (!model.startsWith('chatgpt:')) throw Error('Unsupported test')
      checkRoute(app, model)
      await responses(
        app,
        randomUUID(),
        'Connection test',
        model,
        'Answer briefly.',
        'Reply with OK.',
        AbortSignal.timeout(30000),
      )
      break
    }
    case 'integrations/google/disconnect':
      disconnect(app)
      break
    case 'integrations/google/read':
      return { text: await readGoogle(app, source.parse(b), AbortSignal.timeout(90000)) }
    case 'integrations/google/action':
      return { id: requestGoogle(app, b) }
    case 'backups/run':
      if (!env.RAJ_BACKUP_KEY_FILE) throw Error('Unsupported backup configuration')
      void snapshot(app, true).catch(() => app.log('backup.failed'))
      break
    case 'backups/drive': {
      if (b.disable) {
        app.run("delete from personal_kv where id='backup.drive'")
        break
      }
      const email = googleStatus(app).email
      if (!email) throw Error('Google unavailable')
      return {
        id: app.approval('backup-drive', {
          email,
          folder: z
            .string()
            .regex(/^[A-Za-z0-9_-]{1,200}$/)
            .parse(b.folder),
          policy: 'Upload every verified encrypted backup including manual snapshots until disabled',
        }),
      }
    }
    case 'agents/proposals': {
      const { project, ...proposal } = b
      return proposeTemplate(app, task.parse({ prompt: 'Synthetic role trial', project }), proposal)
    }
    case 'history/search':
      return searchHistory(app, b)
    case 'team/control':
      controlTeam(app, b)
      break
    case 'plugins/discover':
      return discover(b.server)
    case 'plugins/propose':
      return proposePlugin(app, b)
    case 'plugins/remove':
      app.run('delete from plugin_grant where plugin=?', uuid.parse(b.id))
      break
    case 'chat':
      if (b.terminal && !sandbox) throw Error('Unsupported sandbox host')
      return {
        id: app.submit(task.parse(b), 'web', {
          ...app.config,
          reviewTeam: b.reviewTeam ?? app.config.reviewTeam,
        }),
      }
    case 'tasks':
      if (b.action === 'emergency') {
        app.configure({ ...app.config, paused: true })
        for (const c of app.trials.values()) c.abort()
        app.run(
          "update personal_approval set status='cancelled' where action in ('google','form','backup-drive','scope','template','plugin') and status in ('pending','approved')",
        )
        for (const r of app.all(
          "select id from personal_task where status in ('working','queued','waiting')",
        ))
          app.control(r.id, 'stop')
      } else app.control(uuid.parse(b.id), z.enum(['stop', 'retry']).parse(b.action))
      break
    case 'settings':
      app.configure(b)
      break
    case 'memory':
    case 'skills': {
      const n = note
        .extend({
          id: uuid.optional(),
          project: z.string().trim().max(100).default(''),
          pinned: z.boolean().default(false),
          expires: z.string().datetime().optional(),
          kind: z.enum(['preference', 'project', 'fact', 'procedure', 'error']).default('preference'),
        })
        .parse(b)
      validateNote(n.title + ' ' + n.body)
      const kind = route === 'memory' ? 'memory' : 'skill'
      const base = n.id
        ? app.one('select at from personal_note where id=? and kind=?', n.id, kind)?.at
        : undefined
      if (n.id && !base) throw Error('Missing item')
      if (kind === 'skill') {
        if (app.trials.size || app.config.paused) throw Error('Skill trial busy or paused')
        const ctrl = new AbortController(),
          q = task.parse({ prompt: 'Skill test' })
        app.trials.set(q.id, ctrl)
        try {
          const trial = await new Run(
            app,
            q,
            AbortSignal.any([ctrl.signal, AbortSignal.timeout(240000)]),
          ).trial(n.title, n.body)
          ctrl.signal.throwIfAborted()
          app.approval(kind, { ...n, base, trial })
        } finally {
          app.trials.delete(q.id)
        }
      } else app.approval(kind, { ...n, base })
      break
    }
    case 'memory/search': {
      const term = title.parse(b.q)
      return app.all(
        "select id,title,body from personal_note where kind='memory' and instr(lower(title||' '||body),lower(?))>0",
        term,
      )
    }
    case 'browser/request': {
      const action = z
        .object({
          url: z.string().url().startsWith('https://').max(2000),
          account: title,
          fields: z.record(z.string().max(100), z.string().max(1000)),
          nonce: uuid,
        })
        .parse(b)
      validateNote(JSON.stringify(action.fields))
      return { id: app.approval('form', action) }
    }
    case 'browser/consume': {
      return app.store.atomic(() => {
        if (app.config.paused) return { status: 'paused' }
        const id = uuid.parse(b.id)
        const r = app.one(
          "select a.*,d.expires,d.digest from personal_approval a join agent_decision d on a.id=d.id where a.id=? and a.action='form'",
          id,
        )
        if (!r || r.expires <= Date.now()) return { status: 'expired' }
        if (r.status !== 'approved') return { status: r.status }
        if (signature('form', r.payload) !== r.digest || JSON.stringify(b.action) !== r.payload)
          throw Error('Approval changed')
        app.run("update personal_approval set status='sending' where id=?", id)
        app.log('form.authorized', id)
        return { status: 'authorized' }
      })
    }
    case 'browser/result': {
      const status = z.enum(['sent', 'unknown']).parse(b.status)
      app.run(
        "update personal_approval set status=? where id=? and action='form' and status='sending'",
        status,
        uuid.parse(b.id),
      )
      break
    }
    case 'plan-schedule': {
      const request = z.string().trim().min(1).max(1500).parse(b.request)
      const result = await infer(
        app,
        randomUUID(),
        'Automation',
        'India time ' +
          india() +
          '. Convert the following request to JSON only. Format {"prompt":"work to perform","due":"YYYY-MM-DDTHH:mm","repeat":"daily"}. Pick the next occurrence. Allowed repeat values once, daily, weekly. If ambiguous return {}. Request: ' +
          JSON.stringify(request),
        AbortSignal.timeout(90000),
      )
      const parsed = JSON.parse(result.replace(/^```(?:json)?|```$/g, '').trim())
      app.approval(
        'schedule',
        schedule.parse({ due: parsed.due, prompt: parsed.prompt, repeat: parsed.repeat }),
      )
      break
    }
    case 'schedules':
      if (b.driveFolder && (!b.spreadsheet || !b.driveAccount || googleStatus(app).email !== b.driveAccount))
        throw Error('Select XLSX and connect Google')
      if (b.terminal && !sandbox) throw Error('Unsupported sandbox host')
      if (b.action !== 'toggle' && ((b.mode === 'quick' && (b.url || b.terminal)) || (b.linked && !b.url)))
        throw Error('Select Agent and specify a URL')
      if (b.action === 'toggle')
        app.run('update personal_schedule set enabled=1-enabled where id=?', uuid.parse(b.id))
      else
        app.approval('schedule', schedule.parse(b), {
          ...app.config,
          reviewTeam: b.reviewTeam ?? app.config.reviewTeam,
        })
      break
    case 'approvals':
      app.approve(uuid.parse(b.id), z.boolean().parse(b.accept))
      if (b.accept) await deliver(app, b.id)
      wake(app)
      break
    case 'delete': {
      const id = uuid.parse(b.id),
        kind = z.enum(['file', 'schedule', 'memory', 'skill']).parse(b.kind)
      const row =
        kind === 'file'
          ? app.one('select name from personal_file where id=?', id)
          : kind === 'schedule'
            ? app.one('select data from personal_schedule where id=?', id)
            : app.one('select title,body,at from personal_note where id=? and kind=?', id, kind)
      if (!row) throw Error('Missing item')
      app.approval('delete', { kind, id, ...row })
      break
    }
    case 'preview': {
      if (conversions >= 2) throw Error('Busy')
      conversions++
      try {
        return await preview(app, uuid.parse(b.id), z.number().int().min(1).max(500).parse(b.page))
      } finally {
        conversions--
      }
    }
    case 'knowledge': {
      const name = title.parse(b.name).replace(/[\\/\x00-\x1f]/g, '_')
      const kind = extname(name).slice(1).toLowerCase()
      if (kind === 'zip') {
        const zip = Buffer.from(z.string().parse(b.data), 'base64')
        if (zip.length > 10485760 || zip.readUInt32LE() !== 0x04034b50) throw Error('Invalid project ZIP')
        return { id: app.file(name, zip, 'Project ZIP. Extract only in the offline sandbox.') }
      }
      if (!['txt', 'md', 'csv', 'pdf', 'xlsx', 'docx', 'pptx', 'jpg', 'jpeg', 'png'].includes(kind))
        throw Error('Unsupported file type')
      const buf = Buffer.from(z.string().parse(b.data), 'base64')
      if (buf.length > 10485760 || conversions >= 2) throw Error('File too large or busy')
      conversions++
      try {
        const body = (await convert(kind, buf)).toString()
        if (!body.trim()) throw Error('No readable text')
        return { id: app.file(name, buf, body) }
      } finally {
        conversions--
      }
    }
    case 'search':
      return app.all(
        `select f.id,f.name,snippet(personal_search,1,'[',']','…',32) excerpt from personal_search join personal_file f on f.id=personal_search.id where personal_search match ? order by rank limit 20`,
        '"' + title.parse(b.q).replaceAll('"', '""') + '"',
      )
    default:
      throw Error('Invalid action')
  }
  return { ok: true }
}
let failures = 0
setInterval(() => {
  failures = 0
  for (const [s, end] of sessions) if (end < Date.now()) sessions.delete(s)
}, 60000)
const server = createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  )
  const json = (data: unknown, code = 200) => {
    res.writeHead(code, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(data))
  }
  try {
    const path = req.url ?? ''
    if (req.method === 'GET' && Object.hasOwn(mime, path)) {
      const buf = readFileSync('dist' + (path === '/' ? '/index.html' : path))
      res.writeHead(200, { 'Content-Type': mime[path] + '; charset=utf-8' })
      res.end(buf)
      return
    }
    if (path === '/healthz') return json({ up: true })
    const route = path.startsWith('/api/personal/') ? path.slice(14) : ''
    const session = req.headers.cookie?.match(/(?:^|; *)raj=([0-9a-f]+)/)?.[1] ?? ''
    if (req.method === 'GET' && path.startsWith('/auth/callback?')) {
      const proof = req.headers.cookie?.match(/(?:^|; *)raj_link=([a-zA-Z0-9_-]+)/)?.[1] ?? ''
      let state = 'failed'
      try {
        await app.accounts.complete(
          new URL(path, 'http://127.0.0.1').searchParams,
          proof,
          (s) => (sessions.get(s) ?? 0) > Date.now(),
        )
        state = 'connected'
      } catch {
        /* Never forward callback parameters, credentials or provider errors. */
      }
      res.writeHead(303, {
        Location: '/#chatgpt-' + state,
        'Referrer-Policy': 'no-referrer',
        'Set-Cookie': 'raj_link=; HttpOnly; SameSite=Lax; Path=/auth/callback; Max-Age=0',
      })
      return res.end()
    }
    if (req.method === 'GET' && route.startsWith('workspace/callback?')) {
      let status = 'failed'
      try {
        const id = await accounts.finish(
          app,
          new URL(path, 'http://localhost').searchParams,
          req.headers.cookie?.match(/(?:^|; *)ws_link=([0-9a-f-]+)/)?.[1] ?? '',
          (s) => (sessions.get(s) ?? 0) > Date.now(),
        )
        status = 'connected'
        void ws.discover(app, id).catch(() => app.log('workspace.discovery.failed', id))
      } catch {
        app.log('workspace.authorization.failed')
      }
      res.writeHead(303, {
        Location: '/#workspace-' + status,
        'Referrer-Policy': 'no-referrer',
        'Set-Cookie': 'ws_link=; HttpOnly; SameSite=Lax; Path=/api/personal/workspace/callback; Max-Age=0',
      })
      return res.end()
    }
    if (route !== 'login' && (sessions.get(session) ?? 0) <= Date.now())
      return json({ error: 'Sign in' }, 401)
    if (req.method === 'GET' && route.startsWith('integrations/google/callback?')) {
      await complete(app, session, new URL(path, 'http://localhost').searchParams)
      res.writeHead(303, { Location: '/', 'Referrer-Policy': 'no-referrer' })
      return res.end()
    }
    if (req.method === 'GET') {
      if (route === 'skills/versions') return json(state().skills)
      if (route === 'browser/sessions')
        return json(app.all("select task,id,status,started,ended from agent_step where role='browser'"))
      const match = /^tasks\/([a-f0-9-]+)\/(plan|steps|artifacts|events|tools)$/.exec(route)
      if (match) {
        const id = uuid.parse(match[1])
        if (match[2] === 'tools') return json(receipts(app, id))
        if (match[2] === 'plan' && app.one('select 1 from adaptive_run where task=?', id))
          return json({
            run: app.one('select revision,criteria from adaptive_run where task=?', id),
            roles: app.all(
              'select id,n,definition,revision,parent,status from role_instance where task=? order by n',
              id,
            ),
          })
        if (match[2] === 'artifacts')
          return json(
            app.all(
              'select f.id,f.name from agent_artifact a join personal_file f on f.id=a.file where a.task=?',
              id,
            ),
          )
        if (match[2] === 'plan')
          return json(
            app.one(
              "select result from agent_step where task=? and role='manager' and status='done' order by rowid desc limit 1",
              id,
            ) ?? {},
          )
        if (match[2] === 'events') {
          res.writeHead(200, { 'Content-Type': 'text/event-stream', 'X-Accel-Buffering': 'no' })
          let cursor = Number(req.headers['last-event-id'] || 0)
          const poll = () => {
            if ((sessions.get(session) ?? 0) <= Date.now()) return res.end()
            for (const e of app.all(
              'select * from personal_event where ref=? and seq>? order by seq limit 100',
              id,
              cursor,
            )) {
              cursor = e.seq
              res.write('id: ' + cursor + '\ndata: ' + JSON.stringify(e) + '\n\n')
            }
            res.write(': alive\n\n')
          }
          poll()
          const timer = setInterval(poll, 2000)
          res.once('close', () => clearInterval(timer))
          return
        }
        return json(app.all('select * from agent_step where task=? order by rowid', id))
      }
      if (route === 'state') return json(state())
      if (route.startsWith('files/')) {
        const file = app.one('select * from personal_file where id=?', uuid.parse(route.slice(6)))
        if (!file) return json({}, 404)
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(file.name),
        })
        res.end(file.data)
        return
      }
      const data = state()
      if (Object.hasOwn(data, route)) return json(data[route as keyof typeof data])
      return json({}, 404)
    }
    if (
      req.method !== 'POST' ||
      req.headers['x-raj'] !== '1' ||
      !req.headers['content-type']?.startsWith('application/json')
    )
      return json({}, 403)
    const chunks = []
    let size = 0
    for await (const chunk of req) {
      size += chunk.length
      if (size > (route === 'knowledge' ? 15e6 : 64000)) return json({ error: 'Request too large' }, 413)
      chunks.push(chunk)
    }
    const body = JSON.parse(Buffer.concat(chunks).toString())
    if (route === 'login') {
      if (failures >= 10) return json({ error: 'Wait one minute' }, 429)
      const value = Buffer.from(String(body.password))
      if (value.length !== Buffer.byteLength(password) || !timingSafeEqual(value, Buffer.from(password))) {
        failures++
        return json({ error: 'Invalid password' }, 401)
      }
      const token = randomBytes(32).toString('hex')
      sessions.set(token, Date.now() + 43200000)
      res.setHeader(
        'Set-Cookie',
        'raj=' +
          token +
          '; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200' +
          (env.COOKIE_SECURE === '1' ? '; Secure' : ''),
      )
      return json({ ok: true })
    }
    if (route === 'logout') {
      app.accounts.cancel(session)
      sessions.delete(session)
      return json({ ok: true })
    }
    if (route === 'workspace/connect' || route === 'workspace/permissions') {
      const { proof, url } = accounts.begin(session, body)
      res.setHeader(
        'Set-Cookie',
        'ws_link=' +
          proof +
          '; HttpOnly; SameSite=Lax; Path=/api/personal/workspace/callback; Max-Age=600' +
          (env.COOKIE_SECURE === '1' ? '; Secure' : ''),
      )
      return json({ url })
    }
    if (route === 'ai/connect') {
      const host = req.headers.host ?? ''
      if (!/^127[.]0[.]0[.]1:[0-9]{1,5}$/.test(host) || req.headers.origin !== 'http://' + host)
        throw Error('ChatGPT sign-in requires http://127.0.0.1:3090 or a local SSH tunnel.')
      const { proof, url } = app.accounts.start(
        session,
        Number(host.split(':')[1]),
        uuid.optional().parse(body.id),
      )
      res.setHeader(
        'Set-Cookie',
        'raj_link=' + proof + '; HttpOnly; SameSite=Lax; Path=/auth/callback; Max-Age=600',
      )
      return json({ url })
    }
    if (route === 'integrations/google/connect') return json(connect(session))
    const reply = /^tasks\/([a-f0-9-]+)\/answer$/.exec(route)
    if (reply) {
      answer(app, uuid.parse(reply[1]), body)
      return json({ ok: true })
    }
    const resume = /^tasks\/([a-f0-9-]+)\/resume$/.exec(route)
    const decision = /^approvals\/([a-f0-9-]+)\/decision$/.exec(route)
    if (resume) return json(await action('tasks', { action: 'retry', id: resume[1] }))
    if (decision) return json(await action('approvals', { id: decision[1], accept: body.accept }))
    if (route === 'system/emergency-stop') return json(await action('tasks', { action: 'emergency' }))
    json(await action(route, body))
  } catch (e) {
    json(
      {
        error:
          e instanceof Error &&
          /^(ChatGPT |Google |Set DEEPSEEK_API_KEY|Harness unavailable|Skill trial|Token budget|Sensitive information|Select Agent|Unsupported|No readable|File too|Document processor|Already handled|Invalid transition)/.test(
            e.message,
          )
            ? e.message
            : 'Invalid request',
      },
      400,
    )
  }
})
server.listen(Number(env.PORT || 3090), env.RAJ_BIND || '127.0.0.1', () =>
  console.log('RAJ personal assistant ready'),
)
setInterval(() => {
  try {
    app.pump()
  } catch {
    app.log('queue.error')
  }
}, 750)

setInterval(() => void snapshot(app).catch(() => app.log('backup.failed')), 60000)

setInterval(
  () =>
    void ws
      .poll(app, (raw: any) => app.submit(task.parse(raw), 'schedule', getProfile(app, raw.watch)))
      .catch(() => app.log('workspace.poll.failed')),
  60000,
)
