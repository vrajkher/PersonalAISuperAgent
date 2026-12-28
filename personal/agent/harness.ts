import { budget } from './adaptive-store.ts'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdirSync, existsSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { resolve, dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import type { Personal } from '../runtime.ts'
import { india } from '../clock.ts'

export function binary() {
  const bin = process.env.RAJ_DSH_BIN || resolve('.harness/node_modules/.bin/dsh')
  return existsSync(bin) ? resolve(bin) : ''
}

export function reserve(app: Personal, task: string, role: string, model: string, amount: number) {
  const cfg = app.config,
    day = india().slice(0, 10)
  if (cfg.paused) throw Error('Paused')
  for (const [sql, arg, limit] of [
    ['day like ?', day + '%', cfg.daily],
    ['day like ?', day.slice(0, 7) + '%', cfg.monthly],
    ['task=?', task, budget(app, task).tokens - (role.startsWith('specialist:') ? 4096 : 0)],
  ] as const) {
    if (
      app.one('select coalesce(sum(charged),0) n from personal_usage where ' + sql, arg)!.n + amount >
      limit
    )
      throw Error('Token budget exceeded')
  }
  const id = randomUUID()
  app.run('insert into personal_usage values(?,?,?,?,?,?,null,null,null)', id, day, task, role, model, amount)
  return id
}

// Only the controller knows the real key. The loopback listener accepts a single
// Messages request from this particular SDK process and enforces the budget.
export async function session(
  app: Personal,
  task: string,
  id: string,
  role: string,
  system: string,
  prompt: string,
  stop: AbortSignal,
) {
  const bin = binary(),
    api = process.env.DEEPSEEK_API_KEY
  if (!bin) throw Error('Harness unavailable. Run scripts/install-harness.')
  if (!api) throw Error('Set DEEPSEEK_API_KEY')
  const work = join(app.home, 'sessions', task, id)
  mkdirSync(work, { recursive: true, mode: 0o700 })
  const token = randomUUID(),
    model = routeModel(app, task, id, role)
  const cancel = new AbortController(),
    signal = AbortSignal.any([stop, cancel.signal, AbortSignal.timeout(120000)])
  let used = false,
    failure: Error | undefined
  const gateway = createServer(async (req, res) => {
    if (used || req.method !== 'POST' || !req.url?.split('?')[0]?.endsWith('/' + token + '/v1/messages')) {
      res.writeHead(403).end()
      return
    }
    used = true
    try {
      let text = ''
      req.setEncoding('utf8')
      for await (const chunk of req) {
        text += chunk
        if (text.length > 200000) throw Error('Request too large')
      }
      const body = JSON.parse(text)
      if (body.tools?.length || body.model !== model || !body.stream)
        throw Error('Unexpected Harness profile')
      body.max_tokens = 3072
      const data = JSON.stringify(body)
      for (let attempt = 0; attempt < 4; attempt++) {
        signal.throwIfAborted()
        const step = app.one('select name from agent_step where id=?', id)
        const worker = step?.name.match(/^adaptive-(\d+)-/)?.[1]
        const charge = reserve(
          app,
          task,
          worker ? 'specialist:' + worker : role,
          model,
          Buffer.byteLength(data) + 3584,
        )
        let upstream: Response
        try {
          upstream = await fetch('https://api.deepseek.com/anthropic/v1/messages', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'anthropic-version': '2023-06-01',
              'x-api-key': api,
            },
            body: data,
            signal: AbortSignal.any([signal, AbortSignal.timeout(27000)]),
          })
        } catch {
          if (attempt === 3) throw Error('Provider unavailable')
          await delay(1000 * 2 ** attempt, undefined, { signal })
          continue
        }
        if (!upstream.ok || !upstream.body) {
          if (upstream.status === 429) app.run('update personal_usage set charged=0 where id=?', charge)
          if (attempt < 3 && (upstream.status === 429 || upstream.status >= 500)) {
            await delay(1000 * 2 ** attempt, undefined, { signal })
            continue
          }
          throw Error('DeepSeek HTTP ' + upstream.status)
        }
        res.writeHead(200, { 'Content-Type': 'text/event-stream' })
        let pending = '',
          input = 0,
          output = 0
        const decoder = new TextDecoder()
        for await (const chunk of upstream.body) {
          res.write(chunk)
          const lines = (pending + decoder.decode(chunk, { stream: true })).split('\n')
          pending = lines.pop()!
          for (const line of lines) {
            if (!line.startsWith('data:') || line.includes('[DONE]')) continue
            const d = JSON.parse(line.slice(5)),
              u = d.message?.usage ?? d.usage
            if (u?.input_tokens != null)
              input = u.input_tokens + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0)
            if (u?.output_tokens != null) output = u.output_tokens
          }
        }
        if (input && output) {
          const price = process.env[model === 'deepseek-flash' ? 'FLASH_USD_PER_M' : 'PRO_USD_PER_M']
            ?.split(',')
            .map(Number)
          const cost = price?.length === 2 ? (input * price[0]! + output * price[1]!) / 1e6 : null
          app.run(
            'update personal_usage set input=?,output=?,charged=?,usd=? where id=?',
            input,
            output,
            input + output,
            cost,
            charge,
          )
        }
        res.end()
        break
      }
    } catch (err) {
      failure = err instanceof Error ? err : Error('Provider error')
      res.destroy()
      cancel.abort()
    }
  })
  gateway.listen(0, '127.0.0.1')
  await once(gateway, 'listening')
  const address = gateway.address() as { port: number }
  try {
    signal.throwIfAborted()
    const proc = spawn(bin, ['--profile', 'sdk-minimal', '--patch', profile(bin)], {
      cwd: work,
      signal,
      env: {
        HOME: work,
        DSH_HOME: join(work, '.dsh'),
        PATH: dirname(process.execPath) + ':/usr/bin:/bin',
        LANG: 'C.UTF-8',
        DEEPSEEK_API_KEY: token,
        DEEPSEEK_BASE_URL: 'http://127.0.0.1:' + address.port + '/' + token,
        DSH_SYSTEM_PROMPT: system,
      },
    })
    try {
      proc.stderr.resume()
      proc.stdin.on('error', () => {})
      const result = await new Promise<string>((ok, fail) => {
        let answer = '',
          complete = false
        const send = (id: number, method: string, params: object) =>
          proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
        proc.once('error', fail)
        proc.once('close', () => fail(Error('Harness exited early')))
        const lines = createInterface({ input: proc.stdout })
        lines.on('line', (line) => {
          try {
            const msg = JSON.parse(line)
            if (msg.error) return fail(Error('Harness RPC failed at ' + msg.id))
            if (msg.id === 1)
              send(2, 'session/prompt', { sessionId: id, contentBlocks: [{ type: 'text', text: prompt }] })
            if (msg.id === 2) send(3, 'session/wait', { sessionId: id })
            const e = msg.params?.event
            if (msg.params?.sessionId === id && e?.type === 'assistant/message')
              answer = e.data.message.content
                .filter((b: any) => b.type === 'text')
                .map((b: any) => b.text)
                .join('')
            if (e?.type === 'turn/end') complete = e.data.reason?.kind === 'completed'
            if (msg.id === 3) {
              if (!complete || !answer.trim() || !used) return fail(Error('Incomplete Harness response'))
              send(4, 'shutdown', {})
            }
            if (msg.id === 4) ok(answer)
          } catch {
            fail(Error('Invalid Harness response'))
          }
        })
        send(1, 'initialize', { cwd: work, provider: 'deepseek-official', model, maxTokens: 3072 })
      })
      return result
    } finally {
      proc.stdin.end()
      if (proc.exitCode === null) proc.kill('SIGKILL')
    }
  } catch (e) {
    throw failure ?? e
  } finally {
    cancel.abort()
    gateway.closeAllConnections()
    gateway.close()
  }
}

// Allow the previous runtime during an explicit rollback. Always reject model-facing tools at the gateway.
export function harnessVersion(bin = binary()) {
  try {
    return String(
      JSON.parse(readFileSync(resolve(dirname(bin), '../@deepseek-ai/dsh/package.json'), 'utf8')).version,
    )
  } catch {
    return 'unknown'
  }
}
function profile(bin: string) {
  return resolve(
    harnessVersion(bin) === '0.2.1-rc.3' ? 'personal/agent/locked-v4.yml' : 'personal/agent/locked.yml',
  )
}

export function routeModel(app: Personal, task: string, id: string, role: string) {
  const cfg = app.config
  const choice = cfg.routing?.[role as 'manager' | 'specialist' | 'review']
  if (choice && choice !== 'auto') return choice
  if (role === 'review' || role === 'code') return 'deepseek-v4-pro'
  const name = app.one('select name from agent_step where id=?', id)?.name
  const n = name?.match(/^adaptive-(\d+)-/)?.[1]
  if (n) {
    const def = app.one('select definition from role_instance where task=? and n=?', task, +n)?.definition
    if (def && JSON.parse(def).requestedTools.some((t: string) => ['python.run', 'terminal.run'].includes(t)))
      return 'deepseek-v4-pro'
  }
  return cfg.model
}
