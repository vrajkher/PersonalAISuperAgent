import { modelLabel } from './providers.tsx'
import React, { useState } from 'react'
type Row = Record<string, any>
type Props = {
  page: number
  data: Row
  open: (n: number) => void
  l: (a: string, b: string) => string
  send: (path: string, b: Row, after?: (r: any) => void) => Promise<void>
}
export function GoogleFields({ l }: { l: Props['l'] }) {
  return (
    <>
      <select name="service" aria-label="Google source">
        <option value="">{l('No Google data', 'Google માહિતી વગર')}</option>
        <option value="gmail">Gmail · {l('search', 'શોધ')}</option>
        <option value="calendar">Calendar · {l('upcoming', 'આગામી')}</option>
        <option value="drive">Drive · {l('search by name', 'નામથી શોધો')}</option>
        <option value="file">Drive · {l('read file ID', 'ફાઇલ ID વાંચો')}</option>
      </select>
      <input
        name="query"
        maxLength={300}
        placeholder={l('Search, file ID or * for upcoming events', 'શોધ, ફાઇલ ID અથવા ઇવેન્ટ માટે *')}
      />
    </>
  )
}
export function Control({ page, data, open, l, send }: Props) {
  const { email, configured, locked } = data.integrations.google
  const [result, show] = useState(''),
    [type, choose] = useState('draft')
  const review = () => open(6)
  const submit = (handler: (b: Row) => void) => (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    handler(Object.fromEntries([...new FormData(e.currentTarget)].filter(([, v]) => !!v)))
  }
  const tasks: Row[] = data.tasks
  if (page === 12)
    return (
      <>
        <article>
          <h2>Google Workspace</h2>
          {email ? (
            <div className="line">
              <strong>{email}</strong>
              <button onClick={() => send('integrations/google/disconnect', {}, () => show(''))}>
                {l('Disconnect locally', 'જોડાણ દૂર કરો')}
              </button>
            </div>
          ) : (
            <>
              <p>
                {locked
                  ? 'Check RAJ_GOOGLE_KEY'
                  : configured
                    ? l('Sign in to select Google data for tasks.', 'કામ માટે Google એકાઉન્ટ જોડો.')
                    : l(
                        'Set the Google client ID, secret and encryption key on your server.',
                        'સર્વર પર Google client ID, secret અને encryption key ગોઠવો.',
                      )}
              </p>
              <button
                className="primary"
                disabled={!configured || locked}
                onClick={() => send('integrations/google/connect', {}, (r) => location.assign(r.url))}
              >
                {l('Connect Google', 'Google જોડો')}
              </button>
            </>
          )}
        </article>
        {email && (
          <>
            <form
              className="card"
              onSubmit={submit((b) => send('integrations/google/read', { ...b, email }, (r) => show(r.text)))}
            >
              <h2>{l('Preview Google data', 'Google માહિતી જુઓ')}</h2>
              <GoogleFields l={l} />
              <button>{l('Read without AI', 'AI વગર વાંચો')}</button>
              {result && <pre>{result}</pre>}
            </form>
            <form
              className="card"
              onSubmit={submit((b) => {
                if (b.type === 'event') {
                  for (const field of ['start', 'end'])
                    b[field] = new Date(b[field] + ':00+05:30').toISOString()
                }
                send('integrations/google/action', b, review)
              })}
            >
              <h2>{l('Prepare a request', 'વિનંતી તૈયાર કરો')}</h2>
              <select name="type" value={type} onChange={(e) => choose(e.target.value)}>
                <option value="draft">Gmail · {l('Save draft', 'ડ્રાફ્ટ સાચવો')}</option>
                <option value="send">Gmail · {l('Send email', 'મેઇલ મોકલો')}</option>
                <option value="event">Calendar · {l('Create or edit event', 'ઇવેન્ટ બનાવો કે બદલો')}</option>
                <option value="upload">Drive · {l('Upload a file', 'ફાઇલ અપલોડ કરો')}</option>
                <option value="share">Drive · {l('Share as viewer', 'વાંચવાની પરવાનગી આપો')}</option>
              </select>
              <div className="stack" key={type}>
                {['send', 'draft', 'share'].includes(type) && (
                  <input type="email" required name="to" placeholder={l('Recipient', 'મેળવનારનું ઈમેલ')} />
                )}
                {['send', 'draft', 'event'].includes(type) && (
                  <input name="subject" required placeholder={l('Subject', 'વિષય')} />
                )}
                {['send', 'draft'].includes(type) && (
                  <textarea required name="body" placeholder={l('Message', 'સંદેશ')} />
                )}
                {type === 'event' && (
                  <>
                    <input name="eventId" placeholder="Event ID · leave blank for new event" />
                    <label>
                      Start · IST <input name="start" type="datetime-local" required />
                    </label>
                    <label>
                      End · IST <input name="end" type="datetime-local" required />
                    </label>
                  </>
                )}
                {type === 'share' && <input name="file" required placeholder="Drive file ID" />}
                {type === 'upload' && (
                  <>
                    <select required name="file">
                      <option value="">Library</option>
                      {data.files.map((f: Row) => (
                        <option key={f.id} value={f.id}>
                          {f.name}
                        </option>
                      ))}
                    </select>
                    <input name="folder" placeholder="Drive folder ID · optional" />
                    <select name="format">
                      <option value="original">Original</option>
                      <option value="doc">Google Docs</option>
                      <option value="sheet">Google Sheets</option>
                    </select>
                  </>
                )}
              </div>
              <button className="primary">{l('Review in Approvals', 'મંજૂરી માટે વિગતો જુઓ')}</button>
            </form>
          </>
        )}
        <h2>{l('Mobile notifications', 'મોબાઇલ સૂચનાઓ')}</h2>
        <p>
          {data.integrations.telegram && data.notificationsEnabled
            ? l('Private Telegram enabled', 'ખાનગી Telegram ચાલુ છે')
            : l(
                'Set TELEGRAM_TOKEN, TELEGRAM_OWNER and TELEGRAM_NOTIFICATIONS=1 to enable alerts.',
                'સૂચનાઓ માટે TELEGRAM_TOKEN, TELEGRAM_OWNER અને TELEGRAM_NOTIFICATIONS=1 ગોઠવો.',
              )}
        </p>
        {data.notifications.map((n: Row) => (
          <article key={n.id}>
            {n.kind} · {n.status} <small>{new Date(n.at).toLocaleString()}</small>
          </article>
        ))}
      </>
    )
  if (page === 13)
    return (
      <>
        <article>
          <h2>{l('Encrypted snapshots', 'સુરક્ષિત બેકઅપ')}</h2>
          <p>
            {data.backupConfig.enabled
              ? l(
                  'Daily at 02:00 IST. Every snapshot is restored and checked.',
                  'દરરોજ રાત્રે ૨ વાગ્યે બેકઅપ અને ચકાસણી.',
                )
              : l(
                  'Set RAJ_BACKUP_KEY_FILE to a private passphrase file.',
                  'RAJ_BACKUP_KEY_FILEમાં ખાનગી પાસફ્રેઝ ફાઇલનો પાથ આપો.',
                )}
          </p>
          <button disabled={!data.backupConfig.enabled} onClick={() => send('backups/run', {})}>
            {l('Back up now', 'હમણાં બેકઅપ લો')}
          </button>
        </article>
        {data.backupConfig.drive ? (
          <article>
            <pre>{data.backupConfig.drive}</pre>
            <button onClick={() => send('backups/drive', { disable: true })}>
              {l('Stop Drive copies', 'Drive નકલ બંધ કરો')}
            </button>
          </article>
        ) : (
          email && (
            <form className="card" onSubmit={submit((b) => send('backups/drive', b, review))}>
              <input name="folder" required placeholder="Private Google Drive folder ID" />
              <button>{l('Review automatic uploads', 'આપમેળે અપલોડની મંજૂરી તપાસો')}</button>
            </form>
          )
        )}
        <details>
          <summary>{l('Recover on the server', 'સર્વર પર ડેટા પાછો મેળવો')}</summary>
          <p>
            {l(
              'Stop 1raj. Restore to a new directory with the same key, then inspect schedules before resuming.',
              '1raj બંધ કરો. એ જ key વડે નવા ફોલ્ડરમાં રિસ્ટોર કરો. શેડ્યૂલ તપાસ્યા પછી ફરી ચાલુ કરો.',
            )}
          </p>
          <pre>python3 personal/backup.py restore ~/recovery/personal.sqlite ARCHIVE.gpg</pre>
        </details>
        {data.backups.map((b: Row) => (
          <article key={b.id}>
            <strong>{b.status}</strong> · Drive {b.remote}
            <p>{b.id}</p>
          </article>
        ))}
      </>
    )
  if (page === 14)
    return (
      <>
        <p>
          {l(
            'Workers run when their dependencies finish.',
            'જરૂરી કામ પૂરાં થયા પછી બીજા સહાયકનું કામ શરૂ થાય છે.',
          )}
        </p>
        {tasks
          .filter((t) => t.input.mode && t.input.mode !== 'quick')
          .map((t) => (
            <article key={t.id}>
              <strong>{t.input.prompt}</strong> · {t.status}
              {data.plans
                .filter((p: Row) => p.task === t.id)
                .reverse()
                .map((p: Row) => (
                  <section className="job" key={p.n}>
                    <div className="line">
                      <strong>
                        #{p.n} · {p.role}
                      </strong>
                      <small className={'badge ' + p.status}>{p.status}</small>
                    </div>
                    {data.teamModels
                      .filter((r: Row) => r.task === p.task && r.n === p.n)
                      .map((r: Row) => (
                        <p key={r.n}>
                          {modelLabel(data, r.model)} · {r.source} · {r.parent} · {r.tokens ?? 0} tokens
                        </p>
                      ))}
                    {p.job}
                    {data.tools
                      .filter(
                        (o: Row) =>
                          o.tool === 'team.update' &&
                          data.roles.some((r: Row) => r.id === o.worker && r.task === t.id && r.n === p.n),
                      )
                      .slice(0, 1)
                      .map((o: Row) => (
                        <p key={o.id}>{o.purpose}</p>
                      ))}
                    {data.mail
                      .filter((m: Row) => m.task === t.id && m.sender === p.n && m.kind === 'handoff')
                      .map((m: Row) => (
                        <p key={m.seq}>
                          {l('Reassigned to', 'કામ સોંપ્યું')} #{m.recipient} · {m.body}
                        </p>
                      ))}
                    <br />
                    {p.needs !== '[]' && (
                      <small>
                        {l('After', 'આ પછી')} {p.needs}
                      </small>
                    )}
                  </section>
                ))}
            </article>
          ))}
      </>
    )
  if (page === 15)
    return (
      <>
        <p>
          {l(
            'Attach a ZIP in Chat and select offline code execution.',
            'ચેટમાં ZIP જોડો અને અલગ વાતાવરણમાં કોડ ચલાવવાનું પસંદ કરો.',
          )}
        </p>
        <button onClick={() => open(0)}>{l('Open chat', 'ચેટ ખોલો')}</button>
        {tasks
          .filter((t) => t.input.terminal)
          .map((t) => (
            <article key={t.id}>
              <strong>{t.input.prompt}</strong> · {t.status}
              {data.artifacts
                .filter((a: Row) => a.task === t.id)
                .map((a: Row) => {
                  const f = data.files.find((f: Row) => f.id === a.file)
                  return (
                    f && (
                      <p key={a.file}>
                        <a download href={'/api/personal/files/' + f.id}>
                          {f.name} ↓
                        </a>
                      </p>
                    )
                  )
                })}
              <button onClick={() => open(10)}>{l('Inspect test steps', 'પરીક્ષણનાં પગલાં જુઓ')}</button>
            </article>
          ))}
      </>
    )
  return null
}
