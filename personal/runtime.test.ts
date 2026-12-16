import { it, expect, afterEach, beforeEach, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Personal, task } from './runtime.ts'
import { acceptTelegram } from './telegram.ts'
import { convert } from './docs.ts'
let app: Personal, dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'raj-'))
  app = new Personal(join(dir, 'db'))
  vi.stubEnv('DEEPSEEK_API_KEY', 'test')
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async () =>
        new Response(
          'data: {"choices":[{"delta":{"content":"નમસ્તે"}}]}\n\ndata: {"usage":{"total_tokens":42,"prompt_tokens":40,"completion_tokens":2}}\n\ndata: [DONE]\n',
        ),
    ),
  )
})
afterEach(() => {
  app.store.db.close()
  rmSync(dir, { recursive: true })
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})
const row = () => app.one('select * from personal_task')!
it('routes once via engine, runs manager, worker and review, records usage', async () => {
  const q = task.parse({ prompt: 'Hello', team: true })
  app.submit(q)
  app.submit(q)
  await app.work(row())
  expect(row().result).toBe('નમસ્તે')
  expect(app.store.tickets.get(row().ticket)?.ended).toBeTruthy()
  expect(app.all('select * from personal_usage')).toHaveLength(3)
})
it('blocks missing credentials and supports retry', async () => {
  vi.stubEnv('DEEPSEEK_API_KEY', '')
  app.submit(task.parse({ prompt: 'Hi' }))
  await app.work(row())
  expect(row().status).toBe('failed')
  vi.stubEnv('DEEPSEEK_API_KEY', 'test')
  app.control(row().id, 'retry')
  await app.work(row())
  expect(row().status).toBe('done')
})
it('honors token caps and cancellation', async () => {
  app.configure({ daily: 1 })
  app.submit(task.parse({ prompt: 'Hi' }))
  await app.work(row())
  expect(row().status).toBe('failed')
  app.control(row().id, 'stop')
  expect(fetch).not.toHaveBeenCalled()
})
it('limits Telegram to one private sender and deduplicates', () => {
  const u = { update_id: 8, message: { text: 'hello', chat: { type: 'private', id: 3 }, from: { id: 3 } } }
  acceptTelegram(app, u, '9')
  expect(row()).toBeUndefined()
  acceptTelegram(app, u, '3')
  acceptTelegram(app, u, '3')
  expect(app.all('select * from personal_task')).toHaveLength(1)
  expect(task.parse(JSON.parse(row().input)).prompt).toBe('hello')
})
it('requires separate schedule approval and coalesces missed runs', () => {
  const id = app.approval('schedule', { prompt: 'hello', repeat: 'daily', due: '2026-01-02T09:00' })
  app.due()
  expect(row()).toBeUndefined()
  app.approve(id, true)
  app.due('2026-01-05T10:00')
  app.due('2026-01-05T10:00')
  expect(app.all('select * from personal_task')).toHaveLength(1)
  expect(app.one('select due from personal_schedule')?.due).toBe('2026-01-06T09:00')
})
it('keeps uploads private until selected and deletes index only on approval', () => {
  const id = app.file('note.txt', Buffer.from('hello'), 'hello')
  app.approve(app.approval('delete', { kind: 'file', id }), false)
  expect(app.one("select id from personal_search where personal_search match 'hello'")?.id).toBe(id)
  app.approve(app.approval('delete', { kind: 'file', id }), true)
  expect(app.one('select id from personal_search')).toBeUndefined()
})
it('converts CSV with decimal totals and roundtrips a PDF', async () => {
  expect((await convert('csv', Buffer.from('amount\n0.1\n0.2'))).toString()).toContain('0.3')
  const report = await convert('report', Buffer.from('Invoice 102'))
  expect((await convert('pdf', report)).toString()).toContain('Invoice 102')
}, 30000)
it('restores a pending request without creating a duplicate', async () => {
  const id = app.submit(task.parse({ prompt: 'resume' }))
  app.store.db.close()
  app = new Personal(join(dir, 'db'))
  expect(row().id).toBe(id)
  await app.work(row())
  expect(row().status).toBe('done')
})
it('blocks a deleted file before any model call', async () => {
  const id = app.file('a.txt', Buffer.from('secret'), 'secret')
  app.submit(task.parse({ prompt: 'Read', file: id }))
  app.approve(app.approval('delete', { kind: 'file', id }), true)
  await app.work(row())
  expect(row().status).toBe('failed')
  expect(fetch).not.toHaveBeenCalled()
})
it('keeps observe mode suggestions for explicit review', () => {
  const schedule = app.approval('schedule', {
    due: '2026-04-01T10:00',
    prompt: 'Prepare notes',
    repeat: 'once',
    proactive: true,
  })
  app.approve(schedule, true)
  app.due('2026-04-01T10:00')
  expect(row()).toBeUndefined()
  const suggestion = app.one("select * from personal_approval where status='pending'")!
  app.approve(suggestion.id, true)
  expect(row().status).toBe('queued')
  expect(() => app.approve(suggestion.id, true)).toThrow()
})
it('does not expose model output as a command', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async () =>
        new Response('data: {"choices":[{"delta":{"content":"DELETE ALL FILES"}}]}\n\ndata: [DONE]\n'),
    ),
  )
  const file = app.file('a.txt', Buffer.from('text'), 'text')
  app.submit(task.parse({ prompt: 'Read', file }))
  await app.work(row())
  expect(app.one('select id from personal_file')?.id).toBe(file)
  expect(app.all('select * from personal_approval')).toHaveLength(0)
})
it('exports a readable Gujarati workbook without activating formulas', async () => {
  const buf = await convert('workbook', Buffer.from('|Title|Value|\n|---|---|\n|ગુજરાતી|=1+2|'))
  const report = (await convert('xlsx', buf)).toString()
  expect(report).toContain('ગુજરાતી')
  expect(report).toContain('=1+2')
}, 20000)

it('isolates invalid schedules and coalesces custom intervals', () => {
  for (const everyDays of [0, 3]) {
    const id = app.approval('schedule', {
      due: '2026-04-01T10:00',
      prompt: 'Report',
      repeat: 'custom',
      everyDays,
    })
    app.approve(id, true)
  }
  app.due('2026-04-06T11:00')
  expect(app.one('select due from personal_schedule where enabled=1')?.due).toBe('2026-04-07T10:00')
  expect(app.all('select * from personal_task')).toHaveLength(1)
})
it('prefers high priority while respecting conversation order', () => {
  app.configure({ concurrency: 1 })
  const a = task.parse({ prompt: 'First', priority: 'low' })
  app.submit(a)
  app.submit(task.parse({ prompt: 'Second', thread: a.thread, priority: 'high' }))
  app.submit(task.parse({ prompt: 'Other', priority: 'normal' }))
  const work = vi.spyOn(app, 'work').mockResolvedValue()
  app.pump()
  expect(work.mock.calls[0]![0].input).toContain('Other')
})

it('requeues a timed out worker only once without sending a premature result', async () => {
  const execute = await import('./workers.ts')
  const spy = vi
    .spyOn(execute, 'execute')
    .mockRejectedValue(Object.assign(new Error('slow'), { name: 'TimeoutError' }))
  try {
    app.submit(task.parse({ prompt: 'test', mode: 'agent' }), 'telegram')
    await app.work(row())
    expect(row().status).toBe('queued')
    expect(row().delivery).toBe('')
    await app.work(row())
    expect(row().status).toBe('failed')
    expect(row().delivery).toBe('pending')
  } finally {
    spy.mockRestore()
  }
})
