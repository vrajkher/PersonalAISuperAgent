import React, { useState } from 'react'
type Row = Record<string, any>
type Props = {
  data: Row
  l: (en: string, gu: string) => string
  send: (route: string, body: Row, after?: (r: any) => void) => Promise<void>
}
export function Plugins({ data, l, send, open }: Props & { open: (n: number) => void }) {
  const [list, set] = useState<Row[]>([])
  const [project, workspace] = useState('')
  const [server, selected] = useState('')
  return (
    <article className="stack">
      {data.workspace?.length > 0 && (
        <>
          <h2>Google Workspace MCP</h2>
          {data.workspace.map((a: Row) => (
            <section key={a.slot}>
              <h3>{a.slot === 'personal' ? l('Personal', 'વ્યક્તિગત') : l('Office', 'ઓફિસ')}</h3>
              {a.email || a.locked ? (
                <>
                  <p>
                    {a.email || l('Locked. Check encryption key.', 'કી તપાસો.')} · {a.services?.join(', ')} ·{' '}
                    {a.write ? l('Read and write', 'વાંચન અને ફેરફાર') : l('Read only', 'ફક્ત વાંચન')}
                  </p>
                  <button
                    onClick={() => {
                      if (
                        confirm(
                          l(
                            'Remove this local connection and invalidate grants?',
                            'આ જોડાણ અને તેની મંજૂરીઓ દૂર કરવી છે?',
                          ),
                        )
                      )
                        void send('workspace/disconnect', { slot: a.slot }, () => {
                          selected('')
                          set([])
                        })
                    }}
                  >
                    {l('Disconnect', 'જોડાણ દૂર કરો')}
                  </button>
                </>
              ) : (
                <form
                  className="stack"
                  onSubmit={(e) => {
                    e.preventDefault()
                    const form = new FormData(e.currentTarget)
                    const services = form.getAll('service')
                    if (!services.length) return alert(l('Choose a service', 'સેવા પસંદ કરો'))
                    void send(
                      'workspace/connect',
                      { slot: a.slot, services, write: form.has('write') },
                      (r) => location.assign(r.url),
                    )
                  }}
                >
                  <div>
                    {a.choices.map((name: string) => (
                      <label key={name}>
                        <input type="checkbox" name="service" value={name} />
                        {name}{' '}
                      </label>
                    ))}
                  </div>
                  <label>
                    <input type="checkbox" name="write" />{' '}
                    {l(
                      'Allow changes for selected services, subject to approval',
                      'પસંદ કરેલી સેવાઓમાં મંજૂરી બાદ ફેરફાર કરવાની છૂટ',
                    )}
                  </label>
                  <button type="submit">{l('Connect Google account', 'Google ખાતું જોડો')}</button>
                </form>
              )}
            </section>
          ))}
        </>
      )}
      <h2>{l('MCP and custom tools', 'MCP અને કસ્ટમ સાધનો')}</h2>
      <small>
        {l(
          'Discover tools on servers configured in RAJ_CONNECTORS. Grant access per project. Every call requires a separate approval.',
          'RAJ_CONNECTORSમાં ગોઠવેલા સર્વરનાં સાધનો શોધો. પ્રોજેક્ટની છૂટ અને દરેક ઉપયોગ માટે અલગ મંજૂરી જરૂરી છે.',
        )}
      </small>
      {data.connectors.map((s: Row) => (
        <div key={s.name}>
          <button
            onClick={() =>
              send('plugins/discover', { server: s.name }, (rows) => {
                selected(s.name)
                set(rows)
              })
            }
          >
            {l('Discover', 'શોધો')} · {s.name}
          </button>{' '}
          <small>
            {s.kind} · {s.url}
          </small>
        </div>
      ))}
      {server && (
        <>
          <strong>
            {server} · {list.length}
          </strong>
          <input
            placeholder={l('Project name', 'પ્રોજેક્ટનું નામ')}
            value={project}
            onChange={(e) => workspace(e.target.value)}
          />
          {list.map((t) => (
            <details key={t.name}>
              <summary>{t.name}</summary>
              <p>{t.description}</p>
              <pre>{JSON.stringify(t.inputSchema, null, 2)}</pre>
              <button
                onClick={() => send('plugins/propose', { project, server, tool: t.name }, () => open(6))}
              >
                {l('Review access', 'પરવાનગી ચકાસો')}
              </button>
            </details>
          ))}
        </>
      )}
      {data.plugins.map((g: Row) => (
        <div key={g.id}>
          {g.project || l('General', 'સામાન્ય')} · {g.server} / {g.tool.name}{' '}
          <button onClick={() => send('plugins/remove', { id: g.id })}>{l('Revoke', 'રદ કરો')}</button>
        </div>
      ))}
    </article>
  )
}
export function History({ l, send, fork }: Omit<Props, 'data'> & { fork: (r: Row) => void }) {
  const [rows, set] = useState<Row[] | null>(null)
  return (
    <details className="card">
      <summary>{l('Search full history and fork a task', 'જૂનાં કામ શોધો અને નવું કામ શરૂ કરો')}</summary>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault()
          void send('history/search', Object.fromEntries(new FormData(e.currentTarget)), set)
        }}
      >
        <input
          name="project"
          placeholder={l('Project name · blank for General', 'પ્રોજેક્ટનું નામ · સામાન્ય માટે ખાલી')}
        />
        <input
          name="q"
          placeholder={l('Search non-private conversations', 'પહેલાની વાતચીત શોધો')}
          required
          maxLength={120}
        />
        <button>{l('Search history', 'ઇતિહાસ શોધો')}</button>
      </form>
      {rows?.length === 0 && <p>{l('No matches', 'કંઈ મળ્યું નથી')}</p>}
      {rows?.map((r) => (
        <article key={r.id}>
          <strong>{r.prompt}</strong>
          <p>{r.excerpt}</p>
          <button onClick={() => fork(r)}>{l('Fork in Adaptive', 'Adaptiveમાં નવું કામ')}</button>
        </article>
      ))}
    </details>
  )
}
export function Preview({ file, send, l }: Omit<Props, 'data'> & { file: Row }) {
  const [image, set] = useState<Row>()
  const load = (page: number) => send('preview', { id: file.id, page }, (r) => set({ ...r, page }))
  if (/\.zip$/i.test(file.name)) return null
  return !image ? (
    <button onClick={() => load(1)}>{l('Preview', 'જુઓ')}</button>
  ) : (
    <div className="preview">
      <button onClick={() => set(undefined)}>{l('Close', 'બંધ કરો')}</button>
      {image.reflow && <small>{l('Text preview · reflowed', 'લખાણની ઝલક')}</small>}
      {!/\.(png|jpe?g)$/i.test(file.name) && (
        <>
          <button disabled={image.page === 1} onClick={() => load(image.page - 1)}>
            ←
          </button>{' '}
          {image.page} <button onClick={() => load(image.page + 1)}>→</button>
        </>
      )}
      <img src={'data:image/' + image.type + ';base64,' + image.data} alt={file.name} />
    </div>
  )
}
export function JobControl({ l, data, t, send, n = 0 }: Props & { t: Row; n?: number }) {
  if (!['queued', 'working', 'waiting'].includes(t.status)) return null
  const held = data.holds.some((r: Row) => r.task === t.id && r.n === n)
  return (
    <>
      {t.input.adaptive && (
        <button
          type="button"
          onClick={() => send('team/control', { id: t.id, n, action: held ? 'resume' : 'pause' })}
        >
          {held ? l('Resume', 'ફરી શરૂ કરો') : l('Pause after step', 'પગલા પછી રોકો')}
        </button>
      )}
      {!n && t.status === 'queued' && (
        <select
          aria-label="Queue priority"
          value={
            ['high', 'normal', 'low'][data.priorities.find((r: Row) => r.task === t.id)?.rank] ||
            t.input.priority ||
            'normal'
          }
          onChange={(e) => send('team/control', { id: t.id, action: 'priority', priority: e.target.value })}
        >
          <option value="high">↑ {l('High', 'ઊંચી')}</option>
          <option value="normal">{l('Normal', 'સામાન્ય')}</option>
          <option value="low">↓ {l('Low', 'ઓછી')}</option>
        </select>
      )}
    </>
  )
}
export function Board({ l, data, send, t }: Props & { t: Row }) {
  const mail = data.mail.filter((m: Row) => m.task === t.id)
  const timeline = [
    ...data.workers
      .filter((w: Row) => w.task === t.id)
      .map((w: Row) => ({ id: w.id, at: Date.parse(w.started), label: w.name + ' · ' + w.status })),
    ...mail.map((m: Row) => ({
      id: m.seq,
      at: m.at,
      label:
        '#' +
        m.sender +
        ' → #' +
        m.recipient +
        ' · ' +
        m.kind +
        ' · ' +
        (m.seen ? l('Read', 'વાંચ્યું') : l('New', 'નવું')),
      body: m.body,
    })),
  ].sort((a, b) => a.at - b.at)
  return (
    <div>
      <JobControl {...{ l, data, send, t }} />
      <details>
        <summary>
          {l('Team inbox and timeline', 'ટીમ સંદેશા અને સમયક્રમ')} · {mail.length}
        </summary>
        {timeline.map((e) => (
          <div key={e.id} className="receipt">
            <small>
              {new Date(e.at).toLocaleTimeString()} · {e.label}
            </small>
            {e.body && <p>{e.body}</p>}
          </div>
        ))}
      </details>
    </div>
  )
}
