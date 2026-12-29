import React, { useState } from 'react'
type Row = Record<string, any>
type Props = {
  data: Row
  l: (a: string, b: string) => string
  send: (path: string, body: Row, after?: (r: any) => void) => Promise<void>
}
const key = (a: Row, m: Row) => 'chatgpt:' + a.id + ':' + m.slug
const models = (data: Row) =>
  data.chatAccounts.flatMap((a: Row) =>
    a.models.map((m: Row) => ({
      value: key(a, m),
      label: 'ChatGPT · ' + m.display_name + ' · ' + a.label + ' #' + a.id.slice(0, 5),
    })),
  )
export function modelLabel(data: Row, value: string) {
  if (!value?.startsWith('chatgpt:')) return value
  return (
    models(data).find((m: Row) => m.value === value)?.label ??
    'ChatGPT · ' + value.split(':').pop() + ' (unavailable)'
  )
}
export function enabled(data: Row, value: string) {
  return value.startsWith('chatgpt:')
    ? models(data).some((m: Row) => m.value === value)
    : !!data.integrations.deepseek
}
export function ModelOptions({ data, current }: { data: Row; current?: string }) {
  const all = models(data)
  return (
    <>
      {current?.startsWith('chatgpt:') && !enabled(data, current) && (
        <option value={current}>{modelLabel(data, current)}</option>
      )}
      {all.length > 0 && (
        <optgroup label="ChatGPT plan">
          {all.map((m: Row) => (
            <option value={m.value} key={m.value}>
              {m.label}
            </option>
          ))}
        </optgroup>
      )}
      <optgroup label="DeepSeek API">
        <option>deepseek-flash</option>
        <option>deepseek-v4-pro</option>
      </optgroup>
    </>
  )
}
export const UsageLink = () => (
  <a href="https://chatgpt.com/settings/usage" target="_blank" rel="noreferrer">
    Manage usage ↗
  </a>
)
export function Accounts({ data, l, send }: Props) {
  const [note, set] = useState('')
  const connect = (id?: string) => send('ai/connect', { id }, (r) => location.assign(r.url))
  return (
    <section className="card provider">
      <h2>ChatGPT</h2>
      <p>
        {l(
          'Use your eligible ChatGPT plan or credits for AI requests. Choose a model below and save settings.',
          'પાત્ર ChatGPT પ્લાન કે credits વાપરવા નીચે મોડલ પસંદ કરીને સેટિંગ્સ સાચવો.',
        )}{' '}
        <UsageLink />
      </p>
      {data.chatAccounts.map((a: Row) => (
        <article key={a.id}>
          <strong>
            {a.label} · #{a.id.slice(0, 5)}
          </strong>
          <p>
            {a.connected ? a.models.length + (a.models.length === 1 ? ' model' : ' models') : 'Disconnected'}
          </p>
          <div className="line">
            {a.connected ? (
              <>
                <button
                  type="button"
                  onClick={() => send('ai/catalog', { id: a.id }, () => set('Model list refreshed.'))}
                >
                  Refresh models
                </button>
                {a.models.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      const selected = data.config.model
                      const model = a.models.find((m: Row) => key(a, m) === selected) ?? a.models[0]
                      if (
                        confirm('Send a short test using your plan or credits on ' + model.display_name + '?')
                      )
                        void send('ai/test', { model: key(a, model) }, () =>
                          set('Test passed · ' + model.display_name),
                        )
                    }}
                  >
                    Test
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    if (confirm('Disconnect this account and stop its requests?'))
                      void send('ai/disconnect', { id: a.id }, (r) =>
                        set(
                          r.revoked
                            ? 'Disconnected.'
                            : 'Disconnected locally. Revoke access in ChatGPT Settings.',
                        ),
                      )
                  }}
                >
                  Disconnect
                </button>
              </>
            ) : (
              <button type="button" onClick={() => connect(a.id)}>
                Reconnect
              </button>
            )}
          </div>
        </article>
      ))}
      <button type="button" className="primary" onClick={() => connect()}>
        Continue with ChatGPT
      </button>
      {note && <p role="status">{note}</p>}
      <p className="muted">
        {l(
          'Connect through 127.0.0.1 on this computer or via an SSH tunnel to your own VPS.',
          'તમારા કમ્પ્યુટરમાં 127.0.0.1 અથવા પોતાના VPS માટે SSH tunnel વાપરો.',
        )}
      </p>
    </section>
  )
}
export function RouteReviews({ data, l, send }: Props) {
  const [draft, edit] = useState<Record<string, Record<string, string>>>({})
  return (
    <>
      {data.holdsAI.map((h: Row) => {
        const rows = data.teamModels.filter((r: Row) => r.task === h.task)
        const pending = rows.filter((r: Row) => !r.approved)
        const proposed = new Map<number, string>()
        const updated = draft[h.task] ?? {}
        for (const r of rows) {
          const parent = Number(updated['parent' + r.n] ?? 0)
          const chosen = updated['model' + r.n] ?? (r.source === 'parent' ? 'auto' : r.model)
          const inherited = parent
            ? proposed.get(parent)
            : r.parent.startsWith('review-')
              ? h.review
              : h.manager
          proposed.set(r.n, r.approved ? r.model : chosen === 'auto' ? inherited : chosen)
        }
        return (
          <form
            onChange={(e) => {
              const values = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>
              edit((old) => ({ ...old, [h.task]: values }))
            }}
            className="card provider"
            key={h.task + ':' + pending.length}
            onSubmit={(e) => {
              e.preventDefault()
              const form = new FormData(e.currentTarget)
              const choices = pending.map((r: Row) => ({
                n: r.n,
                model: form.get('model' + r.n),
                parent: Number(form.get('parent' + r.n)),
              }))
              void send('ai/resume', { id: h.task, choices })
            }}
          >
            <h2>
              {pending.length ? l('Review team models', 'ટીમનાં મોડલ પસંદ કરો') : l('Paused', 'રોકેલું કામ')}
            </h2>
            <p>{data.tasks.find((t: Row) => t.id === h.task)?.input.prompt ?? h.task}</p>
            <p>
              {h.reason} · <UsageLink />
            </p>
            {pending.map((r: Row) => {
              return (
                <article key={r.n}>
                  <strong>
                    #{r.n} · {r.role}
                  </strong>
                  <p>{r.job}</p>
                  <label>
                    Parent for model selection
                    <select name={'parent' + r.n}>
                      <option value="0">{r.parent}</option>
                      {rows
                        .filter((other: Row) => other.n < r.n)
                        .map((other: Row) => (
                          <option key={other.n} value={other.n}>
                            Worker #{other.n}
                          </option>
                        ))}
                    </select>
                  </label>
                  <label>
                    Provider and model
                    <select name={'model' + r.n} defaultValue={r.source === 'parent' ? 'auto' : r.model}>
                      <option value="auto">Use parent model</option>
                      <ModelOptions data={data} current={r.model} />
                    </select>
                  </label>
                  <small>Selected · {modelLabel(data, proposed.get(r.n)!)}</small>
                </article>
              )
            })}
            <p>
              {l(
                'The selected providers may receive task context, files and other workers’ results. DeepSeek uses API balance.',
                'પસંદ કરેલા providerને કામની વિગતો, ફાઇલો અને અન્ય જવાબો મળી શકે છે. DeepSeek API balance વાપરે છે.',
              )}
            </p>
            <button className="primary">
              {pending.length
                ? l('Approve models and run', 'મોડલ મંજૂર કરીને ચલાવો')
                : l('Resume same account', 'એ જ એકાઉન્ટથી ચાલુ કરો')}
            </button>
          </form>
        )
      })}
    </>
  )
}
