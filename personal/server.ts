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
const integrations = { deepseek: !!env.DEEPSEEK_API_KEY, telegram: tg, search: !!env.BRAVE_SEARCH_KEY }
const mime: Record<string, string> = {
  '/': 'text/html',
  '/app.js': 'text/javascript',
  '/app.css': 'text/css',
  '/icon.svg': 'image/svg+xml',
  '/sw.js': 'text/javascript',
  '/manifest.webmanifest': 'application/manifest+json',
}
function state() {
  const tasks = app
    .all('select * from personal_task order by rowid desc limit 100')
    .map((r) => ({ ...r, input: JSON.parse(r.input), result: app.partial.get(r.id) ?? r.result }))
  return {
    tasks,
    integrations,
    config: app.config,
    versions: app.all('select * from personal_config order by id desc limit 10'),
    notes: app.all('select * from personal_note order by rowid desc'),
    files: app.all('select id,name,at,length(data) bytes from personal_file order by rowid desc'),
    schedules: app.all('select * from personal_schedule order by rowid desc'),
    approvals: app.all("select * from personal_approval where status='pending' order by rowid desc"),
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
  repeat: z.enum(['once', 'daily', 'weekly']),
  proactive: z.boolean().default(false),
})
let conversions = 0
async function action(route: string, b: any) {
  switch (route) {
    case 'chat':
      return { id: app.submit(task.parse(b)) }
    case 'tasks':
      if (b.action === 'emergency') {
        app.configure({ ...app.config, paused: true })
        for (const r of app.all("select id from personal_task where status in ('working','queued')"))
          app.control(r.id, 'stop')
      } else app.control(uuid.parse(b.id), z.enum(['stop', 'retry']).parse(b.action))
      break
    case 'settings':
      app.configure(b)
      break
    case 'memory': {
      const n = note.parse(b)
      if (b.id)
        app.run(
          "update personal_note set title=?,body=?,at=? where id=? and kind='memory'",
          n.title,
          n.body,
          now(),
          uuid.parse(b.id),
        )
      else app.run("insert into personal_note values(?,'memory',?,?,?)", randomUUID(), n.title, n.body, now())
      app.log('memory.saved')
      break
    }
    case 'skills':
      app.approval('skill', note.parse(b))
      break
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
      app.approval('schedule', schedule.parse({ due: parsed.due, prompt: parsed.prompt, repeat: parsed.repeat }))
      break
    }
    case 'schedules':
      if (b.action === 'toggle')
        app.run('update personal_schedule set enabled=1-enabled where id=?', uuid.parse(b.id))
      else app.approval('schedule', schedule.parse(b))
      break
    case 'approvals':
      app.approve(uuid.parse(b.id), z.boolean().parse(b.accept))
      break
    case 'delete': {
      const id = uuid.parse(b.id),
        kind = z.enum(['file', 'schedule', 'memory', 'skill']).parse(b.kind)
      const row =
        kind === 'file'
          ? app.one('select name from personal_file where id=?', id)
          : kind === 'schedule'
            ? app.one('select data from personal_schedule where id=?', id)
            : app.one('select title,body from personal_note where id=? and kind=?', id, kind)
      if (!row) throw Error('Missing item')
      app.approval('delete', { kind, id, ...row })
      break
    }
    case 'knowledge': {
      const name = title.parse(b.name).replace(/[\\/\x00-\x1f]/g, '_')
      const kind = extname(name).slice(1).toLowerCase()
      if (!['txt', 'md', 'csv', 'pdf', 'xlsx', 'docx', 'jpg', 'jpeg', 'png'].includes(kind))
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
    "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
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
    if (route !== 'login' && (sessions.get(session) ?? 0) <= Date.now()) return json({ error: 'Sign in' }, 401)
    if (req.method === 'GET') {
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
      sessions.delete(session)
      return json({ ok: true })
    }
    json(await action(route, body))
  } catch (e) {
    json(
      {
        error:
          e instanceof Error &&
          /^(Unsupported|No readable|File too|Document processor|Already handled|Invalid transition)/.test(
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
