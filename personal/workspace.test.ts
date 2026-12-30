import { it, expect, vi, afterEach, beforeEach } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  startWorkspace,
  finishWorkspace,
  workspaceEndpoints,
  disconnectWorkspace,
  workspaceToken,
} from './workspace.ts'
import { discover } from './agent/plugins.ts'

let home: string
const mock = vi.fn(async (url: string, init: RequestInit) => {
  if (url.endsWith('/token'))
    return Response.json({ access_token: 'synthetic', refresh_token: 'private-refresh' })
  if (url.endsWith('/userinfo')) return Response.json({ email: 'test@example.org', email_verified: true })
  expect(url).toBe('http://workspace:8000/mcp')
  expect(new Headers(init.headers).get('authorization')).toBe('Bearer synthetic')
  const { method, id } = JSON.parse(String(init.body))
  if (method === 'notifications/initialized') return new Response(null, { status: 202 })
  return Response.json({
    jsonrpc: '2.0',
    id,
    result:
      method === 'initialize'
        ? { protocolVersion: '2025-06-18' }
        : {
            tools: ['get_form', 'create_form', 'send_gmail_message'].map((name) => ({
              name,
              inputSchema: { type: 'object' },
            })),
          },
  })
})
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'workspace-'))
  vi.stubEnv('RAJ_WORKSPACE_ORIGIN', 'https://example.org')
  vi.stubEnv('GOOGLE_CLIENT_ID', 'sample')
  vi.stubEnv('GOOGLE_CLIENT_SECRET', 'sample')
  vi.stubEnv('RAJ_GOOGLE_KEY', Buffer.alloc(32, 3).toString('base64'))
  vi.stubGlobal('fetch', mock)
})
afterEach(() => {
  rmSync(home, { recursive: true, force: true })
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})
function flow(slot = 'personal', write = false) {
  const { proof, url } = startWorkspace('owner', { slot, services: ['forms'], write })
  const params = new URL(url).searchParams
  params.set('code', 'fake')
  return { proof, params }
}
it('binds consent to the live owner and rejects replay', async () => {
  const { proof, params } = flow()
  expect(params.get('scope')).not.toContain('gmail')
  expect(params.get('code_challenge_method')).toBe('S256')
  await expect(finishWorkspace(home, 'wrong', params, () => true)).rejects.toThrow()
  await expect(finishWorkspace(home, proof, params, () => false)).rejects.toThrow()
  await finishWorkspace(home, proof, params, (s) => s === 'owner')
  await expect(finishWorkspace(home, proof, params, () => true)).rejects.toThrow()
  expect(readFileSync(join(home, 'workspace-personal.enc')).includes('private-refresh')).toBe(false)
})
it('isolates service grants, filters discovery and invalidates old credentials', async () => {
  for (const slot of ['personal', 'office']) {
    const { proof, params } = flow(slot, slot === 'office')
    await finishWorkspace(home, proof, params, () => true)
  }
  expect((await discover('workspace-personal', home)).map((t) => t.name)).toEqual(['get_form'])
  expect((await discover('workspace-office', home)).map((t) => t.name)).toEqual(['get_form', 'create_form'])
  const prior = workspaceEndpoints(home)[0]!.account
  disconnectWorkspace(home, 'personal')
  expect(workspaceEndpoints(home).map((s) => s.name)).toEqual(['workspace-office'])
  const { proof, params } = flow()
  await finishWorkspace(home, proof, params, () => true)
  await expect(workspaceToken(home, prior)).rejects.toThrow('changed')
})
