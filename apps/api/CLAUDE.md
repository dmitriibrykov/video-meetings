@AGENTS.md

# api — NestJS

Backend of the video meetings service. Monorepo-wide rules are in the root `CLAUDE.md`. When this app's stack, structure, commands or environment variables change, update this file (see "Keeping documentation up to date" in the root `CLAUDE.md`).

## Stack

- NestJS 12 on Express (`@nestjs/platform-express`), TypeScript strict.
- **ESM only** (`"type": "module"`): relative imports end in `.js`, there is no `__dirname` — use `import.meta.dirname`.
- **Database**: PostgreSQL via **Prisma 7** (`prisma-client` generator + `@prisma/adapter-pg` driver adapter, no Rust query engine). Config in `prisma.config.ts`, schema in `prisma/schema.prisma`, migrations in `prisma/migrations/`. The client is generated into `src/generated/prisma/` (gitignored, excluded from Oxlint/Prettier) by `postinstall`; import it as `../generated/prisma/client.js`. After changing the schema run `npm run prisma:migrate -w api` (Prisma 7 does not regenerate the client on migrate — run `prisma:generate` too).
- **Configuration**: `@nestjs/config`, global. Variables are validated at startup with Zod in `src/config/env.ts`; read them through `ConfigService<Env, true>`. `.env` is looked up in `apps/api/` first, then the monorepo root (relative to the working directory, i.e. `apps/api` when run via `-w api`). `prisma.config.ts` loads the same files.
- **Validation**: Zod schemas with Nest's `StandardSchemaValidationPipe`, registered globally (`APP_PIPE` in `AppModule`). Declare it per parameter: `@Body({ schema: someZodSchema })`. No `class-validator`.
- **Auth**: JWT access tokens via `@nestjs/jwt` (`JWT_SECRET`, `JWT_EXPIRES_IN`), payload `{ sub: userId, email }`. Protect routes with `@UseGuards(JwtAuthGuard)` (expects `Authorization: Bearer <token>`, 401 otherwise) and read the user with the `@CurrentUser()` parameter decorator (`AuthUser = { id, email }`); import `AuthModule` to use the guard. Passwords are hashed with Node's built-in `scrypt` (`PasswordHasher`), no native dependency.
- Tests: Vitest (`vi.fn()`, not `jest.fn()`).
- Linter: Oxlint (`.oxlintrc.json`), not ESLint. `no-floating-promises` is an error.

## Structure

- `src/main.ts` — creates the app, listens on `PORT` (4000 by default).
- `src/app.module.ts` — root module, imports the others.
- `AppController` / `AppService` — template samples, safe to remove.
- `src/config/` — env schema and validation.
- `src/prisma/` — `PrismaModule` (global) exporting `PrismaService` (the `PrismaClient`).
- `src/users/` — `UsersModule`: `UsersService` (`findByEmail`, `create`) over the `users` table.
- `src/auth/` — `AuthModule`: `POST /auth/register` (201) and `POST /auth/login` (200), both take `{ email, password }` and return `{ accessToken }`. Errors: 400 invalid input, 409 email taken, 401 bad credentials (one message for unknown email and wrong password). Emails are trimmed and lowercased. Also exports `JwtAuthGuard` (`jwt-auth.guard.ts`) and `CurrentUser` / `AuthUser` (`auth-user.ts`).
- `src/meetings/` — `MeetingsModule` over the `meetings` table, all routes behind `JwtAuthGuard`: `POST /meetings` (201) takes `{ title, date, participants }` (`date` is ISO 8601 with a timezone, `participants` are emails, normalized and deduplicated) with the current user as owner; `GET /meetings` lists meetings the user owns or is a participant of (matched by email), ordered by `date`; `GET /meetings/:id` returns one of them, 404 when it is missing, not visible to the user, or the id is not a UUID.
- Unit tests sit next to the code as `*.spec.ts` and mock their dependencies. E2E tests are in `test/` and run against the real database from `DATABASE_URL` (Postgres up and migrated); they must clean up the rows they create.
- `.lintstagedrc.json` — pre-commit tasks for staged `src/` and `test/` files: Oxlint, then `vitest related` (see "Git hooks" in the root `CLAUDE.md`).
- New features go into separate modules (`src/<feature>/<feature>.module.ts`); generate them with `npx nest g module|controller|service <name>` from this folder.

## Commands

```bash
npm run dev -w api         # nest start --watch, http://localhost:4000
npm run build -w api       # into dist/
npm run start:prod -w api
npm run lint -w api        # Oxlint
npm run typecheck -w api
npm run test -w api        # Vitest
npm run test:e2e -w api         # needs Postgres running and migrated
npm run prisma:generate -w api  # regenerate the client (also runs on npm install)
npm run prisma:migrate -w api   # create + apply a migration after a schema change (dev)
npm run prisma:deploy -w api    # apply pending migrations (same as root db:migrate)
npm run prisma:studio -w api    # browse the data
```

## Notes

- The `@nestjs/observe` telemetry and `@nestjs/mau` from the template were removed on purpose — do not bring them back unless asked.
- Before adding a third-party library, check whether Nest has a first-party package for it (list in `AGENTS.md`). For video meetings, `@nestjs/websockets` (WebRTC signaling) and `@nestjs/config` are especially relevant.
- Cover changed behavior with focused unit tests; add e2e tests only when the task requires them.

## Files upload

Use this research for it: @docs/research-meeting-files.md
