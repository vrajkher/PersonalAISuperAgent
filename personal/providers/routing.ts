import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { Personal } from '../runtime.ts'
import { ProviderPause } from './auth.ts'

export const modelKey = z
  .string()
  .regex(/^(?:deepseek-flash|deepseek-v4-pro|chatgpt:[0-9a-f-]{36}:[\w.-]{1,128})$/)
export const choice = z.union([modelKey, z.literal('auto')]).default('auto')
export const routing = z.object({ manager: choice, specialist: choice, review: choice })
export const profile = z.object({
  model: modelKey,
  routing: routing.optional(),
  reviewTeam: z.boolean().optional(),
  legacy: z.boolean().optional(),
})
type Profile = z.infer<typeof profile>
export const isGPT = (m: string) => m.startsWith('chatgpt:')
export class TeamReview extends Error {}
export function installRouting(app: Personal) {
  app.store.db.exec(`
 CREATE INDEX IF NOT EXISTS ai_worker_usage ON personal_usage(task,role);
 CREATE TABLE IF NOT EXISTS ai_profile(task TEXT PRIMARY KEY, data TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS ai_assignment(task TEXT,n INTEGER,parent TEXT,model TEXT,source TEXT,approved INTEGER,digest TEXT,PRIMARY KEY(task,n));
 CREATE TABLE IF NOT EXISTS ai_hold(task TEXT PRIMARY KEY,reason TEXT,remaining INTEGER);
 CREATE TABLE IF NOT EXISTS ai_quick(task TEXT,stage TEXT,signature TEXT,result TEXT,PRIMARY KEY(task,stage));
 CREATE TABLE IF NOT EXISTS ai_step(id TEXT PRIMARY KEY, model TEXT);
 `)
  const legacy = JSON.stringify({ ...profile.parse(app.config), legacy: true })
  for (const table of ['personal_task', 'personal_schedule', 'personal_approval']) {
    const filter =
      table === 'personal_approval'
        ? "where action in ('suggest','schedule') and status='pending'"
        : table === 'personal_task'
          ? "where status not in ('done','stopped')"
          : ''
    app.run('insert or ignore into ai_profile select id,? from ' + table + ' ' + filter, legacy)
  }
}
export function saveProfile(app: Personal, id: string, value: Profile) {
  app.run('insert or ignore into ai_profile values(?,?)', id, JSON.stringify(profile.parse(value)))
}
export function getProfile(app: Personal, id: string): Profile {
  const row = app.one('select data from ai_profile where task=?', id)
  return row ? JSON.parse(row.data) : profile.parse(app.config)
}
function base(cfg: Profile, role: 'manager' | 'review' | 'specialist') {
  const route = cfg.routing?.[role]
  if (route && route !== 'auto') return route
  if (role === 'review' && !isGPT(cfg.model)) return 'deepseek-v4-pro'
  return cfg.model
}
export function assignmentNumber(name: string) {
  return Number(/^(?:adaptive|worker)-(\d+)(?:-|$)/.exec(name)?.[1] ?? 0)
}
export function resolveRoute(app: Personal, task: string, name: string, role: string) {
  const cfg = getProfile(app, task)
  const n = assignmentNumber(name)
  if (n) {
    const r = app.one('select model,approved from ai_assignment where task=? and n=?', task, n)
    if (r && !r.approved) throw new TeamReview()
    if (r) return String(r.model)
  }
  if (role === 'manager' || role === 'review') return base(cfg, role)
  if (role === 'specialist') {
    if (cfg.routing?.specialist && cfg.routing.specialist !== 'auto') return cfg.routing.specialist
    return base(cfg, 'manager')
  }
  if (['code', 'Coding', 'Review'].includes(role) && !isGPT(cfg.model)) return 'deepseek-v4-pro'
  return cfg.model
}
export function checkRoute(app: Personal, model: string) {
  if (!isGPT(model)) {
    if (!process.env.DEEPSEEK_API_KEY) throw Error('Set DEEPSEEK_API_KEY on the server, then retry.')
    return
  }
  const [, id, slug] = model.split(':')
  if (!app.accounts.list().some((a) => a.id === id && a.connected && a.models.some((m) => m.slug === slug)))
    throw new ProviderPause('ChatGPT account or model unavailable. Reconnect or refresh models in Settings.')
}

// Assignment numbers are stable across retries and append-only repair batches.
export function prepareTeam(app: Personal, task: string) {
  const cfg = getProfile(app, task)
  for (const row of app.all(
    `select a.n,a.role,a.job,a.needs,r.parent,r.definition from agent_plan a left join role_instance r
 on r.task=a.task and r.n=a.n where a.task=? order by a.n`,
    task,
  )) {
    const digest = createHash('sha256').update(JSON.stringify(row)).digest('hex')
    const old = app.one('select digest from ai_assignment where task=? and n=?', task, row.n)
    if (old) {
      if (old.digest !== digest) throw Error('Assignment changed. Start a new task to review its model.')
      continue
    }
    const parent = String(row.parent ?? 'manager')
    const inherited = cfg.legacy ? cfg.model : base(cfg, parent.startsWith('review-') ? 'review' : 'manager')
    const override = cfg.routing?.specialist
    let model = inherited,
      source = 'parent'
    if ((!cfg.legacy || row.definition) && override && override !== 'auto') {
      model = override
      source = 'role'
    } else if (
      !cfg.reviewTeam &&
      !isGPT(inherited) &&
      row.definition &&
      JSON.parse(row.definition).requestedTools.some((k: string) =>
        ['terminal.run', 'python.run'].includes(k),
      )
    ) {
      model = 'deepseek-v4-pro'
      source = 'V5 coding'
    }
    app.run(
      'insert into ai_assignment values(?,?,?,?,?,?,?)',
      task,
      row.n,
      parent,
      model,
      source,
      cfg.reviewTeam ? 0 : 1,
      digest,
    )
  }
  if (app.one('select 1 from ai_assignment where task=? and approved=0', task)) throw new TeamReview()
}
export function release(app: Personal, input: unknown) {
  const { id, choices } = z
    .object({
      id: z.string().uuid(),
      choices: z
        .array(
          z.object({
            n: z.number().int().positive(),
            model: choice,
            parent: z.number().int().nonnegative().optional(),
          }),
        )
        .max(12),
    })
    .parse(input)
  app.store.atomic(() => {
    const hold = app.one(
      "select h.* from ai_hold h join personal_task t on t.id=h.task where h.task=? and t.status='waiting'",
      id,
    )
    if (!hold || !hold.reason) throw Error('Invalid transition')
    const cfg = getProfile(app, id)
    const rows = app.all('select * from ai_assignment where task=? and approved=0 order by n', id)
    if (choices.length !== rows.length) throw Error('Invalid transition')
    for (const row of rows) {
      const selected = choices.find((c) => c.n === row.n)
      if (!selected) throw Error('Invalid transition')
      let parent = row.parent
      let model = base(cfg, parent.startsWith('review-') ? 'review' : 'manager')
      if (selected.parent) {
        if (selected.parent >= row.n) throw Error('Invalid transition')
        const previous = app.one(
          'select model from ai_assignment where task=? and n=? and approved=1',
          id,
          selected.parent,
        )
        if (!previous) throw Error('Invalid transition')
        model = previous.model
        parent = 'worker-' + selected.parent
      }
      if (selected.model !== 'auto') model = selected.model
      checkRoute(app, model)
      app.run(
        'update ai_assignment set model=?,parent=?,source=?,approved=1 where task=? and n=?',
        model,
        parent,
        selected.model === 'auto' ? 'parent' : 'owner',
        id,
        row.n,
      )
    }
    if (app.one('select 1 from team_hold where task=?', id)) throw Error('Invalid transition')
    app.run("update ai_hold set reason='' where task=?", id)
    app.run("update personal_task set status='queued',result='' where id=?", id)
    app.log('routing.resume', id)
  })
}
