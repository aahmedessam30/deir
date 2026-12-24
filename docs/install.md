# Install and quick start

## Install

You need **Node.js 24 or newer** (tested on 24 and 26) (with npm), **git**, and an AI coding tool for the agents. Deir supports
**Claude Code** with the fullest integration (hooks and gates); **Codex**, **Gemini CLI**, **Cursor** and
other `AGENTS.md` tools work too, alone or mixed.

Deir is not on npm yet: install it from the repository.

```sh
git clone https://github.com/aahmedessam30/deir.git && cd deir
npm ci && npm run build
cd packages/cli && npm link && cd ../..   # the `deir` command, the office server and the dashboard
deir --version
deir service install                # the office starts now and at every sign-in (no admin)
deir office                         # opens http://deir.localhost:4417 in your browser
```

On Windows the same lines work in PowerShell. Then, in each project:

```sh
cd /path/to/your/project            # a git repo
deir init --company northwind --project willow-studio --name "Willow Studio"
deir skills install --yes           # the skills its agents use (read the plan first: run it without --yes)
claude                              # Horus (or the AI coding tool you use)
```

Optional after that: `deir prefs language ar` to have the agents talk to you in Arabic, `deir prefs name
"Your name"` for the greeting, and `deir service domain deir.test` for `https://deir.test` (see [The office, always on](office.md#the-office-always-on-per-user-no-admin)).

**Update:** `git pull`, `npm ci && npm run build` in the repository, then `deir service restart`. **Remove:**
`deir service uninstall`, then `npm rm -g deir-cli`. Your data stays in `DEIR_HOME` (`~/.deir` by default) either way.

### From a clone

To run the latest code or work on Deir itself:

```sh
git clone https://github.com/aahmedessam30/deir.git && cd deir
npm install
npm run build                       # compiles every package and the dashboard
npm test                            # optional: the whole suite (node:test)
cd packages/cli && npm link && cd ../..   # optional: a `deir` command on your PATH
```

Without `npm link`, use `node <clone>/packages/cli/dist/main.js` wherever these docs say `deir`. To update:
`git pull`, `npm install`, `npm run build`, then `deir service restart`. `npm run pack:npm` builds the npm
package from a clone (`dist/npm/deir-<version>.tgz`), and `npm run smoke:npm` installs it into a temporary
folder and checks that it starts.

## Run with Docker

The image runs the office in **server mode** (accounts and sessions) on port 4417, for a team on a VPS or any
Docker host. It does not run agents. Its state (`deir.db`, avatars, logs) is in one volume, `/data`; the image
runs as a non-root user and works with a read-only root filesystem.

```sh
docker build -t deir .
docker run -d --name deir -p 4417:4417 -v deir-data:/data deir
docker logs deir                    # the one-time link that creates the owner account
```

Open the link (on your host name in place of `localhost`) to create the owner account. `GET /api/health` is the
health check (no login; the image's `HEALTHCHECK` uses it).

**HTTPS with Caddy.** `compose.yaml` runs the office behind [Caddy](https://caddyserver.com), which gets and
renews the certificate. Point your domain's DNS at the host, replace `example.com` in `Caddyfile` with it, then:

```sh
docker compose up -d --build
docker compose logs deir            # the one-time link; open it on https://<your domain>
```

In compose the office is reached only through Caddy and trusts its `X-Forwarded-*` headers
(`DEIR_TRUST_PROXY=1`), so the session cookie is marked Secure. Other settings by environment variable:
`DEIR_OFFICE_PORT` (default 4417) and `DEIR_OFFICE_ORIGINS` (more origins accepted on writes, comma-separated).
To update: `git pull`, then `docker compose up -d --build`; the data stays in the volume.

**Postgres or MySQL** instead of the SQLite file: set `DEIR_DATABASE_URL` (the image has both clients). See
[The database](database.md).

## Quick start (Claude Code)

```sh
cd /path/to/your/project            # a git repo
deir init --company northwind --project willow-studio --name "Willow Studio"
```

Then open Claude Code in the project and type `/feature "Contact form with WhatsApp button"`.
Horus (the chief of staff) says which kind and lane it chose, runs the flow, delegates to the subagents,
and asks you at each gate.

Leave out `--company` for a standalone project (see [Standalone projects](projects.md#standalone-projects)). Add
`--runtimes claude-code,codex` to also render for Codex, and `--stack "frontend=react;backend=laravel"`
to correct the detected stack (ids, labels or aliases: `frontend=Next.js` works too). Re-run `deir sync` after you change the roster or the stack. `--repo`
takes a path in any form: `C:\Users\me\site`, `C:/Users/me/site`, `/mnt/c/Users/me/site` (WSL),
`/Users/me/site` (macOS) or `/home/me/site` (Linux).
