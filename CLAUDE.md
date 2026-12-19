# video-meetings

An npm workspaces monorepo: frontend and backend of a video meetings service.

| Path       | What                     | Port | Details              |
| ---------- | ------------------------ | ---- | -------------------- |
| `apps/web` | Next.js 16 (App Router)  | 3000 | `apps/web/CLAUDE.md` |
| `apps/api` | NestJS 12 (ESM, Express) | 4000 | `apps/api/CLAUDE.md` |

## Environment

- Node >= 22.18 (`apps/api/scripts/setup-storage.ts` runs through Node's built-in type stripping), **npm >= 11**. npm 10 crashes while installing NestJS 12 dependencies (`Cannot read properties of null (reading 'edgesOut')`). If the system has npm 10, run commands via `npx npm@11 <command>`.
- Install dependencies from the root only: `npm install`. There is a single `package-lock.json` at the root; `apps/*` must not have their own lock files.
- Add a package to a specific app: `npm install <pkg> -w web` (or `-w api`). Shared dev tooling (prettier, concurrently) goes into the root `package.json`.
- **Database**: PostgreSQL 18 in Docker, defined in the root `docker-compose.yml` (service `postgres`, volume `postgres-data`). Credentials and the host port come from the root `.env` (see `.env.example`), with defaults `postgres:postgres@localhost:5432/video_meetings`. The api connects through Prisma using `DATABASE_URL` from the same root `.env`; schema and migrations live in `apps/api/prisma` (see `apps/api/CLAUDE.md`).
- **Native tools for file previews**: `ffmpeg` (video poster frames) and `pdftoppm` from poppler (first page of PDFs), installed on the system, not through npm: `brew install ffmpeg poppler` on macOS, `apt-get install ffmpeg poppler-utils` on Debian. The api finds them on `PATH` (or through `FFMPEG_PATH` / `PDFTOPPM_PATH`), logs at startup when one is missing and still starts: previews that need it end as `failed`. The preview e2e tests are skipped without them.
- **Object storage**: [Garage](https://garagehq.deuxfleurs.fr/) v2.3, an S3-compatible server, in the same `docker-compose.yml` (service `garage`, volumes `garage-meta` / `garage-data`, config `docker/garage/garage.toml`). S3 API on `localhost:3900`, admin API on `localhost:3903`. MinIO is not used: its community images are no longer published. The image has no shell, so the cluster layout, the access key, the bucket and its CORS rule (browser uploads from `WEB_ORIGIN`) are created by the idempotent `apps/api/scripts/setup-storage.ts` (`npm run storage:setup -w api`), which `db:up` runs. Secrets and the `S3_*` variables come from the root `.env` (see `.env.example`). Browsers talk to storage only through presigned URLs that the api issues; file bytes never pass through Next or Nest.

## Commands (from the root)

```bash
npm run dev              # web + api together, watch mode
npm run dev:web          # web only
npm run dev:api          # api only
npm run build            # build both
npm run lint             # ESLint (web) + Oxlint (api)
npm run lint:fix
npm run typecheck        # tsc --noEmit in both
npm run test             # Vitest (api)
npm run format           # Prettier on the whole repo
npm run format:check
npm run db:up            # start Postgres + Garage (Docker), wait until healthy, set up the bucket
npm run db:down          # stop them (data stays in the volumes)
npm run db:logs          # follow Postgres and Garage logs
npm run db:psql          # psql inside the container
npm run db:migrate       # apply pending Prisma migrations of the api
```

Any script of a single app: `npm run <script> -w web` / `-w api`.

The user always runs the dev servers themselves. Do not start `npm run dev*` and do not probe whether they are up: assume web is on http://localhost:3000 and api on http://localhost:4000, and use them directly (e.g. via the Playwright MCP).

## Verifying changes

Before considering a task done, run for the affected apps: `lint`, `typecheck`, `test` (api) and `format:check`. If the build configuration changed, also run `build`.

If a change affects the architecture (see below), updating the documentation is part of the task: without it the task is not done.

## Conventions

- **Language: English** for everything written in the repo — documentation, code comments, identifiers, commit messages, PR descriptions — unless explicitly told otherwise.
- TypeScript strict in both apps.
- Formatting: a single `.prettierrc` and `.prettierignore` at the root (single quotes, trailing commas, print width 100). Do not add separate Prettier configs in `apps/*`; app-level Prettier scripts pass `--ignore-path ../../.prettierignore`. A `PostToolUse` hook in `.claude/settings.json` runs Prettier on every file after Write/Edit, so there is no need to format manually.
- Linters differ: web uses ESLint (flat config, `eslint-config-next` + `eslint-config-prettier`), api uses Oxlint (`.oxlintrc.json`). This is intentional: Oxlint is the NestJS 12 default.
- There is no shared code between web and api yet. When it is needed (e.g. shared DTO types), create a separate workspace in `packages/*` instead of importing from the sibling app via relative paths.
- Secrets go only into `.env` / `.env.local` (gitignored); document variables in `.env.example`.
- **Git hooks**: husky (root `devDependency`, installed by the `prepare` script).
  - `pre-commit` runs `lint-staged` on the staged files only. Each app has its own `.lintstagedrc.json`; tasks run in that app's folder and a staged file uses the nearest config (files outside `apps/*` are not checked). web: ESLint. api: Oxlint, then `vitest related` (only the tests that import the staged files).
  - `pre-push` runs the full `npm run lint` and `npm test`.
  - If a hook fails, fix the cause and commit/push again; do not bypass it with `--no-verify` unless the user asks.
- **UI/UX checks** (reviewing a page, component or form) are always done with the `ui-ux-pro-max` skill: load it first, follow its rules and targeted searches, then verify on the running app via the Playwright MCP. Do not review UI/UX from judgment alone.
- MCP servers for Claude Code are shared via the root `.mcp.json` (project scope): currently `playwright` (`@playwright/mcp`) for driving the web app in a browser. Add new ones with `claude mcp add --scope project …`.

## Keeping documentation up to date

Project documentation consists of the `CLAUDE.md` files (root, `apps/web`, `apps/api`) and the `README.md` files (root and apps). It must describe the project as it is now. Update it in the same task as the code — do not postpone it.

Update it when any of these change:

- **Repository structure** — a new app in `apps/*`, a new package in `packages/*`, a rename or removal → the table at the top of the root `CLAUDE.md`, the root `README.md`, and the new package's `CLAUDE.md`.
- **Stack and key dependencies** — a new framework, database, ORM, UI library, transport (WebSocket, WebRTC server), a major version bump → the "Stack" section of the relevant app.
- **Structure inside an app** — new Nest modules, layers, folders in `src/`, import aliases → the "Structure" section.
- **Scripts and commands** — scripts in `package.json` added, renamed or removed → the "Commands" sections and the table in the root `README.md`.
- **Environment and configuration** — new environment variables (and `.env.example`), ports, Node/npm version requirements.
- **web ↔ api interaction** — new protocols, authentication approach, API format, shared types.
- **Conventions and tooling** — linters, formatting, tests, accepted architectural decisions.

Rules:

- Write things where they are used: monorepo-wide information goes into the root `CLAUDE.md`, app-specific information into that app's `CLAUDE.md`. Do not duplicate the same content across files.
- Remove outdated content instead of adding next to it: contradictory documentation is worse than none.
- The `AGENTS.md` files in the apps are generated by Next and Nest — do not edit them; put your own rules into `CLAUDE.md`.
- Small changes without architectural impact (a bug fix, a new component or endpoint within the existing structure) do not require documentation updates.
- In the final message about a task, explicitly list which documentation files were updated, or state that no update was needed.
