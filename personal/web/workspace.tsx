import React, { useState } from 'react'
type R = Record<string, any>
type Props = {
  data: R
  send: (path: string, b: R, after?: (r: any) => void) => Promise<void>
  l: (a: string, b: string) => string
}
const services = [
  'gmail',
  'drive',
  'sheets',
  'docs',
  'slides',
  'forms',
  'calendar',
  'contacts',
  'tasks',
  'chat',
  'appscript',
  'search',
]
export function Workspace({ data, send, l }: Props) {
  const [backend, setBackend] = useState('workspace')
  const [note, status] = useState('')
  const ws = data.workspace
  return (
    <section className="card">
      <h2>Google Workspace MCP</h2>
      <p>
        {l(
          'Connect tools only. Choose services and reconnect to change permissions. Each change to Google data needs separate approval.',
          'ફક્ત સાધનો જોડો. પરવાનગી બદલવા ફરી જોડો. દરેક ફેરફાર પહેલાં મંજૂરી જરૂરી છે.',
        )}
      </p>
      {!data.integrations.google.configured && (
        <p>Set GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and RAJ_GOOGLE_KEY before connecting.</p>
      )}
      {ws.accounts.map((a: R) => (
        <article key={a.id}>
          <strong>{a.email}</strong> · {a.policy.backend}
          <p>
            {a.health} · {a.catalog.length} tools
          </p>
          <details>
            <summary>Services & tools</summary>
            {Object.entries(a.policy.services).map(([s, m]) => (
              <p key={s}>
                {s} · {String(m)} ·{' '}
                {a.catalog
                  .filter((t: R) => t.tool.startsWith(s + '.'))
                  .map((t: R) => t.tool.split('.')[1])
                  .join(', ') || 'Unavailable'}
              </p>
            ))}
          </details>
          <button onClick={() => send('workspace/discover', { id: a.id })}>Refresh tools</button>
          <button
            onClick={() => {
              if (
                confirm(
                  'Revoke Google access for ' +
                    a.email +
                    '? This may also revoke other grants from this Google Cloud project.',
                )
              )
                void send('workspace/disconnect', { id: a.id }, (r) =>
                  status(r.revoked ? 'Revoked' : 'Removed locally. Check Google account permissions.'),
                )
            }}
          >
            Disconnect account
          </button>
          <details>
            <summary>Watch a read tool every 15 minutes</summary>
            <form
              onSubmit={(e) => {
                e.preventDefault()
                const f = new FormData(e.currentTarget)
                let args
                try {
                  args = JSON.parse(String(f.get('args')))
                } catch {
                  return status('Invalid JSON')
                }
                if (
                  confirm(
                    'Send changed results to the current default AI model for a private report every time the result changes?',
                  )
                )
                  void send('workspace/poll', {
                    id: a.id,
                    input: { tool: f.get('tool'), args },
                    prompt: f.get('instruction'),
                  })
              }}
            >
              <select name="tool" required>
                {a.catalog
                  .filter((t: R) => t.mode === 'read')
                  .map((t: R) => (
                    <option key={t.tool}>{t.tool}</option>
                  ))}
              </select>
              <input name="args" aria-label="Tool arguments JSON" defaultValue="{}" />
              <input name="instruction" required placeholder="Report instructions" />
              <button>Start watch</button>
            </form>
          </details>
          {ws.polls
            .filter((p: R) => p.account === a.id)
            .map((p: R) => (
              <button key={p.id} onClick={() => send('workspace/poll', { remove: p.id })}>
                Stop watch {p.id.slice(0, 6)}
              </button>
            ))}
        </article>
      ))}
      <form
        onSubmit={(e) => {
          e.preventDefault()
          const values = Object.fromEntries(new FormData(e.currentTarget))
          void send(
            'workspace/connect',
            { backend, services: Object.fromEntries(Object.entries(values).filter(([, v]) => v)) },
            (r) => location.assign(r.url),
          )
        }}
      >
        <label>
          MCP server{' '}
          <select value={backend} onChange={(e) => setBackend(e.target.value)}>
            <option value="workspace">Workspace MCP · Docker</option>
            <option value="official">Google Official MCP</option>
          </select>
        </label>
        <div className="line" key={backend} style={{ flexWrap: 'wrap' }}>
          {services
            .filter((s) => backend === 'workspace' || !['forms', 'appscript', 'search'].includes(s))
            .map((s) => (
              <label key={s}>
                {s}{' '}
                <select name={s}>
                  <option value="">Off</option>
                  <option value="read">Read</option>
                  {s !== 'search' && <option value="write">Read + write</option>}
                </select>
              </label>
            ))}
        </div>
        <button disabled={!data.integrations.google.configured} className="primary">
          Connect Google Account
        </button>
      </form>
      <p>{note}</p>
      <details>
        <summary>Workspace activity</summary>
        {ws.activity.map((r: R) => (
          <p key={r.id}>
            {r.at} · {r.account.slice(0, 6)} · {r.action} · {r.status}
          </p>
        ))}
      </details>
    </section>
  )
}
export function WorkspacePicker({ data }: { data: R }) {
  const [id, choose] = useState('')
  const a = data.workspace.accounts.find((x: R) => x.id === id)
  if (!data.workspace.accounts.length) return null
  return (
    <details>
      <summary>Google Workspace tools</summary>
      <select name="wsAccount" value={a ? id : ''} onChange={(e) => choose(e.target.value)}>
        <option value="">Off</option>
        {data.workspace.accounts.map((x: R) => (
          <option key={x.id} value={x.id}>
            {x.email} · {x.policy.backend}
          </option>
        ))}
      </select>
      {a && (
        <section key={a.id + a.revision}>
          <p>
            Private task · Choose up to 24 tools. Results may reach other workers and their selected models.
          </p>
          <input type="hidden" name="wsRevision" value={a.revision} />
          <input name="wsWorkers" placeholder="Worker numbers e.g. 1,2 or blank for all" />
          {a.catalog.map((t: R) => (
            <div key={t.tool}>
              <label>
                <input type="checkbox" name={'ws-' + t.tool} />
                {t.tool} · {t.mode}
              </label>
            </div>
          ))}
        </section>
      )}
    </details>
  )
}
