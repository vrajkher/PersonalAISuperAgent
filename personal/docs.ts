import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'

export function convert(kind: string, input: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const p = spawn(
      existsSync('.venv/bin/python') ? '.venv/bin/python' : 'python3',
      ['-I', 'services/documents/process.py', kind],
      {
        timeout: 35000,
        env: { PATH: '/usr/local/bin:/usr/bin:/bin', LANG: 'C.UTF-8', HOME: '/tmp', OMP_THREAD_LIMIT: '1' },
      },
    )
    const chunks: Buffer[] = []
    let size = 0
    p.stdout.on('data', (b: Buffer) => {
      size += b.length
      if (size > 8e6) p.kill()
      else chunks.push(b)
    })
    p.stderr.resume()
    p.stdin.on('error', () => {})
    p.on('error', () => reject(Error('Document processor unavailable')))
    p.on('close', (code) =>
      code === 0 && size <= 8e6
        ? resolve(Buffer.concat(chunks))
        : reject(Error('Unsupported, invalid or oversized document')),
    )
    p.stdin.end(input)
  })
}
