import { it, expect, vi, afterEach, beforeEach } from 'vitest'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Personal } from './runtime.ts'
import { connect, complete, disconnect, requestGoogle, deliver, googleStatus, readGoogle } from './google.ts'
let app: Personal
const email = 'test@example.org'
const http = vi.fn(async (url: string) => {
  if (url.endsWith('/token'))
    return Response.json({ access_token: 'sample', refresh_token: 'synthetic-refresh' })
  if (url.endsWith('/userinfo')) return Response.json({ email, email_verified: true })
  if (url.includes('/messages?')) return Response.json({ messages: [{ id: 'one' }] })
  if (url.includes('/messages/one'))
    return Response.json({
      payload: {
        headers: [],
        mimeType: 'text/plain',
        body: { data: Buffer.from('invoice').toString('base64url') },
      },
    })
  return Response.json({})
})
beforeEach(async () => {
  app = new Personal(join(mkdtempSync(join(tmpdir(), 'v3-test-')), 'test.db'))
  vi.stubEnv('GOOGLE_CLIENT_ID', 'example')
  vi.stubEnv('GOOGLE_CLIENT_SECRET', 'example')
  vi.stubEnv('RAJ_GOOGLE_KEY', Buffer.alloc(32, 5).toString('base64'))
  vi.stubGlobal('fetch', http)
  const p = new URL(connect('owner').url).searchParams
  p.set('code', 'synthetic')
  await expect(complete(app, 'other', p)).rejects.toThrow('state')
  await complete(app, 'owner', p)
  await expect(complete(app, 'owner', p)).rejects.toThrow('state')
})
afterEach(() => {
  app.store.db.close()
  rmSync(app.home, { recursive: true, force: true })
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  http.mockClear()
})
it('keeps Google credentials encrypted and restricts reads to the linked account', async () => {
  expect(googleStatus(app).email).toBe(email)
  expect(readFileSync(join(app.home, 'google.enc')).includes('synthetic-refresh')).toBe(false)
  const query = { email, service: 'gmail' as const, query: 'bill' }
  expect(await readGoogle(app, query, new AbortController().signal)).toContain('invoice')
  await expect(
    readGoogle(app, { ...query, email: 'other@example.org' }, new AbortController().signal),
  ).rejects.toThrow('changed')
  disconnect(app)
  expect(googleStatus(app).email).toBe('')
})
it('never sends before approval or twice, including unknown outcomes', async () => {
  const ref = requestGoogle(app, { type: 'send', to: email, subject: 'hello', body: 'example' })
  await deliver(app, ref)
  expect(http.mock.calls.filter(([url]) => url.endsWith('/send'))).toHaveLength(0)
  app.approve(ref, true)
  http.mockResolvedValueOnce(Response.json({ access_token: 'test' })).mockRejectedValueOnce(Error('timeout'))
  await Promise.all([deliver(app, ref), deliver(app, ref)])
  await deliver(app, ref)
  expect(http.mock.calls.filter(([url]) => url.endsWith('/send'))).toHaveLength(1)
  expect(app.one('select status from personal_approval')?.status).toBe('unknown')
})
it('checks approved file bytes and calendar times', async () => {
  const file = app.file('test.txt', Buffer.from('test'), 'test')
  const ref = requestGoogle(app, { type: 'upload', file })
  app.approve(ref, true)
  app.run('update personal_file set data=?', Buffer.from('changed'))
  await deliver(app, ref)
  expect(app.one('select status from personal_approval')?.status).toBe('failed')
  expect(() =>
    requestGoogle(app, {
      type: 'event',
      subject: 'test',
      start: '2026-01-01T18:00:00Z',
      end: '2026-01-01T17:00:00Z',
    }),
  ).toThrow()
})

import { task } from './runtime.ts'
it('turns Gmail evidence into a workbook and uploads once after approval', async () => {
  vi.stubEnv('DEEPSEEK_API_KEY', 'test')
  const google = http.getMockImplementation()!
  let included = false
  http.mockImplementation(async (url: string, opts?: RequestInit) => {
    if (url.includes('api.deepseek.com')) {
      included = String(opts?.body).includes('invoice')
      return new Response(
        'data: ' +
          JSON.stringify({ choices: [{ delta: { content: '|Item|Cost|\n|---|---|\n|Test|200|' } }] }) +
          '\n\ndata: [DONE]\n',
      )
    }
    return google(url)
  })
  const q = task.parse({
    prompt: 'Summarize',
    google: { email, service: 'gmail', query: 'invoice' },
    spreadsheet: true,
    driveFolder: 'Folder',
    driveAccount: email,
  })
  app.submit(q)
  await app.work(app.one('select * from personal_task')!)
  expect(included).toBe(true)
  const ref = app.one("select id from personal_approval where action='google'")!.id
  const uploads = () => http.mock.calls.filter(([url]) => url.includes('/upload/'))
  expect(uploads()).toHaveLength(0)
  app.approve(ref, true)
  await deliver(app, ref)
  await deliver(app, ref)
  expect(uploads()).toHaveLength(1)
  expect(app.one('select status from personal_approval')?.status).toBe('sent')
}, 25000)

import * as harness from './agent/harness.ts'
import { wake } from './agent/adaptive-store.ts'
it.each(['approve', 'reject', 'stop', 'disconnect', 'crash'])(
  'gates an adaptive Gmail send on owner decision %s',
  async (mode) => {
    const job = {
      name: 'Email editor',
      expertise: 'Invoice reminders',
      job: 'Send',
      instructions: 'Use the draft',
      needs: [],
      requestedTools: ['gmail.send'],
      requestedSkills: [],
      expectedOutput: 'Receipt',
      successCriteria: ['sent'],
    }
    const q = task.parse({
      mode: 'super',
      adaptive: true,
      scope: { writes: email },
      prompt: 'Send a test email',
    })
    app.submit(q)
    const calls = [
      { criteria: 'sent', jobs: [job] },
      {
        action: 'use_tool',
        tool: 'gmail.send',
        purpose: 'Send test',
        input: { to: email, subject: 'Test message', body: 'Example only' },
      },
      { action: 'finish', answer: 'see receipt', receipts: [], artifacts: [] },
      { pass: true, answer: 'finished', jobs: [], receipts: [], artifacts: [] },
    ]
    const spy = vi.spyOn(harness, 'session').mockImplementation(async () => JSON.stringify(calls.shift()))
    try {
      const run = () => app.work(app.one('select * from personal_task')!)
      const count = () => http.mock.calls.filter(([url]) => url.endsWith('/send')).length
      await run()
      expect(count()).toBe(0)
      const op = app.one('select * from tool_operation')!
      const ref = op.approval
      const preview = JSON.parse(app.one('select payload from personal_approval where id=?', ref)!.payload)
      expect(preview.binding.operation).toBe(op.id)
      expect(preview.to).toBe(email)
      if (mode === 'stop') app.control(q.id, 'stop')
      else if (mode === 'disconnect') disconnect(app)
      else app.approve(ref, mode !== 'reject')
      if (mode === 'crash') {
        app.run("update personal_approval set status='sending' where id=?", ref)
        const path = join(app.home, 'test.db')
        app.store.db.close()
        app = new Personal(path)
      }
      await Promise.all([deliver(app, ref), deliver(app, ref)])
      wake(app)
      expect(count()).toBe(mode === 'approve' ? 1 : 0)
      if (mode !== 'stop') {
        expect(app.one('select status from personal_task')?.status).toBe('queued')
        await run()
        expect(app.one('select status from personal_task')?.status).toBe('done')
      }
      if (mode === 'crash') expect(app.one('select status from tool_operation')?.status).toBe('unknown')
    } finally {
      spy.mockRestore()
    }
  },
)
