# Personal operations

Use one server process per owner. Private state including documents, full conversations, token usage, settings, approvals, skills and schedules lives under `RAJ_HOME` (default ~/.raj-personal). Use an encrypted disk, mode 0700 and a dedicated OS user. No existing DSH profile is read or migrated. The server enforces owner login with a 12-hour HttpOnly cookie. Each restart invalidates sessions.

See the [V6 provider guide](v6.md) for ChatGPT sign-in, team routing and private server access.

## Deployment

Copy .env.example to .env with mode 0600, fill secrets and run `docker compose up -d --build`. The Docker image includes Python and OCR. Its private database lives at `/data/raj/personal.sqlite` inside the mounted volume. Check `docker compose ps` and /healthz. The only host binding is loopback. For a private VPS use SSH port forwarding or an authenticated HTTPS proxy. For Caddy set COOKIE_SECURE=1 and serve this site on a dedicated hostname with a valid DNS record.

```caddy
assistant.example.org {
    reverse_proxy 127.0.0.1:3090
}
```

Do not expose the developer profile or bind the personal HTTP service directly to the public Internet. Restrict access to trusted devices. A cloud workspace may sleep and cannot guarantee scheduled execution. Use a persistent VPS for continuous operation. Set the mobile home screen shortcut on HTTPS. No private responses are cached offline.

## Feature and verification matrix

| Feature | Personal mode | Original developer mode |
|---|---|---|
| Intake, eval, decisions, tickets, inputs, assignments, reports | Same Engine and SQLite Store. Authenticated owner requests use direct acceptance. | Original routing, mandates and subscription rules |
| Context | Last five completed turns per conversation, up to 6000 characters | DSH Sessions, subscriptions, follow-ups and hand-back |
| Workers | [V2 Harness workers](v2.md), configurable parallelism, checkpoints and review | Harness workers, shell, worktrees, subagents and jobs |
| Proactive work | Owner-approved schedules. Off skips suggestions, Observe puts them in approvals, Auto runs them | Original rule evaluator and allowlists |
| Interruptions | Queued jobs survive. Non-private Agent and Super Agent tasks resume within their deadlines. Other interrupted work needs manual retry. Uncertain Telegram sends are marked unknown. | Original effect queue, retries and resume |
| Messages | Personal Web and optional Telegram private text chat | GitHub, issues, PRs, CI and optional Feishu |
| Supervision | Task list, partial output, settings versions, skills, history, approvals, usage | All original panels, role prompts and management API |

For a regression run execute both checks in the README. For a live smoke test sign in, send a short Gujarati request, inspect usage, upload a synthetic CSV, select Team and PDF and compare the downloaded result with the source. Verify one scheduled run and an owner Telegram reply. Live checks require credentials.

## Inputs and limits

- Optional TELEGRAM_TOKEN and TELEGRAM_OWNER enable long polling. Do not run another consumer. The bot answers the initiating owner chat only. Scheduled output remains in Tasks. Use /agent or /super before the prompt for Harness mode. Set TELEGRAM_APPROVAL_ALERTS=1 for optional notices. Approve actions in the dashboard.
- BRAVE_SEARCH_KEY enables explicit web snippet searches. Verify any legal, financial or tax advice against dated authoritative sources. For the separate URL reader, assisted forms and optional offline sandbox see [V2](v2.md).
- Files up to 10 MiB are stored locally with an FTS5 index. Select a file to send its extracted text with a task. Long text is excerpted to its first 20000 and last 4000 characters. Excel reads cached values. Sums include numeric identifiers and subtotal rows. OCR processes standalone JPG and PNG images. Scanned PDFs require external OCR. Do not open untrusted files outside an isolated deployment.
- A memory change affects future requests. Conversation history, old approvals, provider copies and backups may retain previously disclosed data. Start a new chat for a fresh context. Reusable skills require review. Saving a response as a skill creates an editable draft. The model cannot edit security controls.
- Schedules use India time. Missed occurrences coalesce into one late run. Pause holds dispatch. Emergency stop cancels queued and working tasks. Completed or already transmitted requests cannot be recalled. Stop service before restoring. Review pending tasks and schedules before enabling paid keys after recovery.
- Defaults are Flash and Pro for coding/review. Verify model availability in your account. Token budgets count both input and output and reserve conservative estimates per call before sending. Incomplete calls retain reservations. Optional FLASH_USD_PER_M and PRO_USD_PER_M are comma-separated input/output rates per million tokens for approximate USD cost. Provider billing is authoritative.
- The web client polls authenticated /api/personal/state. POST JSON with X-RAJ set to 1 to login, chat, tasks, memory, knowledge, search, schedules, skills, approvals, delete, settings and logout under /api/personal/. Chat accepts prompt, optional UUID id and thread, file and skill IDs, team, pdf and research flags. Clients should reuse the same request ID for retries. Upload accepts name and base64 data. File downloads require the same session. The original /orchestrator/api runs only in the separate Harness service.

## Backups

Use Python 3 and GnuPG on the trusted host. For a native deployment schedule the first command nightly with a unique dated archive name. Set RAJ_BACKUP_KEY_FILE to a private passphrase file outside the data and backup folders for unattended runs. Keep a second copy of the key offline. For a Docker volume run the snapshot on a host with access to the mounted database and WAL or copy the stopped volume to a private directory first.

```sh
python3 personal/backup.py backup ~/.raj-personal/personal.sqlite ~/backups/raj-$(date +%F).gpg
python3 personal/backup.py restore ~/recovery/personal.sqlite ~/backups/raj-2026-01-01.gpg
```

The archive covers SQLite. Secure the separate sessions directory and local credentials independently. Restore to a fresh path. Verify integrity, set RAJ_HOME to the recovered directory and restart. Never commit backups, runtime data or keys.

## Local verification

After building, run `python3 personal/smoke.py` and `python3 personal/oauth-smoke.py` with Python Playwright and Chromium installed. It starts an isolated server, verifies authentication, exercises memory, schedule review and document upload, then checks desktop and mobile layout. It uses no live API.

On Schedules an owner with a configured model can request a natural-language schedule draft. Check the parsed task, time and frequency before approving. Complex recurrences require manual configuration. Approval activates only the task shown, with no search, attachment or team mode inferred from model output. Create a manual schedule for these options.
