import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createHash, randomUUID } from 'node:crypto'
import { generateKeyPair, SignJWT } from 'jose'
import { Personal, task } from './runtime.ts'
import { ChatAccounts, ProviderPause, resource } from './providers/auth.ts'
import { readStream } from './providers/responses.ts'
import { release, getProfile } from './providers/routing.ts'
import { wake } from './agent/adaptive-store.ts'
import * as harness from './agent/harness.ts'

let app: Personal, dir: string
const account = randomUUID()
const gpt = 'chatgpt:' + account + ':fixture'
const current = () => app.one('select * from personal_task order by rowid desc limit 1')!
const run = () => app.work(current())
const frame = (o: unknown) => 'data: ' + JSON.stringify(o) + '\n\n'
const complete = (text: string) =>
  new Response(
    frame({ type: 'response.output_text.delta', delta: text }) +
      frame({
        type: 'response.completed',
        response: { status: 'completed', usage: { input_tokens: 11, output_tokens: 3 } },
      }),
  )
beforeEach(() => {
  vi.stubEnv('RAJ_CHATGPT_KEY_FILE', '')
  vi.stubEnv('DEEPSEEK_API_KEY', '')
  dir = mkdtempSync(join(tmpdir(), 'raj-v6-'))
  app = new Personal(join(dir, 'db'))
  app.configure({ model: gpt })
})
afterEach(() => {
  app.store.db.close()
  rmSync(dir, { recursive: true, force: true })
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})
function fixture() {
  vi.spyOn(app.accounts, 'access').mockResolvedValue({
    access: 'synthetic',
    signal: new AbortController().signal,
  })
  vi.spyOn(app.accounts, 'list').mockReturnValue([
    { id: account, label: 'demo', connected: true, models: [{ slug: 'fixture', display_name: 'Fixture' }] },
  ])
}
it('validates loopback state, browser binding, PKCE and signed identity, persists encrypted, rotates once and revokes', async () => {
  const keys = await generateKeyPair('RS256')
  const auth = new ChatAccounts(dir, async () => keys.publicKey)
  const { proof, url } = auth.start('owner', 3090)
  const query = new URL(url).searchParams
  expect(query.get('redirect_uri')).toBe('http://127.0.0.1:3090/auth/callback')
  expect(query.get('client_id')).toBe('dynamic_agent_client')
  const client = 'oaiapp_demo'
  const callback = new URLSearchParams({ client_id: client, state: query.get('state')!, code: 'sample' })
  const signed = await new SignJWT({ nonce: query.get('nonce'), email: 'demo@example.test' })
    .setProtectedHeader({ alg: 'RS256' })
    .setSubject('subject')
    .setIssuer('https://auth.openai.com')
    .setAudience(client)
    .setIssuedAt()
    .setExpirationTime('5m')
    .sign(keys.privateKey)
  let rotates = 0
  const mock = vi.fn(async (url: string, opts: RequestInit) => {
    if (url.endsWith('/models'))
      return Response.json({
        models: [
          { slug: 'fixture', visibility: 'list' },
          { slug: 'other', visibility: 'hide' },
        ],
      })
    if (url.endsWith('openid-configuration'))
      return Response.json({
        issuer: 'https://auth.openai.com',
        jwks_uri: 'https://auth.openai.com/jwks',
        revocation_endpoint: 'https://auth.openai.com/revoke',
      })
    const f = opts.body as URLSearchParams
    if (url.endsWith('/revoke')) {
      expect(f.get('token')).toBe('next-refresh')
      return new Response('')
    }
    expect(f.get('client_id')).toBe(client)
    expect(f.get('resource')).toBe(resource)
    if (f.get('grant_type') === 'refresh_token') {
      rotates++
      expect(f.get('refresh_token')).toBe('demo-refresh')
      return Response.json({ access_token: 'next-access', refresh_token: 'next-refresh', expires_in: 3600 })
    }
    expect(createHash('sha256').update(f.get('code_verifier')!).digest('base64url')).toBe(
      query.get('code_challenge'),
    )
    return Response.json({
      access_token: 'demo-access',
      refresh_token: 'demo-refresh',
      scope: query.get('scope'),
      expires_in: 3600,
      id_token: signed,
    })
  })
  vi.stubGlobal('fetch', mock)
  await expect(auth.complete(new URLSearchParams('state=bad'), proof, () => true)).rejects.toThrow()
  await expect(auth.complete(callback, 'wrong', () => true)).rejects.toThrow()
  expect(mock).not.toHaveBeenCalled()
  await auth.complete(callback, proof, (s) => s === 'owner')
  await expect(auth.complete(callback, proof, () => true)).rejects.toThrow()
  expect(auth.list()[0]?.models).toEqual([{ slug: 'fixture', display_name: 'fixture' }])
  expect(JSON.stringify(auth.list())).not.toContain('demo-access')
  expect(readFileSync(join(dir, 'chatgpt.enc')).includes('demo-refresh')).toBe(false)
  expect(statSync(join(dir, 'chatgpt.enc')).mode & 0o777).toBe(0o600)
  const restored = new ChatAccounts(dir)
  const id = restored.list()[0]!.id
  const now = Date.now()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 3570000)
  const both = await Promise.all([restored.access(id), restored.access(id)])
  clock.mockRestore()
  expect(rotates).toBe(1)
  expect(both.map((x) => x.access)).toEqual(['next-access', 'next-access'])
  expect(await restored.disconnect(id)).toBe(true)
  expect(both[0].signal.aborted).toBe(true)
  const again = new ChatAccounts(dir)
  await expect(again.access(id)).rejects.toThrow()
  const next = new URL(again.start('owner', 3090, id).url).searchParams
  expect(next.get('client_id')).toBe(client)
  expect(next.get('ext_agent_host_id')).toBe(query.get('ext_agent_host_id'))
})
it('rejects identity-only scopes and a signed token for another nonce', async () => {
  const keys = await generateKeyPair('RS256')
  const auth = new ChatAccounts(dir, async () => keys.publicKey)
  const signed = await new SignJWT({ nonce: 'wrong' })
    .setProtectedHeader({ alg: 'RS256' })
    .setSubject('demo')
    .setAudience('issued')
    .setIssuer('https://auth.openai.com')
    .setIssuedAt()
    .setExpirationTime('2m')
    .sign(keys.privateKey)
  for (const identity of [true, false]) {
    const { proof, url } = auth.start('owner', 3090)
    const params = new URL(url).searchParams
    vi.stubGlobal('fetch', async () =>
      Response.json({
        id_token: signed,
        access_token: 'fake',
        refresh_token: 'fake',
        expires_in: 3600,
        scope: identity ? 'openid' : params.get('scope'),
      }),
    )
    await expect(
      auth.complete(
        new URLSearchParams({ code: 'sample', client_id: 'issued', state: params.get('state')! }),
        proof,
        () => true,
      ),
    ).rejects.toThrow()
    expect(auth.list()).toEqual([])
  }
})
it('runs one ChatGPT Quick Chat call without a DeepSeek key and counts reported usage', async () => {
  fixture()
  const request = vi.fn(async (url: string, o: RequestInit) => {
    expect(url).toBe(resource + '/responses')
    expect(JSON.parse(String(o.body))).toEqual({
      model: 'fixture',
      input: [{ role: 'user', content: expect.any(String) }],
      stream: true,
      store: false,
      instructions: expect.any(String),
    })
    return complete('નમસ્તે')
  })
  vi.stubGlobal('fetch', request)
  app.submit(task.parse({ prompt: 'Hello' }))
  app.configure({ model: 'deepseek-flash' })
  await run()
  expect(current().result).toBe('નમસ્તે')
  expect(request).toHaveBeenCalledTimes(1)
  expect(app.one('select * from personal_usage')).toMatchObject({ model: gpt, charged: 14, usd: null })
})
it('halts after a streamed limit, persists the hold across restart and resumes without paid fallback', async () => {
  fixture()
  vi.stubEnv('DEEPSEEK_API_KEY', 'available')
  const request = vi
    .fn()
    .mockResolvedValueOnce(
      new Response(
        frame({ type: 'response.output_text.delta', delta: 'unfinished' }) +
          frame({
            type: 'response.failed',
            response: { error: { code: 'subscription_sharing_usage_limit_exceeded' } },
          }),
      ),
    )
    .mockResolvedValueOnce(complete('recovered'))
  vi.stubGlobal('fetch', request)
  const id = app.submit(task.parse({ prompt: 'test' }))
  await run()
  app.store.db.close()
  app = new Personal(join(dir, 'db'))
  fixture()
  wake(app)
  expect(current().status).toBe('waiting')
  expect(current().result).toMatch(/usage limit/)
  expect(request).toHaveBeenCalledTimes(1)
  release(app, { id, choices: [] })
  await run()
  expect(current().result).toBe('recovered')
  expect(request.mock.calls.every((c) => c[0] === resource + '/responses')).toBe(true)
})
it('rejects truncated streams and enforces the local budget before inference', async () => {
  await expect(
    readStream(new Response(frame({ type: 'response.output_text.delta', delta: 'partial' })).body!, () => {}),
  ).rejects.toThrow(/interrupted/)
  fixture()
  app.configure({ model: gpt, daily: 1 })
  const request = vi.fn()
  vi.stubGlobal('fetch', request)
  app.submit(task.parse({ prompt: 'test' }))
  await run()
  expect(current().result).toMatch(/budget/)
  expect(request).not.toHaveBeenCalled()
})
it('reviews parallel workers independently, supports inherited nested routes and reuses the plan', async () => {
  fixture()
  vi.stubEnv('DEEPSEEK_API_KEY', 'demo')
  app.configure({ model: gpt, reviewTeam: true })
  const deep = vi.spyOn(harness, 'session').mockResolvedValue('checked')
  const jobs = [1, 2, 3].map((i) => ({ role: 'finance', job: 'Check ' + i, needs: [] }))
  const api = vi
    .fn()
    .mockResolvedValueOnce(complete(JSON.stringify({ jobs, criteria: 'verify' })))
    .mockResolvedValueOnce(complete('done'))
    .mockResolvedValueOnce(complete(JSON.stringify({ pass: true, answer: 'verified' })))
  vi.stubGlobal('fetch', api)
  const id = app.submit(task.parse({ prompt: 'check', mode: 'super' }))
  await run()
  expect(current().status).toBe('waiting')
  expect(deep).not.toHaveBeenCalled()
  expect(api).toHaveBeenCalledTimes(1)
  expect(() => release(app, { id, choices: [] })).toThrow()
  release(app, {
    id,
    choices: [
      { n: 1, model: 'auto' },
      { n: 2, model: 'deepseek-flash' },
      { n: 3, parent: 2, model: 'auto' },
    ],
  })
  expect(() => release(app, { id, choices: [] })).toThrow()
  await run()
  expect(current().result).toBe('verified')
  expect(deep.mock.calls.map((c) => c[7])).toEqual(['deepseek-flash', 'deepseek-flash'])
  expect(api).toHaveBeenCalledTimes(3)
  expect(app.one('select parent from ai_assignment where n=3')?.parent).toBe('worker-2')
})
it('keeps a queued Adaptive ChatGPT step alive across a delayed pump but enforces its deadline', async () => {
  fixture()
  app.chatRequests = 2
  const id = app.submit(task.parse({ prompt: 'check', private: true, mode: 'super', adaptive: true }))
  const pending = run()
  try {
    await vi.waitFor(() => expect(app.workerCount).toBe(1))
    const lease = app.one('select * from agent_lease where task=?', id)!
    expect(lease.deadline).toBe(app.one('select deadline from agent_run where task=?', id)!.deadline)
    app.run('update agent_lease set heartbeat=?', Date.now() - 90000)
    app.pump()
    expect(app.active.get(id)?.signal.aborted).toBe(false)
    app.run('update agent_lease set deadline=?', Date.now() - 1)
    app.pump()
    expect(app.active.get(id)?.signal.aborted).toBe(true)
  } finally {
    app.active.get(id)?.abort()
    app.chatRequests = 0
    await pending
  }
  expect(app.adaptiveChatLeases.size).toBe(0)
  expect(app.workerCount).toBe(0)
})
it('reviews newly created adaptive workers before execution', async () => {
  fixture()
  app.configure({ model: gpt, reviewTeam: true })
  const job = {
    name: 'GST',
    job: 'check',
    instructions: 'verify',
    expertise: 'GST',
    needs: [],
    requestedTools: [],
    requestedSkills: [],
    expectedOutput: 'text',
    successCriteria: ['done'],
  }
  const turns = [
    { jobs: [job], criteria: 'verify' },
    { action: 'finish', answer: 'ok', receipts: [], artifacts: [] },
    { pass: true, answer: 'checked', jobs: [], receipts: [], artifacts: [] },
  ]
  vi.stubGlobal('fetch', async () => complete(JSON.stringify(turns.shift())))
  const id = app.submit(task.parse({ prompt: 'check', private: true, mode: 'super', adaptive: true }))
  await run()
  expect(current().status).toBe('waiting')
  release(app, { id, choices: [{ n: 1, model: 'auto' }] })
  await run()
  expect(current().result).toBe('checked')
})
it('pins schedule choices at approval request and rejects missing models', async () => {
  const id = app.approval('schedule', {
    ...task.parse({ prompt: 'hi' }),
    repeat: 'once',
    due: '2020-01-01T01:00',
  })
  app.configure({ model: 'deepseek-flash' })
  app.approve(id, true)
  app.due()
  expect(getProfile(app, current().id).model).toBe(gpt)
  await expect(app.accounts.access(account, 'fixture')).rejects.toBeInstanceOf(ProviderPause)
})
it('reuses completed Quick Team stages after quota recovery and clears temporary checkpoints', async () => {
  fixture()
  const api = vi
    .fn()
    .mockResolvedValueOnce(complete('plan'))
    .mockResolvedValueOnce(complete('draft'))
    .mockResolvedValueOnce(new Response('', { status: 429 }))
    .mockResolvedValueOnce(complete('final'))
  vi.stubGlobal('fetch', api)
  const id = app.submit(task.parse({ prompt: 'check', team: true }))
  await run()
  expect(current().status).toBe('waiting')
  release(app, { id, choices: [] })
  await run()
  expect(current().result).toBe('final')
  expect(api).toHaveBeenCalledTimes(4)
  expect(app.all('select * from ai_quick')).toHaveLength(0)
})
