import { Board, JobControl } from './v5.tsx'
import React, { useState } from 'react'
type R = Record<string, any>
type Props = {
  data: R
  l: (en: string, gu: string) => string
  send: (path: string, b: R, after?: (r: any) => void) => Promise<void>
  open: (n: number) => void
}
export function Inspector({ data, l, send, open, library = false }: Props & { library?: boolean }) {
  const [busy, setBusy] = useState(false)
  const propose = async (project: string, body: R) => {
    setBusy(true)
    try {
      await send('agents/proposals', { project, ...body }, () => open(6))
    } finally {
      setBusy(false)
    }
  }
  const trialNotice = l(
    'Testing a role uses the selected plan or API balance. Review the draft before saving it. Permissions are checked for every task.',
    'ભૂમિકાના પરીક્ષણનો ખર્ચ થશે. સાચવતાં પહેલાં તપાસો. દરેક કામ માટે પરવાનગી ફરી ચકાસાશે.',
  )
  if (library)
    return (
      <>
        <p>{trialNotice}</p>
        {!data.agents.length && (
          <article>
            {l(
              'Open a completed Adaptive task in Mission Control to propose a reusable role.',
              'ભૂમિકા સાચવવા માટે વર્કર્સમાં પૂરું થયેલું Adaptive કામ ખોલો.',
            )}
          </article>
        )}
        {data.agents.map((t: R) => (
          <article key={t.id}>
            <strong>{t.name}</strong> · v{t.version} · {t.project || l('General', 'સામાન્ય')}{' '}
            {t.active ? l(' · Active', ' · ચાલુ') : ''}
            <pre>{JSON.stringify(JSON.parse(t.definition), null, 2)}</pre>
            {!t.active && (
              <button disabled={busy} onClick={() => propose(t.project, { template: t.id })}>
                {l('Test and restore…', 'ચકાસીને પુનઃસ્થાપિત કરો…')}
              </button>
            )}
          </article>
        ))}
      </>
    )
  return (
    <>
      <h2>{l('Adaptive tasks', 'Adaptive કામ')}</h2>
      {data.tasks
        .filter((t: R) => t.input.adaptive)
        .map((t: R) => {
          const roles = data.roles.filter((r: R) => r.task === t.id).sort((a: R, b: R) => a.n - b.n)
          return (
            <article key={t.id}>
              <strong>{t.input.prompt}</strong> · {t.status}
              <Board {...{ data, t, l, send }} />
              {data.questions
                .filter((q: R) => q.task === t.id)
                .map((q: R) => (
                  <form
                    className="stack"
                    key={q.id}
                    onSubmit={(e) => {
                      e.preventDefault()
                      void send('tasks/' + t.id + '/answer', {
                        question: q.id,
                        answer: new FormData(e.currentTarget).get('answer'),
                      })
                    }}
                  >
                    <label>{q.question}</label>
                    <textarea required name="answer" maxLength={2000} />
                    <button>{l('Answer and resume', 'જવાબ આપીને આગળ વધો')}</button>
                  </form>
                ))}
              {roles.map((r: R) => {
                const d = JSON.parse(r.definition)
                return (
                  <details className="job" key={r.id}>
                    <summary>
                      #{r.n} {d.name} · {r.status}
                    </summary>
                    <small>
                      {r.parent} · {l('Depends on', 'આધાર')} {d.needs.join(', ') || '—'} · {r.tokens ?? 0}{' '}
                      tokens ·{' '}
                      {r.cost == null ? l('Price unavailable', 'કિંમત ઉપલબ્ધ નથી') : '$' + r.cost.toFixed(5)}
                    </small>
                    {r.status !== 'done' && <JobControl {...{ data, l, send, t }} n={r.n} />}
                    <p>{d.expertise}</p>
                    <p>{d.job}</p>
                    <p>{d.instructions}</p>
                    <p>
                      {l('Expected result', 'અપેક્ષિત પરિણામ')} · {d.expectedOutput}
                    </p>
                    {d.requestedSkills.length > 0 && (
                      <p>
                        {l('Requested skills', 'માંગેલાં કૌશલ્યો')} · {d.requestedSkills.join(', ')}
                      </p>
                    )}
                    <small>{d.successCriteria.join(' · ')}</small>
                    <p>
                      {l('Tools requested', 'માંગેલાં સાધનો')} · {d.requestedTools.join(', ') || '—'}
                    </p>
                    {data.tools
                      .filter((o: R) => o.worker === r.id)
                      .reverse()
                      .map((o: R) => (
                        <div className="receipt" key={o.id}>
                          <strong>{o.tool}</strong> · {o.status} ·{' '}
                          {o.ended ? ((o.ended - o.at) / 1000).toFixed(1) + 's' : '…'}
                          <div>{o.purpose}</div>
                          <small>{o.id.slice(0, 12)}</small>
                          {o.status === 'awaiting_approval' && (
                            <button onClick={() => open(6)}>{l('Review action', 'વિનંતી જુઓ')}</button>
                          )}
                        </div>
                      ))}
                    {t.status === 'done' && !t.input.private && (
                      <>
                        <small>{trialNotice}</small>
                        <div>
                          <button disabled={busy} onClick={() => propose(t.input.project, { definition: d })}>
                            {l('Test for Agent Library…', 'લાઇબ્રેરી માટે ચકાસો…')}
                          </button>
                        </div>
                      </>
                    )}
                  </details>
                )
              })}
            </article>
          )
        })}
    </>
  )
}
