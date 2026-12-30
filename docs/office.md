# The office and the dashboard

## The office, always on (per user, no admin)

With Deir installed (see [Install](install.md)):

**Windows** (PowerShell)
```powershell
deir service install     # starts now and at every sign-in, hidden
deir office              # opens http://deir.localhost:4417 in the browser
```
**macOS** / **Linux**
```sh
deir service install     # a LaunchAgent / a systemd --user unit
deir office              # opens http://deir.localhost:4417
```

- One fixed link, http://deir.localhost:4417, with no token in it. The first time in a browser, `deir office`
  opens it with the token once; the office then remembers that browser (an HttpOnly, SameSite=Strict cookie)
  and the token leaves the address bar. The token is kept in `DEIR_HOME/office/local-token`, so restarts,
  sign-outs and rebuilds keep you in. It listens on 127.0.0.1 only. `*.localhost` names go to this machine in
  every current browser, with no hosts entry.
- After `npm run build`, a refresh shows the new dashboard. After a change to the server code:
  `deir service restart`.
- `deir service status` shows whether it starts at sign-in, whether it runs and answers, and the log
  (`DEIR_HOME/logs/office.log`). If it stops (a crash, a kill), its supervisor starts it again within seconds.
- Another port: `deir service install --port 4517` (or `deir office --port`). A port that is taken gives a
  clear error with the fix.
- Undo: `deir service uninstall` (removes the sign-in entry and stops it; the token and settings stay in
  `DEIR_HOME/office`).

What it changes: Windows `HKCU\Software\Microsoft\Windows\CurrentVersion\Run\DeirOffice` (runs
`DEIR_HOME/office/start-hidden.vbs`); macOS `~/Library/LaunchAgents/dev.deir.office.plist`; Linux
`~/.config/systemd/user/deir-office.service` (for a start at boot before login: `loginctl enable-linger`).

**Optional: a local domain with https** (`https://deir.test:4418`). Deir needs no Laragon, Laravel,
mkcert or openssl for it: it makes its own local CA and a certificate with Node's crypto, in
`DEIR_HOME/office/tls`. The CA only signs `.test` and `.localhost` names (a name constraint), so it cannot
vouch for a real site.

```sh
deir service domain deir.test          # the certificate, and the hosts entry when the file is writable
deir service restart
```

It prints the two one-time steps that are yours: the hosts line (`127.0.0.1 deir.test`, which needs admin
rights; without them keep using http://deir.localhost:4417, which needs none) and trusting the CA
(`certutil -user -addstore Root ...` on Windows, no admin, Windows asks you to confirm; `security
add-trusted-cert` on macOS; the browser's certificate settings on Linux). The https port is 4418 by
default (`--https-port 443` when nothing else, such as Laragon or IIS, uses 443). Undo: `deir service
domain --remove`.

## The office: local mode and server mode

`deir office` serves the dashboard API and the React dashboard.

**The React dashboard** (`apps/web`: Vite, React, Tailwind CSS) is built by `npm run build` into
`apps/server/web-dist/`, and the office serves it: its files under `/assets/` (public code, no data, no
token or session needed; the local Host check still applies), and its `index.html` for every page route,
with a strict Content-Security-Policy (scripts, styles, fonts and API calls from the office itself only).
The token, session, Origin and Host checks of the API are unchanged. Without a build, the office serves
the old placeholder pages. For work on the dashboard, `npm run dev:web` starts Vite with hot reload on
http://127.0.0.1:5173 and forwards `/api` to an office on 127.0.0.1:4417 (`DEIR_OFFICE_URL` for another);
in local mode open it with `?token=<the office's token>`. See `apps/web/README.md`.

In local mode the dashboard takes the token from the printed link once, keeps it for the tab
(sessionStorage) and removes it from the address bar. Page routes answer with the app's `index.html`
without the token (it holds no data; the local Host check still applies), so a browser reload works and the
app sends the kept token on every API call. Every `/api` route and the event stream still need the token. A
new tab has no token yet: open the printed link again.

**Local mode** (default): `deir office`. Listens on 127.0.0.1 only (it refuses `--host 0.0.0.0`). No login:
the person who runs it acts as the workspace owner. Every request still needs the per-run token from the
printed link, and the Host header must be local, so other websites open in the browser cannot drive it.

**Server mode**: `deir office --mode server --host 0.0.0.0` (or `DEIR_OFFICE_MODE=server`,
`DEIR_OFFICE_HOST=0.0.0.0`). For a team on a shared machine or a server.

- First run with no accounts prints a one-time setup link (`/setup?token=...`). It creates the owner
  account, who owns every organization of the install (the "workspace owner"). The link works once, only
  while no account exists, and a new link is made only by restarting while there is still no account.
- Login with email and password (`/login`). Passwords are hashed with scrypt and a random salt
  (`node:crypto`); sessions are random tokens of which only a sha256 is stored. Sessions last 7 days;
  `deir user passwd` ends all of a user's sessions.
- **Your account** (`/profile`, a placeholder page): change your name, email and avatar path
  (`PATCH /api/me/profile`); change your password, which needs the current one and ends your other sessions
  (`POST /api/me/password`); list your sessions with their browser and revoke one (`GET /api/me/sessions`,
  `DELETE /api/me/sessions/<id>`), sign out everywhere else (`DELETE /api/me/sessions`), or sign out
  (`POST /api/auth/logout`). Local mode has no accounts: these routes answer 409 there.
- **Forgot password** (`/forgot`, `/reset`): a reset token is single-use, lasts 30 minutes, and only its
  sha256 is stored (in `DEIR_HOME/deir.db`); a newer token replaces an older one, and using it ends every
  session of the account. Sending email is out of scope in v0: the workspace owner runs
  `deir user reset-link <email> [--base-url https://office.example.com]`, which prints the link to pass on.
  `POST /api/auth/forgot` answers the same for any email; it sends a link only when the office is given a
  `Mailer` (an interface in `@deir/core`; the default delivers nothing). `POST /api/auth/reset` takes the
  token and the new password, rate-limited like logins.
- The session cookie is HttpOnly and SameSite=Strict, and Secure when the request came over https. Behind
  a reverse proxy that terminates TLS, pass `--trust-proxy` (or `DEIR_TRUST_PROXY=1`) so the office reads
  `X-Forwarded-Proto`, `-Host` and `-For`. Serve it over https: plain http on a network sends the cookie
  in the clear.
- CSRF: besides SameSite=Strict, every POST and DELETE must carry an `Origin` header equal to the office's
  own origin (or one given with `--origin`/`DEIR_OFFICE_ORIGINS`).
- Failed logins are rate-limited in memory: 5 per address and email, 50 per address, per 15 minutes (the
  counter resets when the office restarts).
- Every API route checks `can(user, action, org)` for the organization involved, or, for a project,
  `canProject(user, action, org, project)` (organization role or project role; for a standalone project the
  workspace owner and project members only); lists show only what the person can read. Dashboard decisions record the deciding user's id (`by` in
  the approvals table, `decided_by` in the API) and source `dashboard`. Chat and terminal decisions record
  `local`, the person at this machine.

Accounts live in `DEIR_HOME/deir.db` (users, members, sign-in sessions and reset links; the file is mode
0600), never in a repo. Older `DEIR_HOME/auth/*.json` files are imported once. Add people in a terminal:

```sh
deir user add --email sara@example.com --name Sara      # asks for the password (or reads stdin)
deir member add --org northwind --email sara@example.com --role admin
deir member list --org northwind
deir user passwd --email sara@example.com
deir user reset-link sara@example.com --base-url https://office.example.com   # single-use, 30 minutes
```

The members page (`/members`) and `GET|POST /api/companies/<org>/members`, `DELETE .../members/<userId>` show
and change roles; the account must exist first. Roles on one project: `deir member add --project <id>`
and the project's `/members` routes (see [Standalone projects](projects.md#standalone-projects)).

Projects in the office:

- `GET /api/workspace`: a summary for the home page: the organizations you can read (with their project
  counts), projects (total, standalone, in organizations, by status, cloned or not), pending approvals,
  today's spend and the catalog size.
- `GET /api/projects`: every project you can read, each with `org` (null when standalone), `org_name` and
  your `role`; `?org=<id>` or `?org=none` filters.
- `POST /api/projects`: register a project, `{ id, name, org?, status?, repo: { url?, path? }, stack?, budget?, notes? }`,
  checked like a workspace file (no network calls, no cloning; `repo.path` must be absolute). With `org`, the
  organization's owner; without it (standalone), the workspace owner. 409 when the id is taken in that scope.
- A project's routes exist under `/api/companies/<org>/projects/<id>` and, for a standalone project, under
  `/api/projects/<id>` (which also takes `?org=<id>`): details, `features/<slug>/graph`, `budget` (PUT,
  DELETE), `capabilities` (and `/swap`, `/skills`) and `members`.
- In approvals, budgets and events, `company` is null for a standalone project.
- For the dashboard's screens: `GET /api/home` (stat counts, what needs you, who holds work, organizations
  with their projects, recent activity), `GET /api/activity` (`?org=`, `?project=`, `?feature=`, `?limit=`),
  `GET /api/companies/<org>/overview`, `GET .../projects/<id>/overview` (both scopes), `GET /api/budget/overview`
  (every registered project, cloned or not, with spend, limits including approved raises, a forecast stop day
  and pending raises), `GET /api/skills` (capabilities per project with their locks and pending swaps),
  `GET /api/settings`, `GET /api/templates`, and `POST /api/companies` (the workspace owner creates an
  organization: `{ id, name, template?, git_owner?, git_owner_kind?, budget? }`; Unlimited unless a limit is given).
  Each lists only what you can read and answers 403 or 404 like the routes above.

### A linked laptop and its server

Once a laptop is linked (Settings, Server link, or `deir link`; see [reference](reference.md)), the laptop's
office keeps it in step with the server, both ways:

- **Up.** Work sessions, features (title, kind, lane, size, stage), events, approvals and spend go to the
  server, for the projects that exist there (same organization and project id as `.deir/project.yaml`) and
  that you are a member of. By default only metadata is sent: never code, diffs, file names, prompts, transcripts, the
  text of agent messages or notes, commands, or where the repo is on your disk. An approval's title is sent
  (cut to 200 characters) so it can be decided on the server; its note is not. A feature's acceptance criteria
  go up as ids with their verdicts and rounds; their text goes up only for a project whose owner turned on
  **Share criteria and plan text with the server** (see below).
- **Down.** When someone whose role allows it (see Roles) decides one of your approvals on the server, the decision reaches your
  laptop within seconds while its office runs, and counts like any other (source `server`).
- **Offline.** Changes are queued in `deir.db` even when the office is stopped (a hook or the CLI writing is
  enough) and go up, in order, when the server can be reached again; nothing is dropped. Decisions made on the
  server while you were away arrive when the laptop is back.
- **Both decided.** An approval decided on one side closes on the other. If the laptop and the server decided
  it differently, the laptop's decision stands (its agents already acted on it); the server keeps both and
  tells the person who decided there.
- **On the server**, a project that a laptop has synced shows its pages from what the laptops sent: the
  project page (features by stage, approvals, budget and spend, activity, and who synced it and when), each feature's flow (its lane's agents and gates, and the handoffs seen; no files), the Office
  floor and feed, and the sessions board with each session's cost and each laptop's heavy lock (who holds it,
  since when, how many wait). These pages are read only: cleaning up a session, releasing the heavy lock,
  staffing, skills and preview links stay on the laptop (their routes answer 409 here). The
  usual rules apply: a member sees the projects they belong to, the owner sees all, and only admins and
  owners approve or reject. New synced events reach open pages through `GET /api/events`.
- **A clone on the server too.** The laptops' data is the source of truth: the pages show it and never mix in
  the server's clone, and the project page and the sessions board warn that the server has its own copy. Its
  spend still counts in the organization's total and toward the budget limits. A project that no laptop has
  synced shows the server's clone.

Settings, Server link shows the sync status: up to date, how many changes wait, or what the server refused
(for example a project you are no longer a member of). A feature also sends its agents' states and its
gate states (never the agents' notes) when the server lists `feature.progress` in the `accepts` of
`GET /api/sync/projects`; an older server gets the summary fields only. In the same way, a server that lists `heavy.lock` gets each project's heavy lock: the holder's label (the feature, or a
fixed word such as `terminal`), its session, since when, and how many wait; never the command, branch, commit or
lock file. A lock in use is sent again every minute, so after three minutes without news the board marks it as
the last known state. A server that lists `spend.feature` also gets the feature each spend belongs to; spend sent before that
stays not linked to a feature there. A feature's limit stays on the laptop. The first link also sends the laptop's earlier
history. Revoking the laptop on the server stops sync at once; the laptop keeps what was waiting, so linking
it again sends nothing twice. API: `POST /api/sync/push`, `GET /api/sync/pull?cursor=`, `GET /api/sync/stream`
(device token only) on the server; `GET /api/sync/status` on the laptop.

**Share criteria and plan text with the server** (on the project's page, owners and admins of the project,
off by default) also sends, for each feature, the text of its acceptance criteria, its brief and its plan
(the plan cut to 20,000 characters), and the reason a reviewer gave for sending a criterion back. Nothing
else changes: code, prompts, transcripts and messages still stay on the laptops. Turning it off sends each
feature again without the text, and the server forgets the text it had. The text goes up when the feature
next changes, so an edit to `spec.md` alone shows on the server after the feature's next step.

To keep one project on the laptop, turn on **Don't sync this project** on its page (owners and admins of the
project; the switch shows once the laptop is linked), or run `deir project sync off`. Its changes then stay
here; turning it back on sends what waited, each change once. API: `POST .../projects/<id>/sync` with
`{ "on": false }` on the laptop.

### Roles

Per organization, or per project. The workspace owner is owner of every organization. Six roles, strongest
first: owner, admin, approver, billing, member, viewer. approver and billing are narrow: an approver decides
the gates without managing people, skills or money; billing reads and sets budgets, nothing else.
Only owners approve budget raises.

| Action | viewer | member | billing | approver | admin | owner |
| --- | :-: | :-: | :-: | :-: | :-: | :-: |
| read (projects, features, approvals, budget, events) | yes | yes | yes | yes | yes | yes |
| request_approval (also: sync a laptop's work up to the server) | | yes | | yes | yes | yes |
| edit_project | | yes | | yes | yes | yes |
| decide_gate (approve or reject G1, G2 or the design gate GD) | | | | yes | yes | yes |
| decide_approval (a skill, the stack, a release, marketing, other) | | | | | yes | yes |
| decide_budget (approve or reject a budget raise) | | | | | | yes |
| swap_capability (swap a skill; the swap still waits for an approval) | | | | | yes | yes |
| change_sync (turn a project's sync on or off) | | | | | yes | yes |
| manage_budget (set or clear budgets) | | | yes | | | yes |
| invite_members (see below) | | | | | yes | yes |
| see_team_devices (see and revoke devices of people ranked no higher) | | | | | yes | yes |
| manage_members | | | | | | yes |
| manage_org (staffing, flows, sessions, new projects, rename, delete) | | | | | | yes |

The rules are one table in `packages/core/src/permissions.ts` (`can`, `canProject`, `canDecide`, `roleAllows`); the Members
page draws the same table, sent with `GET /api/companies/<org>/members` as `roleTable`. Setting budgets is
`PUT /api/companies/<org>/budget`, `PUT|DELETE /api/companies/<org>/projects/<id>/budget` and
`PUT .../projects/<id>/features/<slug>/budget` (`{ "mode": "limited", "max_usd": 10 }`); `GET .../features/<slug>/cost` reads a feature's cost.

- **Rank.** The order above is the rank. Nobody sees or revokes the devices of someone ranked above them.
- **Invites.** Owners invite with any role. Admins invite with any role but owner.
- **Project roles** add to the organization role: on a project, whatever either role allows counts. A member of
  Northwind with billing on one project sets that project's budget and still edits it.

Roles apply to the office only: in a terminal or in Claude Code you act as the local owner, as before.
`deir member add --role` takes any of the six.

## The Work page

**Work** in the sidebar lists every work item you can read, of every kind (feature, fix, docs change and
design), across organizations and projects, in three groups: what waits for you (a draft to approve, a fix plan,
a design, a run that stopped), what is being built (its step, who works on it, its criteria passed so far, what it
waits for, its cost), and what is done. Choose a kind (with how many items of each), an organization and a
project, or search; the filters stay in the address (`/work?kind=fix&show=you`), so a filtered list can be
shared. Where kinds are mixed, each row starts its grey line with its kind, and the Done table has a Kind
column. An item started in a Claude Code session says so. An organization's page has the same list on its
**Work** tab (`/orgs/<org>/work`), with that organization fixed, and a project's Features card links to the list
filtered to that project. The old `/features` addresses lead to the same places.

An item's page (`/work/<org>/<project>/<item>`, or `/work/<project>/<item>` for a standalone project) shows its
kind, its steps in its lane's words (a fix goes Reproduce, Failing test, Fix, Review, Final checks, Your merge; a
docs change Brief, Writing, Review, Final checks, Your merge; a design Brief, Research, Spec, Design, Critique),
its acceptance criteria with, for each, whether QA wrote a failing test, whether it passes, and the code
reviewer's and QA's verdicts; the reason a criterion was sent back; each round; the brief and the plan; who
works on it now; and its cost. **Open the flow** opens the item's graph of agents and gates.

- **Approve and start** decides the criteria (G1) and the plan (G2) together: each pending one is recorded as
  its own approval, with its own event, exactly as if decided one by one. The design gate (GD) is decided
  apart. **Ask for a change** sends them back with an optional note.
- **Before that approval**, the criteria can be changed in place: edit one, add one, or remove one (the next
  ones are numbered again). The change is written to the item's `spec.md` (or `plan.md` in the fix lane).
- **After 3 failed rounds** the item stops; **Try 3 more rounds** does what `deir run resume` does.
- **Change** beside the kind, until the build starts, lists the four kinds with what each goes through (the
  current one, and any whose lane the project does not allow, cannot be chosen). After a confirmation that says
  what is set aside and what stays, the item starts again from the first step of the new kind's lane, as
  `deir feature kind` does (see [overview](overview.md)). The page says "Kind set by" and the person's name when a
  person set it (Change, `--kind` in a terminal, or in chat), and "Kind chosen by Horus" otherwise. The approvals
  it withdrew show as "Withdrawn". The same people who approve the criteria and the plan
  can do it.

Changing a criterion, trying more rounds and changing the kind change files, so they work in the office of the
laptop that has the project. On a server they are read only and say where to do them. A paired phone sees the
list and the pages and can give the one approval, nothing else. API: `GET /api/features`;
`GET .../features/:feature`, and `POST .../features/:feature/approve` (`{ decision: "approve" | "reject", note? }`),
`.../criteria` (`{ id?, text }`, `text: null` removes it), `.../resume` and `.../kind` (`{ kind }`; 409
`build_started`, `kind_unchanged` or `lane_not_allowed`), under `/api/companies/:org/projects/:project` or
`/api/projects/:project`.

## Updates

A project keeps the agent files Deir wrote the last time it was synced. When this version of Deir would write them
differently, or a project is missing skills, Home shows an **Updates** card, and its page lists the projects by
organization with what would change in each.

- **Update** first shows everything it would do: the files that change, the skills to install with the sources they come
  from, and the skills no longer used. Leave out the installs or the removals if you want. Then it brings one project
  after another up to date in one step: it copies what changes to
  `DEIR_HOME/backups/updates/<time>-<organization>-<project>/` (the newest 200 are kept), installs, removes, and writes the
  agents once. Only files Deir wrote, the skills on the list, its own section of `AGENTS.md` and its hooks in
  `.claude/settings.local.json` change. A project where a session may be open is named at the end: close the session and
  open it again so it loads the new agents.
- **Skills to install** are copied into each project and not committed. A skill the scan stops is not installed; allow it
  on the project's page after reading it. Each missing skill says why, and **I don't want it** stops Deir offering it there.
- **Skills no longer used** are ones Deir installed that its catalog no longer asks for, or that you refused. A skill
  that is in git, that you edited or that you chose is never removed.
- **Use the project's skills too** shows on a project set to Deir's skills only (`skill_sources: { <area>: catalog }`). It
  goes back to both; the next update then shows what changes. Deir never changes that setting by itself.
- Owners and admins, at the computer. A paired phone sees the two counts on Home.
- In a terminal: `deir sync --all`, or `deir sync --org <id>` for one organization; add `--dry-run` to only see
  what would change. Agents may only use `--dry-run`.

API: `GET /api/updates` (`?counts=1` for the counts, `?fresh=1` to compare again now) and `POST /api/updates/apply` with
`{ org, project, install, remove }` (item ids and skill names from the list; nothing is installed or removed without them).
`POST /api/updates/both` with `{ org, project }` goes back to both.

## The Office floor

The Office page draws the project as a floor, in 2D and 3D. It is built from data: the layout engine
(`apps/web/src/office/layout.ts`) places every room, desk and corridor from the project's departments and
agents, and the drawing (`engine.ts`) only draws what it gets. The order is fixed:

- At the top, in the middle: your office, alone and the largest room. Right below it, on the same axis, the
  smaller Leadership room (Horus), its door facing yours. No empty desks.
- Below them, every other department in two even rows, in the company's order, with one straight corridor
  between the rows. Every team room has the same size (that of the team with the most people on), so the grid
  stays even; when a room gains people, it grows, your office grows with it, and the spacing stays even.
- A department that is off for the project keeps its place and size, dimmed, its door closed, labeled
  "Marketing · Off" ("التسويق · مقفول"), with a button to switch the team on.
- In each room the desks are centered and evenly spaced: one row for up to 3 people, two for up to 6, then
  three.
- The floor redraws by itself when an agent or a department is switched on or off.

To add to it, change data only:

- **An agent**: add `{ role: <role>, name: <Name> }` to its department in
  `packages/core/templates/software-company/departments.yaml` (and the card in `agents/<role>.md`). Its desk
  appears when the agent is on for the project. A figure attribute (Horus's falcon, Maat's feather) is one line
  in `ROLE_ATTR` in `apps/web/src/office/floor-config.ts`; without it the figure is plain.
- **A department (a room)**: add it to `departments.yaml`, in the place it should take in the grid. It gets the
  next colour of the rotation; for its own colour and floor, add its id to `DEPARTMENT_STYLES` in
  `floor-config.ts`. The room that sits beside your office is the first id of `LEAD_DEPARTMENTS` found.
- **Sizes** (desk spacing, corridor width, the gap between rooms, the rows a room may have) are `SIZES` in
  `floor-config.ts`.

The tests in `apps/web/test/` check every layout the engine makes: rooms that do not touch, desks inside their room,
walks that cross no wall or desk.

## Language and persona

The dashboard speaks English and Arabic (right to left, IBM Plex Sans Arabic, Western digits). Switch it
with **EN / ع** in the top bar or in Profile; the browser remembers it. The same switch sets the language
the agents use with you: Horus's lane line, briefs, questions and reports follow it, while specs, plans,
code and commits stay in English. Approval replies count in either language.

The **persona** is on by default and deliberately light: Horus introduces himself once per session, and
what another agent says reaches you signed, for example "Ptah · Backend builder:". No role-play beyond the
names. Change both in Settings, Profile, or the terminal:

```bash
deir prefs                       # language: en, persona: on
deir prefs language ar           # the agents talk to you in Arabic from the next session
deir prefs persona off
```

The setting is per machine (in `DEIR_HOME/deir.db`) and only the workspace owner changes it.

## Profile and your name

**Profile** (the menu under your name, at the foot of the sidebar) holds what is yours: your name, the color of your
initials avatar (gold, lapis blue, faience green, malachite or ochre), the dashboard's language and the agents' persona.
One Save applies them at once: the greeting, the sidebar and the language change without a reload. In local
mode it works with no login.

The greeting uses the name you gave. Without one it uses git's `user.name`, then the name of your OS account,
and when all are empty it says "Good morning, Boss" ("صباح الخير يا مدير"). It never shows "Local" or a god's
name. The first time, the dashboard asks for your name once; `deir prefs name "Your name"` sets it from the
terminal. Under your name the sidebar says "Owner" ("صاحب المكتب") when you own the workspace, which you always do in
local mode, and your role otherwise.
