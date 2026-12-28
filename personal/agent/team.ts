import { z } from 'zod'
import type { Personal, Input, Row } from '../runtime.ts'
import { hash, wake } from './adaptive-store.ts'

export function installTeam(app: Personal) {
  app.store.db.exec(`
 create table if not exists team_mail(seq integer primary key, task text, sender integer, recipient integer, body text, kind text, at integer, seen integer, unique(task,sender,recipient,kind,body));
 create index if not exists team_inbox on team_mail(task,recipient,seen);
 create table if not exists paused_turn(worker text primary key, turn integer, decision text, delivered integer);
 create table if not exists team_hold(task text, n integer, primary key(task,n));
 create table if not exists plugin_grant(project text, plugin text, digest text, primary key(project,plugin));
 create table if not exists job_priority(task text primary key,rank integer);
 create virtual table if not exists history_index using fts5(id UNINDEXED, project UNINDEXED, prompt, result, tokenize="unicode61 categories 'L* N* M*'");
 create trigger if not exists history_done after update of status on personal_task when new.status='done' and coalesce(json_extract(new.input,'$.private'),0)=0 begin
 insert into history_index values(new.id,coalesce(json_extract(new.input,'$.project'),''),json_extract(new.input,'$.prompt'),new.result);end;
 create trigger if not exists history_delete after delete on personal_task begin delete from history_index where id=old.id; end;
 insert into history_index select id,coalesce(json_extract(input,'$.project'),''),json_extract(input,'$.prompt'),result from personal_task where status='done' and coalesce(json_extract(input,'$.private'),0)=0 and not exists(select 1 from personal_kv where id='history.indexed');
 insert or ignore into personal_kv values('history.indexed','1');
 insert or replace into personal_kv values('personal.schema','5');
 `)
}
export const project = z.string().trim().max(100).default('')
export function searchHistory(app: Personal, raw: unknown) {
  const b = z.object({ project, q: z.string().trim().min(1).max(120) }).parse(raw)
  return app.all(
    `select id,project,substr(prompt,1,300) prompt,snippet(history_index,3,'[',']','…',55) excerpt from history_index where history_index match ? and project=? order by rank,rowid desc limit 30`,
    '"' + b.q.replaceAll('"', '""') + '"',
    b.project,
  )
}
export function prior(app: Personal, q: Input) {
  if (!q.scope?.prior) return
  const row = app.one(
    "select result,json_extract(input,'$.prompt') prompt from personal_task where id=? and status='done' and coalesce(json_extract(input,'$.private'),0)=0 and coalesce(json_extract(input,'$.project'),'')=?",
    q.scope.prior,
    q.project,
  )
  if (!row || q.private) throw Error('History unavailable')
  return { id: q.scope.prior, prompt: row.prompt.slice(0, 1000), answer: row.result.slice(0, 6000) }
}
export function held(app: Personal, task: string, n: number) {
  return !!app.one('select 1 from team_hold where task=? and n in (0,?)', task, n)
}
const positive = z.number().int().min(1).max(12)
export const message = z
  .object({ action: z.enum(['message', 'handoff']), to: positive, body: z.string().trim().min(1).max(1200) })
  .strict()
export function post(app: Personal, r: Row, turn: number, d: z.infer<typeof message>) {
  const { task, n } = r
  if (n === d.to || !app.one('select 1 from role_instance where task=? and n=?', task, d.to))
    throw Error('Unknown team member')
  if (
    d.action === 'handoff' &&
    app.one("select 1 from team_mail where task=? and sender=? and kind='handoff'", task, n)
  )
    throw Error('Already reassigned')
  if (d.action === 'handoff') {
    const chain = app.one(
      `with recursive hops(n) as (select ? union select m.recipient from team_mail m join hops on hops.n=m.sender where m.kind='handoff' and m.task=?) select 1 from hops where n=?`,
      d.to,
      task,
      n,
    )
    if (chain) throw Error('Circular reassignment')
  }
  app.store.atomic(() => {
    const id = hash([task, r.id, turn, d])
    const delivered = app.run(
      'insert or ignore into team_mail(task,sender,recipient,body,kind,at) values(?,?,?,?,?,?)',
      task,
      n,
      d.to,
      d.body,
      d.action,
      Date.now(),
    ).changes
    app.run(
      'insert into tool_operation(id,task,worker,turn,tool,version,status,at,ended,output) values(?,?,?,?,?,1,?,?,?,?)',
      id,
      task,
      r.id,
      turn,
      'team.' + d.action,
      delivered ? 'succeeded' : 'denied',
      Date.now(),
      Date.now(),
      delivered ? 'Sent to #' + d.to + ': ' + d.body : 'Duplicate message',
    )
    app.log('team.' + d.action, task)
  })
}
export function controlTeam(app: Personal, raw: unknown) {
  const b = z
    .object({
      id: z.string().uuid(),
      action: z.enum(['pause', 'resume', 'priority']),
      n: z.number().int().min(0).max(12).default(0),
      priority: z.enum(['high', 'normal', 'low']).optional(),
    })
    .parse(raw)
  const t = app.one(
    "select * from personal_task where id=? and status in ('queued','working','waiting')",
    b.id,
  )
  if (!t) throw Error('Inactive task')
  if (b.action === 'priority') {
    if (!b.priority || t.status !== 'queued') throw Error('Not queued')
    app.run(
      'insert or replace into job_priority values(?,?)',
      b.id,
      ['high', 'normal', 'low'].indexOf(b.priority),
    )
  } else {
    if (
      !JSON.parse(t.input).adaptive ||
      (b.n && !app.one("select 1 from role_instance where task=? and n=? and status!='done'", b.id, b.n))
    )
      throw Error('Invalid worker')
    if (b.action === 'pause') app.run('insert or ignore into team_hold values(?,?)', b.id, b.n)
    else {
      app.run('delete from team_hold where task=? and n=?', b.id, b.n)
      wake(app)
    }
  }
  app.log('team.' + b.action, b.id)
}
// Keep evidence IDs, figures and page references visible even when older output is shortened.
export function compact(rows: Row[]) {
  const share = Math.floor(20000 / Math.max(1, rows.length))
  let left = 20000
  return rows
    .slice()
    .reverse()
    .map((row, i) => {
      const text = String(row.output ?? ''),
        size = Math.min(left - (rows.length - i - 1) * Math.floor(share / 2), text.length)
      left -= size
      if (size === text.length) return row
      const figures =
        text
          .match(/(?:Page\s+|₹)?[\d૦-૯]+(?:[.,][\d૦-૯]+)*/gi)
          ?.slice(0, 12)
          .join(', ') ?? ''
      return {
        ...row,
        output: text.slice(0, Math.floor(size * 0.55)) + ' … ' + text.slice(-Math.floor(size * 0.25)),
        figures: figures.slice(0, 100),
        truncated: true,
      }
    })
    .reverse()
}
