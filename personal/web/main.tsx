import './style.css'
import React, { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'

const base = '/api/personal/'
type R = Record<string, any>
const pages = [
  'Chat',
  'Tasks',
  'Library',
  'Memory',
  'Skills',
  'Schedules',
  'Approvals',
  'Activity',
  'Usage',
  'Settings',
]
const names = ['ચેટ', 'કામ', 'ફાઇલો', 'યાદો', 'કૌશલ્ય', 'સમયપત્રક', 'મંજૂરી', 'પ્રવૃત્તિ', 'વપરાશ', 'સેટિંગ્સ']
const icons = ['✧', '☷', '▤', '◇', '✥', '◷', '✓', '↳', '▥', '⚙']
const date = (s: string) =>
  new Date(s).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' })
const button = (s: string, fn: () => void) => (
  <button type="button" onClick={fn}>
    {s}
  </button>
)
function App() {
  const [data, set] = useState<R | null>(null),
    [gu, lang] = useState(false),
    [dark, theme] = useState(false),
    [page, go] = useState(0)
  const [error, err] = useState(''),
    [thread, chat] = useState(crypto.randomUUID()),
    [prompt, write] = useState(''),
    [filter, find] = useState('')
  const [found, results] = useState<R[]>([]),
    [file, select] = useState(''),
    [draft, edit] = useState<R>({}),
    [menu, show] = useState(false)
  const l = (en: string, g: string) => (gu ? g : en)
  async function api(route: string, body?: R) {
    const r = await fetch(
      base + route,
      body
        ? {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-RAJ': '1' },
            body: JSON.stringify(body),
          }
        : {},
    )
    const j = await r.json()
    if (r.status === 401) set(null)
    if (!r.ok) throw Error(j.error || 'Request failed')
    return j
  }
  async function refresh() {
    try {
      set(await api('state'))
    } catch (e) {
      if ((e as Error).message !== 'Sign in') err('Connection lost')
    }
  }
  useEffect(() => {
    void refresh()
    const t = setInterval(refresh, 2200)
    return () => clearInterval(t)
  }, [])
  useEffect(() => {
    document.documentElement.className = dark ? 'dark' : ''
  }, [dark])
  function open(p: number) {
    go(p)
    find('')
    err('')
    show(false)
    edit({})
    window.scrollTo(0, 0)
  }
  async function send(path: string, value: R, after?: (r: any) => void) {
    try {
      err('')
      const r = await api(path, value)
      await refresh()
      after?.(r)
    } catch (e) {
      err((e as Error).message)
    }
  }
  function form(handler: (b: R, f: HTMLFormElement) => void) {
    return (e: React.FormEvent<HTMLFormElement>) => {
      e.preventDefault()
      const f = e.currentTarget
      handler(Object.fromEntries(new FormData(f)), f)
    }
  }
  const logo = (
    <div className="logo">
      <img src="/icon.svg" alt="" />
      RAJ <small>Personal AI</small>
    </div>
  )
  const notice = error && (
    <p role="alert" onClick={() => err('')}>
      {error} ×
    </p>
  )
  const language = button(gu ? 'English' : 'ગુજરાતી', () => lang(!gu))
  if (!data)
    return (
      <div className="login">
        <form className="card" onSubmit={form((b) => send('login', b))}>
          {logo}
          <h1>{l('Welcome back', 'સ્વાગત છે')}</h1>
          <label>
            {l('Workspace password', 'પાસવર્ડ')}
            <input name="password" type="password" autoComplete="current-password" required />
          </label>
          {notice}
          <button className="primary">{l('Sign in', 'લૉગિન કરો')} →</button>
          {language}
        </form>
      </div>
    )
  const { tasks, files, notes, integrations, config, approvals, schedules, events, usage, totals, versions } = data
  const messages = tasks.filter((x: R) => x.thread === thread).reverse()
  const nav = gu ? names : pages
  const list = (rows: R[], render: (r: R) => React.ReactNode) =>
    rows.length ? (
      rows.map((r, i) => <article key={r.id ?? i}>{render(r)}</article>)
    ) : (
      <p className="muted">{l('Nothing here yet.', 'હાલ કોઈ નોંધ નથી.')}</p>
    )
  const del = (kind: string, id: string) =>
    button(l('Delete…', 'દૂર કરો…'), () => send('delete', { kind, id }, () => open(6)))
  const badges = (s: string) => <small className={'badge ' + s}>{s}</small>
  const download = (f: R) => (
    <a href={base + 'files/' + f.id} download>
      {f.name} ↓
    </a>
  )
  function openChat(r: R) {
    chat(r.thread)
    open(0)
  }
  const actions = (r: R) => (
    <div className="line">
      {badges(r.status)}
      <small>{date(r.at)} IST</small>
      {['working', 'queued', 'failed'].includes(r.status) &&
        button(r.status === 'failed' ? 'Retry' : 'Stop', () =>
          send('tasks', { id: r.id, action: r.status === 'failed' ? 'retry' : 'stop' }),
        )}
      {files
        .filter((f: R) => f.id === r.id)
        .map((f: R) => (
          <span key={f.id}>{download(f)}</span>
        ))}
    </div>
  )
  const options = (
    <div className="line">
      <select aria-label="Document" name="file" value={file} onChange={(e) => select(e.target.value)}>
        <option value="">{l('Attach file', 'ફાઇલ જોડો')}</option>
        {files.map((f: R) => (
          <option key={f.id} value={f.id}>
            {f.name}
          </option>
        ))}
      </select>
      <select aria-label="Skill" name="skill">
        <option value="">{l('Skill', 'કૌશલ્ય')}</option>
        {notes
          .filter((r: R) => r.kind === 'skill')
          .map((n: R) => (
            <option key={n.id} value={n.id}>
              {n.title}
            </option>
          ))}
      </select>
      {['team', 'research', 'pdf'].map((n, i) => (
        <label key={n}>
          <input type="checkbox" disabled={i === 1 && !integrations.search} name={n} />
          {[l('Team', 'ટીમ'), l('Web search', 'શોધ'), 'PDF'][i]}
        </label>
      ))}
    </div>
  )
  const flags = (b: R) => ({
    ...b,
    file: b.file || undefined,
    skill: b.skill || undefined,
    team: !!b.team,
    research: !!b.research,
    pdf: !!b.pdf,
  })
  const active = tasks.filter((r: R) => ['queued', 'working'].includes(r.status))
  return (
    <div className="shell">
      <aside className={menu ? 'open' : ''}>
        {logo}
        <button
          className="primary"
          onClick={() => {
            chat(crypto.randomUUID())
            write('')
            select('')
            open(0)
          }}
        >
          ＋ {l('New chat', 'નવી ચેટ')}
        </button>
        <nav>
          {pages.map((p, i) => (
            <button key={p} className={page === i ? 'on' : ''} onClick={() => open(i)}>
              <b>{icons[i]}</b>
              {nav[i]}
              {i === 6 && approvals.length > 0 ? ' · ' + approvals.length : ''}
            </button>
          ))}
        </nav>
        <small>{l('Recent', 'તાજેતરની ચેટ')}</small>
        {tasks.slice(0, 4).map((r: R) => (
          <button className="recent" key={r.id} onClick={() => openChat(r)}>
            {r.input.prompt}
          </button>
        ))}
        <footer>{button(l('Sign out', 'લૉગઆઉટ'), () => send('logout', {}, () => location.reload()))}</footer>
      </aside>
      <main
        onClick={() => {
          if (menu) show(false)
        }}
      >
        <header>
          <button className="mobile" onClick={() => show(!menu)}>
            ☰
          </button>
          <strong>{nav[page]}</strong>
          <span className="space" />
          {config.paused ? badges('paused') : active.length ? badges(active.length + ' active') : null}
          {language}
          {button(dark ? '☀' : '☾', () => theme(!dark))}
        </header>
        <section>
          {notice}
          {!integrations.deepseek && (
            <p className="banner">
              {l('Connect DeepSeek to start AI replies.', 'જવાબ મેળવવા DeepSeek API key સેટ કરો.')}{' '}
              {button(l('Settings', 'સેટિંગ્સ'), () => open(9))}
            </p>
          )}
          {page !== 0 && <h1>{nav[page]}</h1>}
          {page === 0 && (
            <>
              {!messages.length ? (
                <div className="intro">
                  <img width="58" src="/icon.svg" alt="" />
                  <h1>{l('What are we working on?', 'આજે શું કામ કરીએ?')}</h1>
                  <p>
                    {l(
                      'Ask in Gujarati or English. Choose Team for planning, drafting and review.',
                      'ગુજરાતી અથવા અંગ્રેજીમાં પૂછો. પ્લાન, ડ્રાફ્ટ અને સમીક્ષા માટે ટીમ પસંદ કરો.',
                    )}
                  </p>
                </div>
              ) : (
                messages.map((r: R) => (
                  <div key={r.id}>
                    <div className="bubble">{r.input.prompt}</div>
                    <article>
                      {actions(r)}
                      <pre>{r.result || '…'}</pre>
                      {r.status === 'done' &&
                        button('Save as skill…', () => {
                          open(4)
                          edit({ title: r.input.prompt.slice(0, 90), body: r.result.slice(0, 4000) })
                        })}
                    </article>
                  </div>
                ))
              )}
              <form
                className="composer"
                onSubmit={form((b) =>
                  send('chat', { ...flags(b), id: crypto.randomUUID(), thread, prompt }, () => {
                    write('')
                    select('')
                    window.scrollTo(0, document.body.scrollHeight)
                  }),
                )}
              >
                <textarea
                  aria-label="Message"
                  placeholder={l('Ask RAJ anything…', 'RAJ ને પૂછો…')}
                  value={prompt}
                  maxLength={12000}
                  required
                  onChange={(e) => write(e.target.value)}
                />
                {options}
                <div className="line">
                  {button('＋ ' + l('Upload', 'અપલોડ'), () => open(2))}
                  <span className="space" />
                  <button className="primary" disabled={!integrations.deepseek || config.paused || !prompt.trim()}>
                    {l('Send', 'મોકલો')} ↑
                  </button>
                </div>
              </form>
              {!messages.length && (
                <div className="suggest">
                  {[
                    'Summarize the attached document with references',
                    'મારા કામ માટે સાપ્તાહિક પ્લાન બનાવો',
                    'Check the attached spreadsheet totals',
                  ].map((t) => (
                    <button key={t} onClick={() => write(t)}>
                      {t}
                    </button>
                  ))}
                </div>
              )}
              <small>
                DeepSeek · Selected files and saved preferences are sent with your request. Web search sends the
                query to Brave.
              </small>
            </>
          )}
          {page === 1 && (
            <>
              <input placeholder="Search tasks" value={filter} onChange={(e) => find(e.target.value)} />
              {list(
                tasks.filter((r: R) => JSON.stringify(r).toLowerCase().includes(filter.toLowerCase())),
                (r) => (
                  <>
                    {actions(r)}
                    <p>{r.input.prompt}</p>
                    <small>
                      {r.source} {r.delivery} · {r.ticket}
                    </small>
                    {button('Open →', () => openChat(r))}
                  </>
                ),
              )}
            </>
          )}
          {page === 2 && (
            <>
              <p>PDF · XLSX · DOCX · CSV · TXT · MD · JPG · PNG · 10 MB</p>
              <input
                type="file"
                onChange={(e) => {
                  const f = e.target.files?.[0]
                  if (!f) return
                  if (f.size > 10485760) return err('Maximum 10 MB')
                  const reader = new FileReader()
                  reader.onload = () =>
                    send('knowledge', { name: f.name, data: String(reader.result).split(',')[1] }, (r) => {
                      select(r.id)
                      open(0)
                    })
                  reader.readAsDataURL(f)
                }}
              />
              <form className="line" onSubmit={form((b) => send('search', b, results))}>
                <input placeholder="Find a phrase" name="q" required />
                <button>Search</button>
              </form>
              {found.map((r) => (
                <p key={r.id}>
                  {r.name} · {r.excerpt}
                </p>
              ))}
              {list(files, (f) => (
                <div className="line">
                  {download(f)}
                  {button('Attach', () => {
                    select(f.id)
                    open(0)
                  })}
                  {del('file', f.id)}
                </div>
              ))}
            </>
          )}
          {(page === 3 || page === 4) && (
            <>
              <p>
                {page === 3
                  ? 'Saved preferences go into each new request. Keep secrets out.'
                  : 'Review new skills in Approvals before use.'}
              </p>
              <form
                className="card"
                key={draft.id ?? page}
                onSubmit={form((b, f) =>
                  send(page === 3 ? 'memory' : 'skills', { ...b, id: draft.id }, () => {
                    f.reset()
                    edit({})
                    if (page === 4) open(6)
                  }),
                )}
              >
                <input name="title" required placeholder="Title" maxLength={120} defaultValue={draft.title} />
                <textarea
                  name="body"
                  required
                  maxLength={4000}
                  placeholder="Instructions"
                  defaultValue={draft.body}
                />
                <button className="primary">{page === 3 ? 'Save preference' : 'Submit for approval'}</button>
              </form>
              {list(
                notes.filter((n: R) => n.kind === (page === 3 ? 'memory' : 'skill')),
                (r) => (
                  <>
                    <strong>{r.title}</strong>
                    <pre>{r.body}</pre>
                    {page === 3 && button('Edit', () => edit(r))}
                    {del(r.kind, r.id)}
                  </>
                ),
              )}
            </>
          )}
          {page === 5 && (
            <>
              {integrations.deepseek && (
                <form className="card" onSubmit={form((b) => send('plan-schedule', b, () => open(6)))}>
                  <input name="request" placeholder="દર સોમવારે સવારે ૯ વાગ્યે અઠવાડિયાનો પ્લાન બનાવો" required />
                  <button>Draft schedule with DeepSeek</button>
                </form>
              )}
              <form
                className="card"
                onSubmit={form((b) => send('schedules', { ...flags(b), proactive: !!b.proactive }, () => open(6)))}
              >
                <textarea name="prompt" required placeholder="What should RAJ do?" />
                {options}
                <label>
                  India time
                  <input name="due" type="datetime-local" required />
                </label>
                <select name="repeat">
                  <option>once</option>
                  <option>daily</option>
                  <option>weekly</option>
                </select>
                <label>
                  <input type="checkbox" name="proactive" />
                  Apply proactive mode instead of running directly
                </label>
                <button className="primary">Review schedule</button>
              </form>
              {list(schedules, (r) => (
                <>
                  <strong>{JSON.parse(r.data).prompt}</strong>
                  <p>
                    {r.due} IST · {JSON.parse(r.data).repeat}
                  </p>
                  {button(r.enabled ? 'Pause' : 'Resume', () => send('schedules', { id: r.id, action: 'toggle' }))}
                  {del('schedule', r.id)}
                </>
              ))}
            </>
          )}
          {page === 6 &&
            list(approvals, (r) => (
              <>
                <strong>{r.action}</strong>
                <pre>{JSON.stringify(JSON.parse(r.payload), null, 2)}</pre>
                {[true, false].map((accept) => (
                  <button key={String(accept)} onClick={() => send('approvals', { id: r.id, accept })}>
                    {accept ? 'Approve' : 'Reject'}
                  </button>
                ))}
              </>
            ))}
          {page === 7 &&
            list(events, (r) => (
              <>
                <strong>{r.kind}</strong>
                <p>
                  {date(r.at)} · {r.ref}
                </p>
              </>
            ))}
          {page === 8 && (
            <>
              <h2>
                {totals.reduce((a: number, r: R) => a + r.tokens, 0).toLocaleString()} /{' '}
                {config.monthly.toLocaleString()} tokens this month
              </h2>
              <p>
                Today · {totals.find((r: R) => r.day === data.day)?.tokens ?? 0} / {config.daily}. Includes
                reservations for interrupted calls.
              </p>
              {list(usage, (r) => (
                <>
                  {r.day} · {r.role} · {r.model}
                  <p>
                    {r.input ?? '—'} in / {r.output ?? '—'} out ·{' '}
                    {r.usd == null ? 'Price unavailable' : '$' + r.usd.toFixed(5)}
                  </p>
                  <small>{r.task}</small>
                </>
              ))}
            </>
          )}
          {page === 9 && (
            <>
              <h2>Connections</h2>
              <p>Configure server secrets in the private environment and restart.</p>
              {Object.entries(integrations).map(([k, v]) => (
                <p key={k}>
                  {k} {badges(v ? 'configured' : 'off')}
                </p>
              ))}
              <form
                className="card"
                key={versions[0]?.id ?? 0}
                onSubmit={form((b) =>
                  send('settings', {
                    ...b,
                    daily: +b.daily,
                    monthly: +b.monthly,
                    concurrency: +b.concurrency,
                    paused: !!b.paused,
                  }),
                )}
              >
                <label>
                  Default model
                  <select name="model" defaultValue={config.model}>
                    <option>deepseek-flash</option>
                    <option>deepseek-v4-pro</option>
                  </select>
                </label>
                <label>
                  Proactive mode
                  <select name="mode" defaultValue={config.mode}>
                    <option>off</option>
                    <option>observe</option>
                    <option>auto</option>
                  </select>
                </label>
                {['daily', 'monthly', 'concurrency'].map((n) => (
                  <label key={n}>
                    {n} {n !== 'concurrency' ? 'token cap' : '(1–4)'}
                    <input
                      type="number"
                      min={n === 'concurrency' ? 1 : 0}
                      required
                      name={n}
                      defaultValue={config[n]}
                    />
                  </label>
                ))}
                <textarea
                  name="instructions"
                  placeholder="Custom instructions"
                  defaultValue={config.instructions}
                />
                <label>
                  <input type="checkbox" name="paused" defaultChecked={config.paused} />
                  Pause processing
                </label>
                <button className="primary">Save settings</button>
                {button('Emergency stop', () => send('tasks', { action: 'emergency' }))}
              </form>
              <h2>Settings history</h2>
              {list(versions, (r) => (
                <details>
                  <summary>{date(r.at)}</summary>
                  <pre>{JSON.stringify(JSON.parse(r.data), null, 2)}</pre>
                  {button('Restore', () => send('settings', JSON.parse(r.data)))}
                </details>
              ))}
            </>
          )}
        </section>
      </main>
    </div>
  )
}
createRoot(document.getElementById('root')!).render(<App />)
if ('serviceWorker' in navigator) void navigator.serviceWorker.register('/sw.js')
