import { Workspace, WorkspacePicker } from './workspace.tsx'
import { Accounts, RouteReviews, UsageLink, ModelOptions, modelLabel, enabled } from './providers.tsx'
import { History, JobControl, Plugins, Preview } from './v5.tsx'
import { Inspector } from './adaptive.tsx'
import { Control, GoogleFields } from './control.tsx'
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
  'Mission Control',
  'Projects',
  'Integrations',
  'Backup & Recovery',
  'Task Planner',
  'Coding Workspace',
  'Agent Library',
]
const names = [
  'ચેટ',
  'કામ',
  'ફાઇલો',
  'યાદો',
  'કૌશલ્ય',
  'સમયપત્રક',
  'મંજૂરી',
  'પ્રવૃત્તિ',
  'વપરાશ',
  'સેટિંગ્સ',
  'વર્કર્સ',
  'પ્રોજેક્ટ',
  'જોડાણો',
  'બેકઅપ અને રિકવરી',
  'કામનો પ્લાન',
  'કોડિંગ',
  'એજન્ટ લાઇબ્રેરી',
]
const icons = ['✧', '☷', '▤', '◇', '✥', '◷', '✓', '↳', '▥', '⚙', '◈', '▧', '↔', '⟳', '☰', '⌘', '✦']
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
  const [prior, branch] = useState<R>()
  const [project, workspace] = useState('')
  const [adaptive, adapt] = useState(false)
  const [mode, choose] = useState('quick')
  const [details, inspect] = useState<R[]>([])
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
    if (location.hash.startsWith('#workspace-')) {
      go(12)
      if (location.hash === '#workspace-failed')
        err('Google connection incomplete. Check scopes, callback and consent.')
      history.replaceState(null, '', '/')
    }
    if (location.hash.startsWith('#chatgpt-')) {
      go(9)
      if (location.hash === '#chatgpt-connected')
        alert(
          'ChatGPT connected. Eligible requests use your plan or credits. Choose a model and save settings.',
        )
      else err('ChatGPT sign-in incomplete. Check consent, then reconnect or refresh models.')
      history.replaceState(null, '', '/')
    }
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
      <span>
        1raj <small>super agents for CA, CMA, CS</small>
      </span>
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
  const { tasks, files, notes, integrations, config, approvals, schedules, events, usage, totals, versions } =
    data
  const ready = enabled(data, config.model)
  const selectedRoles = Object.entries(config.routing ?? {}).filter(([, v]) => v !== 'auto')
  const scheduleModels = (id: string) => {
    const saved = data.taskProfiles.find((r: R) => r.task === id)
    if (!saved) return null
    const cfg = JSON.parse(saved.data)
    return (
      <p>
        {modelLabel(data, cfg.model)}{' '}
        {Object.entries(cfg.routing ?? {})
          .filter(([, v]) => v !== 'auto')
          .map(([k, v]) => ' · ' + k + ' ' + modelLabel(data, String(v)))}
      </p>
    )
  }
  const agentReady = integrations.harness || config.model.startsWith('chatgpt:')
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
    branch(undefined)
    workspace(r.input.project || '')
    chat(r.thread)
    open(0)
  }
  const actions = (r: R) => (
    <div className="line">
      {badges(data.runs.find((run: R) => run.task === r.id)?.phase || r.status)}
      {r.input.mode &&
        r.input.mode !== 'quick' &&
        button(l('Steps', 'પગલાં'), async () => {
          try {
            inspect(await api('tasks/' + r.id + '/steps'))
            open(10)
          } catch {
            err('Steps unavailable')
          }
        })}
      {r.input.adaptive &&
        button(
          r.status === 'waiting' ? l('Input needed', 'જવાબ જરૂરી') : l('Inspect agents', 'સહાયકો જુઓ'),
          () => open(10),
        )}
      <JobControl {...{ data, l, send }} t={r} />
      <small>{date(r.at)} IST</small>
      {r.status === 'failed' && r.result.startsWith('Clarification required:')
        ? button(l('Add details', 'વધુ માહિતી આપો'), () => {
            openChat(r)
            choose(r.input.mode)
            select(r.input.file || '')
            write(r.input.prompt + '\n' + r.result + '\n')
          })
        : ['working', 'queued', 'failed', 'waiting'].includes(r.status) &&
          button(r.status === 'failed' ? 'Retry' : 'Stop', () =>
            send('tasks', { id: r.id, action: r.status === 'failed' ? 'retry' : 'stop' }),
          )}
      {files
        .filter((f: R) => f.id === r.id || data.artifacts.some((a: R) => a.task === r.id && a.file === f.id))
        .map((f: R) => (
          <span key={f.id}>{download(f)}</span>
        ))}
    </div>
  )
  const options = (
    <div className="line">
      <select aria-label="Execution mode" name="mode" value={mode} onChange={(e) => choose(e.target.value)}>
        <option value="quick">{l('Quick chat', 'ઝડપી ચેટ')}</option>
        <option value="agent" disabled={!agentReady}>
          {l('Agent', 'એજન્ટ')}
        </option>
        <option value="super" disabled={!agentReady}>
          {l('Super Agent', 'સુપર એજન્ટ')}
        </option>
      </select>
      {mode !== 'quick' && (
        <label>
          <input type="checkbox" name="reviewTeam" defaultChecked={!!config.reviewTeam} />{' '}
          {l('Review team models before work', 'કામ પહેલાં ટીમનાં મોડલ પસંદ કરો')}
        </label>
      )}
      {mode === 'super' && data.adaptiveEnabled && (
        <label>
          <input
            type="checkbox"
            name="adaptive"
            checked={adaptive}
            onChange={(e) => adapt(e.target.checked)}
          />{' '}
          Adaptive
        </label>
      )}
      {mode === 'super' && adaptive && data.adaptiveEnabled && (
        <details className="tools" open>
          <summary>{l('Adaptive permissions', 'Adaptive પરવાનગીઓ')}</summary>
          <p>
            {l(
              'Agents can create reports and read selected files, skills and applicable memory. Web, Google and offline coding require your selections. Each external change needs approval.',
              'એજન્ટ રિપોર્ટ બનાવી શકે છે અને પસંદ કરેલી ફાઇલ, કૌશલ્ય અને લાગુ પડતી મેમરી વાંચી શકે છે. વેબ, Google કે કોડ માટે વિકલ્પ પસંદ કરો. બહાર ફેરફાર કરતાં પહેલાં મંજૂરી લેવાશે.',
            )}
          </p>
          <label>
            {l('Office output', 'Office ફાઇલ')}
            <select name="office">
              <option value="">—</option>
              <option value="docx">Word</option>
              <option value="pptx">PowerPoint</option>
            </select>
          </label>
          {prior && (
            <div>
              {l('Use prior answer', 'પાછલો જવાબ વાપરો')} · {prior.prompt}{' '}
              {button('×', () => branch(undefined))}
            </div>
          )}
          <WorkspacePicker data={data} />
          {data.plugins
            .filter((g: R) => g.project === project.trim())
            .map((g: R) => (
              <label key={g.id}>
                <input type="checkbox" name={'plugin-' + g.id} />
                {g.server} · {g.tool.name}
              </label>
            ))}
          {files.length > 1 && (
            <details>
              <summary>{l('Additional sources (up to 5)', 'વધારાની ફાઇલો (૫ સુધી)')}</summary>
              {files
                .filter((f: R) => f.id !== file)
                .map((f: R) => (
                  <div key={f.id}>
                    <label>
                      <input type="checkbox" name={'extra-' + f.id} />
                      {f.name}
                    </label>
                  </div>
                ))}
            </details>
          )}
          {integrations.google.email && (
            <label>
              <input type="checkbox" name="writes" />
              {l('Allow Google action proposals for', 'Google ફેરફાર માટે પ્રસ્તાવની છૂટ')}{' '}
              {integrations.google.email}
            </label>
          )}
          {data.agents
            .filter((a: R) => a.active)
            .map((a: R) => (
              <div key={a.id}>
                <label>
                  <input type="checkbox" name={'agent-' + a.id} />
                  {a.name} · {a.project || 'General'} · v{a.version}
                </label>
              </div>
            ))}
        </details>
      )}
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
      {['team', 'research', 'pdf', 'spreadsheet'].map((n, i) =>
        i === 0 && mode !== 'quick' ? null : (
          <label key={n}>
            <input type="checkbox" disabled={i === 1 && !integrations.search} name={n} />
            {[l('Team', 'ટીમ'), l('Web search', 'શોધ'), 'PDF', 'XLSX'][i]}
          </label>
        ),
      )}
      <details className="tools">
        <summary>{l('Project, privacy and tools', 'પ્રોજેક્ટ, ગોપનીયતા અને સાધનો')}</summary>
        <select name="priority" aria-label="Priority">
          <option value="normal">{l('Normal priority', 'સામાન્ય')}</option>
          <option value="high">{l('High priority', 'અગ્રતા')}</option>
          <option value="low">{l('Low priority', 'ઓછી અગ્રતા')}</option>
        </select>
        {integrations.google.email && (
          <>
            <GoogleFields l={l} />
            <small>
              {l(
                'Selected Google data goes to the selected providers. For an upload request, select XLSX and enter a folder ID.',
                'પસંદ કરેલી માહિતી પસંદ કરેલા providerને મોકલાશે. અપલોડ માટે XLSX પસંદ કરી ફોલ્ડર ID આપો.',
              )}
            </small>
            <input name="driveFolder" placeholder="Drive folder ID · optional" />
          </>
        )}
        <input
          name="project"
          value={project}
          onChange={(e) => {
            workspace(e.target.value)
            branch(undefined)
          }}
          maxLength={100}
          placeholder={l('Project name', 'પ્રોજેક્ટનું નામ')}
        />
        <label>
          <input type="checkbox" name="private" />
          {l(
            'Skip memory and prior chat. Task history is still stored.',
            'મેમરી અને જૂની ચેટ વાપરશો નહીં. કામનો રેકોર્ડ રહેશે.',
          )}
        </label>
        {mode !== 'quick' && (
          <>
            <input type="url" placeholder="https://… · public page or PDF" name="url" />
            <label>
              <input type="checkbox" name="linked" />
              {l('Read up to 3 linked PDFs on the same host', 'આ જ સાઇટની ૩ PDF સુધી વાંચો')}
            </label>
            <label>
              <input type="checkbox" name="terminal" disabled={!integrations.sandbox} />
              {l('Run code in offline sandbox', 'અલગ વાતાવરણમાં કોડ ચલાવો')}
            </label>
            {integrations.sandbox && (
              <small>
                {l(
                  'Source excerpts and console output go to the selected providers. Remove secrets before upload.',
                  'કોડના અંશ અને પરિણામ પસંદ કરેલા providerને મોકલાશે. અપલોડ પહેલાં ગુપ્ત માહિતી કાઢો.',
                )}
              </small>
            )}
            {!integrations.sandbox && (
              <small>{l('Terminal unavailable on this host', 'આ સર્વર પર ટર્મિનલ ઉપલબ્ધ નથી')}</small>
            )}
          </>
        )}
      </details>
    </div>
  )
  const flags = (b: R) => ({
    ...b,
    adaptive: !!b.adaptive,
    reviewTeam: !!b.reviewTeam,
    office: b.adaptive ? b.office || undefined : undefined,
    scope: b.adaptive
      ? {
          prior: prior?.id,
          workspace: b.wsAccount
            ? {
                id: b.wsAccount,
                revision: b.wsRevision,
                tools: Object.keys(b)
                  .filter((k) => k.startsWith('ws-'))
                  .map((k) => k.slice(3)),
                workers: b.wsWorkers?.trim() ? b.wsWorkers.split(',').map(Number) : [],
              }
            : undefined,
          plugins: Object.keys(b)
            .filter((k) => k.startsWith('plugin-'))
            .map((k) => k.slice(7)),
          files: Object.keys(b)
            .filter((k) => k.startsWith('extra-'))
            .map((k) => k.slice(6)),
          templates: Object.keys(b)
            .filter((k) => k.startsWith('agent-'))
            .map((k) => k.slice(6)),
          writes: b.writes ? integrations.google.email : undefined,
        }
      : undefined,
    google: b.service ? { service: b.service, query: b.query, email: integrations.google.email } : undefined,
    driveAccount: b.driveFolder ? integrations.google.email : undefined,
    driveFolder: b.driveFolder || undefined,
    file: b.file || undefined,
    skill: b.skill || undefined,
    spreadsheet: !!b.spreadsheet,
    linked: !!b.linked,
    terminal: !!b.terminal,
    private: !!b.private,
    url: b.url || undefined,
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
            branch(undefined)
            workspace('')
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
          {!ready && (
            <p className="banner">
              {l(
                'Connect ChatGPT or DeepSeek and select an available model.',
                'ChatGPT અથવા DeepSeek જોડીને ઉપલબ્ધ મોડલ પસંદ કરો.',
              )}{' '}
              {button(l('Settings', 'સેટિંગ્સ'), () => open(9))}
            </p>
          )}
          {data.holdsAI.length > 0 && page !== 14 && (
            <div className="banner">
              {button(l('Review paused tasks', 'રોકાયેલાં કામ તપાસો') + ' · ' + data.holdsAI.length, () =>
                open(14),
              )}
            </div>
          )}
          {page === 14 && <RouteReviews {...{ data, l, send }} />}
          {page !== 0 && <h1>{nav[page]}</h1>}
          {page >= 12 && <Control key={page} page={page} data={data} l={l} send={send} open={open} />}
          {page === 0 && (
            <>
              {!messages.length ? (
                <div className="intro">
                  <img width="58" src="/icon.svg" alt="" />
                  <h1>{l('What are we working on?', 'આજે શું કામ કરીએ?')}</h1>
                  <p>
                    {l(
                      'Quick chat for questions. Super Agent plans, runs parallel workers and checks the result.',
                      'સુપર એજન્ટ કામ વહેંચે છે, એકસાથે કરાવે છે અને પરિણામ તપાસે છે.',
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
                    branch(undefined)
                    write('')
                    select('')
                    window.scrollTo(0, document.body.scrollHeight)
                  }),
                )}
              >
                <small>
                  {modelLabel(data, config.model)}{' '}
                  {config.model.startsWith('chatgpt:') && (
                    <>
                      {' '}
                      · Using ChatGPT plan · <UsageLink />
                    </>
                  )}
                </small>
                <textarea
                  aria-label="Message"
                  placeholder={l('Ask 1raj anything…', '1raj ને પૂછો…')}
                  value={prompt}
                  maxLength={12000}
                  required
                  onChange={(e) => write(e.target.value)}
                />
                {options}
                {!!selectedRoles.length && (
                  <small>
                    Team · {selectedRoles.map(([k, v]) => k + ' ' + modelLabel(data, String(v))).join(' · ')}
                  </small>
                )}
                <div className="line">
                  {button('＋ ' + l('Upload', 'અપલોડ'), () => open(2))}
                  <span className="space" />
                  <button className="primary" disabled={!ready || config.paused || !prompt.trim()}>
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
                Selected providers receive attached files and saved preferences. Web search sends the query to
                Brave.
              </small>
            </>
          )}
          {page === 1 && (
            <>
              <History
                {...{ l, send }}
                fork={(r) => {
                  branch(r)
                  workspace(r.project)
                  chat(crypto.randomUUID())
                  select('')
                  write('')
                  choose('super')
                  adapt(true)
                  open(0)
                }}
              />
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
              <p>PDF · XLSX · DOCX · PPTX · CSV · TXT · MD · JPG · PNG · ZIP · 10 MB</p>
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
                  {download(f)} <Preview file={f} {...{ l, send }} />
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
                  ? 'Approved preferences are used in matching projects. Keep secrets out.'
                  : 'Submitting runs a synthetic trial using your plan or API balance. Check its result in Approvals before activation.'}
              </p>
              <form
                className="card"
                key={draft.id ?? page}
                onSubmit={form((b, f) =>
                  send(
                    page === 3 ? 'memory' : 'skills',
                    {
                      ...b,
                      id: draft.id,
                      pinned: !!b.pinned,
                      expires: b.expires ? new Date(b.expires).toISOString() : undefined,
                    },
                    () => {
                      f.reset()
                      edit({})
                      open(6)
                    },
                  ),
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
                {page === 3 && (
                  <>
                    <input
                      name="project"
                      placeholder="Project (blank for all)"
                      defaultValue={draft.project || ''}
                    />
                    <select name="kind" defaultValue={draft.category || 'preference'}>
                      {['preference', 'project', 'procedure', 'fact', 'error'].map((x) => (
                        <option key={x}>{x}</option>
                      ))}
                    </select>
                    <label>
                      Pin
                      <input type="checkbox" name="pinned" defaultChecked={!!draft.pinned} />
                    </label>
                    <label>
                      Expires <input type="date" name="expires" defaultValue={draft.expires?.slice(0, 10)} />
                    </label>
                  </>
                )}
                <button className="primary">
                  {page === 3 ? 'Review preference' : 'Test and submit for review'}
                </button>
              </form>
              <div className="line">
                <input placeholder="Search" value={filter} onChange={(e) => find(e.target.value)} />
                {page === 3 &&
                  button('Export JSON', () => {
                    const a = document.createElement('a')
                    a.href = URL.createObjectURL(
                      new Blob([JSON.stringify(notes.filter((r: R) => r.kind === 'memory'))], {
                        type: 'application/json',
                      }),
                    )
                    a.download = 'memory.json'
                    a.click()
                    URL.revokeObjectURL(a.href)
                  })}
              </div>
              {list(
                notes.filter(
                  (n: R) =>
                    JSON.stringify(n).toLowerCase().includes(filter.toLowerCase()) &&
                    n.kind === (page === 3 ? 'memory' : 'skill'),
                ),
                (r) => (
                  <>
                    <strong>{r.title}</strong>
                    <pre>{r.body}</pre>
                    <small>
                      {r.project} {r.pinned ? 'Pinned' : ''} {r.expires ? 'Expires ' + date(r.expires) : ''}
                    </small>
                    {button('Edit', () => edit(r))}
                    {page === 4 && (
                      <details>
                        <summary>Versions and usage</summary>
                        {data.skills
                          .filter((v: R) => v.id === r.id)
                          .map((v: R) => (
                            <div key={v.version}>
                              v{v.version} · Total runs {v.success || 0} passed, {v.failure || 0} failed
                              <pre>{v.body}</pre>
                              {button('Restore…', () =>
                                send('skills', { id: r.id, title: r.title, body: v.body }, () => open(6)),
                              )}
                            </div>
                          ))}
                      </details>
                    )}
                    {del(r.kind, r.id)}
                  </>
                ),
              )}
            </>
          )}
          {page === 5 && (
            <>
              {ready && (
                <form className="card" onSubmit={form((b) => send('plan-schedule', b, () => open(6)))}>
                  <input
                    name="request"
                    placeholder="દર સોમવારે સવારે ૯ વાગ્યે અઠવાડિયાનો પ્લાન બનાવો"
                    required
                  />
                  <button>Draft schedule with AI</button>
                </form>
              )}
              <form
                className="card"
                onSubmit={form((b) =>
                  send('schedules', { ...flags(b), proactive: !!b.proactive }, () => open(6)),
                )}
              >
                <textarea name="prompt" required placeholder="What should 1raj do?" />
                {options}
                <label>
                  India time
                  <input name="due" type="datetime-local" required />
                </label>
                <select name="repeat">
                  <option>once</option>
                  <option>daily</option>
                  <option>weekly</option>
                  <option>custom</option>
                </select>
                <label>
                  Custom interval · days{' '}
                  <input type="number" min="1" max="365" name="everyDays" defaultValue="2" />
                </label>
                <label>
                  <input type="checkbox" name="proactive" />
                  Apply proactive mode instead of running directly
                </label>
                <button className="primary">Review schedule</button>
              </form>
              {list(schedules, (r) => (
                <>
                  <strong>{JSON.parse(r.data).prompt}</strong>
                  {scheduleModels(r.id)}
                  <p>
                    {r.due} IST · {JSON.parse(r.data).repeat}
                  </p>
                  {button(r.enabled ? 'Pause' : 'Resume', () =>
                    send('schedules', { id: r.id, action: 'toggle' }),
                  )}
                  {del('schedule', r.id)}
                </>
              ))}
            </>
          )}
          {page === 6 &&
            list(approvals, (r) => (
              <>
                {scheduleModels(r.id)}
                <strong>{r.action}</strong> ·{' '}
                <small>Expires {date(new Date(r.expires).toISOString())} IST</small>
                <pre>{JSON.stringify(JSON.parse(r.payload), null, 2)}</pre>
                {[true, false].map((accept) => (
                  <button key={String(accept)} onClick={() => send('approvals', { id: r.id, accept })}>
                    {accept ? 'Approve' : 'Reject'}
                  </button>
                ))}
              </>
            ))}
          {page === 6 && (
            <details>
              <summary>Decision history</summary>
              {list(data.decisions, (d: R) => (
                <>
                  {d.action} · {d.status} · {date(d.at)}
                </>
              ))}
            </details>
          )}
          {page === 12 && <Workspace {...{ data, l, send }} />}
          {page === 12 && <Plugins {...{ data, l, send, open }} />}
          {page === 16 && <Inspector library {...{ data, l, send, open }} />}
          {page === 10 && (
            <>
              <div className="line">
                {badges(
                  data.workers.filter((w: R) => w.status === 'working').length +
                    ' / ' +
                    config.concurrency +
                    ' slots',
                )}
                {button(l('Emergency stop', 'બધું રોકો'), () => send('system/emergency-stop', {}))}
              </div>
              <div className="line">
                {button(l('Task Planner', 'કામનો પ્લાન'), () => open(14))}
                {button(config.paused ? l('Resume', 'ચાલુ કરો') : l('Pause queue', 'નવા કામ રોકો'), () =>
                  send('settings', { ...config, paused: !config.paused }),
                )}
              </div>
              <Inspector {...{ data, l, send, open }} />
              {data.leases.map((r: R) => (
                <p key={r.id}>
                  {r.id.slice(0, 8)} · {l('Heartbeat', 'છેલ્લી સ્થિતિ')}{' '}
                  {date(new Date(r.heartbeat).toISOString())}
                </p>
              ))}
              {details.length > 0 && (
                <>
                  <h2>Step results</h2>
                  {button('Close', () => inspect([]))}
                  {list(details, (r: R) => (
                    <details>
                      <summary>
                        {r.name} · {r.status}
                      </summary>
                      <pre>{r.result || r.error}</pre>
                    </details>
                  ))}
                </>
              )}
              <h2>{l('Worker timeline', 'વર્કરનો ઇતિહાસ')}</h2>
              {list(data.workers, (w: R) => (
                <>
                  <div className="line">
                    <strong>
                      {w.name} · {w.role} {w.model && ' · ' + modelLabel(data, w.model)}
                    </strong>
                    {badges(w.status)}
                  </div>
                  <small>
                    {date(w.started)} IST ·{' '}
                    {w.ended ? ((Date.parse(w.ended) - Date.parse(w.started)) / 1000).toFixed(1) + ' s' : '…'}{' '}
                    · {w.id}
                  </small>
                  <p>{tasks.find((t: R) => t.id === w.task)?.input.prompt}</p>
                  {w.error && <pre>{w.error}</pre>}
                  {button('Inspect task', async () => {
                    try {
                      inspect(await api('tasks/' + w.task + '/steps'))
                      window.scrollTo(0, 0)
                    } catch {
                      err('Steps unavailable')
                    }
                  })}
                </>
              ))}
            </>
          )}
          {page === 11 &&
            list(
              tasks.filter((r: R) => r.input.project),
              (r) => (
                <>
                  <strong>{r.input.project}</strong>
                  <p>{r.input.prompt}</p>
                  {actions(r)}
                  {button('Open', () => openChat(r))}
                </>
              ),
            )}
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
                reservations for interrupted calls. ChatGPT plan usage is shared across workers. <UsageLink />
              </p>
              <details className="card">
                <summary>{l('Monthly cost by model and role', 'મોડલ અને ભૂમિકા પ્રમાણે માસિક ખર્ચ')}</summary>
                {data.analytics.map((r: R) => (
                  <p key={r.model + r.role}>
                    {modelLabel(data, r.model)} · {r.role} · {r.calls} calls · {r.tokens} tokens ·{' '}
                    {r.usd == null ? '—' : '$' + r.usd.toFixed(5)}
                  </p>
                ))}
              </details>
              {list(usage, (r) => (
                <>
                  {r.day} · {r.role} · {modelLabel(data, r.model)}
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
              <Accounts {...{ data, l, send }} />
              <h2>Connections · DSH {integrations.harnessVersion}</h2>
              <p>Configure server secrets in the private environment and restart.</p>
              {Object.entries(integrations)
                .filter(([k]) => k !== 'harnessVersion')
                .map(([k, v]) => (
                  <p key={k}>
                    {k} {badges((k === 'google' ? integrations.google.email : v) ? 'configured' : 'off')}
                  </p>
                ))}
              <form
                className="card"
                key={versions[0]?.id ?? 0}
                onSubmit={form((b) =>
                  send('settings', {
                    ...b,
                    reviewTeam: !!b.reviewTeam,
                    routing: Object.fromEntries(
                      ['manager', 'specialist', 'review'].map((k) => [k, b['route-' + k]]),
                    ),
                    adaptiveLimits: Object.fromEntries(
                      Object.keys(config.adaptiveLimits).map((k) => [k, Number(b['limit-' + k])]),
                    ),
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
                    <ModelOptions data={data} current={config.model} />
                  </select>
                </label>
                <details>
                  <summary>{l('Choose models per role', 'ભૂમિકા પ્રમાણે મોડલ')}</summary>
                  {['manager', 'specialist', 'review'].map((k) => (
                    <label key={k}>
                      {k}
                      <select name={'route-' + k} defaultValue={config.routing?.[k] || 'auto'}>
                        <option>auto</option>
                        <ModelOptions data={data} current={config.routing?.[k]} />
                      </select>
                    </label>
                  ))}
                </details>
                <label>
                  <input name="reviewTeam" type="checkbox" defaultChecked={!!config.reviewTeam} />{' '}
                  {l('Review team models by default', 'ટીમનાં મોડલ હંમેશાં ચકાસો')}
                </label>
                <p>
                  {l(
                    'Saving permits the selected providers to process new task data and team results. No automatic provider switch.',
                    'સાચવવાથી પસંદ કરેલા providerને નવા કામની વિગતો અને ટીમના જવાબો વાપરવાની મંજૂરી મળશે.',
                  )}
                </p>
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
                <details>
                  <summary>{l('Adaptive limits per task', 'દરેક Adaptive કામની મર્યાદા')}</summary>
                  {Object.entries({
                    assignments: 12,
                    steps: 30,
                    repairs: 5,
                    minutes: 30,
                    tokens: 100000,
                  }).map(([key, ceiling]) => (
                    <label key={key}>
                      {key}
                      <input
                        type="number"
                        name={'limit-' + key}
                        required
                        min={key === 'repairs' ? 0 : key === 'steps' ? 3 : key === 'tokens' ? 1000 : 1}
                        max={ceiling}
                        defaultValue={config.adaptiveLimits[key]}
                      />
                    </label>
                  ))}
                </details>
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
