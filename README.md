# RAJ Personal AI Super Agent

A private, single-owner assistant built on the DeepSeek Super-agent ticket engine. Personal mode works without Git, a repository or bot credentials. It uses DeepSeek chat completions for inference. The original DeepSeek Harness plugin is available separately for repository work.

## Start locally

Use Linux, Node 24, pnpm 11, Python 3.12, Pango, Noto Gujarati fonts and Tesseract with English and Gujarati data. Docker packages the system dependencies.

```sh
umask 077
cp -n .env.example .env
# Edit .env privately. Choose RAJ_PASSWORD (at least 16 characters) and DEEPSEEK_API_KEY.
python3 -m venv .venv
.venv/bin/pip install -r services/documents/requirements.txt
pnpm install --frozen-lockfile
pnpm build:personal
node --env-file=.env dist/server.mjs
```

Open http://127.0.0.1:3090 on the server. Without a provider key, local library, settings, scheduling and memory work. Chat and scheduled inference require a funded DeepSeek account. Keep secrets out of chat and version control.

## Modes

- **Personal** uses typed tools, SQLite and a custom React client. Chat, schedules and authorized Telegram messages enter the upstream Engine. Every request gets an independent ticket. The last five completed turns of a chat supply context. Team runs planning, a specialist draft and review sequentially. These are prompt roles with no shell, unrestricted browsing or external write access.
- **Developer** preserves the [original prototype](UPSTREAM.md), [setup](SETUP.md) and [operator guide](docs/006-deployment.md), including its GitHub and optional Feishu features. Build with `pnpm build`. Use a separate development account and machine. Its full-access worker presets are unsafe around personal data. Do not install the developer plugin into a personal profile.
- Read the [personal guide](docs/personal.md) and [Gujarati instructions](docs/gujarati.md). See [notices](THIRD_PARTY_NOTICES.md) for upstream attribution.

## Verify

Run `pnpm check` for upstream type checks, tests and plugin build, then `pnpm check:personal` for the assistant. Tests use scripted responses, synthetic documents and temporary databases. Never use real secrets for tests.

### Private launcher

After the build, `scripts/raj start` creates an owner-only config at ~/.raj-personal/local.env with a random password. In a private terminal, `scripts/raj password` shows the password. Use `scripts/raj key` to enter the provider key without echo, then restart. The launcher uses its own file instead of the Docker .env file. Do not paste credentials into chat.
