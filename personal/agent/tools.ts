import { spawn, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { z } from 'zod'
import type { Personal, Input } from '../runtime.ts'
import { now } from '../clock.ts'

function dockerEnv() {
  return {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR,
    DOCKER_HOST: process.env.DOCKER_HOST,
  }
}
export async function sandboxReady() {
  if (
    process.env.RAJ_SANDBOX !== '1' ||
    (process.env.DOCKER_HOST && !process.env.DOCKER_HOST.startsWith('unix:///'))
  )
    return false
  try {
    const env = dockerEnv()
    const info = JSON.parse(
      (await promisify(execFile)('docker', ['info', '--format', '{{json .}}'], { env, timeout: 6000 }))
        .stdout,
    )
    await promisify(execFile)('docker', ['image', 'inspect', 'raj-sandbox:3'], { env, timeout: 6000 })
    return !!(
      info.SecurityOptions?.includes('name=rootless') &&
      info.CgroupVersion === '2' &&
      info.MemoryLimit &&
      info.CpuCfsQuota &&
      info.PidsLimit &&
      !info.Warnings?.some((s: string) => /without cgroups/i.test(s))
    )
  } catch {
    return false
  }
}
const spawnLimited = (
  bin: string,
  args: string[],
  input: string,
  signal: AbortSignal,
  env: NodeJS.ProcessEnv,
  limit = 8000000,
) =>
  new Promise<string>((resolve, reject) => {
    const child = spawn(bin, args, { env, signal, killSignal: 'SIGKILL' })
    child.stdin.on('error', () => {})
    child.stderr.resume()
    let size = 0
    const parts: Buffer[] = []
    child.stdout.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > limit) child.kill('SIGKILL')
      else parts.push(chunk)
    })
    child.on('error', () => reject(Error('Runner unavailable or cancelled')))
    child.on('close', (code) =>
      code === 0 && size <= limit
        ? resolve(Buffer.concat(parts).toString())
        : reject(Error('Runner failed or exceeded limits')),
    )
    child.stdin.end(input)
  })

export async function sandbox(script: string, project: string, stop: AbortSignal, tests = 'exit 1') {
  if (!(await sandboxReady()))
    throw Error('Sandbox unavailable. Rootless Docker with enforced cgroup v2 limits required.')
  const name = 'raj-' + randomUUID()
  const args = [
    'run',
    '-i',
    '--rm',
    '--pull=never',
    '--name',
    name,
    '--network=none',
    '--read-only',
    '--cap-drop=ALL',
    '--security-opt=no-new-privileges',
    '--memory=1g',
    '--memory-swap=1g',
    '--cpus=1',
    '--pids-limit=128',
    '--ulimit',
    'nofile=512:512',
    '--user',
    '10001:10001',
    '--tmpfs',
    '/work:rw,nosuid,nodev,size=1g,uid=10001,gid=10001',
    '-w',
    '/work',
    'raj-sandbox:3',
  ]
  const env = dockerEnv()
  try {
    const result = await spawnLimited(
      'docker',
      args,
      JSON.stringify({ script, project, tests }),
      AbortSignal.any([stop, AbortSignal.timeout(125000)]),
      env,
    )
    return z
      .object({
        diff: z.string().max(140000),
        exit: z.number(),
        output: z.string().max(32000),
        zip: z.string().max(7000000),
      })
      .parse(JSON.parse(result))
  } finally {
    await promisify(execFile)('docker', ['rm', '-f', name], { env, timeout: 6000 }).catch(() => {})
  }
}

export function artifact(app: Personal, id: string, name: string, buf: Buffer, body: string) {
  return app.store.atomic(() => {
    const file = app.file(name, buf, body)
    app.run('insert into agent_artifact values(?,?,?)', id, file, now())
    return file
  })
}
export async function browse(
  app: Personal,
  q: Input,
  stop: AbortSignal,
  child = false,
  tables = false,
  sameHost = false,
) {
  const py = process.env.RAJ_BROWSER_PYTHON || '.venv/bin/python'
  if (!existsSync(py)) throw Error('Install the Playwright browser runner first')
  const res = await spawnLimited(
    py,
    ['-I', 'services/browser/read.py'],
    JSON.stringify({ url: q.url, linked: q.linked, linkedChild: child, sameHost }),
    AbortSignal.any([stop, AbortSignal.timeout(45000)]),
    {
      PATH: '/usr/local/bin:/usr/bin:/bin',
      HOME: '/tmp',
      LANG: 'C.UTF-8',
      RAJ_CHROMIUM: process.env.RAJ_CHROMIUM,
      RAJ_PUBLIC_PROXY: process.env.RAJ_PUBLIC_PROXY,
      SSL_CERT_FILE: process.env.SSL_CERT_FILE,
    },
  )
  const page = z
    .object({
      candidates: z.array(z.string().max(500)).max(10).optional(),
      links: z.array(z.string().url()).max(3).optional(),
      body: z.string(),
      tables: z.string().optional(),
      image: z.string().optional(),
      pdf: z.string().optional(),
    })
    .parse(JSON.parse(res))
  stop.throwIfAborted()
  if (page.image)
    artifact(app, q.id, 'Browser-' + q.id.slice(0, 8) + '.png', Buffer.from(page.image, 'base64'), page.body)
  if (page.pdf)
    artifact(
      app,
      q.id,
      'Download-' + q.id.slice(0, 8) + '-' + randomUUID().slice(0, 5) + '.pdf',
      Buffer.from(page.pdf, 'base64'),
      page.body,
    )
  if (tables) return page.tables ?? 'No tables'
  const linked: string[] = []
  if (q.linked && !child)
    for (const url of page.links ?? []) {
      if (!q.url || new URL(url).origin !== new URL(q.url).origin) throw Error('Off-site download blocked')
      linked.push(await browse(app, { ...q, url }, stop, true))
    }
  return JSON.stringify({
    url: q.url,
    candidates: q.adaptive ? page.candidates : undefined,
    text: page.body.slice(0, child ? 2200 : linked.length ? 4500 : 9000),
    linked: linked.map((s) => JSON.parse(s)),
  })
}
