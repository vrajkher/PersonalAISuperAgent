import { beforeEach, afterEach, it, expect, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { Personal, task } from './runtime.ts'
import { session, binary } from './agent/harness.ts'
let app: Personal, home: string
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'raj-v2-'))
  app = new Personal(join(home, 'private.sqlite'))
  vi.stubEnv('DEEPSEEK_API_KEY', 'offline')
})
afterEach(() => {
  app.store.db.close()
  rmSync(home, { recursive: true, force: true })
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})
function response(text: string) {
  const frames = [
    {
      type: 'message_start',
      message: {
        id: 'msg_' + randomUUID(),
        type: 'message',
        role: 'assistant',
        model: 'deepseek-flash',
        content: [],
        stop_reason: null,
        usage: { input_tokens: 10, output_tokens: 1 },
      },
    },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 5 } },
    { type: 'message_stop' },
  ]
  return new Response(
    frames.map((d) => 'event: ' + d.type + '\ndata: ' + JSON.stringify(d) + '\n\n').join(''),
  )
}
it.runIf(!!binary())(
  'drives the pinned real Harness without host tools',
  async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url, opts) => {
        expect(JSON.parse(opts.body).tools ?? []).toEqual([])
        return response('નમસ્તે')
      }),
    )
    expect(
      await session(
        app,
        randomUUID(),
        randomUUID(),
        'test',
        'Be helpful',
        'Hi',
        new AbortController().signal,
      ),
    ).toBe('નમસ્તે')
    expect(app.one('select charged from personal_usage')?.charged).toBe(15)
  },
  20000,
)
it.runIf(!!binary())(
  'runs real overlapping child sessions with distinct workspaces and review',
  async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_, opts) => {
        const system = JSON.stringify(JSON.parse(opts.body).system)
        if (system.includes('Role: manager'))
          return response(
            JSON.stringify({
              criteria: 'Answer',
              jobs: [
                { role: 'analysis', job: 'Part A' },
                { role: 'writing', job: 'Part B' },
              ],
            }),
          )
        if (system.includes('Role: review'))
          return response(JSON.stringify({ answer: 'Verified', pass: true }))
        return response('A draft')
      }),
    )
    app.submit(task.parse({ mode: 'super', prompt: 'Answer' }))
    await app.work(app.one('select * from personal_task')!)
    expect(app.one('select result from personal_task')?.result).toBe('Verified')
    const [a, b] = app.all("select * from agent_step where name like 'worker-%' order by started")
    expect(a!.id).not.toBe(b!.id)
    expect(a!.ended > b!.started).toBe(true)
    expect(a!.parent).toBe(b!.parent)
  },
  30000,
)
import { preferences, Run, propose } from './agent/controller.ts'
import { sandboxReady, sandbox } from './agent/tools.ts'
it('blocks changed, expired and reused approvals', () => {
  const a = app.approval('memory', { title: 'Language', body: 'Gujarati' })
  app.run("update personal_approval set payload='{}' where id=?", a)
  expect(() => app.approve(a, true)).toThrow('changed')
  const expired = app.approval('skill', { title: 'Draft', body: 'Write a report' })
  app.run('update agent_decision set expires=0 where id=?', expired)
  expect(() => app.approve(expired, true)).toThrow()
  const once = app.approval('memory', { title: 'Answer', body: 'Short' })
  app.approve(once, true)
  expect(() => app.approve(once, true)).toThrow()
  expect(app.all('select * from personal_note')).toHaveLength(1)
})
it('scopes persistent memory by project, private mode and expiry', () => {
  for (const expires of [null, '2000-01-01T00:00:00.000Z']) {
    const id = app.approval('memory', { title: 'Format', body: 'Table', project: 'one', expires })
    app.approve(id, true)
  }
  app.store.db.close()
  app = new Personal(join(home, 'private.sqlite'))
  const q = task.parse({ prompt: 'Report', project: 'one' })
  expect(preferences(app, q)).toHaveLength(1)
  expect(preferences(app, { ...q, project: 'two' })).toHaveLength(0)
  expect(preferences(app, { ...q, private: true })).toHaveLength(0)
})
it('fails closed if sandbox is disabled', async () => {
  vi.stubEnv('RAJ_SANDBOX', '0')
  expect(await sandboxReady()).toBe(false)
  await expect(sandbox('echo hello', '', new AbortController().signal)).rejects.toThrow('Sandbox unavailable')
})
it('keeps completed checkpoints on interruption and does not re-execute them', async () => {
  const q = task.parse({ mode: 'agent', prompt: 'Report' })
  app.submit(q)
  const row = app.one('select * from personal_task')!
  const t = app.store.tickets.get(row.ticket)!
  app.engine.assignmentStarted(t.id, t.assignments[0]!.id)
  app.run("update personal_task set status='working'")
  app.run('update agent_run set deadline=?', Date.now() + 60000)
  const tool = vi.fn(async () => 'result')
  await new Run(app, q, new AbortController().signal).step('test', 'tool', 'same input', tool)
  app.store.db.close()
  app = new Personal(join(home, 'private.sqlite'))
  expect(app.one('select status from personal_task')?.status).toBe('queued')
  expect(await new Run(app, q, new AbortController().signal).step('test', 'tool', 'same input', tool)).toBe(
    'result',
  )
  expect(tool).toHaveBeenCalledTimes(1)
})
it('does not let tasks bypass a shared worker slot limit', async () => {
  app.configure({ concurrency: 1 })
  let active = 0,
    peak = 0
  const tool = async () => {
    peak = Math.max(peak, ++active)
    await new Promise((r) => setTimeout(r, 40))
    active--
    return 'ok'
  }
  await Promise.all(
    ['a', 'b'].map((prompt) =>
      new Run(app, task.parse({ prompt }), new AbortController().signal).step(
        'browser',
        'browser',
        prompt,
        tool,
      ),
    ),
  )
  expect(peak).toBe(1)
})
it('requires approval before activating a repeated workflow and preserves versions', () => {
  const q = task.parse({ prompt: 'Summarize this report' })
  app.drafts.set(q.id, { title: 'Report', body: 'Summarize', trial: { reason: 'Passed sample' } })
  for (let i = 0; i < 3; i++) propose(app, q)
  expect(app.one('select * from personal_note')).toBeUndefined()
  const id = app.one("select id from personal_approval where action='skill'")!.id
  app.approve(id, true)
  const next = app.approval('skill', {
    id,
    base: app.one('select at from personal_note')!.at,
    title: 'New',
    body: 'Shorter reports',
    trial: { reason: 'Passed sample' },
  })
  app.approve(next, true)
  expect(app.all('select * from skill_version')).toHaveLength(2)
})
it('does not retry unsuccessful verification forever', () => {
  const q = task.parse({ prompt: 'Review', mode: 'agent' })
  app.submit(q)
  const r = new Run(app, q, new AbortController().signal)
  for (let i = 0; i < 5; i++) expect(r.repair()).toBe(i + 1)
  expect(() => r.repair()).toThrow('Repair limit')
})

it.runIf(!!binary())(
  'checks a synthetic skill sample inside tool-free sessions',
  async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_, opts) => {
        const role = JSON.stringify(JSON.parse(opts.body).system)
        if (role.includes('skill-builder'))
          return response(JSON.stringify({ input: '2+2', criterion: 'equals four' }))
        if (role.includes('review')) return response(JSON.stringify({ pass: true, reason: 'Matches four' }))
        return response('4')
      }),
    )
    const q = task.parse({ mode: 'agent', prompt: 'Trial' })
    const trial = await new Run(app, q, new AbortController().signal).trial('Add', 'Sum two numbers')
    expect(trial.output).toBe('4')
    expect(app.all('select * from personal_note')).toHaveLength(0)
  },
  30000,
)
it('denies untested skill activation', () => {
  const id = app.approval('skill', { title: 'Untested', body: 'Unknown' })
  expect(() => app.approve(id, true)).toThrow('Skill trial required')
})
it('rejects excessive cost before contacting the model', async () => {
  vi.stubGlobal('fetch', vi.fn())
  app.configure({ daily: 1 })
  if (binary()) {
    await expect(
      session(app, randomUUID(), randomUUID(), 'test', 'Be helpful', 'Hi', new AbortController().signal),
    ).rejects.toThrow('Token budget exceeded')
    expect(fetch).not.toHaveBeenCalled()
  }
}, 20000)

it.runIf(!!binary())(
  'runs four concurrent Harness workers, retries a busy provider and repairs a rejected result',
  async () => {
    app.configure({ concurrency: 4 })
    let managers = 0,
      reviewers = 0,
      arrived = 0
    const barrier = Promise.withResolvers<void>()
    const timer = setTimeout(() => barrier.resolve(), 15000)
    try {
      vi.stubGlobal(
        'fetch',
        vi.fn(async (_, opts) => {
          const system = JSON.stringify(JSON.parse(opts.body).system)
          if (system.includes('Role: manager')) {
            if (++managers === 1) return new Response(null, { status: 429 })
            return response(
              JSON.stringify({
                criteria: 'Check the sum',
                jobs: ['finance', 'excel', 'analysis', 'research'].map((role) => ({
                  role,
                  job: 'Check total',
                })),
              }),
            )
          }
          if (system.includes('Role: review')) {
            if (++reviewers === 1)
              return response(JSON.stringify({ pass: false, answer: 'Incomplete', repair: 'Recalculate' }))
            return response(JSON.stringify({ pass: true, answer: '200' }))
          }
          if (system.includes('Role: recovery')) return response('125.50 + 74.50 = 200')
          if (++arrived === 4) barrier.resolve()
          await barrier.promise
          return response('Check inputs')
        }),
      )
      app.submit(task.parse({ mode: 'super', prompt: 'Sum 125.50 and 74.50' }))
      await app.work(app.one('select * from personal_task')!)
      expect(app.one('select result from personal_task')?.result).toBe('200')
      const jobs = app.all("select * from agent_step where name like 'worker-%'")
      expect(new Set(jobs.map((j) => j.id)).size).toBe(4)
      expect(Math.max(...jobs.map((j) => Date.parse(j.started)))).toBeLessThan(
        Math.min(...jobs.map((j) => Date.parse(j.ended))),
      )
      expect([managers, arrived, reviewers]).toEqual([2, 4, 2])
      expect(app.one('select repairs from agent_run')?.repairs).toBe(1)
    } finally {
      clearTimeout(timer)
      barrier.resolve()
    }
  },
  60000,
)

import { dispatch } from './agent/graph.ts'
it('blocks cycles, passes dependency results and accepts new assignments during review', async () => {
  const j = { role: 'analysis' as const, job: 'check' }
  const run = vi.fn(async (name: string, _job: unknown, deps: string[]) => name + deps.join(''))
  const outputs = await dispatch(app, 'plan', [j, { ...j, needs: [1] }], [], run)
  expect(outputs[1]).toBe('worker-2worker-1')
  expect((await dispatch(app, 'plan', [j], outputs, run))[2]).toBe('worker-3worker-1worker-2worker-1')
  await expect(dispatch(app, 'cycle', [{ ...j, needs: [1] }], [], run)).rejects.toThrow('earlier')
  await expect(dispatch(app, 'large', Array(13).fill(j), [], run)).rejects.toThrow('limit')
})

import * as runners from './agent/tools.ts'
it('repairs failed sandbox tests and stores only passing artifacts', async () => {
  vi.stubEnv('RAJ_SANDBOX', '1')
  const q = task.parse({ prompt: 'Example', mode: 'super', terminal: true })
  app.submit(q)
  const run = new Run(app, q, new AbortController().signal)
  vi.spyOn(run, 'structured')
    .mockResolvedValueOnce({ script: 'first', tests: 'assert' })
    .mockResolvedValueOnce({ script: 'second', tests: 'assert' })
  const sandbox = vi
    .spyOn(runners, 'sandbox')
    .mockResolvedValueOnce({ exit: 1, output: 'bad', diff: 'bad', zip: '' })
    .mockResolvedValueOnce({ exit: 0, output: 'pass', diff: 'new', zip: 'UEs=' })
  try {
    expect(await run.code('task')).toContain('pass')
    expect(sandbox).toHaveBeenCalledTimes(2)
    expect(app.all('select * from agent_artifact')).toHaveLength(3)
    expect(app.one('select repairs from agent_run')?.repairs).toBe(1)
  } finally {
    sandbox.mockRestore()
  }
})
it('can add a reviewer-requested worker and propose a verified lesson', async () => {
  const q = task.parse({ mode: 'super', prompt: 'Check a sum' })
  app.submit(q)
  const run = new Run(app, q, new AbortController().signal)
  vi.spyOn(run, 'structured')
    .mockResolvedValueOnce({
      criteria: 'Correct',
      jobs: [
        { role: 'finance', job: 'sum' },
        { role: 'analysis', job: 'check' },
      ],
    })
    .mockResolvedValueOnce({
      pass: false,
      answer: 'needs test',
      jobs: [{ role: 'testing', job: 'verify', needs: [1, 2] }],
    })
    .mockResolvedValueOnce({
      pass: true,
      answer: 'correct',
      lesson: 'Always check sum against the source rows',
    })
  vi.spyOn(run, 'step').mockResolvedValue('checked')
  const report = await run.run('example')
  expect(report.pass).toBe(true)
  expect(app.one('select needs from agent_plan where n=3')?.needs).toBe('[1,2]')
  propose(app, q)
  expect(app.one("select status from personal_approval where action='memory'")?.status).toBe('pending')
  expect(app.all('select * from personal_note')).toHaveLength(0)
})

it('inspects ZIPs only through the sandbox before generating code', async () => {
  vi.stubEnv('RAJ_SANDBOX', '1')
  const file = app.file('work.zip', Buffer.from('sample'), 'ZIP')
  const q = task.parse({ mode: 'agent', prompt: 'update', terminal: true, file })
  app.submit(q)
  const run = new Run(app, q, new AbortController().signal)
  const generate = vi.spyOn(run, 'structured').mockResolvedValue({ script: 'update', tests: 'test' })
  const sandbox = vi
    .spyOn(runners, 'sandbox')
    .mockResolvedValueOnce({ exit: 0, output: 'sample.ts', diff: '', zip: '' })
    .mockResolvedValueOnce({ exit: 0, output: 'passed', diff: 'patch', zip: 'UEs=' })
  try {
    await run.code('update')
    expect(generate.mock.calls[0]![2]).toContain('sample.ts')
    expect(sandbox.mock.calls[0]![0]).toContain('python3 -I')
    expect(sandbox.mock.calls[0]![1]).toBe(sandbox.mock.calls[1]![1])
  } finally {
    sandbox.mockRestore()
  }
})

it.runIf(!!binary())(
  'runs adaptive decisions through restricted Harness sessions and consumes real tool receipts',
  async () => {
    const file = app.file('note.txt', Buffer.from('example'), 'verified fixture')
    const q = task.parse({ prompt: 'Read note', file, mode: 'super', adaptive: true })
    app.submit(q)
    const job = {
      name: 'Evidence reader',
      expertise: 'Citation checks',
      job: 'Read source-1',
      instructions: 'Quote it',
      needs: [],
      requestedTools: ['document.read'],
      requestedSkills: [],
      expectedOutput: 'quote',
      successCriteria: ['matches'],
    }
    let n = 0
    const outputs = [
      () => ({ criteria: 'source verified', jobs: [job] }),
      () => ({
        action: 'use_tool',
        tool: 'document.read',
        purpose: 'Inspect note',
        input: { source: 'source-1' },
      }),
      () => ({
        action: 'finish',
        answer: 'verified fixture',
        receipts: [app.one('select id from tool_operation')!.id],
        artifacts: [],
      }),
      () => ({
        pass: true,
        answer: 'verified fixture',
        receipts: [app.one('select id from tool_operation')!.id],
        artifacts: [],
        jobs: [],
      }),
    ]
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_, opts) => {
        const request = JSON.parse(opts.body)
        expect(request.tools ?? []).toEqual([])
        if (n === 2) expect(opts.body).toContain('verified fixture')
        return response(JSON.stringify(outputs[n++]!()))
      }),
    )
    await app.work(app.one('select * from personal_task')!)
    expect(app.one('select result from personal_task')!.result).toBe('verified fixture')
    expect(n).toBe(4)
    expect(app.one("select count(*) n from personal_usage where role='specialist:1'")!.n).toBe(2)
  },
  50000,
)

it.runIf(!!binary())(
  'routes a real Harness team handoff and board update through isolated sessions',
  async () => {
    app.configure({
      routing: { manager: 'deepseek-v4-pro', specialist: 'deepseek-flash', review: 'deepseek-v4-pro' },
    })
    const q = task.parse({ mode: 'super', adaptive: true, private: true, prompt: 'Verify the total' })
    const base = {
      name: 'Calculator',
      expertise: 'Math',
      job: 'Sum',
      instructions: 'Verify',
      needs: [],
      requestedSkills: [],
      requestedTools: [],
      expectedOutput: 'total',
      successCriteria: ['checked'],
    }
    const turns = [
      { criteria: 'accurate', jobs: [base, { ...base, name: 'Verifier', needs: [1] }] },
      { action: 'update_board', body: 'First pass ready' },
      { action: 'handoff', to: 2, body: 'Confirm amount 200' },
      { action: 'finish', answer: '200', receipts: [], artifacts: [] },
      { pass: true, answer: '200', jobs: [], receipts: [], artifacts: [] },
    ]
    const models: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_, opts) => {
        const req = JSON.parse(opts.body)
        expect(req.tools ?? []).toHaveLength(0)
        if (models.length === 3) {
          expect(opts.body).toContain('First pass ready')
          expect(opts.body).toContain('Confirm amount 200')
        }
        models.push(req.model)
        return response(JSON.stringify(turns.shift()))
      }),
    )
    app.submit(q)
    await app.work(app.one('select * from personal_task')!)
    expect(app.one('select result from personal_task')?.result).toBe('200')
    expect(models).toEqual([
      'deepseek-v4-pro',
      'deepseek-flash',
      'deepseek-flash',
      'deepseek-flash',
      'deepseek-v4-pro',
    ])
    expect(app.one('select count(*) n from agent_lease')?.n).toBe(0)
  },
  50000,
)
