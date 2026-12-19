# video-meetings

Monorepo on npm workspaces.

| App        | Stack      | Port |
| ---------- | ---------- | ---- |
| `apps/web` | Next.js 16 | 3000 |
| `apps/api` | NestJS 12  | 4000 |

Requirements: Node >= 22.18 (runs the storage setup script's TypeScript directly), npm >= 11 (npm 10 fails to install NestJS 12 deps), Docker with Compose v2 (for the database and file storage), and `ffmpeg` + poppler's `pdftoppm` for file previews (`brew install ffmpeg poppler`, or `apt-get install ffmpeg poppler-utils`; without them the api runs, but video and PDF previews fail).

## Database and file storage

PostgreSQL 18 and [Garage](https://garagehq.deuxfleurs.fr/) (S3-compatible storage for meeting files) run in Docker via `docker-compose.yml` at the root:

```bash
cp .env.example .env   # then set JWT_SECRET; the Garage/S3 values work as copied (local only)
npm run db:up          # start Postgres + Garage, wait until healthy, create the bucket
npm run db:migrate     # create the tables (Prisma migrations of the api)
```

Defaults: `postgres:postgres@localhost:5432/video_meetings`. The api reads `DATABASE_URL`, `JWT_SECRET` and `JWT_EXPIRES_IN` from the same `.env` and refuses to start without them. Data persists in the `postgres-data` volume; `docker compose down -v` wipes it.

Garage serves the S3 API on `localhost:3900`. `db:up` runs `npm run storage:setup -w api`, which (idempotently) applies the cluster layout, imports the `S3_ACCESS_KEY_ID` key, creates the `S3_BUCKET` bucket and allows browser uploads from `WEB_ORIGIN`. Files persist in the `garage-meta` / `garage-data` volumes.

**Upgrading an existing `.env`:** copy the Garage/S3 block from `.env.example` into it. Compose falls back to the same Garage values on its own, but the api and the setup script refuse to start without the `S3_*` variables. Garage cannot change a key's secret: if you change `S3_SECRET_ACCESS_KEY`, also set a new `S3_ACCESS_KEY_ID` (the setup script says so).

The web app reads its own env from `apps/web/` (see `apps/web/.env.example`): `API_URL` points it at the api (default `http://localhost:4000`). Pages: home (signed-in users only) at `http://localhost:3000/`, sign-in at `/auth/login`, sign-up at `/auth/register`.

## Scripts (run from the root)

| Command                                   | What it does                          |
| ----------------------------------------- | ------------------------------------- |
| `npm install`                             | Install deps for all workspaces       |
| `npm run dev`                             | Run web + api together in watch mode  |
| `npm run dev:web` / `npm run dev:api`     | Run one app                           |
| `npm run build`                           | Build both apps                       |
| `npm run start:web` / `npm run start:api` | Run production builds                 |
| `npm run lint` / `npm run lint:fix`       | ESLint (web), Oxlint (api)            |
| `npm run typecheck`                       | `tsc --noEmit` in both apps           |
| `npm run test`                            | Vitest (api)                          |
| `npm run format` / `npm run format:check` | Prettier for the whole repo           |
| `npm run db:up` / `npm run db:down`       | Start / stop Postgres + Garage        |
| `npm run db:logs`                         | Follow Postgres and Garage logs       |
| `npm run db:psql`                         | Open `psql` in the Postgres container |
| `npm run db:migrate`                      | Apply pending Prisma migrations (api) |

Per-app commands: `npm run <script> -w web` or `-w api`.

Git hooks ([husky](https://typicode.github.io/husky/), set up by `npm install` through the `prepare` script): `pre-commit` lints the staged files and runs the api tests related to them ([lint-staged](https://github.com/lint-staged/lint-staged), configs in `apps/*/.lintstagedrc.json`); `pre-push` runs the full `npm run lint` and `npm test`. A failure blocks the commit or push.
