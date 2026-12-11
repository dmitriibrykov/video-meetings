# video-meetings

Monorepo on npm workspaces.

| App        | Stack      | Port |
| ---------- | ---------- | ---- |
| `apps/web` | Next.js 16 | 3000 |
| `apps/api` | NestJS 12  | 4000 |

Requirements: Node >= 22, npm >= 11 (npm 10 fails to install NestJS 12 deps).

## Scripts (run from the root)

| Command                                   | What it does                         |
| ----------------------------------------- | ------------------------------------ |
| `npm install`                             | Install deps for all workspaces      |
| `npm run dev`                             | Run web + api together in watch mode |
| `npm run dev:web` / `npm run dev:api`     | Run one app                          |
| `npm run build`                           | Build both apps                      |
| `npm run start:web` / `npm run start:api` | Run production builds                |
| `npm run lint` / `npm run lint:fix`       | ESLint (web), Oxlint (api)           |
| `npm run typecheck`                       | `tsc --noEmit` in both apps          |
| `npm run test`                            | Vitest (api)                         |
| `npm run format` / `npm run format:check` | Prettier for the whole repo          |

Per-app commands: `npm run <script> -w web` or `-w api`.
