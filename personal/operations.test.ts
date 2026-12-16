import { it, expect, vi } from 'vitest'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { Personal } from './runtime.ts'
import { snapshot, retention } from './operations.ts'
it('retains seven daily snapshots and four distinct calendar weeks', () => {
  const rows = Array.from({ length: 50 }, (_, i) => ({
    id: String(i),
    day: new Date(Date.UTC(2026, 1, 28 - i)).toISOString().slice(0, 10),
  }))
  const kept = rows.filter((r) => !retention(rows).includes(r))
  expect(kept.slice(0, 7)).toEqual(rows.slice(0, 7))
  expect(kept).toHaveLength(9)
})
it('restores encrypted snapshots paused with approvals expired and memory intact', async () => {
  const home = mkdtempSync(join(tmpdir(), 'raj-snap-')),
    key = join(home, 'pass')
  const app = new Personal(join(home, 'personal.sqlite'))
  try {
    writeFileSync(key, 'temporary test passphrase', { mode: 0o600 })
    vi.stubEnv('RAJ_BACKUP_KEY_FILE', key)
    const ref = app.approval('memory', { title: 'Language', body: 'Gujarati' })
    app.approve(ref, true)
    app.approval('form', { sample: true })
    await snapshot(app, false, '2026-02-01T01:59')
    expect(app.all('select * from backup_log')).toHaveLength(0)
    await snapshot(app, false, '2026-02-01T02:00')
    const log = app.one('select * from backup_log')!
    expect(log.status).toBe('verified')
    const target = join(home, 'restore', 'personal.sqlite')
    execFileSync('python3', ['personal/backup.py', 'restore', target, join(home, 'backups', log.id)], {
      env: { ...process.env, HOME: home },
      stdio: 'pipe',
    })
    const copy = new Personal(target)
    try {
      expect(copy.config.paused).toBe(true)
      expect(copy.one("select status from personal_approval where action='form'")?.status).toBe('expired')
      expect(copy.one('select body from personal_note')?.body).toBe('Gujarati')
    } finally {
      copy.store.db.close()
    }
  } finally {
    app.store.db.close()
    vi.unstubAllEnvs()
    rmSync(home, { recursive: true, force: true })
  }
}, 30000)
