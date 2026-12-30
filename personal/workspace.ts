import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto'
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'

const catalog = {
  gmail: [
    'gmail.readonly',
    'gmail.compose',
    'search_gmail_messages get_gmail_message_content get_gmail_thread_content',
    'draft_gmail_message send_gmail_message',
  ],
  drive: [
    'drive.readonly',
    'drive.file',
    'search_drive_files list_drive_items get_drive_file_content',
    'create_drive_folder create_drive_file',
  ],
  docs: ['documents.readonly', 'documents', 'get_doc_content', 'create_doc modify_doc_text'],
  sheets: [
    'spreadsheets.readonly',
    'spreadsheets',
    'get_spreadsheet_info read_sheet_values',
    'create_spreadsheet modify_sheet_values',
  ],
  slides: [
    'presentations.readonly',
    'presentations',
    'get_presentation',
    'create_presentation batch_update_presentation',
  ],
  forms: [
    'forms.body.readonly forms.responses.readonly',
    'forms.body',
    'get_form list_form_responses get_form_response',
    'create_form batch_update_form',
  ],
  calendar: ['calendar.readonly', 'calendar.events', 'list_calendars get_events', 'manage_event'],
  contacts: ['contacts.readonly', 'contacts', 'search_contacts get_contact list_contacts', 'manage_contact'],
} as const
const slotSchema = z.enum(['personal', 'office'])
type Slot = z.infer<typeof slotSchema>
const options = z.object({
  slot: slotSchema,
  services: z
    .array(z.enum(Object.keys(catalog) as (keyof typeof catalog)[]))
    .min(1)
    .max(8),
  write: z.boolean(),
})
const stored = options.extend({ email: z.email(), refresh: z.string().min(1), revision: z.uuid() })
const pending = new Map<
  string,
  {
    session: string
    verifier: string
    end: number
    selection: z.infer<typeof options>
  }
>()
const env = process.env
const key = () => Buffer.from(env.RAJ_GOOGLE_KEY || '', 'base64')
const file = (home: string, slot: Slot) => join(home, 'workspace-' + slot + '.enc')
export const callbackPath = '/api/personal/workspace/callback'
function redirect() {
  const url = new URL(env.RAJ_WORKSPACE_ORIGIN!)
  if (
    url.origin !== env.RAJ_WORKSPACE_ORIGIN ||
    (url.protocol !== 'https:' && url.origin !== 'http://127.0.0.1:3090')
  )
    throw Error('Invalid origin')
  return url.origin + callbackPath
}
function enabled() {
  return !!(
    env.RAJ_WORKSPACE_ORIGIN &&
    env.GOOGLE_CLIENT_ID &&
    env.GOOGLE_CLIENT_SECRET &&
    key().length === 32
  )
}
function read(home: string, slot: Slot) {
  const bytes = readFileSync(file(home, slot))
  const d = createDecipheriv('aes-256-gcm', key(), bytes.subarray(0, 12))
  d.setAAD(Buffer.from(redirect() + ':' + slot + ':' + env.GOOGLE_CLIENT_ID))
  d.setAuthTag(bytes.subarray(12, 28))
  return stored.parse(JSON.parse(Buffer.concat([d.update(bytes.subarray(28)), d.final()]).toString()))
}
export function workspace(home: string) {
  if (!enabled()) return []
  return slotSchema.options.map((slot) => {
    const base = { slot, choices: Object.keys(catalog) }
    if (!existsSync(file(home, slot))) return base
    try {
      const { email, services, write, revision } = read(home, slot)
      const tools = services.flatMap((service) => {
        const [, , reads, writes] = catalog[service]
        return (reads + (write ? ' ' + writes : '')).split(' ')
      })
      return { ...base, email, services, write, revision, tools }
    } catch {
      return { ...base, locked: true }
    }
  })
}
export function workspaceEndpoints(home: string) {
  return workspace(home).flatMap((s) =>
    'tools' in s && s.tools
      ? [
          {
            name: 'workspace-' + s.slot,
            kind: 'mcp' as const,
            url: 'http://workspace:8000/mcp',
            tools: s.tools,
            account: { slot: s.slot, revision: s.revision, email: s.email },
          },
        ]
      : [],
  )
}
export function disconnectWorkspace(home: string, raw: unknown) {
  const slot = slotSchema.parse(raw)
  for (const [id, p] of pending) if (p.selection.slot === slot) pending.delete(id)
  rmSync(file(home, slot), { force: true })
}
export function startWorkspace(session: string, raw: unknown) {
  if (!enabled()) throw Error('Google settings incomplete')
  const selection = options.parse(raw)
  const proof = randomBytes(32).toString('base64url')
  const verifier = randomBytes(48).toString('base64url')
  const state = createHash('sha256').update(proof).digest('base64url')
  for (const [id, p] of pending) if (p.end < Date.now() || p.session === session) pending.delete(id)
  const scopes = selection.services.flatMap((service) => {
    const [reads, writes] = catalog[service]
    return (reads + (selection.write ? ' ' + writes : '')).split(' ')
  })
  const params = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID!,
    redirect_uri: redirect(),
    state,
    response_type: 'code',
    prompt: 'select_account consent',
    access_type: 'offline',
    scope: 'openid email ' + scopes.map((s) => 'https://www.googleapis.com/auth/' + s).join(' '),
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
  })
  pending.set(state, { session, verifier, selection, end: Date.now() + 600000 })
  return { proof, url: 'https://accounts.google.com/o/oauth2/v2/auth?' + params }
}
async function exchange(fields: Record<string, string>) {
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
    body: new URLSearchParams({
      ...fields,
      client_id: env.GOOGLE_CLIENT_ID!,
      client_secret: env.GOOGLE_CLIENT_SECRET!,
    }),
  })
  if (!res.ok) throw Error('Google authorization failed')
  return z
    .object({ access_token: z.string().min(1), refresh_token: z.string().optional() })
    .parse(await res.json())
}
export async function finishWorkspace(
  home: string,
  proof: string,
  params: URLSearchParams,
  live: (id: string) => boolean,
) {
  const state = createHash('sha256').update(proof).digest('base64url')
  const p = pending.get(state)
  const code = params.get('code')
  if (!p || !code || params.get('state') !== state || p.end < Date.now() || !live(p.session))
    throw Error('Invalid flow')
  pending.delete(state)
  const { slot } = p.selection
  const t = await exchange({
    code,
    code_verifier: p.verifier,
    redirect_uri: redirect(),
    grant_type: 'authorization_code',
  })
  const res = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
    headers: { Authorization: 'Bearer ' + t.access_token },
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
  })
  if (!res.ok) throw Error('Google identity unavailable')
  const user = z.object({ email_verified: z.literal(true), email: z.email() }).parse(await res.json())
  const row = stored.parse({
    ...p.selection,
    email: user.email,
    refresh: t.refresh_token,
    revision: randomUUID(),
  })
  if (!live(p.session) || existsSync(file(home, slot))) throw Error('Account changed')
  const iv = randomBytes(12)
  const c = createCipheriv('aes-256-gcm', key(), iv)
  c.setAAD(Buffer.from(redirect() + ':' + slot + ':' + env.GOOGLE_CLIENT_ID))
  const data = Buffer.concat([c.update(JSON.stringify(row)), c.final()])
  const tmp = file(home, slot) + '.' + randomUUID()
  writeFileSync(tmp, Buffer.concat([iv, c.getAuthTag(), data]), { mode: 0o600, flag: 'wx' })
  renameSync(tmp, file(home, slot))
}
export async function workspaceToken(home: string, account: { slot: Slot; revision: string }) {
  const row = read(home, account.slot)
  if (!enabled() || row.revision !== account.revision) throw Error('Google connection changed')
  const t = await exchange({ grant_type: 'refresh_token', refresh_token: row.refresh })
  if (read(home, account.slot).revision !== row.revision) throw Error('Google connection changed')
  return t.access_token
}
