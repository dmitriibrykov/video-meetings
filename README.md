# video-meetings

Monorepo on npm workspaces.

| App        | Stack      | Port |
| ---------- | ---------- | ---- |
| `apps/web` | Next.js 16 | 3000 |
| `apps/api` | NestJS 12  | 4000 |

Requirements: Node >= 22, npm >= 11 (npm 10 fails to install NestJS 12 deps), Docker with Compose v2 (for the database).

## Database

PostgreSQL 18 runs in Docker via `docker-compose.yml` at the root:

```bash
cp .env.example .env   # then set JWT_SECRET to a random value
npm run db:up          # start Postgres and wait until it is healthy
npm run db:migrate     # create the tables (Prisma migrations of the api)
```

Defaults: `postgres:postgres@localhost:5432/video_meetings`. The api reads `DATABASE_URL`, `JWT_SECRET` and `JWT_EXPIRES_IN` from the same `.env` and refuses to start without them. Data persists in the `postgres-data` volume; `docker compose down -v` wipes it.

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
| `npm run db:up` / `npm run db:down`       | Start / stop Postgres (Docker)        |
| `npm run db:logs`                         | Follow Postgres logs                  |
| `npm run db:psql`                         | Open `psql` in the Postgres container |
| `npm run db:migrate`                      | Apply pending Prisma migrations (api) |

Per-app commands: `npm run <script> -w web` or `-w api`.
