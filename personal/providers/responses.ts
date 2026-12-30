import type { Personal } from '../runtime.ts'
import { reserve } from '../agent/harness.ts'
import { ProviderPause, resource } from './auth.ts'
import { setTimeout as delay } from 'node:timers/promises'

const limit = () => new ProviderPause('ChatGPT usage limit. Manage usage in ChatGPT, then resume.')
function reject(code: string) {
  if (/usage_limit|usage_unavailable|quota|rate_limit/.test(code)) throw limit()
  throw new ProviderPause('ChatGPT request failed. Check model availability and plan permission.')
}
export async function readStream(body: ReadableStream<Uint8Array>, partial: (s: string) => void) {
  let text = '',
    pending = ''
  const decoder = new TextDecoder()
  for await (const chunk of body) {
    pending += decoder.decode(chunk, { stream: true })
    const lines = pending.split('\n')
    pending = lines.pop()!
    if (pending.length > 2e6) throw Error('ChatGPT stream too large')
    for (const line of lines) {
      if (!line.startsWith('data:')) continue
      const data = line.slice(5).trim()
      if (!data || data === '[DONE]') continue
      let event
      try {
        event = JSON.parse(data)
      } catch {
        throw Error('ChatGPT invalid stream')
      }
      if (event.type === 'response.output_text.delta' && typeof event.delta === 'string') {
        text += event.delta
        if (text.length > 64000) throw Error('ChatGPT output too long. Narrow the request.')
        partial(text)
      }
      if (event.type === 'response.failed' || event.type === 'error' || event.error)
        reject(event.response?.error?.code ?? event.error?.code ?? event.code ?? '')
      if (event.type === 'response.incomplete') throw Error('ChatGPT incomplete response')
      if (event.type === 'response.completed') {
        if (
          !text.trim() ||
          event.response?.error ||
          (event.response?.status && event.response.status !== 'completed')
        )
          throw Error('ChatGPT incomplete response')
        return { text, usage: event.response?.usage }
      }
    }
  }
  throw Error('ChatGPT interrupted response')
}
export async function responses(
  app: Personal,
  task: string,
  role: string,
  key: string,
  instructions: string,
  content: string,
  stop: AbortSignal,
  stream = false,
  timeoutMs = 120000,
) {
  const [, account, model] = key.split(':')
  if (!account || !model) throw Error('ChatGPT model missing')
  while (app.chatRequests >= Math.min(2, app.config.concurrency))
    await delay(100, undefined, { signal: stop })
  app.chatRequests++
  try {
    const { access, signal: session } = await app.accounts.access(account, model)
    const signal = AbortSignal.any([stop, session, AbortSignal.timeout(timeoutMs)])
    const body = JSON.stringify({
      model,
      instructions,
      input: [{ role: 'user', content }],
      store: false,
      stream: true,
    })
    signal.throwIfAborted()
    const id = reserve(app, task, role, key, Buffer.byteLength(body) + 4096)
    app.log('worker.' + role, task)
    try {
      const r = await fetch(resource + '/responses', {
        method: 'POST',
        body,
        signal,
        redirect: 'error',
        headers: {
          Authorization: 'Bearer ' + access,
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
        },
      })
      if (!r.ok) {
        if ([400, 401, 403, 404, 429].includes(r.status))
          app.run('update personal_usage set charged=0 where id=?', id)
        if (r.status === 429) throw limit()
        if (r.status >= 500) throw new ProviderPause('ChatGPT temporarily unavailable. Resume later.')
        reject((await r.json().catch(() => null))?.error?.code ?? '')
      }
      if (!r.body) throw Error('ChatGPT empty stream')
      const { text, usage } = await readStream(r.body, (value) => {
        if (stream) app.partial.set(task, value)
      })
      signal.throwIfAborted()
      if (usage && [usage.input_tokens, usage.output_tokens].every((n) => Number.isSafeInteger(n) && n >= 0))
        app.run(
          'update personal_usage set input=?,output=?,charged=? where id=?',
          usage.input_tokens,
          usage.output_tokens,
          usage.input_tokens + usage.output_tokens,
          id,
        )
      return text
    } catch (e) {
      if (session.aborted) throw new ProviderPause('ChatGPT disconnected. Reconnect before resuming.')
      if (e instanceof TypeError)
        throw new ProviderPause('ChatGPT connection interrupted. Check network before resuming.')
      throw e
    }
  } finally {
    app.chatRequests--
  }
}
