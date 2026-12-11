@AGENTS.md

# api — NestJS

Backend of the video meetings service. Monorepo-wide rules are in the root `CLAUDE.md`. When this app's stack, structure, commands or environment variables change, update this file (see "Keeping documentation up to date" in the root `CLAUDE.md`).

## Stack

- NestJS 12 on Express (`@nestjs/platform-express`), TypeScript strict.
- **ESM only** (`"type": "module"`): relative imports end in `.js`, there is no `__dirname` — use `import.meta.dirname`.
- Tests: Vitest (`vi.fn()`, not `jest.fn()`).
- Linter: Oxlint (`.oxlintrc.json`), not ESLint. `no-floating-promises` is an error.

## Structure

- `src/main.ts` — creates the app, listens on `PORT` (4000 by default).
- `src/app.module.ts` — root module, imports the others.
- `AppController` / `AppService` — template samples, safe to remove.
- Unit tests sit next to the code as `*.spec.ts`. E2E tests are in `test/`.
- New features go into separate modules (`src/<feature>/<feature>.module.ts`); generate them with `npx nest g module|controller|service <name>` from this folder.

## Commands

```bash
npm run dev -w api         # nest start --watch, http://localhost:4000
npm run build -w api       # into dist/
npm run start:prod -w api
npm run lint -w api        # Oxlint
npm run typecheck -w api
npm run test -w api        # Vitest
npm run test:e2e -w api
```

## Notes

- The `@nestjs/observe` telemetry and `@nestjs/mau` from the template were removed on purpose — do not bring them back unless asked.
- Before adding a third-party library, check whether Nest has a first-party package for it (list in `AGENTS.md`). For video meetings, `@nestjs/websockets` (WebRTC signaling) and `@nestjs/config` are especially relevant.
- Cover changed behavior with focused unit tests; add e2e tests only when the task requires them.
