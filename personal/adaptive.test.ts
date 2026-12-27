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
  submit({ file: a, scope: { files: [b] }, spreadsheet: true })
  const jobs = [job, { ...job, name: 'Second order' }, { ...job, name: 'Comparison', needs: [1, 2] }]
  const spy = vi
    .spyOn(harness, 'session')
    .mockImplementation(async (_, taskId, id, kind, system, content) => {
      const name = app.one('select name from agent_step where id=?', id)!.name
      if (kind === 'manager') return JSON.stringify({ criteria: 'check', jobs })
      const ids = app.all('select file from agent_artifact').map((f) => f.file)
      if (kind === 'review') return JSON.stringify({ ...review, artifacts: ids })
      const [, n, turn] = name.split('-')
      if (turn === '1') {
        if (n === '3') {
          expect(content).toContain('first verified')
          expect(content).toContain('second verified')
          return JSON.stringify(use('xlsx.create', { body: '|Order|Page|\n|---|---|\n|પ્રથમ|1|\n|બીજું|2|' }))
        }
        return JSON.stringify(use('document.read', { source: 'source-' + n, page: +n }))
      }
      if (n === '1') expect(content).toContain('પ્રથમ')
      if (n === '2') expect(content).toContain('બીજું')
      return JSON.stringify({
        ...finish,
        answer: n === '1' ? 'first verified' : 'second verified',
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
