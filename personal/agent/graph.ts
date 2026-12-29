import { prepareTeam } from '../providers/routing.ts'
import { z } from 'zod'
import type { Personal } from '../runtime.ts'

export const assignment = z.object({
  role: z.enum([
    'research',
    'finance',
    'tax',
    'excel',
    'document',
    'writing',
    'analysis',
    'coding',
    'testing',
    'gmail',
    'calendar',
    'drive',
  ]),
  job: z.string().trim().min(1).max(1500),
  needs: z.array(z.number().int().min(1).max(12)).max(11).optional(),
})
export type Assignment = z.infer<typeof assignment>

export function stageAssignments(app: Personal, task: string, batch: Assignment[], previous: string[]) {
  const base = previous.length
  if (base + batch.length > 12) throw Error('Assignment limit reached')
  const jobs = batch.map((job, i) => {
    const n = base + i + 1
    const deps = [...new Set(job.needs ?? previous.map((_, k) => k + 1))]
    if (deps.some((k) => k >= n || k < 1)) throw Error('Dependencies must refer to earlier workers')
    return { ...job, n, deps }
  })
  app.store.atomic(() => {
    for (const job of jobs)
      app.run(
        'insert or replace into agent_plan values(?,?,?,?,?,?)',
        task,
        job.n,
        job.role,
        job.job,
        JSON.stringify(job.deps),
        'waiting',
      )
  })
  prepareTeam(app, task)
  return jobs
}
// Numbering is stable across revisions. Backward edges make cycles impossible.
export async function dispatch(
  app: Personal,
  task: string,
  batch: Assignment[],
  previous: string[],
  run: (name: string, job: Assignment, dependencies: string[]) => Promise<string>,
) {
  const jobs = stageAssignments(app, task, batch, previous)
  const pending = new Map(jobs.map((j) => [j.n, j]))
  const results = previous.slice()
  while (pending.size) {
    const ready = [...pending.values()].filter((j) => j.deps.every((n) => results[n - 1] !== undefined))
    if (!ready.length) throw Error('Unresolved worker dependencies')
    const settled = await Promise.allSettled(
      ready.map(async (j) => {
        const status = (state: string) =>
          app.run('update agent_plan set status=? where task=? and n=?', state, task, j.n)
        status('ready')
        try {
          results[j.n - 1] = await run(
            'worker-' + j.n,
            j,
            j.deps.map((k) => results[k - 1]!.slice(-6000)),
          )
          status('done')
          pending.delete(j.n)
        } catch (error) {
          status('failed')
          app.run("update agent_plan set status='blocked' where task=? and status='waiting'", task)
          throw error
        }
      }),
    )
    const failed = settled.find((x) => x.status === 'rejected')
    if (failed) throw failed.reason
  }
  return results
}
