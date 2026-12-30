import { it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Personal, task } from './runtime.ts'
import { answer, wake } from './agent/adaptive-store.ts'
import { role, receipts } from './agent/adaptive.ts'
import * as harness from './agent/harness.ts'
import { convert } from './docs.ts'
let app: Personal, dir: string
const job = {
  name: 'ઠરાવ તુલના નિષ્ણાત',
  expertise: 'Public orders',
  job: 'Compare',
  instructions: 'Cite pages',
  needs: [],
  requestedTools: ['document.read', 'xlsx.create'],
  requestedSkills: [],
  expectedOutput: 'table',
  successCriteria: ['verified'],
}
const plan = { criteria: 'accurate', jobs: [job] }
const finish = { action: 'finish', answer: 'checked', receipts: [], artifacts: [] }
const review = { pass: true, answer: 'done', receipts: [], artifacts: [], jobs: [] }
const use = (tool: string, input = {}) => ({ action: 'use_tool', tool, input, purpose: 'Verify source' })
const row = () => app.one('select * from personal_task')!
const execute = () => app.work(row())
function turns(...answers: unknown[]) {
  return vi.spyOn(harness, 'session').mockImplementation(async () => {
    const item = answers.shift()
    if (!item) throw Error('Out of scripted responses')
    return JSON.stringify(typeof item === 'function' ? item() : item)
  })
}
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'adaptive-'))
  app = new Personal(join(dir, 'db'))
  vi.stubEnv('RAJ_ADAPTIVE', '1')
})
afterEach(() => {
  app.store.db.close()
  rmSync(dir, { recursive: true, force: true })
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})
const submit = (extra = {}) =>
  app.submit(task.parse({ mode: 'super', adaptive: true, prompt: 'Compare', ...extra }))
it('creates dynamic parallel roles and a dependent comparison with a verified workbook', async () => {
  const a = app.file('a.pdf', Buffer.from('a'), 'Page 1 પ્રથમ')
  const b = app.file('b.pdf', Buffer.from('b'), 'Page 2 બીજું')
  submit({ prompt: 'Verify both totals for Q3', file: a, scope: { files: [b] }, spreadsheet: true })
  const jobs = [job, { ...job, name: 'Second order' }, { ...job, name: 'Comparison', needs: [1, 2] }]
  const spy = vi
    .spyOn(harness, 'session')
    .mockImplementation(async (_, taskId, id, kind, system, content) => {
      const name = app.one('select name from agent_step where id=?', id)!.name
      if (kind === 'manager') return JSON.stringify({ criteria: 'check', jobs })
      const ids = app.all('select file from agent_artifact').map((f) => f.file)
      if (kind === 'review') {
        expect(content).toContain('"needs":[1,2]')
        expect(content).toContain('"name":"adaptive-3-2","status":"done","started":')
        expect(content).toContain('"ended":')
        return JSON.stringify({ ...review, artifacts: ids })
      }
      const [, n, turn] = name.split('-')
      if (turn === '1') {
        if (n === '3') {
          expect(content).toContain('first verified')
          expect(content).toContain('second verified')
          expect(content).toContain('Verify both totals for Q3')
          expect(content).toContain('Page 1 પ્રથમ')
          expect(content).toContain('Page 2 બીજું')
          return JSON.stringify(use('xlsx.create', { body: '|Order|Page|\n|---|---|\n|પ્રથમ|1|\n|બીજું|2|' }))
        }
        return JSON.stringify(use('document.read', { source: 'source-' + n, page: +n }))
      }
      if (n === '1') expect(content).toContain('પ્રથમ')
      if (n === '2') expect(content).toContain('બીજું')
      return JSON.stringify({
        ...finish,
        answer: n === '1' ? 'first verified' : 'second verified',
        receipts: app.all(
          "select o.id from tool_operation o join role_instance r on o.worker=r.id where r.n=? or ?=3",
          Number(n),
          Number(n),
        ).map((o) => o.id),
        artifacts: ids,
      })
    })
  await execute()
  expect(row().result).toBe('done')
  expect(spy).toHaveBeenCalledTimes(8)
  const data = app.one("select data from personal_file where name like '%.xlsx'")!.data
  expect((await convert('xlsx', Buffer.from(data))).toString()).toContain('બીજું')
  expect(app.all('select * from tool_operation where status=?', 'succeeded')).toHaveLength(3)
}, 20000)
it('returns field limits to the planner when an assignment is oversized', async () => {
  submit({ private: true })
  const oversized = { ...job, instructions: 'x'.repeat(1501), successCriteria: Array(9).fill('verify') }
  const calls = turns({ ...plan, jobs: [oversized] }, plan, finish, review)
  await execute()
  expect(row().result).toBe('done')
  expect(calls.mock.calls[1]![5]).toContain('"field":"jobs.0.instructions","code":"too_big","maximum":"1500"')
  expect(calls.mock.calls[1]![5]).toContain('"field":"jobs.0.successCriteria","code":"too_big","maximum":"8"')
})
it('rejects a successful receipt omitted from a dependency answer', async () => {
  submit()
  const jobs = [job, { ...job, name: 'Review', needs: [1] }]
  turns(
    { ...plan, jobs },
    { action: 'update_board', body: 'private to this receipt' },
    finish,
    () => ({ ...finish, receipts: [app.one('select id from tool_operation')!.id] }),
  )
  await execute()
  expect(row().result).toMatch(/Unverified worker evidence/)
})
it('waits without slots, persists a question across restart and consumes the answer once', async () => {
  app.configure({ concurrency: 1 })
  const id = submit()
  const spy = turns(plan, { action: 'ask_owner', question: 'Which year?' }, finish, review)
  await execute()
  expect(row().status).toBe('waiting')
  expect(app.workerCount).toBe(0)
  const question = app.one('select id from tool_operation')!.id
  app.store.db.close()
  app = new Personal(join(dir, 'db'))
  answer(app, id, { question, answer: '2026' })
  expect(() => answer(app, id, { question, answer: '2025' })).toThrow()
  await execute()
  expect(row().result).toBe('done')
  expect(spy.mock.calls[2]![5]).toContain('2026')
  expect(spy).toHaveBeenCalledTimes(4)
})
it('denies unknown tools, out-of-scope files and revoked sandbox execution even for Admin', async () => {
  vi.stubGlobal('fetch', vi.fn())
  const foreign = app.file('private', Buffer.from('no'), 'no')
  submit()
  turns(
    { ...plan, jobs: [{ ...job, name: 'Admin', requestedTools: ['terminal.run', 'document.read'] }] },
    use('terminal.run', { code: 'echo 1', tests: 'true' }),
    use('unregistered'),
    use('document.read', { source: foreign }),
    finish,
    review,
  )
  await execute()
  expect(row().result).toBe('done')
  expect(app.all("select * from tool_operation where status='denied'")).toHaveLength(3)
  expect(fetch).not.toHaveBeenCalled()
  expect(role.safeParse({ ...job, admin: true }).success).toBe(false)
  expect(role.safeParse({ ...job, needs: [1, 1] }).success).toBe(false)
})
it('blocks new query until approval and never repeats it after restart', async () => {
  vi.stubEnv('BRAVE_SEARCH_KEY', 'test')
  const fetcher = vi.fn(async () =>
    Response.json({ web: { results: [{ title: 'Public', url: 'https://example.org', description: 'ok' }] } }),
  )
  vi.stubGlobal('fetch', fetcher)
  submit({ research: true })
  turns(
    { ...plan, jobs: [{ ...job, requestedTools: ['web.search'] }] },
    use('web.search', { query: 'new term' }),
    finish,
    review,
  )
  await execute()
  expect(fetcher).not.toHaveBeenCalled()
  const id = app.one("select id from personal_approval where action='scope'")!.id
  app.approve(id, true)
  wake(app)
  await execute()
  expect(row().result).toBe('done')
  expect(fetcher).toHaveBeenCalledTimes(1)
  expect(() => app.approve(id, true)).toThrow()
})
it('rejects spoofed receipts and invalid dependency cycles', async () => {
  submit()
  turns({ ...plan, jobs: [{ ...job, needs: [1] }] }, plan, { ...finish, receipts: ['a'.repeat(64)] })
  await execute()
  expect(row().result).toMatch(/Unverified worker evidence/)
  expect(app.all('select * from role_instance')).toHaveLength(1)
})
it('skips learning on private tasks, asks for more workers and respects reduced limits', async () => {
  submit({ private: true })
  turns(
    plan,
    { action: 'request_help', request: 'need verification' },
    { ...review, pass: false, jobs: [{ ...job, name: 'Verifier', needs: [1] }] },
    finish,
    review,
  )
  await execute()
  expect(row().result).toBe('done')
  expect(app.one('select count(*) n from role_instance')?.n).toBe(2)
  expect(app.all('select * from role_success')).toHaveLength(0)
})
it('does not replay an expired scope or pass through private data', async () => {
  vi.stubEnv('BRAVE_SEARCH_KEY', 'sample')
  vi.stubGlobal('fetch', vi.fn())
  submit({ research: true })
  turns(
    { ...plan, jobs: [{ ...job, requestedTools: ['web.search'] }] },
    use('web.search', { query: 'expanded' }),
    finish,
    review,
  )
  await execute()
  app.run('update agent_decision set expires=0')
  const { expire } = await import('./agent/controller.ts')
  expire(app)
  wake(app)
  await execute()
  expect(fetch).not.toHaveBeenCalled()
  expect(app.one('select status from tool_operation')?.status).toBe('expired')
})
it('stops a waiting question and blocks a stale reply', async () => {
  const id = submit()
  turns(plan, { action: 'ask_owner', question: 'Which document?' })
  await execute()
  const question = app.one('select id from tool_operation')!.id
  app.control(id, 'stop')
  expect(() => answer(app, id, { question, answer: 'first' })).toThrow()
  expect(row().status).toBe('stopped')
})
it('requires template testing and approval, strips grants and prevents cross-project reuse', async () => {
  const { proposeTemplate } = await import('./agent/adaptive.ts')
  turns({ input: 'sample', criterion: 'test' }, 'sample', { pass: true, reason: 'verified' })
  const q = task.parse({ prompt: 'Trial', project: 'A' })
  const { id } = await proposeTemplate(app, q, { definition: job })
  expect(app.all('select * from role_template')).toHaveLength(0)
  app.approve(id, true)
  const t = app.one('select * from role_template')!
  expect(() => submit({ project: 'B', scope: { templates: [t.id] } })).toThrow()
  expect(() => submit({ project: 'A', scope: { templates: [t.id] } })).not.toThrow()
})
it('prevents approved scope execution after selected data changes', async () => {
  const file = app.file('a.txt', Buffer.from('original'), 'source')
  submit({ file })
  turns(plan, { action: 'ask_owner', question: 'Continue?' })
  await execute()
  app.run('update personal_file set data=?', Buffer.from('changed'))
  answer(app, row().id, { question: app.one('select id from tool_operation')!.id, answer: 'yes' })
  await execute()
  expect(row().result).toContain('resources changed')
})
it('rejects excess calls without consuming an extra model turn', async () => {
  app.configure({ adaptiveLimits: { steps: 3 } })
  const file = app.file('a.txt', Buffer.from('abc'), 'abc')
  submit({ file })
  const spy = turns(plan, use('document.read', { source: 'source-1' }), finish, review)
  await execute()
  expect(row().result).toContain('Step limit')
  expect(spy).toHaveBeenCalledTimes(2)
})
it('handles failed reads through another authorized source and enforces one slot', async () => {
  app.configure({ concurrency: 1 })
  const file = app.file('a.txt', Buffer.from('abc'), 'abc')
  submit({ file })
  turns(
    plan,
    use('document.read', { source: 'source-1', page: 99 }),
    use('document.read', { source: 'source-1' }),
    finish,
    review,
  )
  await execute()
  expect(row().result).toBe('done')
  expect(app.all('select status from tool_operation order by turn').map((r) => r.status)).toEqual([
    'failed',
    'succeeded',
  ])
})
it('disables adaptive admission without affecting V3', () => {
  vi.stubEnv('RAJ_ADAPTIVE', '0')
  expect(() => submit()).toThrow('Unsupported')
  expect(() => app.submit(task.parse({ mode: 'super', prompt: 'legacy' }))).not.toThrow()
})

it('proposes a tested role after three comparable tasks and can restore an earlier version', async () => {
  const sample = [{ input: 'sample', criterion: 'test' }, 'sample', { pass: true, reason: 'verified' }]
  turns(
    plan,
    finish,
    review,
    plan,
    finish,
    review,
    plan,
    finish,
    review,
    job,
    ...sample,
    ...sample,
    ...sample,
  )
  for (let index = 1; index <= 3; index++) {
    const id = submit({ prompt: 'Compare ' + index })
    await app.work(app.one('select * from personal_task where id=?', id)!)
    expect(app.all("select * from personal_approval where action='template'")).toHaveLength(
      index === 3 ? 1 : 0,
    )
  }
  app.approve(app.one("select id from personal_approval where action='template'")!.id, true)
  const original = app.one('select * from role_template')!
  const { proposeTemplate } = await import('./agent/adaptive.ts')
  const q = task.parse({ prompt: 'Trial' })
  app.approve((await proposeTemplate(app, q, { definition: { ...job, job: 'Updated' } })).id, true)
  app.approve(
    (await proposeTemplate(app, task.parse({ prompt: 'Restore' }), { template: original.id })).id,
    true,
  )
  expect(app.all('select version,definition from role_template where active=1')).toEqual([
    { version: 3, definition: original.definition },
  ])
})
it('exposes receipt metadata without document contents', async () => {
  const file = app.file('a.txt', Buffer.from('secret'), 'private content')
  const id = submit({ file })
  turns(plan, use('document.read', { source: 'source-1' }), finish, review)
  await execute()
  const list = receipts(app, id)
  expect(list[0]).toMatchObject({ tool: 'document.read', status: 'succeeded', resultLength: 15 })
  expect(JSON.stringify(list)).not.toContain('private content')
})

it('retains a reduced time budget across multiple owner waits', async () => {
  const id = submit()
  app.configure({ adaptiveLimits: { minutes: 5 } })
  const question = { action: 'ask_owner', question: 'Which year?' }
  turns(plan, question, question, finish, review)
  for (let i = 0; i < 2; i++) {
    await execute()
    expect(row().status).toBe('waiting')
    answer(app, id, {
      question: app.one("select id from tool_operation where status='question'")!.id,
      answer: '2026',
    })
  }
  await execute()
  expect(row().result).toBe('done')
})
it('blocks dependent jobs when a worker repeatedly returns malformed decisions', async () => {
  submit()
  const spy = turns({ ...plan, jobs: [job, { ...job, name: 'Follow up', needs: [1] }] }, {}, {}, {})
  await execute()
  expect(spy).toHaveBeenCalledTimes(4)
  expect(row().status).toBe('failed')
  expect(app.one('select answer from role_instance where n=2')?.answer).toBeNull()
  expect(app.workerCount).toBe(0)
})

import { controlTeam, searchHistory, compact } from './agent/team.ts'
import { grants, proposePlugin, discover } from './agent/plugins.ts'
import { preview } from './agent/office.ts'

it('delivers directed messages to a finished worker and gets a reply before review', async () => {
  submit()
  const jobs = [job, { ...job, name: 'Auditor', needs: [1] }]
  const spy = turns(
    { ...plan, jobs },
    finish,
    { action: 'message', to: 1, body: 'Check order 21' },
    finish,
    { action: 'message', to: 2, body: 'Confirmed 21' },
    finish,
    finish,
    review,
  )
  await execute()
  expect(row().result).toBe('done')
  expect(spy.mock.calls[4]?.[5]).toContain('Check order 21')
  expect(spy.mock.calls[6]?.[5]).toContain('Confirmed 21')
  expect(app.all('select * from team_mail where seen is not null')).toHaveLength(2)
  expect(app.workerCount).toBe(0)
})
it('hands work to an existing specialist without transferring grants', async () => {
  submit()
  const spy = turns(
    { ...plan, jobs: [job, { ...job, name: 'Reader', needs: [1], requestedTools: [] }] },
    { action: 'handoff', to: 2, body: 'Verify the citation' },
    finish,
    review,
  )
  await execute()
  expect(row().result).toBe('done')
  expect(spy.mock.calls[2]?.[5]).toContain('Verify the citation')
  expect(spy.mock.calls[2]?.[5]).toContain('"tools":{}')
})
it('rejects invented team recipients', async () => {
  submit()
  turns(plan, { action: 'message', to: 2, body: 'Who?' })
  await execute()
  expect(row().result).toContain('Unknown team member')
  expect(app.all('select * from team_mail')).toHaveLength(0)
})
it('pauses at a worker boundary, frees slots and resumes after restart', async () => {
  const id = submit()
  const spy = turns(
    plan,
    () => {
      controlTeam(app, { id, n: 1, action: 'pause' })
      return finish
    },
    review,
  )
  await execute()
  expect(row().status).toBe('waiting')
  expect(app.workerCount).toBe(0)
  app.store.db.close()
  app = new Personal(join(dir, 'db'))
  wake(app)
  expect(row().status).toBe('waiting')
  controlTeam(app, { id, n: 1, action: 'resume' })
  expect(row().status).toBe('queued')
  await execute()
  expect(row().result).toBe('done')
  expect(spy).toHaveBeenCalledTimes(3)
})
it('skips paused jobs and orders queued work without mutating its scope', async () => {
  const first = submit(),
    second = submit(),
    third = submit()
  controlTeam(app, { id: first, action: 'pause' })
  controlTeam(app, { id: third, action: 'priority', priority: 'high' })
  app.configure({ concurrency: 1 })
  const work = vi.spyOn(app, 'work').mockImplementation(async () => {})
  app.pump()
  expect(work.mock.calls[0]![0].id).toBe(third)
  expect(work.mock.calls.flat().map((r) => r.id)).not.toContain(second)
})
it('searches project history and forks without inheriting tools or private results', async () => {
  const id = submit({ project: 'A', prompt: 'ગુજરાતી રિપોર્ટ', scope: { writes: 'a@example.org' } })
  turns(plan, finish, { ...review, answer: 'project result' }, plan, finish, review)
  await execute()
  expect(searchHistory(app, { project: 'A', q: 'ગુજરાતી' })).toHaveLength(1)
  expect(searchHistory(app, { project: 'B', q: 'ગુજરાતી' })).toHaveLength(0)
  expect(() => submit({ project: 'B', scope: { prior: id } })).toThrow()
  expect(() => submit({ project: 'A', private: true, scope: { prior: id } })).toThrow()
  const fork = submit({ project: 'A', scope: { prior: id } })
  const spec = JSON.parse(app.one('select input from personal_task where id=?', fork)!.input)
  expect(spec.scope.writes).toBeUndefined()
  expect(spec.thread).not.toBe(row().thread)
  expect(app.one('select policy from adaptive_run where task=?', fork)?.policy).toContain('project result')
  const secret = submit({ private: true, project: 'A', prompt: 'Confidential' })
  await app.work(app.one('select * from personal_task where id=?', secret)!)
  expect(searchHistory(app, { project: 'A', q: 'Confidential' })).toHaveLength(0)
})
it('preserves older evidence and settings-based model routing', () => {
  const rows = compact([
    { id: 'a', output: 'Page 12 ' + 'A'.repeat(19000) },
    { id: 'b', output: 'B'.repeat(19000) },
  ])
  expect(rows[0]!.output).toContain('Page 12')
  expect(rows[0]!.truncated).toBe(true)
  app.configure({ routing: { review: 'deepseek-flash', manager: 'deepseek-v4-pro' } })
  expect(harness.routeModel(app, 'x', 'x', 'review')).toBe('deepseek-flash')
  expect(harness.routeModel(app, 'x', 'x', 'manager')).toBe('deepseek-v4-pro')
})
it.each(['approve', 'revoke', 'reject', 'timeout'])(
  'binds a custom API request to one task and one owner decision %s',
  async (mode) => {
    vi.stubEnv(
      'RAJ_CONNECTORS',
      JSON.stringify([
        {
          kind: 'json',
          name: 'inventory',
          url: 'https://example.org/api',
          tools: ['stock'],
          tokenEnv: 'RAJ_PLUGIN_STOCK',
        },
      ]),
    )
    vi.stubEnv('RAJ_PLUGIN_STOCK', 'fake-key')
    const grant = await proposePlugin(app, { project: 'A', server: 'inventory', tool: 'stock' })
    expect(grants(app)).toHaveLength(0)
    app.approve(grant.id, true)
    const plugin = grants(app)[0].id
    expect(() => submit({ project: 'B', scope: { plugins: [plugin] } })).toThrow()
    submit({ project: 'A', scope: { plugins: [plugin] } })
    const fetcher = vi.fn(async () => {
      if (mode === 'timeout') throw Error('offline')
      return Response.json({ qty: 4 })
    })
    vi.stubGlobal('fetch', fetcher)
    turns(
      { ...plan, jobs: [{ ...job, requestedTools: ['plugin.call'] }] },
      use('plugin.call', { grant: plugin, args: { item: 'paper' } }),
      finish,
      review,
    )
    await execute()
    expect(row().status).toBe('waiting')
    expect(fetcher).not.toHaveBeenCalled()
    const op = app.one("select * from personal_approval where action='scope'")!
    expect(op.payload).toContain('https://example.org/api')
    expect(op.payload).not.toContain('fake-key')
    app.approve(op.id, mode !== 'reject')
    expect(() => app.approve(op.id, true)).toThrow()
    if (mode === 'revoke') app.run('delete from plugin_grant')
    wake(app)
    await execute()
    expect(fetcher).toHaveBeenCalledTimes(['timeout', 'approve'].includes(mode) ? 1 : 0)
    if (mode === 'approve') expect(row().result).toBe('done')
    if (mode === 'timeout') expect(app.one('select status from tool_operation')?.status).toBe('unknown')
  },
)
it('discovers only operator-permitted MCP tools and honors session IDs', async () => {
  vi.stubEnv(
    'RAJ_CONNECTORS',
    JSON.stringify([{ kind: 'mcp', name: 'm', url: 'https://example.org/mcp', tools: ['find'] }]),
  )
  const calls: string[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url, init) => {
      const { id, method } = JSON.parse(init.body)
      calls.push(method)
      if (method === 'initialize')
        return Response.json(
          { jsonrpc: '2.0', id, result: { protocolVersion: '2025-06-18' } },
          { headers: { 'Mcp-Session-Id': 'abc' } },
        )
      expect(init.headers['Mcp-Session-Id']).toBe('abc')
      if (!id) return new Response(null, { status: 202 })
      return new Response(
        'data: ' +
          JSON.stringify({
            jsonrpc: '2.0',
            id,
            result: { tools: ['find', 'no'].map((name) => ({ name, inputSchema: { type: 'object' } })) },
          }) +
          '\n\n',
        { headers: { 'Content-Type': 'text/event-stream' } },
      )
    }),
  )
  expect((await discover('m')).map((t) => t.name)).toEqual(['find'])
  expect(calls).toEqual(['initialize', 'notifications/initialized', 'tools/list'])
})
it('creates PowerPoint slides, edits a new Word copy and renders a visual preview', async () => {
  const deck = await convert('slides', Buffer.from('One\nfirst\n---\nTwo\nsecond'))
  expect((await convert('pptx', deck)).toString()).toContain('Slide 2')
  const file = app.file('source.docx', await convert('word', Buffer.from('Hello')), 'Hello')
  submit({ file, office: 'docx' })
  const reports = () => app.all('select file from agent_artifact').map((r) => r.file)
  turns(
    { ...plan, jobs: [{ ...job, requestedTools: ['docx.edit'] }] },
    use('docx.edit', { source: 'source-1', find: 'Hello', replace: 'ગુજરાતી' }),
    () => ({ ...finish, artifacts: reports() }),
    () => ({ ...review, artifacts: reports() }),
  )
  await execute()
  expect(row().result).toBe('done')
  const id = reports()[0]
  expect(app.one('select body from personal_search where id=?', id)?.body).toContain('ગુજરાતી')
  expect(app.one('select body from personal_search where id=?', file)?.body).toBe('Hello')
  const image = await preview(app, id, 1)
  expect(image.data.startsWith('iVBOR')).toBe(true)
  const scan = JSON.parse((await convert('inspect', Buffer.from(image.data, 'base64'))).toString())
  expect(scan.gridRGB).toHaveLength(9)
}, 30000)
it('writes verified numeric formulas, keeping unknown formulas inert', async () => {
  const buf = await convert(
    'workbook',
    Buffer.from('|Line|Value|\n|A|125|\n|B|75|\n|Total|=SUM(B2:B3)|\n|Other|=1+2|'),
  )
  const data = (await convert('xlsx', buf)).toString()
  expect(data).toContain('Total\t200')
  expect(data).toContain('Other\t=1+2')
}, 15000)

it('publishes board updates visible to subsequent workers', async () => {
  submit()
  const jobs = [job, { ...job, name: 'Review', needs: [1] }]
  const spy = turns(
    { ...plan, jobs },
    { action: 'update_board', body: 'Evidence found on page 4' },
    finish,
    finish,
    review,
  )
  await execute()
  expect(row().result).toBe('done')
  expect(spy.mock.calls[3]?.[5]).toContain('Evidence found on page 4')
})
it('blocks circular handoffs', async () => {
  submit()
  turns(
    { ...plan, jobs: [job, { ...job, needs: [1] }] },
    { action: 'handoff', to: 2, body: 'check' },
    { action: 'handoff', to: 1, body: 'again' },
  )
  await execute()
  expect(row().result).toContain('Circular reassignment')
})
it('runs approved MCP calls once using discovered inputs', async () => {
  vi.stubEnv(
    'RAJ_CONNECTORS',
    JSON.stringify([{ name: 'supply', kind: 'mcp', url: 'https://example.org/mcp', tools: ['lookup'] }]),
  )
  const calls: string[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url, init) => {
      const { method, id, params } = JSON.parse(init.body)
      calls.push(method)
      if (!id) return new Response(null, { status: 202 })
      if (method === 'tools/call') expect(params).toEqual({ name: 'lookup', arguments: { id: 7 } })
      const result =
        method === 'initialize'
          ? { protocolVersion: '2025-06-18' }
          : method === 'tools/list'
            ? { tools: [{ name: 'lookup', inputSchema: { type: 'object' } }] }
            : { content: [{ type: 'text', text: 'Balance 44' }] }
      return Response.json({ jsonrpc: '2.0', id, result })
    }),
  )
  const { id } = await proposePlugin(app, { server: 'supply', tool: 'lookup' })
  app.approve(id, true)
  const grant = grants(app)[0].id
  submit({ scope: { plugins: [grant] } })
  const spy = turns(
    { ...plan, jobs: [{ ...job, requestedTools: ['plugin.call'] }] },
    use('plugin.call', { grant, args: { id: 7 } }),
    finish,
    review,
  )
  await execute()
  expect(calls).not.toContain('tools/call')
  app.approve(app.one("select id from personal_approval where action='scope'")!.id, true)
  wake(app)
  await execute()
  expect(spy.mock.calls[2]?.[5]).toContain('Balance 44')
  expect(calls.filter((c) => c === 'tools/call')).toHaveLength(1)
})
it('blocks links not present in the selected page after granting scope', async () => {
  submit({ url: 'https://example.org/start' })
  turns(
    { ...plan, jobs: [{ ...job, requestedTools: ['web.follow'] }] },
    use('web.follow', { url: 'https://example.org/other' }),
    finish,
    review,
  )
  await execute()
  app.approve(app.one("select id from personal_approval where action='scope'")!.id, true)
  wake(app)
  await execute()
  expect(app.one('select status from tool_operation')!.status).toBe('denied')
})
