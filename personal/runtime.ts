import { Store } from '../src/app/store.ts'
import { Engine, key } from '../src/core/index.ts'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { convert } from './docs.ts'
import { execute } from './workers.ts'

export const now = () => new Date().toISOString()
export const india = (ms = Date.now()) => new Date(ms + 19800000).toISOString().slice(0, 16)
const text = z.string().trim().min(1).max(12000)
export const settings = z.object({
  mode: z.enum(['off', 'observe', 'auto']).default('observe'),
  paused: z.boolean().default(false),
  concurrency: z.number().int().min(1).max(4).default(2),
  daily: z.number().int().min(0).default(200000),
  monthly: z.number().int().min(0).default(2000000),
  instructions: z.string().max(3000).default(''),
  model: z.enum(['deepseek-flash', 'deepseek-v4-pro']).default('deepseek-flash'),
})
export const task = z.object({
  id: z
    .string()
    .uuid()
    .default(() => randomUUID()),
  thread: z
    .string()
    .uuid()
    .default(() => randomUUID()),
  prompt: text,
  file: z.string().uuid().optional(),
  skill: z.string().uuid().optional(),
  team: z.boolean().default(false),
  research: z.boolean().default(false),
  pdf: z.boolean().default(false),
})
export type Input = z.infer<typeof task>
export type Row = Record<string, any>
export type Source = 'web' | 'telegram' | 'schedule'
export class Personal {
  store: Store
  engine: Engine
  active = new Map<string, AbortController>()
  partial = new Map<string, string>()
  constructor(path: string) {
    this.store = new Store(path)
    this.store.db.exec(`
    CREATE TABLE IF NOT EXISTS personal_config(id INTEGER PRIMARY KEY, data TEXT, at TEXT);
    CREATE TABLE IF NOT EXISTS personal_task(id TEXT PRIMARY KEY, ticket TEXT UNIQUE, thread TEXT, source TEXT, input TEXT, status TEXT, result TEXT, at TEXT, delivery TEXT DEFAULT '');
    CREATE TABLE IF NOT EXISTS personal_note(id TEXT PRIMARY KEY, kind TEXT, title TEXT, body TEXT, at TEXT);
    CREATE TABLE IF NOT EXISTS personal_file(id TEXT PRIMARY KEY, name TEXT, data BLOB, at TEXT);
    CREATE VIRTUAL TABLE IF NOT EXISTS personal_search USING fts5(id UNINDEXED,body, tokenize='unicode61 categories ''L* N* M*''');
    CREATE TABLE IF NOT EXISTS personal_schedule(id TEXT PRIMARY KEY, data TEXT, due TEXT, enabled INTEGER);
    CREATE TABLE IF NOT EXISTS personal_approval(id TEXT PRIMARY KEY, action TEXT, payload TEXT, status TEXT, at TEXT);
    CREATE TABLE IF NOT EXISTS personal_event(seq INTEGER PRIMARY KEY, at TEXT, kind TEXT, ref TEXT);
    CREATE TABLE IF NOT EXISTS personal_usage(id TEXT PRIMARY KEY,day TEXT,task TEXT,role TEXT,model TEXT, charged INTEGER, input INTEGER, output INTEGER, usd REAL);
    CREATE TABLE IF NOT EXISTS personal_kv(id TEXT PRIMARY KEY,value TEXT);
    UPDATE personal_approval SET status='unknown' WHERE status='sending';
    UPDATE personal_task SET delivery='unknown' WHERE delivery='sending';
   `)
    this.engine = new Engine({
      repo: this.store,
      scope: { scope: () => ({ listened: true, observed: false }) },
      policy: () => ({
        version: 'personal-owner-1',
        paused: false,
        evalTimeoutMs: 60000,
        gate: (t) =>
          t.actor.id === 'owner'
            ? { admissible: true, strength: 'explicit', basis: { via: 'listed' } }
            : { admissible: false, reason: 'Owner only' },
        revalidate: () => true,
        admitsInferred: () => false,
      }),
      assessor: { request() {} },
      executor: { start() {}, deliver() {}, stop() {} },
      outbox: { send() {}, withdraw() {}, status: () => undefined },
      emit: (e) => this.log(e.type, String('ticketId' in e.data ? e.data.ticketId : '')),
    })
    for (const row of this.all("select * from personal_task where status='working'"))
      this.finish(row, 'failed', 'Interrupted. Review before retrying.')
  }
  run(sql: string, ...args: any[]) {
    return this.store.db.prepare(sql).run(...args)
  }
  all(sql: string, ...args: any[]): Row[] {
    return this.store.db.prepare(sql).all(...args)
  }
  one(sql: string, ...args: any[]): Row | undefined {
    return this.store.db.prepare(sql).get(...args)
  }
  log(kind: string, ref = '') {
    this.run('insert into personal_event(at,kind,ref) values(?,?,?)', now(), kind, ref)
  }
  get config() {
    return settings.parse(
      JSON.parse(this.one('select data from personal_config order by id desc limit 1')?.data ?? '{}'),
    )
  }
  configure(data: unknown) {
    this.run('insert into personal_config(data,at) values(?,?)', JSON.stringify(settings.parse(data)), now())
    this.log('settings.saved')
  }
  submit(input: Input, source: Source = 'web') {
    const { id, prompt, thread } = input
    return this.store.atomic(() => {
      const existing = this.one('select * from personal_task where id=?', id)
      if (existing) return existing.id
      const at = now()
      // One execution thread per request. Conversation context is scoped to the source and chat.
      this.engine.receive({
        id,
        source,
        threads: [{ source, id }],
        actor: { source, id: 'owner' },
        human: true,
        at,
        text: prompt,
        channel: { source, thread: id, address: { thread } },
        meta: {},
      })
      const d = this.engine.decide(id, {
        kind: 'accept',
        title: prompt.slice(0, 100),
        scope: 'Private answer and new artifacts only',
        reason: 'Authenticated request',
      })
      if (!d.ticketId) throw Error('Request declined')
      this.run(
        "insert into personal_task(id,ticket,thread,source,input,status,result,at) values(?,?,?,?,?,'queued','',?)",
        id,
        d.ticketId,
        thread,
        source,
        JSON.stringify(input),
        at,
      )
      return id
    })
  }
  control(id: string, action: 'stop' | 'retry') {
    this.store.atomic(() => {
      const row = this.one('select * from personal_task where id=?', id)
      if (!row) throw Error('No such task')
      if (action === 'retry' && row.status === 'failed') {
        this.engine.retryTicket(row.ticket)
        this.run("update personal_task set status='queued',result='',delivery='' where id=?", id)
      } else if (action === 'stop' && ['queued', 'working', 'failed'].includes(row.status)) {
        this.engine.stopTicket(row.ticket)
        this.run("update personal_task set status='stopped' where id=?", id)
        this.active.get(id)?.abort()
      } else throw Error('Invalid transition')
    })
  }
  finish(row: Row, status: 'done' | 'failed', result: string, report?: Buffer) {
    this.store.atomic(() => {
      if (this.one('select status from personal_task where id=?', row.id)?.status !== 'working') return
      this.engine.report(row.ticket, {
        state: status === 'done' ? 'ready' : 'failed',
        summary: result.slice(0, 2000),
      })
      if (report) this.file('Report-' + row.id.slice(0, 8) + '.pdf', report, result, row.id)
      this.run(
        'update personal_task set status=?,result=?,delivery=? where id=?',
        status,
        result,
        row.source === 'telegram' ? 'pending' : '',
        row.id,
      )
    })
  }
  async work(row: Row) {
    const ctrl = new AbortController()
    this.active.set(row.id, ctrl)
    try {
      this.store.atomic(() => {
        const t = this.store.tickets.get(row.ticket)!
        this.engine.assignmentStarted(t.id, t.assignments.at(-1)!.id)
        this.engine.inputsDelivered(t.id, t.assignments.at(-1)!.id, t.undelivered)
        this.engine.inputsRead(
          t.id,
          t.inputs.filter((x) => x.kind === 'trigger').map((x) => x.id),
        )
        this.run("update personal_task set status='working' where id=?", row.id)
      })
      const input = task.parse(JSON.parse(row.input))
      const result = await execute(this, input, row.source, ctrl.signal)
      const pdf = input.pdf ? await convert('report', Buffer.from(result)) : undefined
      this.finish(row, 'done', result, pdf)
    } catch (e) {
      this.finish(row, 'failed', e instanceof Error ? e.message.slice(0, 250) : 'Worker failed')
    } finally {
      this.active.delete(row.id)
      this.partial.delete(row.id)
    }
  }
  pump() {
    const cfg = this.config
    if (cfg.paused) return
    this.due()
    for (const row of this.all(
      "select a.* from personal_task a where a.status='queued' and not exists (select 1 from personal_task b where b.thread=a.thread and b.source=a.source and b.rowid<a.rowid and b.status in ('working','queued')) order by a.rowid limit ?",
      Math.max(0, cfg.concurrency - this.active.size),
    )) {
      if (!this.active.has(row.id)) void this.work(row).catch(() => this.log('worker.error', row.id))
    }
  }
  due(clock = india()) {
    for (const row of this.all('select * from personal_schedule where enabled=1 and due<=?', clock))
      this.store.atomic(() => {
        const spec = JSON.parse(row.data)
        const id = key(row.id, row.due)
        const input = task.parse({ ...spec, id: undefined })
        if (!spec.proactive || this.config.mode === 'auto') {
          this.submit(input, 'schedule')
          this.log('schedule.run ' + row.due, row.id)
        } else if (this.config.mode === 'observe') {
          this.approval('suggest', input)
          this.log('schedule.wouldAccept', id)
        } else this.log('schedule.ignored', id)
        if (row.due < clock) this.log('schedule.late ' + row.due, row.id)
        let next = row.due
        const days = spec.repeat === 'weekly' ? 7 : 1
        if (spec.repeat !== 'once') {
          do {
            next = new Date(Date.parse(next + 'Z') + days * 86400000).toISOString().slice(0, 16)
          } while (next <= clock)
        }
        this.run(
          'update personal_schedule set enabled=?,due=? where id=?',
          Number(spec.repeat !== 'once'),
          next,
          row.id,
        )
      })
  }
  file(name: string, buf: Buffer, body: string, id: string = randomUUID()) {
    this.store.atomic(() => {
      this.run('insert into personal_file values(?,?,?,?)', id, name, buf, now())
      this.run('insert into personal_search values(?,?)', id, body)
    })
    return id
  }
  approval(action: string, payload: unknown) {
    const id = randomUUID()
    this.run("insert into personal_approval values(?,?,?,'pending',?)", id, action, JSON.stringify(payload), now())
    return id
  }
  approve(id: string, accept: boolean) {
    this.store.atomic(() => {
      const row = this.one("select * from personal_approval where id=? and status='pending'", id)
      if (!row) throw Error('Already handled')
      const p = JSON.parse(row.payload)
      if (accept) {
        if (row.action === 'delete') {
          if (p.kind === 'file') {
            this.run('delete from personal_search where id=?', p.id)
            this.run('delete from personal_file where id=?', p.id)
          } else if (p.kind === 'schedule') this.run('delete from personal_schedule where id=?', p.id)
          else this.run('delete from personal_note where id=? and body=?', p.id, p.body)
        } else if (row.action === 'suggest') this.submit(task.parse(p))
        else if (row.action === 'skill')
          this.run("insert into personal_note values(?,'skill',?,?,?)", id, p.title, p.body, now())
        else if (row.action === 'schedule')
          this.run('insert into personal_schedule values(?,?,?,1)', id, row.payload, p.due)
        else throw Error('Unknown action')
      }
      if (row.action === 'delete')
        this.run(
          'update personal_approval set payload=? where id=?',
          JSON.stringify({ id: p.id, kind: p.kind }),
          id,
        )
      this.run('update personal_approval set status=? where id=?', accept ? 'approved' : 'rejected', id)
      this.log(accept ? 'approved' : 'rejected', id)
    })
  }
}
