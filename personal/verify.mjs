// Local, single-owner deployment checks. Never print credentials, prompts or model output.
import { request } from 'node:http'
import { setTimeout as wait } from 'node:timers/promises'

let cookie = ''
function call(path, body) {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port: Number(process.env.PORT || 3090),
        path: '/api/personal/' + path,
        method: body ? 'POST' : 'GET',
        headers: { 'X-RAJ': '1', 'Content-Type': 'application/json', Cookie: cookie },
        signal: AbortSignal.timeout(10000),
      },
      (res) => {
        const session = res.headers['set-cookie']?.[0]
        if (session) cookie = session.split(';')[0]
        let data = ''
        res.setEncoding('utf8')
        res.on('data', (chunk) => {
          data += chunk
        })
        res.on('error', reject)
        res.on('end', () => {
          if (res.statusCode !== 200) return reject(Error(path + ' HTTP ' + res.statusCode))
          try {
            resolve(JSON.parse(data))
          } catch {
            reject(Error('Invalid server response'))
          }
        })
      },
    )
    req.on('error', reject)
    req.end(body ? JSON.stringify(body) : undefined)
  })
}

async function verify() {
  const mode = process.argv[2]
  if (mode && !['--live', '--coding', '--adaptive'].includes(mode))
    throw Error('Choose --live, --adaptive or --coding')
  if (!process.env.RAJ_PASSWORD) throw Error('Load the same environment file as the server')
  await call('login', { password: process.env.RAJ_PASSWORD })
  try {
    const info = await call('integrations')
    console.log('Owner login OK. Configured integrations', info)
    if (!mode) return
    const adaptive = mode === '--adaptive'
    const coding = mode === '--coding'
    const config = await call('config')
    const accounts = await call('chatAccounts')
    const ready = (model) => {
      if (!model.startsWith('chatgpt:')) return info.deepseek && info.harness
      const [, id, slug] = model.split(':')
      return accounts.some((a) => a.connected && a.id === id && a.models.some((m) => m.slug === slug))
    }
    const choices = [config.model, ...Object.values(config.routing ?? {}).filter((m) => m !== 'auto')]
    if (!choices.every(ready) || (coding && !info.sandbox))
      throw Error('Required integration missing. No task sent.')
    if (config.reviewTeam) throw Error('Team review enabled. Use Chat and Task Planner for this test.')
    if (config.paused) throw Error('Processing paused. No task sent.')
    const { id } = await call('chat', {
      mode: 'super',
      private: true,
      adaptive,
      terminal: coding,
      prompt:
        (adaptive ? 'Plan two independent roles and verify their results. ' : '') +
        (coding ? 'Create sum.py, test it with assertions, and print the result. ' : '') +
        'Independently verify 125.50 + 74.50. Return only the total using ASCII digits with two decimals.',
    })
    console.log('Check task', id)
    for (let i = 0; i < 300; i++) {
      await wait(2000)
      const task = (await call('tasks')).find((row) => row.id === id)
      if (!task || !['queued', 'working'].includes(task.status)) {
        const steps = await call('tasks/' + id + '/steps')
        const workers = adaptive
          ? (await call('tasks/' + id + '/plan')).roles.filter((r) => r.status === 'done')
          : steps.filter((s) => s.name.startsWith('worker-') && s.status === 'done')
        if (
          task?.status !== 'done' ||
          !/^200(?:\.00)?$/.test(task.result.trim()) ||
          workers.length < 2 ||
          !steps.some((s) => s.role === 'review' && s.status === 'done')
        )
          throw Error('Check task result and worker evidence in Tasks')
        if (
          coding &&
          (!steps.some(
            (s) =>
              s.role === 'terminal' &&
              s.status === 'done' &&
              JSON.parse(s.result).exit === 0 &&
              /\b200\b/.test(JSON.parse(s.result).output),
          ) ||
            !(await call('tasks/' + id + '/artifacts')).some((f) => f.name.endsWith('.zip')))
        )
          throw Error('Missing successful console evidence or project ZIP')
        console.log('Verified total and review with', workers.length, 'workers')
        return
      }
    }
    throw Error('Check timed out. Task may still be running. Inspect Tasks before repeating.')
  } finally {
    await call('logout', {})
  }
}
verify().catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
