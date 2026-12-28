import { promisify } from 'node:util'
import { execFile } from 'node:child_process'
import { mkdir, readFile, unlink, stat, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { india, now } from './clock.ts'
import type { Personal } from './runtime.ts'
import { backupUpload } from './google.ts'

export function operations(app: Personal) {
  app.store.db.exec(`
 CREATE TABLE IF NOT EXISTS notification(id TEXT PRIMARY KEY,kind TEXT,at TEXT,status TEXT);
 UPDATE notification SET status='unknown' where status='sending';
 CREATE TABLE IF NOT EXISTS backup_log(id TEXT PRIMARY KEY,day TEXT,at TEXT,status TEXT,remote TEXT);
 UPDATE backup_log SET status='interrupted' WHERE status='working';
 UPDATE backup_log SET remote='unknown' WHERE remote='sending';
 `)
}
export const notices = {
  done: 'Task completed',
  failed: 'Task failed',
  report: 'Report ready',
  backup: 'Backup failed',
  budget: 'Token budget warning',
  approval: 'Approval needed',
  question: 'Task needs your input',
}
export function notify(app: Personal, kind: keyof typeof notices, id: string) {
  const enabled =
    process.env.TELEGRAM_NOTIFICATIONS === '1' ||
    (kind === 'approval' && process.env.TELEGRAM_APPROVAL_ALERTS === '1')
  app.run(
    'insert or ignore into notification values(?,?,?,?)',
    kind + '-' + id,
    kind,
    now(),
    enabled && process.env.TELEGRAM_TOKEN && process.env.TELEGRAM_OWNER ? 'pending' : 'local',
  )
}
export function retention(rows: { id: string; day: string }[]) {
  const days = new Set<string>(),
    weeks = new Set<number>()
  return rows.filter((row) => {
    const week = Math.floor((Date.parse(row.day) + 3 * 86400000) / 604800000)
    const daily = days.size < 7 && !days.has(row.day),
      weekly = weeks.size < 4 && !weeks.has(week)
    days.add(row.day)
    weeks.add(week)
    return !daily && !weekly
  })
}
const busy = new WeakSet<Personal>()
export async function snapshot(app: Personal, manual = false, clock = india()) {
  const key = process.env.RAJ_BACKUP_KEY_FILE
  if (!key || busy.has(app) || (!manual && clock.slice(11) < '02:00')) return
  const day = clock.slice(0, 10)
  if (!manual && app.one("select 1 from backup_log where day=? and status in ('verified','failed')", day))
    return
  const id = 'raj-' + day + '-' + randomUUID() + '.gpg',
    dir = join(app.home, 'backups'),
    archive = join(dir, id)
  const run = (mode: string, path: string) =>
    promisify(execFile)('python3', ['personal/backup.py', mode, path, archive], {
      timeout: 300000,
      env: { HOME: app.home, PATH: '/usr/local/bin:/usr/bin:/bin', RAJ_BACKUP_KEY_FILE: key },
    })
  app.run("insert into backup_log values(?,?,?,'working','off')", id, day, now())
  busy.add(app)
  try {
    if ((await stat(key)).mode & 0o077) throw Error('Private passphrase file required')
    await mkdir(dir, { recursive: true, mode: 0o700 })
    await run('backup', join(app.home, 'personal.sqlite'))
    const test = await mkdtemp(join(dir, '.test-'))
    try {
      await run('restore', join(test, 'test.sqlite'))
    } finally {
      await rm(test, { recursive: true, force: true })
    }
    app.run("update backup_log set status='verified' where id=?", id)
    app.log('backup.verified', id)
    const policy = app.one("select value from personal_kv where id='backup.drive'")?.value
    if (policy && !app.config.paused) {
      app.run("update backup_log set remote='sending' where id=?", id)
      try {
        if ((await stat(archive)).size > 100 * 1024 ** 2) throw Error('Backup too large for upload')
        await backupUpload(app, policy, await readFile(archive), id)
        app.run("update backup_log set remote='uploaded' where id=?", id)
      } catch {
        app.run("update backup_log set remote='unknown' where id=?", id)
        notify(app, 'backup', id)
      }
    }
    const rows = app.all("select id,day from backup_log where status='verified' order by at desc") as {
      id: string
      day: string
    }[]
    for (const old of retention(rows)) {
      if (!/^raj-[\da-f-]+\.gpg$/.test(old.id)) continue
      await unlink(join(dir, old.id)).catch((e) => {
        if (e.code !== 'ENOENT') throw e
      })
      app.run("update backup_log set status='pruned' where id=?", old.id)
    }
  } catch {
    app.run("update backup_log set status='failed' where id=? and status='working'", id)
    notify(app, 'backup', id)
    app.log('backup.failed', id)
  } finally {
    busy.delete(app)
  }
}
