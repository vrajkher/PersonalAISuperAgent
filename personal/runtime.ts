import { install as installWorkspace } from './workspace/accounts.ts'
import { selected as workspaceSelection } from './workspace/gateway.ts'
import { ChatAccounts, ProviderPause } from './providers/auth.ts'
import {
  modelKey,
  routing,
  TeamReview,
  installRouting,
  getProfile,
  saveProfile,
  type profile,
} from './providers/routing.ts'
import { now, india } from './clock.ts'
export { now, india }
import { activatePlugin, chosen } from './agent/plugins.ts'
import { installTeam } from './agent/team.ts'
import * as v4 from './agent/adaptive-store.ts'
import { operations, notify } from './operations.ts'
import { source as googleSource, requestGoogle, googleStatus } from './google.ts'
import { migrate, transition, propose, signature, expire, validateNote } from './agent/controller.ts'
import { dirname, resolve } from 'node:path'
import { Store } from '../src/app/store.ts'
import { Engine, key } from '../src/core/index.ts'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { convert } from './docs.ts'
import { execute } from './workers.ts'

const text = z.string().trim().min(1).max(12000)
export const settings = z.object({
  mode: z.enum(['off', 'observe', 'auto']).default('observe'),
  paused: z.boolean().default(false),
  adaptiveLimits: v4.limits.default(() => v4.limits.parse({})),
  concurrency: z.number().int().min(1).max(4).default(4),
  daily: z.number().int().min(0).default(200000),
  monthly: z.number().int().min(0).default(2000000),
  instructions: z.string().max(3000).default(''),
  routing: routing.optional(),
  reviewTeam: z.boolean().optional(),
  model: modelKey.default('deepseek-flash'),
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
  adaptive: z.boolean().default(false),
  scope: v4.scope.optional(),
  file: z.string().uuid().optional(),
  skill: z.string().uuid().optional(),
  mode: z.enum(['quick', 'agent', 'super']).default('quick'),
  url: z
    .string()
    .url()
    .max(2000)
    .refine((s) => s.startsWith('https://'))
    .optional(),
  terminal: z.boolean().default(false),
  private: z.boolean().default(false),
  project: z.string().trim().max(100).default(''),
  team: z.boolean().default(false),
  priority: z.enum(['normal', 'high', 'low']).default('normal'),
  google: googleSource.optional(),
  driveFolder: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,200}$/)
    .optional(),
  driveAccount: z.string().email().optional(),
  research: z.boolean().default(false),
  office: z.enum(['docx', 'pptx']).optional(),
  spreadsheet: z.boolean().default(false),
  linked: z.boolean().default(false),
  pdf: z.boolean().default(false),
})
export type Input = z.infer<typeof task>
export type Row = Record<string, any>
export type Source = 'web' | 'telegram' | 'schedule'
export class Personal {
  workerCount = 0
  lessons = new Map<string, string>()
  suggestions = new Map<string, string>()
  drafts = new Map<string, Row>()
  trials = new Map<string, AbortController>()
  chatRequests = 0
  readonly adaptiveChatLeases = new Set<string>()
  accounts: ChatAccounts
  home: string
  store: Store
  engine: Engine
  active = new Map<string, AbortController>()
  partial = new Map<string, string>()
  constructor(path: string) {
    this.home = dirname(resolve(path))
    this.accounts = new ChatAccounts(this.home)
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
    migrate(this)
    operations(this)
    v4.install(this)
    installTeam(this)
    installRouting(this)
    installWorkspace(this)
    this.run("update personal_approval set status='cancelled' where action='google' and status='approved'")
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
    for (const row of this.all("select * from personal_task where status='working'")) {
      const run = this.one('select * from agent_run where task=?', row.id)
      this.run(
        'update adaptive_run set remaining=max(0,remaining-max(0,?-started)),started=null where task=? and started is not null',
        Date.now(),
        row.id,
      )
      const resume = !!(run && run.deadline > Date.now() && !JSON.parse(row.input).private)
      if (!resume) v4.cancel(this, row.id)
      this.finish(row, 'failed', 'Interrupted. Review before retrying.', undefined, undefined, resume)
      if (resume) {
        this.control(row.id, 'retry')
        this.log('checkpoint.resume', row.id)
      }
    }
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
  submit(input: Input, source: Source = 'web', selected: z.infer<typeof profile> = this.config) {
    if (this.one('select id from personal_task where id=?', input.id)) return input.id
    if (
      input.driveFolder &&
      (!input.spreadsheet || !input.driveAccount || input.driveAccount !== googleStatus(this).email)
    )
      throw Error('Select XLSX and connect Google')
    if (input.linked && !input.url) throw Error('Select Agent and add a public URL')
    if (input.terminal && process.env.RAJ_SANDBOX !== '1') throw Error('Unsupported terminal on this host')
    if (input.mode === 'quick' && (input.terminal || input.url))
      throw Error('Select Agent or Super Agent for tools')
    const { id, prompt, thread } = input
    return this.store.atomic(() => {
      if (
        input.file &&
        this.one("select name from personal_file where id=? and lower(name) like '%.zip'", input.file) &&
        !input.terminal
      )
        throw Error('Select Agent and enable the offline sandbox for ZIP projects')

      if (input.scope?.workspace) {
        if (
          !input.adaptive ||
          input.google ||
          input.scope.writes ||
          input.driveAccount ||
          input.scope.plugins?.length ||
          input.scope.prior
        )
          throw Error('Google Workspace requires a separate Adaptive task')
        workspaceSelection(this, input)
        input.private = true
      }
      if (input.adaptive) {
        chosen(this, input)
        v4.admit(this, input)
      }
      saveProfile(this, id, selected)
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
      if (input.mode !== 'quick') this.run("insert into agent_run values(?,'queued',?,0,0)", id, Date.now())
      return id
    })
  }
  control(id: string, action: 'stop' | 'retry') {
    this.store.atomic(() => {
      const row = this.one('select * from personal_task where id=?', id)
      if (!row) throw Error('No such task')
      if (action === 'retry' && row.status === 'failed') {
        this.engine.retryTicket(row.ticket)
        this.run(
          "update agent_run set phase='queued',deadline=case when deadline<? then 0 else deadline end where task=?",
          Date.now(),
          id,
        )
        this.run("update personal_task set status='queued',result='',delivery='' where id=?", id)
      } else if (action === 'stop' && ['queued', 'working', 'failed', 'waiting'].includes(row.status)) {
        this.run('delete from ai_quick where task=?', id)
        this.run('delete from ai_hold where task=?', id)
        v4.cancel(this, id)
        this.engine.stopTicket(row.ticket)
        transition(this, id, 'stopped')
        this.run("update personal_task set status='stopped' where id=?", id)
        this.active.get(id)?.abort()
      } else throw Error('Invalid transition')
    })
  }
  finish(
    row: Row,
    status: 'done' | 'failed',
    result: string,
    report?: Buffer,
    spreadsheet?: Buffer,
    retrying = false,
  ) {
    this.store.atomic(() => {
      if (this.one('select status from personal_task where id=?', row.id)?.status !== 'working') return
      if (status === 'done') this.run('delete from ai_quick where task=?', row.id)
      this.engine.report(row.ticket, {
        state: status === 'done' ? 'ready' : 'failed',
        summary: result.slice(0, 2000),
      })
      const spec = JSON.parse(row.input)
      if (spec.mode === 'agent' || spec.mode === 'super') {
        transition(this, row.id, status === 'done' ? 'completed' : status)
        if (status === 'done' && !spec.adaptive) propose(this, spec, this.suggestions.get(row.id))
      }
      if (spec.skill && !retrying) {
        const column = status === 'done' ? 'success' : 'failure'
        this.run(
          'insert into skill_metric(id,' +
            column +
            ') values(?,1) on conflict(id) do update set ' +
            column +
            '=' +
            column +
            '+1',
          spec.skill,
        )
      }
      if (spreadsheet) {
        const file = this.file('Report-' + row.id.slice(0, 8) + '.xlsx', spreadsheet, result)
        this.run('insert into agent_artifact values(?,?,?)', row.id, file, now())
        if (spec.driveFolder && spec.driveAccount === googleStatus(this).email)
          requestGoogle(this, { type: 'upload', file, folder: spec.driveFolder })
      }
      if (!retrying)
        notify(this, status === 'failed' ? 'failed' : report || spreadsheet ? 'report' : 'done', row.id)
      const day = india().slice(0, 10)
      for (const [period, limit] of [
        [day, this.config.daily],
        [day.slice(0, 7), this.config.monthly],
      ] as const) {
        if (
          this.one('select coalesce(sum(charged),0) n from personal_usage where day like ?', period + '%')!
            .n >=
          limit * 0.8
        )
          notify(this, 'budget', period)
      }
      if (report) this.file('Report-' + row.id.slice(0, 8) + '.pdf', report, result, row.id)
      this.run(
        'update personal_task set status=?,result=?,delivery=? where id=?',
        status,
        result,
        row.source === 'telegram' && !retrying ? 'pending' : '',
        row.id,
      )
    })
  }
  async work(row: Row) {
    const ctrl = new AbortController()
    this.active.set(row.id, ctrl)
    const run = this.one('select * from agent_run where task=?', row.id)
    const adaptive = this.one('select * from adaptive_run where task=?', row.id)
    // Keep the original allowance as the accounting baseline across waits.
    // A lower operator limit changes dispatch deadlines, never the time already spent.
    const held = this.one("select * from ai_hold where task=? and reason=''", row.id)
    const started = Date.now()
    const deadline = adaptive
      ? started +
        Math.min(
          adaptive.remaining,
          v4.budget(this, row.id).minutes * 60000 -
            (JSON.parse(adaptive.policy).limits.minutes * 60000 - adaptive.remaining),
        )
      : held
        ? started + held.remaining
        : run?.deadline || Date.now() + 1800000
    if (adaptive) this.run('update adaptive_run set started=?,resuming=0 where task=?', started, row.id)
    if (run) this.run('update agent_run set deadline=? where task=?', deadline, row.id)
    const timer = setTimeout(() => ctrl.abort(Error('Task timeout')), Math.max(0, deadline - Date.now()))
    try {
      this.store.atomic(() => {
        const t = this.store.tickets.get(row.ticket)!
        if (held) this.run('delete from ai_hold where task=?', row.id)
        if (!adaptive?.resuming && !held) {
          this.engine.assignmentStarted(t.id, t.assignments.at(-1)!.id)
          this.engine.inputsDelivered(t.id, t.assignments.at(-1)!.id, t.undelivered)
          this.engine.inputsRead(
            t.id,
            t.inputs.filter((x) => x.kind === 'trigger').map((x) => x.id),
          )
        }
        this.run("update personal_task set status='working' where id=?", row.id)
      })
      const input = task.parse(JSON.parse(row.input))
      if (deadline <= Date.now()) throw Error('Task timeout')
      const result = await execute(this, input, row.source, ctrl.signal)
      const pdf = input.pdf && !input.adaptive ? await convert('report', Buffer.from(result)) : undefined
      ctrl.signal.throwIfAborted()
      const spreadsheet =
        input.spreadsheet && !input.adaptive ? await convert('workbook', Buffer.from(result)) : undefined
      ctrl.signal.throwIfAborted()
      this.finish(row, 'done', result, pdf, spreadsheet)
    } catch (e) {
      if ((e instanceof ProviderPause || e instanceof TeamReview) && !ctrl.signal.aborted) {
        const reason = e instanceof TeamReview ? 'Choose models in Task Planner' : e.message
        this.store.atomic(() => {
          v4.suspend(this, row.id, adaptive ? started + adaptive.remaining : deadline)
          this.run(
            'insert or replace into ai_hold values(?,?,?)',
            row.id,
            reason,
            Math.max(0, deadline - Date.now()),
          )
          this.run('update personal_task set result=? where id=?', reason, row.id)
          notify(this, 'question', row.id)
          this.log('routing.wait', row.id)
        })
        return
      }
      if (adaptive) {
        if (e instanceof v4.Waiting && !ctrl.signal.aborted) {
          v4.suspend(this, row.id, started + adaptive.remaining)
          return
        }
        v4.cancel(this, row.id)
        this.run(
          'update adaptive_run set remaining=max(0,?),started=null where task=?',
          started + adaptive.remaining - Date.now(),
          row.id,
        )
      }
      const message = e instanceof Error ? e.message.slice(0, 250) : 'Worker failed'
      const retry =
        run &&
        deadline > Date.now() &&
        !JSON.parse(row.input).private &&
        (ctrl.signal.reason?.message === 'Worker lease expired' ||
          (!ctrl.signal.aborted && e instanceof Error && e.name === 'TimeoutError')) &&
        this.one('select status from personal_task where id=?', row.id)?.status === 'working' &&
        !this.one('select 1 from personal_kv where id=?', 'timeout:' + row.id)
      this.store.atomic(() => {
        this.finish(row, 'failed', message, undefined, undefined, !!retry)
        if (retry) {
          this.run('insert into personal_kv values(?,?)', 'timeout:' + row.id, now())
          this.control(row.id, 'retry')
          this.log('worker.requeued', row.id)
        }
      })
    } finally {
      if (adaptive) this.run('update adaptive_run set started=null where task=?', row.id)
      clearTimeout(timer)
      ctrl.abort()
      this.lessons.delete(row.id)
      this.suggestions.delete(row.id)
      this.drafts.delete(row.id)
      this.active.delete(row.id)
      this.partial.delete(row.id)
    }
  }
  pump() {
    expire(this)
    v4.wake(this)
    for (const a of this.all(
      'select task,remaining,policy,started from adaptive_run where started is not null',
    )) {
      const elapsed = JSON.parse(a.policy).limits.minutes * 60000 - a.remaining + Date.now() - a.started
      if (elapsed >= v4.budget(this, a.task).minutes * 60000)
        this.active.get(a.task)?.abort(Error('Task timeout'))
    }
    const timestamp = Date.now()
    for (const lease of this.all(
      'select * from agent_lease where deadline<? or heartbeat<?',
      timestamp,
      timestamp - 60000,
    )) {
      // The pump writes heartbeats itself. A suspended host can delay an entire tick.
      // A live ChatGPT call still has its own timeout and the task deadline.
      if (this.adaptiveChatLeases.has(lease.id) && lease.deadline > timestamp) continue
      const ctrl = this.active.get(lease.task)
      if (ctrl && !ctrl.signal.aborted) {
        ctrl.abort(Error('Worker lease expired'))
        this.log('worker.timeout', lease.task)
      }
    }
    if (this.workerCount)
      this.run('update agent_lease set heartbeat=? where heartbeat<?', timestamp, timestamp - 5000)
    const cfg = this.config
    if (cfg.paused) return
    this.due()
    for (const row of this.all(
      "select a.* from personal_task a where a.status='queued' and not exists (select 1 from personal_task b where b.thread=a.thread and b.source=a.source and b.rowid<a.rowid and b.status in ('working','queued','waiting')) and not exists(select 1 from team_hold where task=a.id and n=0) order by coalesce((select rank from job_priority where task=a.id),case json_extract(a.input,'$.priority') when 'high' then 0 when 'low' then 2 else 1 end),a.rowid limit ?",
      Math.max(0, cfg.concurrency - this.active.size),
    )) {
      if (!this.active.has(row.id)) void this.work(row).catch(() => this.log('worker.error', row.id))
    }
  }
  due(clock = india()) {
    for (const row of this.all('select * from personal_schedule where enabled=1 and due<=?', clock))
      try {
        this.store.atomic(() => {
          const spec = JSON.parse(row.data)
          const id = key(row.id, row.due)
          if (
            (spec.driveAccount || spec.google?.email) &&
            [spec.driveAccount, spec.google?.email].some((e) => e && e !== googleStatus(this).email)
          ) {
            this.run('update personal_schedule set enabled=0 where id=?', row.id)
            this.log('schedule.google-disconnected', row.id)
            return
          }
          if (
            spec.repeat === 'custom' &&
            (!Number.isInteger(spec.everyDays) || spec.everyDays < 1 || spec.everyDays > 365)
          )
            throw Error('Invalid interval')
          const input = task.parse({ ...spec, id: undefined })
          if (!spec.proactive || this.config.mode === 'auto') {
            this.submit(input, 'schedule', getProfile(this, row.id))
            this.log('schedule.run ' + row.due, row.id)
          } else if (this.config.mode === 'observe') {
            this.approval('suggest', input, getProfile(this, row.id))
            this.log('schedule.wouldAccept', id)
          } else this.log('schedule.ignored', id)
          if (row.due < clock) this.log('schedule.late ' + row.due, row.id)
          let next = row.due
          const days = spec.repeat === 'custom' ? spec.everyDays : spec.repeat === 'weekly' ? 7 : 1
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
      } catch {
        this.run('update personal_schedule set enabled=0 where id=?', row.id)
        this.log('schedule.invalid', row.id)
        notify(this, 'failed', row.id)
      }
  }
  file(name: string, buf: Buffer, body: string, id: string = randomUUID()) {
    this.store.atomic(() => {
      this.run('insert into personal_file values(?,?,?,?)', id, name, buf, now())
      this.run('insert into personal_search values(?,?)', id, body)
    })
    return id
  }
  approval(action: string, payload: unknown, selected: z.infer<typeof profile> = this.config) {
    return this.store.atomic(() => {
      const id = randomUUID(),
        data = JSON.stringify(payload)
      this.run("insert into personal_approval values(?,?,?,'pending',?)", id, action, data, now())
      this.run('insert into agent_decision values(?,?,?)', id, signature(action, data), Date.now() + 900000)
      if (action === 'schedule' || action === 'suggest') saveProfile(this, id, selected)
      notify(this, 'approval', id)
      this.log('approval.requested', id)
      return id
    })
  }
  approve(id: string, accept: boolean) {
    expire(this)
    this.store.atomic(() => {
      const row = this.one("select * from personal_approval where id=? and status='pending'", id)
      if (!row) throw Error('Already handled')
      if (
        this.one('select digest from agent_decision where id=?', id)?.digest !==
        signature(row.action, row.payload)
      )
        throw Error('Approval changed')
      const p = JSON.parse(row.payload)
      if (accept) {
        if (row.action === 'skill' && !p.trial?.reason) throw Error('Skill trial required')
        if (row.action === 'delete') {
          if (p.kind === 'file') {
            this.run('delete from personal_search where id=?', p.id)
            this.run('delete from personal_file where id=?', p.id)
            this.run(
              "delete from agent_step where role in ('browser','terminal') and task in (select task from agent_artifact where file=?)",
              p.id,
            )
            this.run('delete from agent_artifact where file=?', p.id)
          } else if (p.kind === 'schedule') this.run('delete from personal_schedule where id=?', p.id)
          else {
            const note = this.one('select * from personal_note where id=? and body=?', p.id, p.body)
            if (!note || p.at !== note.at) throw Error('Item has changed')
            this.run('delete from personal_note where id=?', p.id)
            this.run('delete from agent_profile where id=?', p.id)
            this.run('delete from skill_version where id=?', p.id)
            this.run('delete from skill_metric where id=?', p.id)
          }
        } else if (row.action === 'suggest') this.submit(task.parse(p), 'web', getProfile(this, id))
        else if (row.action === 'skill' || row.action === 'memory') {
          validateNote(p.title + ' ' + p.body)
          const target = p.id || id
          if (p.id) {
            const changes = this.run(
              'update personal_note set title=?,body=?,at=? where id=? and kind=? and at=?',
              p.title,
              p.body,
              now(),
              target,
              row.action,
              p.base,
            )
            if (!changes.changes) throw Error('Item has changed')
          } else
            this.run(
              'insert into personal_note values(?,?,?,?,?)',
              target,
              row.action,
              p.title,
              p.body,
              now(),
            )
          if (row.action === 'skill') {
            this.run(
              'insert into skill_version select ?,coalesce(max(version),0)+1,?,? from skill_version where id=?',
              target,
              p.body,
              now(),
              target,
            )
          } else
            this.run(
              'insert or replace into agent_profile values(?,?,?,?,?)',
              target,
              p.project || '',
              Number(!!p.pinned),
              p.expires || null,
              p.kind || 'preference',
            )
        } else if (row.action === 'google' || row.action === 'backup-drive') {
          if (this.config.paused || !p.email || p.email !== googleStatus(this).email)
            throw Error('Google unavailable')
          if (row.action === 'backup-drive')
            this.run("insert or replace into personal_kv values('backup.drive',?)", row.payload)
        } else if (row.action === 'plugin') activatePlugin(this, p)
        else if (row.action === 'template') v4.activate(this, p)
        else if (row.action === 'scope') {
          if (
            this.config.paused ||
            !this.one(
              "select 1 from tool_operation where approval=? and task=? and id=? and status='awaiting_approval'",
              id,
              p.task,
              p.operation,
            )
          )
            throw Error('Invalid transition')
        } else if (row.action === 'form') {
          this.log('form.approved', id)
        } else if (row.action === 'schedule')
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
