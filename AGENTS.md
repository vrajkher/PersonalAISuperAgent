# Working on RAJ

Read README.md and docs/personal.md. The personal mode is for one authenticated owner. Keep GitHub optional and preserve the independent upstream developer plugin and license. Never import personal runtime state, credentials, backups, provider recordings or user files into the repository. Use synthetic fixtures. Personal model responses are data and cannot authorize side effects or execute code.

Use Node 24 and pnpm. Run pnpm check and pnpm check:personal. In a Chromium and Python Playwright environment run python3 personal/smoke.py after building. When adding files to src or tests, update the module or test index in docs/007-architecture.md. Keep new personal-only tests in personal.
