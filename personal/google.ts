import { policy, adaptiveEnabled } from './agent/adaptive-store.ts'
import { createHash, createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { readFileSync, writeFileSync, renameSync, rmSync, existsSync } from 'node:fs'
import { z } from 'zod'
import type { Personal } from './runtime.ts'
import { convert } from './docs.ts'

const env = process.env,
  root = 'https://www.googleapis.com',
  gmail = 'https://gmail.googleapis.com/gmail/v1/users/me',
  calendar = root + '/calendar/v3/calendars/primary/events'
const digest = (b: Buffer | string) => createHash('sha256').update(b).digest('base64url')
const key = () => Buffer.from(env.RAJ_GOOGLE_KEY || '', 'base64')
const path = (app: Personal) => join(app.home, 'google.enc')
const callback = () =>
  env.GOOGLE_REDIRECT_URI || 'http://127.0.0.1:3090/api/personal/integrations/google/callback'
const credentials = () => ({ client_id: env.GOOGLE_CLIENT_ID!, client_secret: env.GOOGLE_CLIENT_SECRET! })
const nonce = new Map<string, { session: string; expires: number; verifier: string }>()
const accountSchema = z.object({ email: z.string().email(), refresh: z.string().min(1) })
function account(app: Personal) {
  const b = readFileSync(path(app)),
    d = createDecipheriv('aes-256-gcm', key(), b.subarray(0, 12))
  d.setAuthTag(b.subarray(12, 28))
  return accountSchema.parse(JSON.parse(Buffer.concat([d.update(b.subarray(28)), d.final()]).toString()))
}
export function googleStatus(app: Personal) {
  const configured = !!(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET && key().length === 32)
  try {
    return { configured, email: existsSync(path(app)) ? account(app).email : '' }
  } catch {
    return { configured, email: '', locked: true }
  }
}
export function connect(session: string) {
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET || key().length !== 32)
    throw Error('Google settings incomplete')
  for (const [id, v] of nonce) if (v.expires < Date.now() || v.session === session) nonce.delete(id)
  const state = randomUUID(),
    verifier = randomBytes(48).toString('base64url')
  nonce.set(state, { session, expires: Date.now() + 600000, verifier })
  const scope = [
    'openid',
    'email',
    ...['gmail.readonly', 'gmail.compose', 'drive.readonly', 'drive.file', 'calendar.events'].map(
      (s) => root + '/auth/' + s,
    ),
  ].join(' ')
  return {
    url:
      'https://accounts.google.com/o/oauth2/v2/auth?' +
      new URLSearchParams({
        client_id: env.GOOGLE_CLIENT_ID,
        redirect_uri: callback(),
        response_type: 'code',
        access_type: 'offline',
        prompt: 'consent',
        scope,
        state,
        code_challenge: digest(verifier),
        code_challenge_method: 'S256',
      }),
  }
}
async function checked(url: string, init: RequestInit = {}) {
  const r = await fetch(url, { ...init, signal: AbortSignal.timeout(30000), redirect: 'error' })
  if (!r.ok) throw Error('Google HTTP ' + r.status)
  return r
}
async function token(fields: Record<string, string>) {
  const r = await checked('https://oauth2.googleapis.com/token', {
    method: 'POST',
    body: new URLSearchParams({ ...credentials(), ...fields }),
  })
  return z
    .object({ access_token: z.string().min(1), refresh_token: z.string().optional() })
    .parse(await r.json())
}
const auth = (access: string) => ({ Authorization: 'Bearer ' + access })
export async function complete(app: Personal, session: string, params: URLSearchParams) {
  const state = params.get('state') || '',
    entry = nonce.get(state)
  if (!entry || entry.session !== session || entry.expires < Date.now() || !params.get('code'))
    throw Error('Google state invalid')
  nonce.delete(state)
  const t = await token({
    code: params.get('code')!,
    grant_type: 'authorization_code',
    redirect_uri: callback(),
    code_verifier: entry.verifier,
  })
  const user = (await (
    await checked(root + '/oauth2/v3/userinfo', { headers: auth(t.access_token) })
  ).json()) as any
  if (!user.email_verified) throw Error('Google email unverified')
  const data = accountSchema.parse({ email: user.email, refresh: t.refresh_token })
  const iv = randomBytes(12),
    c = createCipheriv('aes-256-gcm', key(), iv)
  const body = Buffer.concat([c.update(JSON.stringify(data)), c.final()])
  const tmp = path(app) + '.' + randomUUID()
  writeFileSync(tmp, Buffer.concat([iv, c.getAuthTag(), body]), { mode: 0o600, flag: 'wx' })
  disconnect(app)
  renameSync(tmp, path(app))
}
export function disconnect(app: Personal) {
  nonce.clear()
  rmSync(path(app), { force: true })
  app.run("delete from personal_kv where id='backup.drive'")
  app.run(
    "update personal_approval set status='cancelled' where action in ('google','backup-drive') and status in ('pending','approved')",
  )
}
async function access(app: Personal, email: string) {
  const a = account(app)
  if (a.email !== email) throw Error('Google account changed')
  return (await token({ refresh_token: a.refresh, grant_type: 'refresh_token' })).access_token
}
const id = z.string().regex(/^[A-Za-z0-9_-]{1,200}$/)
export const source = z.object({
  service: z.enum(['gmail', 'calendar', 'drive', 'file']),
  query: z.string().trim().min(1).max(300),
  email: z.string().email(),
})
async function bytes(r: Response) {
  const chunks: Buffer[] = []
  let total = 0
  for await (const part of r.body! as any) {
    total += part.length
    if (total > 10485760) throw Error('File too large')
    chunks.push(Buffer.from(part))
  }
  return Buffer.concat(chunks)
}
export async function readGoogle(app: Personal, input: z.infer<typeof source>, signal: AbortSignal) {
  const { service, query, email } = source.parse(input)
  const headers = auth(await access(app, email))
  const get = async (url: string) => {
    signal.throwIfAborted()
    const res = await checked(url, { headers })
    return JSON.parse((await bytes(res)).toString())
  }
  if (service === 'calendar') {
    const r = await get(
      calendar +
        '?singleEvents=true&orderBy=startTime&maxResults=20&timeMin=' +
        encodeURIComponent(new Date().toISOString()) +
        '&q=' +
        encodeURIComponent(query === '*' ? '' : query),
    )
    return JSON.stringify(
      (r.items ?? []).map(({ id, summary, start, end, description }: any) => ({
        id,
        summary,
        start,
        end,
        description,
      })),
    ).slice(0, 16000)
  }
  const drive = root + '/drive/v3/files'
  if (service === 'drive') {
    const q =
      "trashed=false and name contains '" + query.replaceAll('\\', '\\\\').replaceAll("'", "\\'") + "'"
    return JSON.stringify(
      (await get(drive + '?pageSize=20&fields=files(id,name,mimeType)&q=' + encodeURIComponent(q))).files ??
        [],
    )
  }
  if (service === 'file') {
    const url = drive + '/' + id.parse(query)
    const { name, mimeType } = await get(url + '?fields=name,mimeType')
    const format: Record<string, string> = {
      'application/vnd.google-apps.document': 'text/plain',
      'application/vnd.google-apps.spreadsheet':
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    }
    const mime = format[mimeType]
    const kind = mime ? (mime === 'text/plain' ? 'txt' : 'xlsx') : name.split('.').pop().toLowerCase()
    if (!['txt', 'md', 'csv', 'pdf', 'xlsx', 'docx', 'png', 'jpg', 'jpeg'].includes(kind))
      throw Error('Unsupported file')
    const buf = await bytes(
      await checked(url + (mime ? '/export?mimeType=' + encodeURIComponent(mime) : '?alt=media'), {
        headers,
      }),
    )
    return (await convert(kind, buf)).toString().slice(0, 20000)
  }
  const matches = await get(gmail + '/messages?maxResults=8&q=' + encodeURIComponent(query))
  const mails = []
  for (const item of matches.messages ?? []) {
    const msg = await get(gmail + '/messages/' + id.parse(item.id) + '?format=full')
    const parts: string[] = []
    const visit = async (p: any): Promise<void> => {
      if (p.mimeType === 'text/plain' && p.body?.data)
        parts.push(Buffer.from(p.body.data, 'base64url').toString().slice(0, 3000))
      if (
        p.mimeType === 'application/pdf' &&
        p.body?.attachmentId &&
        p.body.size < 6000000 &&
        parts.length < 4
      ) {
        const a = await get(gmail + '/messages/' + item.id + '/attachments/' + id.parse(p.body.attachmentId))
        parts.push((await convert('pdf', Buffer.from(a.data, 'base64url'))).toString().slice(0, 4000))
      }
      for (const sub of p.parts ?? []) await visit(sub)
    }
    await visit(msg.payload)
    mails.push({
      id: item.id,
      headers: msg.payload.headers.filter((h: any) => /^(from|subject|date)$/i.test(h.name)),
      snippet: msg.snippet,
      parts,
    })
  }
  return JSON.stringify({ messages: mails, more: !!matches.nextPageToken }).slice(0, 22000)
}

const subject = z
  .string()
  .trim()
  .min(1)
  .max(250)
  .regex(/^[^\r\n]+$/)
const mail = z.object({
  type: z.enum(['draft', 'send']),
  to: z.string().email(),
  subject,
  body: z.string().min(1).max(20000),
})
const event = z
  .object({
    type: z.literal('event'),
    eventId: id.optional(),
    subject,
    start: z.string().datetime(),
    end: z.string().datetime(),
  })
  .refine((x) => Date.parse(x.start) < Date.parse(x.end))
const upload = z.object({
  type: z.literal('upload'),
  file: z.string().uuid(),
  folder: id.optional(),
  format: z.enum(['original', 'doc', 'sheet']).default('original'),
})
const share = z.object({ type: z.literal('share'), file: id, to: z.string().email() })
const action = z.union([mail, event, upload, share])
export function requestGoogle(app: Personal, raw: unknown, binding?: Record<string, unknown>) {
  const a = action.parse(raw),
    email = googleStatus(app).email
  if (!email) throw Error('Google unavailable')
  if (a.type === 'upload') {
    const f = app.one('select name,data from personal_file where id=?', a.file)
    if (!f) throw Error('Missing file')
    return app.approval('google', { email, binding, ...a, name: f.name, hash: digest(f.data) })
  }
  return app.approval('google', { email, binding, ...a })
}
async function uploadFile(
  accessToken: string,
  data: Buffer,
  name: string,
  folder?: string,
  mimeType?: string,
) {
  const boundary = randomUUID()
  const meta = { name, mimeType, parents: folder ? [id.parse(folder)] : undefined }
  const mime = name.endsWith('.xlsx')
    ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    : name.endsWith('.csv')
      ? 'text/csv'
      : /\.(txt|md)$/.test(name)
        ? 'text/plain'
        : 'application/octet-stream'
  const payload = Buffer.concat([
    Buffer.from(
      '--' +
        boundary +
        '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n' +
        JSON.stringify(meta) +
        '\r\n--' +
        boundary +
        '\r\nContent-Type: ' +
        mime +
        '\r\n\r\n',
    ),
    data,
    Buffer.from('\r\n--' + boundary + '--\r\n'),
  ])
  return checked(root + '/upload/drive/v3/files?uploadType=multipart', {
    method: 'POST',
    headers: { ...auth(accessToken), 'Content-Type': 'multipart/related; boundary=' + boundary },
    body: payload,
  })
}
export async function backupUpload(app: Personal, policy: string, data: Buffer, name: string) {
  const { email, folder } = JSON.parse(policy)
  const bearer = await access(app, email)
  if (app.config.paused || app.one("select value from personal_kv where id='backup.drive'")?.value !== policy)
    throw Error('Upload cancelled')
  await uploadFile(bearer, data, name, id.parse(folder))
}
export async function deliver(app: Personal, ref: string) {
  const row = app.one(
    "select a.payload,d.expires from personal_approval a join agent_decision d on a.id=d.id where a.id=? and a.action='google' and a.status='approved'",
    ref,
  )
  if (!row) return
  const data = JSON.parse(row.payload),
    a = action.parse(data)
  if (!app.run("update personal_approval set status='sending' where id=? and status='approved'", ref).changes)
    return
  let status = 'failed'
  try {
    const check = () => {
      if (!data.binding) return
      const b = data.binding
      const op = app.one(
        "select t.input from tool_operation o join personal_task t on t.id=o.task where o.id=? and o.task=? and o.worker=? and o.approval=? and o.version=? and o.tool=? and o.status='awaiting_approval' and t.status in ('working','waiting')",
        b.operation,
        b.task,
        b.worker,
        ref,
        b.version,
        b.tool,
      )
      if (
        app.one(
          'select 1 from team_hold h join role_instance r on h.task=r.task where r.id=? and h.n in (0,r.n)',
          b.worker,
        )
      )
        throw Error('Paused')
      if (!op || !adaptiveEnabled() || b.version !== 1) throw Error('Cancelled')
      const q = JSON.parse(op.input)
      policy(app, q)
      if (q.scope?.writes !== data.email) throw Error('Permission changed')
    }
    check()
    const bearer = await access(app, data.email)
    check()
    if (app.config.paused || row.expires <= Date.now() || googleStatus(app).email !== data.email)
      throw Error('Cancelled')
    const post = async (url: string, body: unknown, method = 'POST') => {
      status = 'unknown'
      await checked(url, {
        method,
        headers: { ...auth(bearer), 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
    }
    if (a.type === 'upload') {
      const f = app.one('select name,data from personal_file where id=?', a.file)
      if (!f || f.name !== data.name || digest(f.data) !== data.hash) throw Error('File changed')
      status = 'unknown'
      await uploadFile(
        bearer,
        f.data,
        f.name,
        a.folder,
        a.format === 'doc'
          ? 'application/vnd.google-apps.document'
          : a.format === 'sheet'
            ? 'application/vnd.google-apps.spreadsheet'
            : undefined,
      )
    } else if (a.type === 'share') {
      await post(root + '/drive/v3/files/' + a.file + '/permissions', {
        type: 'user',
        role: 'reader',
        emailAddress: a.to,
      })
    } else if (a.type === 'event') {
      await post(
        calendar + (a.eventId ? '/' + a.eventId : ''),
        { summary: a.subject, start: { dateTime: a.start }, end: { dateTime: a.end } },
        a.eventId ? 'PATCH' : 'POST',
      )
    } else {
      const raw = Buffer.from(
        'To: ' +
          a.to +
          '\r\nSubject: =?UTF-8?B?' +
          Buffer.from(a.subject).toString('base64') +
          '?=\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n' +
          Buffer.from(a.body).toString('base64'),
      ).toString('base64url')
      if (a.type === 'draft') await post(gmail + '/drafts', { message: { raw } })
      else await post(gmail + '/messages/send', { raw })
    }
    status = 'sent'
  } catch {
    app.log('google.' + status, ref)
  } finally {
    app.run('update personal_approval set status=? where id=?', status, ref)
  }
}
