# RAJ Personal AI Super Agent V7

A private, single-owner assistant built on the DeepSeek Super-agent ticket engine. Personal mode works without Git, a repository or bot credentials. Use eligible ChatGPT plan models, DeepSeek, or a mix per assignment. DeepSeek agent steps use the restricted DeepSeek Harness (DSH). The original DeepSeek Harness plugin is available separately for repository work.

**[V7 · Google Workspace MCP setup and permissions (ગુજરાતી)](docs/v7.md)**

**[V6 · Connect ChatGPT, choose sub-agent models and set up a VPS](docs/v6.md)** · **[ગુજરાતી સેટઅપ અને ઉપયોગ](docs/gujarati.md)** · [V5 setup, team and rollback](docs/v5.md) · [V4 Adaptive](docs/v4.md) · [V3 setup, Google and backups](docs/v3.md) · [Workers and tools](docs/v2.md) · [Run with Docker](#set-up-with-docker) · [Run without Docker](#start-locally) · [Operations and backups](docs/personal.md)

## How it works

1. **Ask** in Web Chat or your authorized private Telegram chat. You can also approve a recurring task in Schedules. No GitHub login or GitHub bot is required.
2. **Prepare** a request. RAJ queues a ticket and includes saved preferences, recent turns from the same chat, a selected skill and text from the file you attach. Uploading alone stores and indexes the file locally.
3. **Generate** an answer. Quick chat uses one model call. **Agent** plans one assignment and checks the result. **Super Agent** splits the work across up to twelve assignments with four workers at a time, then reviews and repairs their combined answer. **Team** runs a plan, a specialist draft and a review in sequence. These three calls generally cost more. **Web search** also sends your query to Brave when enabled.
4. **Review** the result in Chat or Tasks. Select **PDF** before sending to get a downloadable report. Check **Usage** for token counts. Scheduled results appear in Tasks.

Selected providers receive the request context and may see other workers’ results. Use the sample file below before trying private data. A new chat starts a new conversation, while preferences saved in Memory still apply.

## V5 team and document tools

V5 pins DeepSeek Harness 0.4.0-rc.1 for Personal mode. Adaptive workers can send targeted messages, update the shared board and hand off work. Search previous answers by project, start a new task from a result, preview documents and choose Word or PowerPoint output. Connect selected MCP or custom HTTPS tools under **Integrations**. Check [upgrade and recovery steps](docs/v5.md#upgrade-verify-and-roll-back) before updating an existing instance.

## Try Adaptive mode

In **Chat → Super Agent**, select **Adaptive**. Describe the result and choose the sources the task may use. The manager creates specialists for that request. Each specialist can choose its next tool based on earlier results. Follow the work in **Mission Control** and review sensitive actions in **Approvals**. Leave Adaptive unchecked for the existing workflow.

See the [Adaptive guide](docs/v4.md) for a Gujarati example, tool permissions, setup and recovery.

## Set up with Docker

Use a computer with Docker Engine and the Compose plugin, or Docker Desktop with Linux containers. Run these commands in a Linux or macOS terminal. You can also [download the ZIP](https://github.com/vrajkher/PersonalAISuperAgent/archive/refs/heads/main.zip), extract it and open a terminal in the extracted folder instead of cloning.

```sh
git clone https://github.com/vrajkher/PersonalAISuperAgent.git
cd PersonalAISuperAgent
umask 077
cp -n .env.example .env
chmod 600 .env
```

Open `.env` in a private editor. Set `RAJ_PASSWORD` to a unique password of at least 16 characters. For ChatGPT, leave `DEEPSEEK_API_KEY` blank and follow [Connect your plan](docs/v6.md#connect-your-plan) after startup. For DeepSeek, set it to a key from the [DeepSeek platform](https://platform.deepseek.com/api_keys) with available credit. You can leave the key blank to explore the dashboard. Never commit this file or paste the key into chat.

```sh
docker compose up -d --build
docker compose ps
curl -fsS http://127.0.0.1:3090/healthz
```

Wait for `healthy` and `{"up":true}`. Open [RAJ](http://127.0.0.1:3090) **on the same computer** and sign in with `RAJ_PASSWORD`. The health check confirms the server is running. Verify the provider separately with the exercise below.

For a VPS, run `ssh -N -L 3090:127.0.0.1:3090 user@server` on your computer, replacing `user@server` with your SSH login. Leave that terminal open and use the same local URL. For a hosted workspace, open the URL in its own browser.

## Try your first task

- **Before connecting a model** open **Library**, upload [expenses.csv](examples/expenses.csv), return to Library and search for `Printing`. The matching file should appear.
- **With a connected model** choose **Attach** next to the file, select **PDF** and send “Add the two expenses. Show the calculation in Gujarati.” Check the total is **₹200.00** and download the PDF. If the task fails, check Settings, the provider account balance and Usage before clicking **Retry** in Tasks.
- **Schedule a reminder** in Schedules. Enter the prompt, India time and repeat interval, choose **Review schedule**, then **Approve** in Approvals. The server must be running. Leave proactive mode unchecked for a regular scheduled run.

## Manage the Docker installation

| Goal | Command or action |
|---|---|
| Apply changed keys | Edit `.env`, then run `docker compose up -d --force-recreate` and sign in again |
| Check a failed startup | `docker compose logs --tail=50 raj` |
| Stop and resume | `docker compose stop` then `docker compose start` |
| Keep saved data | Keep the named volume. Running `docker compose down -v` deletes it. |

For optional Telegram and search credentials, see [Inputs and limits](docs/personal.md#inputs-and-limits). Use one installation method per instance. Docker and the native launcher use separate configuration and storage.

## Start locally

Use Linux, Node 24, pnpm 11, Python 3.12, GnuPG, Chromium, Pango, Noto Gujarati fonts and Tesseract with English and Gujarati data. Docker packages the system dependencies.

```sh
umask 077
cp -n .env.example .env
# Edit .env privately. Choose RAJ_PASSWORD (at least 16 characters) and optionally DEEPSEEK_API_KEY.
python3 -m venv .venv
.venv/bin/pip install -r services/documents/requirements.txt -r services/browser/requirements.txt
scripts/install-harness
pnpm install --frozen-lockfile
pnpm build:personal
node --env-file=.env dist/server.mjs
```

Open http://127.0.0.1:3090 on the server. Before connecting a provider, local library, settings, scheduling and memory work. Chat and scheduled inference require a funded DeepSeek account. Keep secrets out of chat and version control.

## Modes

- **Personal** uses typed tools, SQLite and a custom React client. Chat, schedules and authorized Telegram messages enter the upstream Engine. Every request gets an independent ticket. The last five completed turns of a chat supply context. Team runs planning, a specialist draft and review sequentially. For parallel execution select Super Agent. Public URL reads and offline code execution require explicit task options. See [tool setup and limits](docs/v2.md).
- **Developer** preserves the [original prototype](UPSTREAM.md), [setup](SETUP.md) and [operator guide](docs/006-deployment.md), including its GitHub and optional Feishu features. Build with `pnpm build`. Use a separate development account and machine. Its full-access worker presets are unsafe around personal data. Do not install the developer plugin into a personal profile.
- Read the [personal guide](docs/personal.md) and [Gujarati instructions](docs/gujarati.md). See [notices](THIRD_PARTY_NOTICES.md) for upstream attribution.

## Verify

Run `pnpm check` for upstream type checks, tests and plugin build, then `pnpm check:personal` for the assistant. Tests use scripted responses, synthetic documents and temporary databases. Never use real secrets for tests.

### Private launcher

After the build, `scripts/raj start` creates an owner-only config at ~/.raj-personal/local.env with a random password. In a private terminal, `scripts/raj password` shows the password. Use `scripts/raj key` to enter the provider key without echo, then restart. The launcher uses its own file instead of the Docker .env file. Do not paste credentials into chat.
