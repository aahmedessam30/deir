<div align="center">

<img src="docs/assets/deir-logo.svg" alt="Deir" width="260">

**An AI company in your terminal: a team of named AI agents that turns a request into a merged change, with you approving every gate. Bring the AI coding tools you already use: Claude Code, Codex, Gemini CLI, Cursor, or any mix of them.**

[![License: MIT](https://img.shields.io/badge/license-MIT-c9973a.svg)](LICENSE)
[![Version](https://img.shields.io/badge/version-0.2.0-1f2937.svg)](CHANGELOG.md)
[![CI](https://github.com/aahmedessam30/deir/actions/workflows/ci.yml/badge.svg?branch=develop)](https://github.com/aahmedessam30/deir/actions/workflows/ci.yml)

[Docs](docs/install.md) · [How it works](docs/overview.md) · [Roadmap](ROADMAP.md) · [العربية](README.ar.md)

<img src="docs/assets/office.png" alt="The Office: every agent at its desk, room by room, live" width="900">

</div>

## Why Deir

- **A real team, not one chat.** Horus, the chief of staff, sorts each request (a feature, a fix, docs or design)
  and hands it to named agents. They research, spec, plan, build, review on a different model, test and write
  the docs.
- **You stay in charge.** Nothing passes a gate until you approve it, from the dashboard or by replying in
  the chat. You do the merge.
- **You can see the work.** A live Office shows who works on what, who talks to whom, and what waits on you.
- **Local and open.** It runs on your machine with your repos and your own AI tools. Files are the source of
  truth, and it is MIT licensed.

## Install

Requires Node.js 24 or newer (tested on 24 and 26), git and an AI coding tool. Deir supports [Claude Code](https://claude.com/claude-code)
with the fullest integration today (hooks and gates); Codex, Gemini CLI, Cursor and other `AGENTS.md` tools
work too ([runtimes](docs/overview.md#how-it-runs)).

Deir is not on npm yet: install it from this repository.

```sh
git clone https://github.com/aahmedessam30/deir.git && cd deir
npm ci && npm run build
cd packages/cli && npm link && cd ../..   # puts the `deir` command on your PATH
deir --version
```

## First run

```sh
deir service install                           # the dashboard at http://deir.localhost:4417, always on
cd /path/to/your/repo && deir init --project my-app
claude                                         # or the AI coding tool you use
```

In Claude Code, type `/feature "Contact form"`: Horus names the lane, runs the flow and asks you at each gate.
Updating, running from a clone, Windows and every option: [install guide](docs/install.md).

## Run with Docker

The Docker image runs the office in server mode (accounts and sessions) for a team on a VPS or any Docker
host. It does not run agents: those stay on each person's machine. All its data is in the `/data` volume.

```sh
docker build -t deir . && docker run -d --name deir -p 4417:4417 -v deir-data:/data deir
docker logs deir            # the one-time link that creates the owner account
```

For HTTPS, put your domain in `Caddyfile` (in place of `example.com`) and run `docker compose up -d --build`;
Caddy gets the certificate ([details](docs/install.md#run-with-docker)).

## A look inside

<table>
  <tr>
    <td width="33%"><img src="docs/assets/project.png" alt="A project: features, staffing and activity"><p align="center"><b>Projects</b>: features, staff and spend</p></td>
    <td width="33%"><img src="docs/assets/communications.png" alt="Communications: who talks to whom"><p align="center"><b>Communications</b>: who talks to whom</p></td>
    <td width="33%"><img src="docs/assets/approvals.png" alt="Approvals: every gate waits on you"><p align="center"><b>Approvals</b>: every gate waits on you</p></td>
  </tr>
</table>

## Learn more

| | |
| --- | --- |
| [Install and quick start](docs/install.md) | Every option, updating, Windows |
| [How Deir works](docs/overview.md) | Runtimes, lanes, approvals, gates, budgets |
| [Projects and stacks](docs/projects.md) | The stack catalog, standalone projects, team repos |
| [Sessions](docs/sessions.md) | Parallel sessions, one heavy step at a time |
| [Skills](docs/skills.md) | Skills and capabilities |
| [The office](docs/office.md) | The background service, local and server mode, roles |
| [Open the office on your phone](docs/share.md) | `deir share`: pair a phone over Tailscale or the home network |
| [Deir on your phone](docs/phone.md) | Install the dashboard as an app, notifications, laptops online |
| [The database](docs/database.md) | SQLite by default; Postgres or MySQL instead |
| [Reference](docs/reference.md) | Commands, repo layout, what is not in v0 |

## Contributing

Issues and pull requests are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) first. Changes go through a pull
request into `develop`.

## License

[MIT](LICENSE)
