import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose'
import { z } from 'zod'

const issuer = 'https://auth.openai.com'
export const resource = 'https://api.openai.com/v1'
const dynamic = 'dynamic_agent_client'
const secret = () => randomBytes(32).toString('base64url')
const required = ['offline_access', 'resource.invoke', 'chatgpt.tokens.use.direct']
type Credentials = { access: string; refresh: string; expires: number; scope: string }
type Account = {
  id: string
  client: string
  subject: string
  label: string
  tokens?: Credentials
  models: { slug: string; display_name: string }[]
}
type Vault = { host: string; accounts: Account[] }
type Attempt = {
  session: string
  proof: string
  state: string
  nonce: string
  verifier: string
  redirect: string
  expires: number
  account?: Account
}
const tokenSchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1),
  expires_in: z.number().positive(),
  id_token: z.string().optional(),
  scope: z.string().optional(),
  token_type: z.string().optional(),
})

export class ProviderPause extends Error {}
const reconnect = () => new ProviderPause('ChatGPT needs permission. Reconnect the same account in Settings.')
async function request(url: string, options: RequestInit = {}) {
  try {
    return await fetch(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(15000) })
  } catch {
    throw new ProviderPause('ChatGPT connection unavailable. Check network and resume.')
  }
}
async function exchange(fields: Record<string, string>, prior?: Credentials) {
  const r = await request(issuer + '/api/accounts/oauth/token', {
    method: 'POST',
    body: new URLSearchParams({ ...fields, resource }),
  })
  if (!r.ok) throw reconnect()
  const t = tokenSchema.safeParse(await r.json().catch(() => null))
  if (!t.success) throw reconnect()
  const v = t.data,
    scope = v.scope ?? prior?.scope ?? ''
  if (
    (v.token_type && v.token_type.toLowerCase() !== 'bearer') ||
    !required.every((s) => scope.split(/\s+/).includes(s))
  )
    throw reconnect()
  return {
    idToken: v.id_token,
    tokens: {
      access: v.access_token,
      refresh: v.refresh_token,
      expires: Date.now() + 1000 * v.expires_in,
      scope,
    },
  }
}

const discovery = async () => {
  const r = await request(issuer + '/.well-known/openid-configuration')
  if (!r.ok) throw reconnect()
  return z
    .object({
      issuer: z.literal(issuer),
      jwks_uri: z.string().startsWith(issuer + '/'),
      revocation_endpoint: z
        .string()
        .startsWith(issuer + '/')
        .optional(),
    })
    .parse(await r.json())
}

// One vault per locked RAJ installation. Only public account references enter SQLite.
export class ChatAccounts {
  private vault: Vault
  private file: string
  private keyPath: string
  private pending?: Attempt
  private rotating = new Map<string, Promise<void>>()
  private closing = new Set<string>()
  private inFlight = new Map<string, AbortController>()
  private revision = 0
  private jwks?: JWTVerifyGetKey
  constructor(home: string, keys?: JWTVerifyGetKey) {
    this.file = join(home, 'chatgpt.enc')
    this.keyPath = process.env.RAJ_CHATGPT_KEY_FILE || join(home, 'chatgpt.key')
    this.jwks = keys
    this.vault = { host: 'urn:uuid:' + randomUUID(), accounts: [] }
    if (existsSync(this.file)) {
      const b = readFileSync(this.file)
      const d = createDecipheriv('aes-256-gcm', this.key(), b.subarray(0, 12))
      d.setAuthTag(b.subarray(12, 28))
      this.vault = JSON.parse(Buffer.concat([d.update(b.subarray(28)), d.final()]).toString())
    }
  }
  private key() {
    if (!existsSync(this.keyPath) && !existsSync(this.file) && !process.env.RAJ_CHATGPT_KEY_FILE)
      writeFileSync(this.keyPath, randomBytes(32), { mode: 0o600, flag: 'wx' })
    const key = readFileSync(this.keyPath)
    if (key.length !== 32) throw Error('ChatGPT key file must contain 32 binary bytes')
    return key
  }
  private save() {
    const iv = randomBytes(12),
      c = createCipheriv('aes-256-gcm', this.key(), iv)
    const data = Buffer.concat([c.update(JSON.stringify(this.vault)), c.final()])
    const tmp = this.file + '.' + randomUUID() + '.enc'
    writeFileSync(tmp, Buffer.concat([iv, c.getAuthTag(), data]), { mode: 0o600, flag: 'wx', flush: true })
    renameSync(tmp, this.file)
  }
  list() {
    return this.vault.accounts.map(({ id, label, models, tokens }) => ({
      id,
      label,
      models,
      connected: !!tokens && !this.closing.has(id),
    }))
  }
  private get(id: string) {
    const a = this.vault.accounts.find((a) => a.id === id)
    if (!a || this.closing.has(id)) throw reconnect()
    return a
  }
  start(session: string, port: number, id?: string) {
    const account = id ? this.get(id) : undefined
    if (account?.tokens) throw Error('ChatGPT account already connected. Disconnect to sign in again.')
    this.save()
    const p = (this.pending = {
      session,
      account,
      proof: secret(),
      verifier: secret(),
      state: secret(),
      nonce: secret(),
      redirect: 'http://127.0.0.1:' + port + '/auth/callback',
      expires: Date.now() + 600000,
    })
    const params = new URLSearchParams({
      client_id: account?.client ?? dynamic,
      ext_agent_host_id: this.vault.host,
      response_type: 'code',
      redirect_uri: p.redirect,
      scope: 'openid profile email ' + required.join(' '),
      resource,
      state: p.state,
      nonce: p.nonce,
      code_challenge_method: 'S256',
      code_challenge: createHash('sha256').update(p.verifier).digest('base64url'),
    })
    if (!account) params.set('agent_name_hint', '1raj super agents for CA, CMA, CS')
    this.revision++
    return { url: issuer + '/api/accounts/authorize?' + params, proof: p.proof }
  }
  cancel(session: string) {
    if (this.pending?.session === session) {
      this.pending = undefined
      this.revision++
    }
  }
  async complete(params: URLSearchParams, proof: string, valid: (session: string) => boolean) {
    const p = this.pending,
      revision = this.revision
    if (
      !p ||
      proof !== p.proof ||
      !valid(p.session) ||
      Date.now() >= p.expires ||
      params.get('state') !== p.state
    )
      throw reconnect()
    this.pending = undefined
    const client = params.get('client_id') ?? p.account?.client,
      code = params.get('code')
    if (
      params.has('error') ||
      !client ||
      !code ||
      client === dynamic ||
      (p.account && client !== p.account.client)
    )
      throw reconnect()
    const { tokens, idToken } = await exchange({
      client_id: client,
      code,
      code_verifier: p.verifier,
      redirect_uri: p.redirect,
      grant_type: 'authorization_code',
    })
    if (!idToken) throw reconnect()
    this.jwks ??= createRemoteJWKSet(new URL((await discovery()).jwks_uri))
    const { payload } = await jwtVerify(idToken, this.jwks, {
      issuer,
      audience: client,
      algorithms: ['RS256', 'ES256'],
      requiredClaims: ['exp', 'sub', 'nonce', 'iat'],
    })
    if (
      payload.nonce !== p.nonce ||
      !payload.sub ||
      (payload.azp && payload.azp !== client) ||
      (Array.isArray(payload.aud) && payload.aud.length > 1 && payload.azp !== client)
    )
      throw reconnect()
    const existing = this.vault.accounts.find((a) => a.client === client)
    if (
      existing !== p.account ||
      (existing && existing.subject !== payload.sub) ||
      !valid(p.session) ||
      revision !== this.revision
    )
      throw reconnect()
    const account: Account = existing ?? {
      id: randomUUID(),
      client,
      subject: payload.sub,
      label: typeof payload.email === 'string' ? payload.email : 'ChatGPT',
      models: [],
    }
    if (!existing) this.vault.accounts.push(account)
    account.tokens = tokens
    this.save()
    await this.catalog(account.id)
  }
  private async refresh(a: Account) {
    const prior = a.tokens!
    const { tokens } = await exchange(
      { grant_type: 'refresh_token', refresh_token: prior.refresh, client_id: a.client },
      prior,
    )
    if (a.tokens !== prior) throw reconnect()
    a.tokens = tokens
    this.save()
  }
  async access(id: string, slug?: string) {
    const a = this.get(id)
    if (!a.tokens) throw reconnect()
    if (slug && !a.models.some((m) => m.slug === slug))
      throw new ProviderPause('ChatGPT model unavailable. Refresh models in Settings.')
    if (a.tokens.expires < Date.now() + 60000) {
      let job = this.rotating.get(id)
      if (!job) {
        job = this.refresh(a).finally(() => this.rotating.delete(id))
        this.rotating.set(id, job)
      }
      await job
    }
    if (!this.get(id).tokens) throw reconnect()
    if (!this.inFlight.has(id)) this.inFlight.set(id, new AbortController())
    return { access: a.tokens.access, signal: this.inFlight.get(id)!.signal }
  }
  async catalog(id: string) {
    const { access, signal } = await this.access(id)
    const r = await request(resource + '/models', { headers: { Authorization: 'Bearer ' + access } })
    if (!r.ok || signal.aborted) throw reconnect()
    const entries = z
      .object({
        models: z.array(
          z.object({
            slug: z.string(),
            display_name: z.string().optional(),
            visibility: z.string().optional(),
          }),
        ),
      })
      .parse(await r.json())
    if (signal.aborted) throw reconnect()
    this.get(id).models = entries.models
      .filter((m) => m.visibility === 'list' && /^[\w.-]{1,128}$/.test(m.slug))
      .map((m) => ({ slug: m.slug, display_name: m.display_name || m.slug }))
    this.save()
  }
  async disconnect(id: string) {
    const a = this.get(id)
    this.revision++
    this.pending = undefined
    this.closing.add(id)
    this.inFlight.get(id)?.abort()
    this.inFlight.delete(id)
    await this.rotating.get(id)?.catch(() => {})
    const token = a.tokens?.refresh
    delete a.tokens
    a.models = []
    this.save()
    try {
      if (!token) return true
      const endpoint = (await discovery()).revocation_endpoint
      if (!endpoint) return false
      for (let attempt = 0; attempt < 2; attempt++) {
        const r = await request(endpoint, {
          method: 'POST',
          body: new URLSearchParams({ client_id: a.client, token, token_type_hint: 'refresh_token' }),
        }).catch(() => null)
        if (r?.ok) return true
        if (r && r.status < 500) break
        if (!attempt) await new Promise((done) => setTimeout(done, 500))
      }
      return false
    } catch {
      return false
    } finally {
      this.closing.delete(id)
    }
  }
}
