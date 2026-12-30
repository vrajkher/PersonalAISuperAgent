import { it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Personal, task } from './runtime.ts'
import { begin, finish, account, disconnect } from './workspace/accounts.ts'
import { discover, state, poll, pollSpec, selected } from './workspace/gateway.ts'
import { wake } from './agent/adaptive-store.ts'
import * as harness from './agent/harness.ts'
let dir: string, app: Personal, scope: string, user: string, result: string, calls: any[], changed: boolean
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'workspace-'))
  app = new Personal(join(dir, 'db'))
  calls = []
  result = 'ok'
  changed = false
  vi.stubEnv('RAJ_ADAPTIVE', '1')
  vi.stubEnv('GOOGLE_CLIENT_ID', 'fixture')
  vi.stubEnv('GOOGLE_CLIENT_SECRET', 'fixture')
  vi.stubEnv('RAJ_GOOGLE_KEY', Buffer.alloc(32, 5).toString('base64'))
  vi.stubGlobal('fetch', async (url: string, opt: any) => {
    if (url.endsWith('/token'))
      return Response.json({ access_token: 'fixture', refresh_token: 'fake-refresh', scope })
    if (url.endsWith('/userinfo'))
      return Response.json({ email: user + '@example.com', sub: user, email_verified: true })
    if (url.endsWith('/revoke')) return Response.json({})
    const { method, id, params } = JSON.parse(opt.body)
    expect(opt.headers.Authorization).toBe('Bearer fixture')
    if (method === 'notifications/initialized') return new Response(null, { status: 202 })
    const tools = ['search_gmail_messages', 'send_gmail_message', 'delete_mail'].map((name) => ({
      name,
      inputSchema: {
        type: 'object',
        properties: {
          user_google_email: {},
          query: {},
          attachments: {},
          to: {},
          ...(changed ? { extra: {} } : {}),
        },
      },
    }))
    if (method === 'tools/call') calls.push(params)
    return Response.json({
      jsonrpc: '2.0',
      id,
      result:
        method === 'initialize'
          ? { protocolVersion: '2025-06-18' }
          : method === 'tools/list'
            ? { tools }
            : { content: [{ type: 'text', text: result }] },
    })
  })
})
afterEach(() => {
  app.store.db.close()
  rmSync(dir, { recursive: true, force: true })
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})
async function connect(name: string, mode = 'read') {
  user = name
  const { state, proof, url } = begin('owner', { backend: 'workspace', services: { gmail: mode } })
  scope = new URL(url).searchParams.get('scope')!
  const params = new URLSearchParams({ state, code: 'fake' })
  await expect(finish(app, params, state, () => true)).rejects.toThrow()
  const id = await finish(app, params, proof, () => true)
  await expect(finish(app, params, proof, () => true)).rejects.toThrow()
  await discover(app, id)
  return { id, revision: account(app, id).revision }
}
const read = 'gmail.search_gmail_messages',
  write = 'gmail.send_gmail_message'
it('isolates grants and invalidates stale selections', async () => {
  const a = await connect('first'),
    b = await connect('second', 'write')
  expect(readFileSync(join(app.home, 'workspace-' + a.id + '.enc')).includes('fake-refresh')).toBe(false)
  expect(JSON.stringify(state(app))).not.toContain('fake-refresh')
  expect(account(app, a.id).tools.map((t) => t.tool)).toEqual([read])
  const q = task.parse({ prompt: 'check', scope: { workspace: { ...a, tools: [read] } } })
  expect(selected(app, q)).toHaveLength(1)
  changed = true
  await discover(app, a.id)
  expect(() => selected(app, q)).toThrow()
  await disconnect(app, a.id)
  expect(() => account(app, a.id)).toThrow()
  expect(account(app, b.id).email).toBe('second@example.com')
})
it('pins a read watch to the owner account and reports changes only', async () => {
  const { id } = await connect('first', 'write')
  const make = (tool: string) =>
    pollSpec(app, { id, input: { tool, args: { query: 'today' } }, prompt: 'report' })
  expect(() => make(write)).toThrow()
  app.run("insert into ws_poll values('test',?,?,null,0)", id, JSON.stringify(make(read)))
  const submit = vi.fn()
  for (result of ['one', 'one', 'two']) {
    app.run('update ws_poll set due=0')
    await poll(app, submit)
  }
  expect(calls[0].arguments.user_google_email).toBe('first@example.com')
  expect(submit).toHaveBeenCalledTimes(1)
  expect(submit.mock.calls[0]![0].private).toBe(true)
})
it('executes an approved Workspace write only once', async () => {
  const a = await connect('first', 'write')
  const job = {
    name: 'Gmail',
    expertise: 'Mail',
    job: 'Send',
    instructions: 'Send once',
    needs: [],
    requestedTools: ['workspace.call'],
    requestedSkills: [],
    expectedOutput: 'receipt',
    successCriteria: ['sent'],
  }
  const responses = [
    { criteria: 'sent', jobs: [job] },
    {
      action: 'use_tool',
      tool: 'workspace.call',
      input: { tool: write, args: { to: 'test@example.com' } },
      purpose: 'Send',
    },
    { action: 'finish', answer: 'done', receipts: [], artifacts: [] },
    { pass: true, answer: 'done', receipts: [], artifacts: [], jobs: [] },
  ]
  vi.spyOn(harness, 'session').mockImplementation(async () => JSON.stringify(responses.shift()))
  app.submit(
    task.parse({
      mode: 'super',
      adaptive: true,
      prompt: 'send',
      scope: { workspace: { ...a, tools: [write] } },
    }),
  )
  const run = () => app.work(app.one('select * from personal_task')!)
  await run()
  expect(calls).toHaveLength(0)
  const approval = app.one("select * from personal_approval where action='scope'")!
  expect(approval?.payload).toContain('first@example.com')
  app.approve(approval.id, true)
  wake(app)
  await run()
  expect(calls).toHaveLength(1)
  expect(() => app.approve(approval.id, true)).toThrow()
})

it('rejects identity overrides, file references and unassigned workers', async () => {
  const a = await connect('first')
  for (const args of [
    { user_google_email: 'other@example.com' },
    { attachments: [{ path: '/tmp/example' }] },
    { query: { url: 'https://example.com' } },
  ]) {
    expect(() => pollSpec(app, { id: a.id, input: { tool: read, args }, prompt: 'report' })).toThrow()
  }
  const q = task.parse({ prompt: 'check', scope: { workspace: { ...a, tools: [read], workers: [1] } } })
  expect(selected(app, q, 'unassigned')).toEqual([])
})
