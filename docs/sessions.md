# Sessions and the heavy lock

## Sessions: Horus, work sessions and direct agents

You never call Horus by a command: a plain `claude` in the project **is** Horus, the main session. Write to
him as you would to a person; he classifies the request, tells you the lane in one line, writes the brief
into `.deir/` and runs the flow with the other agents as subagents. Everything he knows lives in `.deir/`
(features, stages, handoffs, approvals), so "continue" (or "كمّل") in a new session picks up where the
last one stopped.

```bash
claude                                   # Horus
deir session start checkout              # a work session for one feature, in its own git worktree
deir session list                        # worktrees and recent sessions (Horus, work, direct)
deir session close checkout              # remove the worktree, keep the branch
deir chat ptah                           # talk to one agent directly (also: deir chat backend)
```

- **Work sessions** run in a git worktree on the feature's branch (`deir/<slug>`). Deir renders the agents
  and hooks there; the worktree has no `.deir` of its own and finds the main clone's, so Horus, the office
  and every session share one state. Use them for features that should move in parallel.
- **Direct sessions** (`deir chat <agent>`) start Claude Code with that agent as the main thread
  (`claude --agent <name>`). The agent stays in its role and files; approvals still go through Horus.
  An agent that runs on Codex has no direct session: give it one task with `deir agent run <agent> "<task>"`.
- **"@Name ..."** inside Horus's session (for example "@Ptah how is the orders API?") is passed to that
  agent as a subagent, and its answer comes back signed.
- Every session is recorded in `.deir/sessions/` with its kind, role and feature, and hook events carry the
  session id, so the office can tell sessions apart.
- After a feature's PR is merged, `deir session cleanup <feature>` takes its worktree away and keeps the branch.
  `deir session board` prints the same board the Office shows.

### The heavy lock: parallel sessions, one heavy step at a time

Coding sessions run in parallel without a limit. A **heavy step** (the full test suite, a build, Docker,
Playwright, the full gate) runs one session at a time, so parallel sessions do not fight over the CPU, the
ports or the database:

```bash
deir heavy run -- npm test           # waits its turn (first come, first served), runs, releases
deir heavy run --no-wait -- npm run build    # or gives up at once when someone else holds it
deir heavy status                    # who holds it, since when, on which commit, and who waits
deir heavy release                   # humans only: take a lock away by hand
```

The lock is `.deir/heavy.lock` in the project, shared by its worktrees. It is released when the command ends,
green or red; a holder whose process died, or whose heartbeat stopped for two minutes, is released by the next
session. When an agent starts a heavy command directly, the guard stops it and tells it to use
`deir heavy run`. Every session reads this rule when it starts, with the
one about containers: stop the ones you started, never another session's. An agent never takes away a lock it did not take. This lock is Deir's own: it does not touch
any lock another tool keeps elsewhere, unless you point Deir at the repo's own lock file with `heavy_lock` in
`.deir/local.yaml` (an absolute path on this machine; the file is never committed), and then both share one lock.

`docker compose up -d` ends at once, so the lock is free while its containers still run. Deir remembers which containers a
`deir heavy run` with Docker in its command started, and for which session. Another session of the project that takes the lock is told
whose containers still run, and goes on: nobody waits for them. `deir heavy status` names them too. Containers started
by a script that does not name Docker are not followed.

The **sessions board** (Office → Sessions, and `deir session board`) shows every session with its status, PR,
preview link, cost and time; the heavy lock with its holder and the line; finished sessions with their
cleanup (a button, or automatic, as you choose there); and the free disk space. A notice tells you when a
session took the lock by itself when its turn came, or stopped while holding it. On a [server](office.md), the
board of a synced project shows each linked laptop's lock, read only.
