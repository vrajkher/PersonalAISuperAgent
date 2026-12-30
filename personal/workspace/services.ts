import { z } from 'zod'
export const services = {
  gmail: [
    'gmail.readonly',
    'gmail.readonly gmail.compose',
    'search_gmail_messages get_gmail_message_content get_gmail_thread_content list_gmail_labels get_gmail_attachment_content',
    'draft_gmail_message send_gmail_message',
  ],
  drive: [
    'drive.readonly',
    'drive',
    'search_drive_files list_drive_items get_drive_file_content get_drive_file_permissions',
    'create_drive_file create_drive_folder copy_drive_file update_drive_file manage_drive_access',
  ],
  sheets: [
    'spreadsheets.readonly drive.readonly',
    'spreadsheets drive.readonly',
    'list_spreadsheets get_spreadsheet_info read_sheet_values',
    'create_spreadsheet create_sheet modify_sheet_values format_sheet_range',
  ],
  docs: [
    'documents.readonly drive.readonly',
    'documents drive.readonly',
    'search_docs get_doc_content list_docs_in_folder',
    'create_doc modify_doc_text find_and_replace_doc',
  ],
  slides: [
    'presentations.readonly drive.readonly',
    'presentations drive.readonly',
    'get_presentation',
    'create_presentation batch_update_presentation',
  ],
  forms: [
    'forms.body.readonly forms.responses.readonly',
    'forms.body forms.responses.readonly',
    'get_form get_form_response list_form_responses',
    'create_form batch_update_form set_publish_settings',
  ],
  calendar: [
    'calendar.readonly',
    'calendar.events calendar.readonly',
    'list_calendars get_events query_freebusy',
    'manage_event',
  ],
  contacts: ['contacts.readonly', 'contacts', 'list_contacts get_contact search_contacts', 'manage_contact'],
  tasks: [
    'tasks.readonly',
    'tasks',
    'list_task_lists get_task_list list_tasks get_task',
    'manage_task manage_task_list',
  ],
  chat: [
    'chat.spaces.readonly chat.messages.readonly',
    'chat.spaces.readonly chat.messages.readonly chat.messages.create',
    'list_spaces get_messages search_messages',
    'send_message',
  ],
  appscript: [
    'script.projects.readonly script.deployments.readonly drive.readonly',
    'script.projects script.deployments drive.readonly',
    'get_script_project list_script_deployments get_script_version',
    'manage_script_content manage_script_project manage_script_version manage_deployment run_script_function',
  ],
  search: ['', '', 'search_custom get_search_engine_info', ''],
} as const
export type Service = keyof typeof services
export const names = Object.keys(services) as Service[]
export const service = z.enum(names as [Service, ...Service[]])
export const permissions = z
  .object({
    backend: z.enum(['workspace', 'official']),
    services: z.partialRecord(service, z.enum(['read', 'write'])),
  })
  .strict()
export type Permissions = z.infer<typeof permissions>
export const selection = z
  .object({
    id: z.string().uuid(),
    revision: z.string().uuid(),
    tools: z.array(z.string().max(160)).min(1).max(24),
    workers: z.array(z.number().int().min(1).max(12)).max(12).optional(),
  })
  .strict()
export const call = z.object({ tool: z.string().max(160), args: z.record(z.string(), z.unknown()) }).strict()
export function scopes(p: Permissions) {
  const list = ['openid', 'email', 'profile']
  for (const k of names) {
    const level = p.services[k]
    if (!level) continue
    if (p.backend === 'official' && ['forms', 'appscript', 'search'].includes(k))
      throw Error('Google service unavailable on Official MCP')
    for (const s of services[k][level === 'read' ? 0 : 1].split(' '))
      if (s) list.push('https://www.googleapis.com/auth/' + s)
  }
  if (!Object.keys(p.services).length) throw Error('Google service required')
  return [...new Set(list)]
}
export function allowed(s: Service, name: string, backend: string) {
  if (backend === 'workspace') {
    if (services[s][2].split(' ').includes(name)) return 'read'
    if (services[s][3].split(' ').includes(name)) return 'write'
  } else if (/^(get|list|search|find|query|read|lookup)(_|[A-Z])/.test(name)) return 'read'
  else if (/^(create|update|send|append|insert|batchUpdate|modify|share|draft)(_|[A-Z])/.test(name))
    return 'write'
  return ''
}
