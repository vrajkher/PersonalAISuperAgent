import { notices } from './operations.ts'
import { key } from '../src/core/index.ts'
import { Personal, task } from './runtime.ts'

export function acceptTelegram(app: Personal, u: any, owner: string) {
  app.store.atomic(() => {
    const m = u.message
    if (
      m?.chat?.type === 'private' &&
      String(m.from?.id) === owner &&
      String(m.chat.id) === owner &&
      m.text?.trim() &&
      m.text.length <= 12000
    ) {
      const match = /^\/(agent|super)\s+([\s\S]+)/.exec(m.text)
      const input = task.parse({ prompt: match?.[2]?.trim() || m.text, mode: match?.[1] || 'quick' })
      app.submit(
        { ...input, id: stable('event', String(u.update_id)), thread: stable('chat', owner) },
        'telegram',
      )
    }
    app.run("insert or replace into personal_kv values('offset',?)", String(u.update_id + 1))
  })
}
function stable(kind: string, id: string) {
  return key(kind, id).replace(/^(.{8})(.{4}).(.{3}).(.{3})(.+)$/, '$1-$2-4$3-a$4-$5')
}
export async function telegram(app: Personal, token: string, owner: string) {
  async function call(method: string, data: object) {
    const r = await fetch('https://api.telegram.org/bot' + token + '/' + method, {
      method: 'POST',
      body: JSON.stringify(data),
      headers: { 'content-type': 'application/json' },
      signal: AbortSignal.timeout(20000),
    })
    if (!r.ok) throw Error('Telegram unavailable')
    const response = (await r.json()) as any
    if (!response.ok) throw Error('Telegram failed')
    return response.result
  }
  for (;;) {
    try {
      if (app.config.paused) {
        await new Promise((r) => setTimeout(r, 2000))
        continue
      }
      const offset = Number(app.one("select value from personal_kv where id='offset'")?.value ?? 0)
      const updates = await call('getUpdates', { offset, timeout: 5, allowed_updates: ['message'] })
      for (const u of updates) acceptTelegram(app, u, owner)
      for (const note of app.all(
        "select * from notification where status='pending' order by rowid limit 10",
      )) {
        if (app.config.paused) break
        const kind = note.kind as keyof typeof notices
        if (
          process.env.TELEGRAM_NOTIFICATIONS !== '1' &&
          !(kind === 'approval' && process.env.TELEGRAM_APPROVAL_ALERTS === '1')
        )
          continue
        if (
          kind === 'approval' &&
          !app.one("select 1 from personal_approval where id=? and status='pending'", note.id.slice(9))
        ) {
          app.run("update notification set status='expired' where id=?", note.id)
          continue
        }
        app.run("update notification set status='sending' where id=?", note.id)
        try {
          await call('sendMessage', {
            chat_id: owner,
            text: '1raj · ' + notices[kind] + '. Open your private dashboard.',
          })
          app.run("update notification set status='sent' where id=?", note.id)
        } catch {
          app.run("update notification set status='unknown' where id=?", note.id)
        }
      }
      for (const row of app.all("select * from personal_task where delivery='pending'")) {
        if (app.config.paused) break
        app.run("update personal_task set delivery='sending' where id=?", row.id)
        try {
          for (const text of row.result.match(/[^]{1,3500}/gu) ?? [])
            await call('sendMessage', { chat_id: owner, text })
          app.run("update personal_task set delivery='sent' where id=?", row.id)
        } catch {
          app.run("update personal_task set delivery='unknown' where id=?", row.id)
          app.log('telegram.unknown', row.id)
        }
      }
    } catch {
      app.log('telegram.unavailable')
      await new Promise((r) => setTimeout(r, 30000))
    }
  }
}
