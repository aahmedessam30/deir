# Changelog

Every notable change to Deir is recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

The first release, v0.1.0.

### Added

- **The office server.** A NestJS server on Node's built-in SQLite (`DEIR_HOME/deir.db`). `deir office` runs it,
  and `deir service install|status|restart|uninstall` keeps it running in the background without admin rights,
  at `http://deir.localhost:4417` or, optionally, `https://deir.test` with Deir's own local certificate
  authority. Errors answer `{ "error": { "code", "message", "details" } }`.
- **Your data in one database.** Events, approvals, sessions, feature status, releases, spend, preferences and
  accounts live in `deir.db`, private to its owner. Older state files are imported on first use, or all at once
  with `deir data import [--dry-run]`. `deir data status` shows what remains.
- **Local and server mode.** Local: one person on their own computer. Server: people sign in to a shared office.
- **Accounts.** Setup creates the first owner. After that, people join only by invite: an owner or admin invites
  an email to an organization with a role (Team, Invite a person). An invite works once and expires after
  7 days. The workspace owner can make a one-time password reset link from the Team page or with
  `deir user reset-link`. Roles: owner, admin, member and viewer, per organization and per project.
- **Link a laptop to a server.** On the server, make a one-time link code (Settings, Devices). On the laptop,
  run `deir link <server-url>` or use Settings, Server link. The laptop keeps its device token encrypted, the
  token only reaches the sync routes, it renews every 30 days, and Devices on the server can revoke it.
  HTTPS is required except for `localhost`. `deir link status` and `deir unlink` show and remove the link.
  **Don't sync this project** on a project's page (or `deir project sync off|on`) keeps one project on the laptop.
- **Install from npm.** `npm i -g deir` installs the `deir` command with the office server and the dashboard in
  one package (Node.js 22.13 or newer). `deir --version` prints the installed version.
- **Docker.** A server-mode image (non-root, data on a `/data` volume, health check on `/api/health`) and a
  `compose.yaml` with Caddy for HTTPS. See "Run with Docker" in the README.
- **Guard rules per project.** A `guard:` block in `.deir/project.yaml` sets the protected branches and switches
  rules on or off: `force-push`, `reset-hard`, `discard` and `deploy` are on by default; `stash` and `pr-merge`
  are off. A project can add its own patterns. `deir guard show` prints the rules, `deir guard set` (at a
  terminal) changes them, and the project page shows them. By default `main` and `master` are protected. A
  session started in a sibling worktree of a project follows that project's rules.
- **Sessions and the heavy lock.** Work sessions in their own git worktrees, Horus as the main session and
  `deir chat <agent>` for direct sessions. Sessions run in parallel; a heavy step (full tests, a build, Docker,
  Playwright) runs one at a time (`deir heavy run|status|release`). A repo's own lock file can be shared with
  `heavy_lock:` in `.deir/project.yaml`. The sessions board (Office, or `deir session board`) shows status,
  pull request, preview, cost and time per session.
- **A project's own flow.** A `.deir/flow.md` describes how one repo works; when it exists, it wins over the
  generic steps.
- **The Office floor.** Every agent at a desk, room by room, in 3D or 2D, light or dark. Agents with a live
  session show as working, with a typing animation, a status ring and a short bubble saying what they do. A
  handed-off task travels the corridor as a small packet. Rooms light up while someone inside works, and
  departments that are off stay dark with a button to switch them on. An orange mark shows who waits on you;
  click it to reach the approval. Click an agent for a card with its role, department, task and last activity;
  hover for its name. Motion follows your reduced-motion setting. The view fills its card at any width.
- **Project page.** A Staffing card grouped by department, with each agent's model and state; remove an agent
  from a project or switch a core agent off and back on. A Stack card with the runtime, frameworks, services
  and versions found in the code (`deir stack detect --merge`). A read-only Guard rules card.
- **Communications.** Messages between agents, filtered by time and type, with a timeline, swimlanes and a
  detail drawer.
- **Skills.** Repo skills and flows, `deir skills install|status|find|proposals|accept|sources`, allowed
  sources, and the Skills page.
- **Skills card on the project page.** What each agent loads from the start (up to three skills), installed or
  not yet, and switches for the optional skills (owner or admin, at the computer; read-only on a phone).
- **Profile and language.** Your name, an initials avatar, the dashboard's language (English or Arabic) and the
  agents' persona.
- **Docs.** Install, overview, projects, sessions, skills, office and reference pages under `docs/`, and a short
  README in English and Arabic.

### Changed

- Node.js 22.13 or later is required. CI runs on Ubuntu, Windows and macOS with Node 22 and 24.
- Every agent runs on Claude by default. Code review runs on a different model from the builders.
- Ponytail (lean build and lean review) is on by default in every project; caveman (short replies) stays off.
  `deir cap off lean-build` keeps it off for that project.
- The researcher, the tech writer and the QA tester are on in every project. In a project with no test framework
  yet, QA runs the build, lint and type check and lists the tests to add (`tests: none | present` in
  `.deir/project.yaml` overrides the detection).
- Server-only screens are hidden in local mode.

### Fixed

- A folder reached through a symlink (such as `/var` on macOS) or a Windows short name is recognised as the same
  project.
- The guard reads the command shapes sessions really use (`cd <dir> &&`, `git -C`, wrappers such as `timeout`,
  quoted git options, variables set on the same line, PowerShell `;`) and judges each git write by the branch
  it writes to.
- The sessions board only offers actions the person is allowed to take.
- Mixed Arabic and English text, accessibility (keyboard focus, dialogs, contrast, reduced motion), phone layouts
  and error pages.
