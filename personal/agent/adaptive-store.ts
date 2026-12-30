import { selection } from '../workspace/services.ts'
import { prior } from './team.ts'
import { createHash, randomUUID } from 'node:crypto'
import type { Input, Personal } from '../runtime.ts'
import { z } from 'zod'

export const hash = (v: unknown) =>
  createHash('sha256')
    .update(
      JSON.stringify(v, (_, value) =>
        value && typeof value === 'object' && !Array.isArray(value)
          ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
          : value,
      ),
    )
    .digest('hex')
export const limits = z.object({
  assignments: z.number().int().min(1).max(12).default(12),
  steps: z.number().int().min(3).max(30).default(30),
  repairs: z.number().int().min(0).max(5).default(5),
  minutes: z.number().int().min(1).max(30).default(30),
  tokens: z.number().int().min(1000).max(100000).default(100000),
})
export const scope = z
  .object({
    workspace: selection.optional(),
    prior: z.string().uuid().optional(),
    plugins: z.array(z.string().uuid()).max(6).optional(),
    files: z.array(z.string().uuid()).max(5).default([]),
    writes: z.string().email().optional(),
    templates: z.array(z.string().uuid()).max(5).default([]),
  })
  .strict()
export const adaptiveEnabled = () => process.env.RAJ_ADAPTIVE !== '0'
export function install(app: Personal) {
  app.store.db.exec(`
 CREATE TABLE IF NOT EXISTS adaptive_run(task TEXT PRIMARY KEY,policy TEXT,revision INTEGER DEFAULT 0,remaining INTEGER,resuming INTEGER DEFAULT 0,criteria TEXT,started INTEGER);
 CREATE TABLE IF NOT EXISTS role_instance(id TEXT PRIMARY KEY,task TEXT,n INTEGER,definition TEXT,revision INTEGER,parent TEXT,status TEXT,answer TEXT, UNIQUE(task,n));
 CREATE TABLE IF NOT EXISTS tool_operation(id TEXT PRIMARY KEY,task TEXT,worker TEXT,turn INTEGER,tool TEXT,version INTEGER,digest TEXT,purpose TEXT,status TEXT,approval TEXT,question TEXT,output TEXT,at INTEGER,ended INTEGER, UNIQUE(worker,turn));
 CREATE INDEX IF NOT EXISTS tool_by_task ON tool_operation(task);
 CREATE INDEX IF NOT EXISTS tool_by_approval ON tool_operation(approval);
 CREATE TABLE IF NOT EXISTS role_template(id TEXT PRIMARY KEY,project TEXT,name TEXT,definition TEXT,version INTEGER,active INTEGER,at INTEGER, UNIQUE(project,name,version));
 CREATE TABLE IF NOT EXISTS role_success(project TEXT,pattern TEXT,task TEXT,PRIMARY KEY(project,pattern,task));
 UPDATE tool_operation SET status='unknown',output='Interrupted operation. Do not repeat.' WHERE status='executing';
 INSERT OR REPLACE INTO personal_kv VALUES('personal.schema','4');
 `)
}
export function files(q: Input) {
  return [...new Set([...(q.file ? [q.file] : []), ...(q.scope?.files ?? [])])]
}
export function resources(app: Personal, q: Input) {
  const sources = files(q).map((id, i) => {
    const f = app.one('select name,data from personal_file where id=?', id)
    if (!f) throw Error('Missing selected document')
    return {
      id,
      handle: 'source-' + (i + 1),
      name: f.name,
      digest: createHash('sha256').update(f.data).digest('hex'),
    }
  })
  const skill = q.skill
    ? app.one("select id,title,body,at from personal_note where id=? and kind='skill'", q.skill)
    : null
  if (q.skill && !skill) throw Error('Missing skill')
  return { sources, skill: skill ? { id: q.skill, digest: hash(skill) } : null }
}
export function admit(app: Personal, q: Input) {
  if (!adaptiveEnabled() || q.mode !== 'super') throw Error('Unsupported adaptive mode')
  const objects = resources(app, q)
  if (q.driveFolder && !q.scope?.writes)
    throw Error('Select Google action proposals to use a Drive destination')
  const library = (q.scope?.templates ?? []).map((id) => {
    const t = app.one(
      'select id,version,definition from role_template where id=? and project=? and active=1',
      id,
      q.project,
    )
    if (!t || q.private) throw Error('Unsupported template')
    return t
  })
  const policy = {
    ...objects,
    history: prior(app, q),
    library,
    limits: app.config.adaptiveLimits,
    scopeHash: hash(q),
  }
  app.run(
    'insert into adaptive_run(task,policy,remaining) values(?,?,?)',
    q.id,
    JSON.stringify(policy),
    policy.limits.minutes * 60000,
  )
}
export function policy(app: Personal, q: Input) {
  const row = app.one('select policy from adaptive_run where task=?', q.id)
  if (!row || !adaptiveEnabled()) throw Error('Adaptive mode disabled')
  const p = JSON.parse(row.policy)
  if (
    p.library.some(
      (t: any) =>
        !app.one('select 1 from role_template where id=? and active=1 and project=?', t.id, q.project),
    )
  )
    throw Error('Template changed. Start a new task.')
  if (JSON.stringify(p.history) !== JSON.stringify(prior(app, q))) throw Error('History changed')
  if (p.scopeHash !== hash(q) || hash(resources(app, q)) !== hash({ sources: p.sources, skill: p.skill }))
    throw Error('Task resources changed. Start a new task.')
  return p
}
export function budget(app: Personal, id: string) {
  const row = app.one('select policy from adaptive_run where task=?', id)
  const max = limits.parse({})
  if (!row) return max
  const original = JSON.parse(row.policy).limits,
    current = app.config.adaptiveLimits
  for (const k of Object.keys(max) as (keyof typeof max)[]) max[k] = Math.min(original[k], current[k])
  return max
}
export class Waiting extends Error {}
export function suspend(app: Personal, id: string, deadline: number) {
  app.store.atomic(() => {
    app.run("update personal_task set status='waiting' where id=? and status='working'", id)
    app.run("update agent_run set phase='waiting',deadline=0 where task=?", id)
    app.run(
      'update adaptive_run set remaining=max(0,?),resuming=1,started=null where task=?',
      deadline - Date.now(),
      id,
    )
  })
}
export function wake(app: Personal) {
  // Approved Google deliveries settle via the authenticated decision route.
  app.run(
    `update tool_operation set status=case a.status when 'sent' then 'succeeded' when 'approved' then 'ready' else a.status end,
 output=case a.status when 'sent' then 'Approved action sent' when 'approved' then tool_operation.output else a.status end,ended=?
 from personal_approval a where tool_operation.approval=a.id and tool_operation.status='awaiting_approval'
 and a.status not in ('pending','sending') and (a.status!='approved' or a.action='scope')`,
    Date.now(),
  )
  app.run(`update personal_task set status='queued' where status='waiting' and not exists(select 1 from ai_hold where task=personal_task.id and reason!='') and not exists(select 1 from team_hold where task=personal_task.id) and not exists
 (select 1 from tool_operation where task=personal_task.id and status in ('awaiting_approval','question'))`)
}
export function answer(app: Personal, id: string, raw: unknown) {
  const b = z
    .object({ question: z.string().uuid(), answer: z.string().trim().min(1).max(2000) })
    .strict()
    .parse(raw)
  if (
    !app.run(
      "update tool_operation set output=?,status='answered',ended=? where id=? and task=? and status='question'",
      b.answer,
      Date.now(),
      b.question,
      id,
    ).changes
  )
    throw Error('Already handled')
  wake(app)
}
export function cancel(app: Personal, id: string) {
  app.run('delete from paused_turn where worker in (select id from role_instance where task=?)', id)
  app.run('delete from team_hold where task=?', id)
  app.run("update role_instance set status='cancelled' where task=? and status in ('working','waiting')", id)
  app.run(
    "update personal_approval set status='cancelled' where status in ('pending','approved') and id in (select approval from tool_operation where task=?)",
    id,
  )
  app.run(
    "update tool_operation set status='cancelled',ended=? where task=? and status in ('question','ready','awaiting_approval')",
    Date.now(),
    id,
  )
  app.run(
    "update agent_plan set status='cancelled' where task=? and status in ('working','waiting','ready')",
    id,
  )
}
export function activate(app: Personal, p: any) {
  const v =
    app.one(
      'select max(version) v from role_template where name=? and project=?',
      p.definition.name,
      p.project,
    )?.v ?? 0
  if (v !== p.base || !p.trial?.reason) throw Error('Template changed')
  app.run('update role_template set active=0 where name=? and project=?', p.definition.name, p.project)
  app.run(
    'insert into role_template values(?,?,?,?,?,1,?)',
    randomUUID(),
    p.project,
    p.definition.name,
    JSON.stringify(p.definition),
    v + 1,
    Date.now(),
  )
}
