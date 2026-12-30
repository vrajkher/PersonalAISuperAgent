import { createHash, randomBytes, randomUUID, createCipheriv, createDecipheriv } from 'node:crypto'
import { readFileSync, writeFileSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import type { Personal } from '../runtime.ts'
import { permissions, scopes, type Permissions } from './services.ts'
const env = process.env
const file = (app: Personal, id: string) =>
  join(app.home, 'workspace-' + z.string().uuid().parse(id) + '.enc')
const key = () => Buffer.from(env.RAJ_GOOGLE_KEY || '', 'base64')
const redirect = () => env.WORKSPACE_REDIRECT_URI || 'http://127.0.0.1:3090/api/personal/workspace/callback'
const pending = new Map<
  string,
  { session: string; proof: string; verifier: string; until: number; policy: Permissions }
>()
export function install(app: Personal) {
  app.store.db
    .exec(`CREATE TABLE IF NOT EXISTS ws_account(id TEXT PRIMARY KEY,email TEXT,subject TEXT,policy TEXT,revision TEXT,catalog TEXT,health TEXT,UNIQUE(subject,policy));
 CREATE TABLE IF NOT EXISTS ws_log(id INTEGER PRIMARY KEY,account TEXT,action TEXT,status TEXT,at TEXT);
 CREATE TABLE IF NOT EXISTS ws_poll(id TEXT PRIMARY KEY,account TEXT,spec TEXT,cursor TEXT,due INTEGER);`)
}
export function log(app: Personal, id: string, action: string, status: string) {
  app.run(
    'insert into ws_log(account,action,status,at) values(?,?,?,?)',
    id,
    action,
    status,
    new Date().toISOString(),
  )
}
export function account(app: Personal, id: string) {
  const row = app.one('select * from ws_account where id=?', id)
  if (!row) throw Error('Google account disconnected')
  return {
    ...row,
    id,
    email: String(row.email),
    revision: String(row.revision),
    policy: permissions.parse(JSON.parse(row.policy)),
    tools: JSON.parse(row.catalog) as Record<string, any>[],
  }
}
export function begin(session: string, raw: unknown) {
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET || key().length !== 32)
    throw Error('Google settings incomplete')
  const policy = permissions.parse(raw)
  const url = new URL(redirect())
  if (url.protocol !== 'https:' && url.hostname !== '127.0.0.1') throw Error('Google callback requires HTTPS')
  const state = randomUUID(),
    proof = randomUUID(),
    verifier = randomBytes(48).toString('base64url'),
    scope = scopes(policy).join(' ')
  for (const [s, p] of pending) if (p.until < Date.now() || p.session === session) pending.delete(s)
  pending.set(state, { session, proof, policy, verifier, until: Date.now() + 600000 })
  return {
    state,
    proof,
    url:
      'https://accounts.google.com/o/oauth2/v2/auth?' +
      new URLSearchParams({
        client_id: env.GOOGLE_CLIENT_ID,
        redirect_uri: redirect(),
        response_type: 'code',
        state,
        scope,
        prompt: 'select_account consent',
        access_type: 'offline',
        code_challenge_method: 'S256',
        code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      }),
  }
}
async function google(endpoint: string, init: RequestInit) {
  const r = await fetch(endpoint, { ...init, signal: AbortSignal.timeout(20000), redirect: 'error' })
  if (!r.ok) throw Error('Google authorization failed')
  return r.json()
}
async function tokens(fields: Record<string, string>) {
  return z
    .object({
      access_token: z.string().min(1),
      refresh_token: z.string().min(1).optional(),
      scope: z.string().optional(),
    })
    .parse(
      await google('https://oauth2.googleapis.com/token', {
        method: 'POST',
        body: new URLSearchParams({
          ...fields,
          client_id: env.GOOGLE_CLIENT_ID!,
          client_secret: env.GOOGLE_CLIENT_SECRET!,
        }),
      }),
    )
}
function save(app: Personal, id: string, refresh: string) {
  const iv = randomBytes(12),
    c = createCipheriv('aes-256-gcm', key(), iv)
  c.setAAD(Buffer.from(id))
  const body = Buffer.concat([c.update(refresh), c.final()])
  const tmp = join(app.home, randomUUID() + '.enc')
  writeFileSync(tmp, Buffer.concat([iv, c.getAuthTag(), body]), { mode: 0o600, flag: 'wx', flush: true })
  renameSync(tmp, file(app, id))
}
function read(app: Personal, id: string) {
  const b = readFileSync(file(app, id)),
    d = createDecipheriv('aes-256-gcm', key(), b.subarray(0, 12))
  d.setAAD(Buffer.from(id))
  d.setAuthTag(b.subarray(12, 28))
  return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString()
}
export async function finish(
  app: Personal,
  params: URLSearchParams,
  cookie: string,
  valid: (s: string) => boolean,
) {
  const state = params.get('state') || '',
    p = pending.get(state)
  if (!p || cookie !== p.proof || p.until < Date.now() || !valid(p.session))
    throw Error('Google state invalid')
  pending.delete(state)
  if (params.has('error') || !params.get('code')) throw Error('Google authorization denied')
  const t = await tokens({
    grant_type: 'authorization_code',
    code: params.get('code')!,
    code_verifier: p.verifier,
    redirect_uri: redirect(),
  })
  if (
    !t.refresh_token ||
    scopes(p.policy).some((s) => s.startsWith('https:') && !t.scope?.split(' ').includes(s))
  )
    throw Error('Google permissions incomplete')
  const user = z
    .object({ email: z.string().email(), sub: z.string().min(1), email_verified: z.literal(true) })
    .parse(
      await google('https://www.googleapis.com/oauth2/v3/userinfo', {
        headers: { Authorization: 'Bearer ' + t.access_token },
      }),
    )
  if (!valid(p.session)) throw Error('Google session ended')
  const old = app
    .all('select * from ws_account where subject=?', user.sub)
    .find((r) => JSON.parse(r.policy).backend === p.policy.backend)
  const id = old?.id ?? randomUUID()
  save(app, id, t.refresh_token)
  app.run(
    "insert or replace into ws_account values(?,?,?,?,?,'[]','Discovering')",
    id,
    user.email,
    user.sub,
    JSON.stringify(p.policy),
    randomUUID(),
  )
  log(app, id, 'connect', 'connected')
  return id
}
const busy = new Map<string, Promise<string>>()
export async function access(app: Personal, id: string) {
  const before = account(app, id)
  let work = busy.get(id)
  if (!work) {
    work = tokens({ grant_type: 'refresh_token', refresh_token: read(app, id) })
      .then((t) => {
        if (account(app, id).revision !== before.revision) throw Error('Permission denied')
        if (t.refresh_token) save(app, id, t.refresh_token)
        return t.access_token
      })
      .finally(() => busy.delete(id))
    busy.set(id, work)
  }
  return work
}
export async function disconnect(app: Personal, id: string) {
  account(app, id)
  let refresh = ''
  try {
    refresh = read(app, id)
  } catch {}
  app.run('delete from ws_account where id=?', id)
  app.run('delete from ws_poll where account=?', id)
  rmSync(file(app, id), { force: true })
  app.run(
    "update personal_approval set status='cancelled' where action='scope' and status in ('pending','approved') and json_extract(payload,'$.destination.account')=?",
    id,
  )
  const revoked =
    !!refresh &&
    (await fetch('https://oauth2.googleapis.com/revoke', {
      method: 'POST',
      body: new URLSearchParams({ token: refresh }),
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
    })
      .then((r) => r.ok)
      .catch(() => false))
  log(app, id, 'disconnect', revoked ? 'revoked' : 'local only')
  return { revoked }
}
