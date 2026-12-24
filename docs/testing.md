# Writing tests

Deir's tests run on Node's built-in `node:test` runner. They live in `tests/src/*.test.ts` and are built to
`tests/dist`; the dashboard's pure-logic tests are in `apps/web/test`. `npm test` builds and runs all of them.

The general rules come from the [test-guard](../.claude/skills/test-guard/SKILL.md) skill, kept in
`.claude/skills/test-guard` (MIT, from [amElnagdy/guard-skills](https://github.com/amElnagdy/guard-skills),
license next to it). Agents writing or changing tests here use it; people can read it as the checklist. In
short: test behavior through the public surface, mock only at real boundaries, merge variants into one
table-driven test, and give every test a bug that only it catches. Where this page and the skill differ,
this page wins.

## What to test

- Behavior through the public surface: the `deir` CLI (`deir()` and `hook()` in `tests/src/helpers.ts`), the
  office's HTTP routes (`officeApp()` in `tests/src/office-app.ts`), or the exported functions of a package.
- Every safety rule: the guard's blocked and allowed commands and files, gates and the Definition of Done,
  approvals, roles and permissions, auth, share, device and phone keys and tokens, budgets, skill scans.
- Every bug that was fixed: add the test that would have caught it, and say so in its name or a comment.
  These are never deleted.
- The cross-cutting checks stay: the route list matches the controllers and every route is named in a test
  (`route-coverage`), every route lets exactly the right roles through (`permissions-matrix`), and every
  translated text has an Arabic entry (`i18n`).

## What not to test

- Constants, defaults and fixture values echoed back, or "it exists".
- What the type system or the framework already guarantees (Nest routing, zod parsing, SQLite itself).
- Exact wording of text that is not a contract (a safety reason may be matched with a short regex).
- A private helper whose every path a behavior test already runs.
- The same path twice, in one file or across files. Search the suite before adding a test.

## How to write one

- One behavior per test, named for it: `refuses a handoff that skips an unapproved gate`, not
  `handoff test 3`.
- Variants of one behavior go in one test that loops over a cases array, with the case as the assertion
  message, instead of one `it` per case:

  ```ts
  it('blocks pushes to main, force pushes and deploys', () => {
    const cases: [string, RegExp][] = [
      ['git push origin main', /protected branch/],
      ['git push --force origin deir/x', /force push/],
      ['wrangler deploy', /deploy/],
    ];
    for (const [cmd, why] of cases) assert.match(checkCommand(cmd) ?? '', why, cmd);
  });
  ```

- Steps of one flow that need the same expensive setup (`initProject`, a git repo, a running office) go in
  one test that walks the flow, not in several tests that each rebuild it.
- Expected values are written out by hand, never computed by the code under test.
- Mock only what Deir does not own and cannot run locally (a remote service, the clock). Use real files, a
  real git repo and the real database in a temp folder instead.

## Sandbox

- Never use the real `~/.deir`, the real home folder or the user's git config. Start every test that touches
  files with `sandbox()` from `tests/src/helpers.ts` (a temp `HOME` and `DEIR_HOME`) and call `cleanup()`.
- Make repos with `gitRepo()` or `initProject()`; use the made-up names already there (Northwind, Willow
  Studio, example.com).
- Never listen on the office's real ports (4417-4419). Listen on port 0 (`officeApp()` does), or on a range
  the file owns and checks is free.
- A test must pass on its own and in any order, on Windows, macOS and Linux.

## Database servers

`npm test` uses SQLite and needs no server. `tests/src/database.test.ts` also runs its store tests on Postgres and MySQL when
`DEIR_TEST_POSTGRES_URL` and `DEIR_TEST_MYSQL_URL` name a server whose user may create databases (each test gets
its own, dropped after it). With `DEIR_TEST_DATABASE=postgres` (or `mysql`) as well, every `sandbox()` uses that
server, so any test file runs on it. CI does both.

## Budget

A new feature adds a few focused tests: usually one per behavior a user would notice, one per safety rule,
and one per error the user can hit. Not dozens. Before adding a test, check whether an existing one can take
the case as one more row. A pull request that adds more than about ten tests should say why.
