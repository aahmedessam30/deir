# Reference: commands, layout and limits

## Commands

`deir --version | init [--new] | sync | stack detect [--merge]|propose|set|catalog [<search>] | feature new|classify|status|preview|base|list | handoff |
gate [--design] | shot <url|file>|--side | design allow | ac list|check|status | evidence add|list | run status|next|tests|edit|resume | approval request|list|decide | release new|add|ship|list | cap list|add|swap|add-skill|verify|lock|on|off |
budget [set] | graph | githooks install | privacy check [--all] | hook <event> | office | workspace import | project list|move|sync |
staff [list]|enable|disable|add|remove | agent list|show|format|add|copy|remove | guard [show]|set [--local] | flow [use] |
user add|list|passwd|reset-link | member add|remove|list [--org <id> | --project <id>] |
session start|list|board|close|cleanup | chat <agent> | heavy run|status|release |
skills install|status|compare|decline|find|proposals|accept|reject|sources | prefs [language|persona|name] |
service install|uninstall|start|stop|restart|status|domain | data status|import [--dry-run]|connect [--copy]|disconnect |
link <server-url> | link status | unlink | share [--lan|--keep]|stop|list|revoke|tailscale`.
Run `deir help` for the flags.

### Link a laptop to a server

On the server (`deir office --mode server`), Settings, Devices,
**Link a laptop** makes a one-time code (10 minutes, single use). On the laptop, Settings, Server link takes
the server's address and the code, or at a terminal:

```
deir link https://deir.example.com     # asks for the code (or reads it from stdin), never as an argument
deir link status [--json]
deir unlink                            # tells the server to revoke this laptop; offline, unlinks here only
```

Only `https://` servers are accepted, plus `http://localhost` and `http://127.0.0.1`
(`DEIR_SYNC_ALLOW_HTTP=1` allows plain http elsewhere, for tests on a private network only). The device
token is kept in `deir.db`, encrypted (AES-256-GCM) with the key file `DEIR_HOME/link.key` (mode 0600); the
server stores only its sha256. The local service renews the token every 30 days; a token unused for 90 days
stops working. The token reaches only the sync routes. On the server, the Devices list shows your laptops
(owners and admins also see the laptops of their organization's members ranked no higher) with when and from where each was last
seen, and **Revoke** stops a token at once. `deir link` and `deir unlink` are for a human at a terminal.

`deir project sync [<project>]` shows whether a project goes up to the linked server; `deir project sync off`
keeps it on this laptop and `deir project sync on` sends what waited, each change once (`--org <id>` or
`--none` when the id is in several places). `on` and `off` are for a human at a terminal.

## State

What changes while working lives in one SQLite file, `DEIR_HOME/deir.db`, unless you [choose Postgres or MySQL](database.md) (WAL, shared by the CLI, the
hooks and the server, mode 0600): events, approvals, work sessions and worktrees, feature status, the
active feature, releases, the spend ledger, preferences, skill proposals and accounts. What Claude Code
or a person reads in the repo stays files: feature documents, agent definitions, skills, pipelines,
`.deir/project.yaml` and the heavy lock.

State files from before the database (`.deir/events.jsonl`, `.deir/approvals.jsonl`, `status.json`,
`DEIR_HOME/ledger.jsonl`, `DEIR_HOME/auth/*.json`, ...) are imported once, the first time each store is
opened, and kept beside their place as `<name>.migrated-<date>`. `deir data import --dry-run` lists what
is still in old files; `deir data import` moves it all now; `deir data status` shows what was imported.

## Layout

```
packages/core       the state database (db/: drivers, migrations, one-time import), types, loaders, stacks (+ stack approval), OS paths, the work-item classifier,
                    capabilities, pipelines, approvals + prompt parser, DoD, budgets, events, graph,
                    guard, git hooks, permissions, auth, workspace import; data/ and templates/software-company
packages/adapters   claude-code, codex and generic renderers; settings merge
packages/cli        the deir command (plumbing for agents and hooks)
apps/server         the server: NestJS on SQLite (DEIR_HOME/deir.db); `deir office` and the service run it;
                    local mode (127.0.0.1, office token) or server mode (logins, roles); one module per
                    group of routes; serves the built dashboard from apps/server/web-dist
apps/web            the React dashboard (Vite, React 19, react-router, Tailwind CSS); see apps/web/README.md
tests/fixtures  a sample company (Northwind) and project (Willow Studio) the tests load
docs/workspace.example.yaml  a workspace file with neutral sample data
tests               node:test suites run on the compiled output
```

## Not in v0

Editing lanes and stacks from the dashboard (they are read-only there; a project's flows and departments can
be changed on its page), replying to an
agent's question from the dashboard (answer in chat), pausing a feature or an agent, sending email
(reset links are printed by `deir user reset-link`; plug in a `Mailer` to send them), uploading a picture
as an avatar (the avatar is your initials in a color you pick), sending invites by email (an invite is a link you pass on), removing users, a persistent login rate limit, running agents from Deir on a tool other than Claude Code and Codex, evals and retros from the JS prototype, departments beyond the software-company
template, and verifying hook payload fields against every Claude Code version (`agent_type` and
`agent_transcript_path` are used when present).
