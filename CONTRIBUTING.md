# Contributing to Deir

Thanks for helping. This file holds the rules every change follows, so the code stays the same shape
wherever you open it. Where a rule and the current code differ, follow the code as it is and use the rule
for anything new.

Plans, design notes and decision records are kept outside this repository. Pull requests and their
descriptions say what changed for users and how it was tested.

## Set up

Requirements: Node.js 24 or later (CI tests 24 and 26), git, and [Claude Code](https://docs.claude.com/en/docs/claude-code)
for working with agents.

```
git clone <repo-url> deir && cd deir
npm ci
npm run build
npm test
```

`npm run dev:web` runs the dashboard with hot reload (see `apps/web/README.md`). Never point experiments at
your real `DEIR_HOME`: set `DEIR_HOME` to a temp folder and use another port.

## Branches and commits

- Work on a branch off `develop`: `feature/<name>`, `fix/<name>`, `refactor/<name>` or `docs/<name>`
  (kebab-case).
- Commits follow [Conventional Commits](https://www.conventionalcommits.org): `type(scope): summary`, in the
  imperative, under 72 characters. Types: `feat`, `fix`, `refactor`, `docs`, `test`, `chore`, `perf`,
  `build`, `ci`. The body says why, not what.
- Before merging: `npm run lint`, `npm run build` and `npm test` pass. Merge into `develop` with
  `git merge --no-ff`. `main` takes releases only (see [ROADMAP.md](ROADMAP.md)).
- Add a line under `Unreleased` in [CHANGELOG.md](CHANGELOG.md) for anything a user would notice.

## Where code goes

```
apps/server        NestJS API (controllers, services, repositories), auth, sync
apps/web           React dashboard: app/, features/<feature>/, shared/
packages/core      domain rules and the repo file stores (no HTTP, no database)
packages/contracts zod schemas and types for every request and response
packages/adapters  renderers for Claude Code, Codex and AGENTS.md tools
packages/cli       the deir command
tests              cross-package and end-to-end tests; fixtures in tests/fixtures
```

### Server layers

A layer calls only the one below it.

| Layer | File | Does |
| --- | --- | --- |
| Controller | `<feature>.controller.ts` | Route, `@Requires(permission)`, validate with the contract schema, call one service method. |
| Service | `<feature>.service.ts` | One use case per method; checks; calls `@deir/core`; runs repositories in a transaction. |
| Repository | `<feature>.repository.ts` | The only place with SQL. Parameters only, never string-built SQL. |

- Every route declares its permission with `@Requires(...)`. A route without one fails a test.
- Write changes and their outbox or audit rows in one `db.transaction(...)`.
- Migrations are new files in `common/db/migrations/` (`0007_add_invites.sql`). Never edit one that is merged.

### Dashboard

- A feature folder owns its page, components, `api.ts` and hooks. Features do not import from each other;
  shared code moves to `shared/`.
- `shared/ui` components only take props and render: no API calls, no routing.
- Server data with TanStack Query; local state with `useState` or `useReducer`.
- Every visible string goes through `t()`. Arabic UI text is Modern Standard Arabic. Check RTL and LTR,
  light and dark.
- Controls have labels, work with the keyboard, and show focus.

## Naming

| Thing | Rule | Example |
| --- | --- | --- |
| Server and library files | kebab-case with a role suffix | `approvals.service.ts` |
| React components | PascalCase, one per file | `ApprovalCard.tsx` |
| Hooks | `useX` | `useApprovals.ts` |
| Types, classes | PascalCase | `ApprovalsService` |
| Functions, variables | camelCase; functions start with a verb | `decideApproval` |
| Constants | UPPER_SNAKE | `SESSION_TTL_DAYS` |
| Booleans | `is`, `has`, `can` | `canStaff` |
| Database tables / columns | snake_case, tables plural | `work_sessions.decided_at` |
| JSON keys | snake_case | `can_staff` |
| Error codes | snake_case | `approval_not_found` |
| Permissions | `noun.verb` | `approval.decide` |

## Errors and validation

- Throw the typed errors from `common/errors` (`NotFoundError`, `ConflictError`, `ForbiddenError`, ...), each
  with a `code`. The global filter turns them into
  `{ "error": { "code", "message", "details" } }`. Do not build error responses by hand.
- No empty `catch`. Handle the error, add context and rethrow, or let it go up.
- Validate every body, query and param with a zod schema from `packages/contracts`. Schemas are strict
  (unknown keys rejected) and set lengths and formats.
- Never log or return passwords, tokens, hashes or cookies.

## Tests

How tests are written here, and how many a change adds, is in [docs/testing.md](docs/testing.md). Agents use
the `test-guard` skill in `.claude/skills` for the same rules.

- Every change comes with tests; a bug fix comes with the test that failed before it.
- Test behavior through the CLI, the HTTP routes or a package's exports. Every route is named in a test, and
  its permission is checked by the roles matrix.
- Use `tests/fixtures` and temp folders. Only made-up names and example domains (`example.com`). No network,
  no real `DEIR_HOME`, no real people, companies, paths or tokens.

## Style

- ESLint and Prettier decide formatting; run `npm run lint -- --fix` and `npm run format`.
- TypeScript `strict`. No `any` without a comment saying why.
- Comments say why, not what. Keep functions short and names plain.

## Security

Report a vulnerability privately to the maintainers (GitHub: Security → Report a vulnerability), not in a
public issue. Never commit secrets, `.env` files or real data; `workspace.local.yaml` and `*.private.yaml`
are ignored for that reason.
