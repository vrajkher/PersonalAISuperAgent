import type { Personal, Input } from '../runtime.ts'
import { convert } from '../docs.ts'
import { policy } from './adaptive-store.ts'
import { artifact } from './tools.ts'

export const formats = { xlsx: 'workbook', pdf: 'report', docx: 'word', pptx: 'slides' }
export type Format = keyof typeof formats
export async function report(
  app: Personal,
  q: Input,
  signal: AbortSignal,
  id: string,
  kind: Format,
  body: string,
) {
  const data = await convert(formats[kind], Buffer.from(body))
  const check = (await convert(kind, data)).toString()
  if (!check.trim() || !data.length) throw Error('Unreadable report')
  signal.throwIfAborted()
  const ref = artifact(app, q.id, 'Report-' + id.slice(0, 8) + '.' + kind, data, check)
  return JSON.stringify({ artifact: ref, kind, preview: check.slice(0, 3000) })
}
export function attachment(app: Personal, q: Input, handle: string) {
  const source = policy(app, q).sources.find((s: { handle: string }) => s.handle === handle)
  if (!source) throw Error('Permission denied')
  return app.one(
    'select f.name,f.data,s.body from personal_file f join personal_search s on s.id=f.id where f.id=?',
    source.id,
  )!
}
export async function preview(app: Personal, id: string, page: number) {
  const f = app.one(
    'select f.name,f.data,s.body from personal_file f join personal_search s on s.id=f.id where f.id=?',
    id,
  )
  if (!f || /\.zip$/i.test(f.name)) throw Error('Unsupported file')
  const kind = f.name.split('.').pop().toLowerCase()
  if (['png', 'jpg', 'jpeg'].includes(kind)) {
    if (
      !Buffer.from(f.data).subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) &&
      !Buffer.from(f.data).subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'))
    )
      throw Error('Invalid image')
    return { type: kind === 'png' ? 'png' : 'jpeg', data: Buffer.from(f.data).toString('base64') }
  }
  const pdf = kind === 'pdf' ? f.data : await convert('report', Buffer.from(f.body.slice(0, 32000)))
  return {
    type: 'png',
    data: (await convert('preview-' + page, pdf)).toString('base64'),
    reflow: kind !== 'pdf',
  }
}
