# Projects, stacks and workspaces

## The stack catalog

`packages/core/data/stacks.yaml` lists 153 mainstream stacks in ten layers:

| Layer | Stacks | Examples |
| --- | --: | --- |
| frontend | 26 | React, Next.js, Remix / React Router, Vue, Nuxt, Angular, Svelte, SvelteKit, Solid, Qwik, Astro, Preact, Lit, Alpine.js, htmx, Blade, Livewire, Inertia, Tailwind, Bootstrap, shadcn/ui, Material UI, Three.js, plain HTML/CSS/JS, TypeScript |
| backend | 32 | Laravel, Symfony, plain PHP, Node.js, Express, NestJS, Fastify, Hono, Koa, AdonisJS, Django, Flask, FastAPI, Rails, Sinatra, Go (net/http), Gin, Echo, Fiber, Spring Boot, Quarkus, Micronaut, Ktor, ASP.NET Core, Phoenix, Axum, Actix, Deno, Bun, GraphQL, gRPC, tRPC |
| mobile | 8 | Flutter, React Native, Expo, SwiftUI / iOS, Kotlin / Jetpack Compose, Kotlin Multiplatform, Ionic / Capacitor, .NET MAUI |
| desktop | 3 | Electron, Tauri, WPF / WinUI |
| database | 23 | PostgreSQL, MySQL, MariaDB, SQLite, SQL Server, Oracle, MongoDB, Redis, DynamoDB, Firestore, Supabase, Firebase, Elasticsearch / OpenSearch, Cassandra, Neo4j, ClickHouse, Prisma, Drizzle, TypeORM, Eloquent, Doctrine, SQLAlchemy, Entity Framework Core |
| qa | 18 | Playwright, Cypress, Selenium, Vitest, Jest, Mocha, Pest, PHPUnit, pytest, JUnit, xUnit / NUnit, Go test, RSpec, Flutter test, Detox, Maestro, mobile E2E, k6 |
| devops (infra) | 21 | Docker, Kubernetes, Helm, Terraform, Pulumi, Ansible, GitHub Actions, GitLab CI, Bitbucket Pipelines, Jenkins, CircleCI, Azure DevOps, AWS, Google Cloud, Azure, Cloudflare Workers, Vercel, Netlify, Fly.io, Railway, Nginx |
| ai (AI/ML) | 11 | Claude API / Agent SDK, OpenAI API, LangChain, LlamaIndex, PyTorch, TensorFlow, Hugging Face, pgvector, Pinecone, Qdrant, Weaviate |
| cms (CMS, e-commerce) | 8 | WordPress, Strapi, Sanity, Contentful, Payload, Shopify, WooCommerce, Magento |
| game | 3 | Unity, Godot, Unreal Engine |

- Each stack has `layer`, `label`, `aliases`, `icon` (a short slug, the Simple Icons one where it exists,
  e.g. `nextdotjs`, for the UI to draw; there are no images) and `popular: true` on the 33 most common.
  Detection rules (`detect`) are given only where the signal is reliable (a package dependency, a config
  file, a line in go.mod, pom.xml, Cargo.toml or a .csproj); the rest are chosen by hand or proposed by the
  architect. Tailwind, for example, is detected from a `tailwindcss`/`@tailwindcss/*` dependency or a
  `tailwind.config.*` file. Projects that were detected before detect the same stack now.
- `primary` and `fallback` skill packs are given only where a real pack exists. A stack without one gets
  the generic skills of its layer (`layer_defaults`), then the `always` skills; capability resolution
  likewise falls back to the capability's default when `capabilities.yaml` has no `by_stack` entry for it.
- Ids typed by hand may be labels or aliases: `--stack "frontend=Next.js;database=postgresql"` stores
  `nextjs` and `postgres`.
- Builders by layer: backend, database, ai and cms go to the backend builder; frontend, desktop and game to
  the frontend builder; mobile to the mobile builder. A desktop app counts as having a UI (e2e and a11y
  evidence), and the Definition of Done asks for a `desktop` or `game` test row when the stack has that layer
  (and a `backend` row for ai and cms work).
- `deir stack catalog [<search>] [--layer <l>] [--popular] [--json]` prints it; `GET /api/stacks` returns
  it grouped by layer (each group with its `label`; each stack with `label`, `aliases`, `icon`, `popular`,
  its skills and `skills_from`: stack, layer or always). `?q=next` searches labels, aliases and ids
  (case and punctuation ignored: "next.js", "postgresql", "k8s", "c#"), best match first, and adds a flat
  `results` list; `?layer=ai` and `?popular=1` narrow it.

## Standalone projects

A project does not have to belong to an organization. A standalone project lives at the workspace level
(`org: null` in the office, `company: null` in `.deir/project.yaml`, registered in
`DEIR_HOME/workspace/projects.yaml`):

- **Create one**: `deir init --project side-notes` with no `--company`, a top-level `projects:` list in a
  workspace file, or `POST /api/projects` without `org`. Re-running `deir init` keeps a project's
  organization; it refuses to switch organizations.
- **Agents**: the workspace roster: `DEIR_HOME/workspace/` has its own `company.yaml` (template, name),
  `roster.yaml` and optional `capabilities.yaml`, made on first use; the agents are rendered from the
  default template unless you change those files.
- **Budget**: only its own (`budget:` in the registry or `.deir/project.yaml`), unlimited by default.
  There is no organization budget above it, and a `budget:` in the workspace's company.yaml is never read.
  Set it with `deir budget set limited --monthly 20 --project side-notes` (no `--org`), or
  `PUT /api/projects/side-notes/budget`.
- **Who can reach it**: the workspace owner, and people given a role on that project. Project
  membership works for any project and uses the same roles (owner, admin, approver, billing, member, viewer): on a project
  of an organization, whatever either the organization role or the project role allows counts; on a
  standalone project, only the project role. `deir member add --project side-notes --email sara@example.com --role admin`
  (add `--org <id>` for a project of an organization), or `GET|POST /api/projects/<id>/members` and
  `DELETE /api/projects/<id>/members/<userId>` (the same under `/api/companies/<org>/projects/<id>/`).
  Project memberships are stored beside organization memberships in `DEIR_HOME/deir.db`.
- **Move it later**: `deir project move side-notes --org northwind` (into an organization),
  `deir project move side-notes --none` (out of one), or `--org other` (between two). Inside the repo the
  project argument can be left out; `--from <org>` or `--from-none` picks the project when the same id is in
  several places. The registry entry moves with every field (path, URL, status, notes, declared stack,
  its own budget), project members move with it, a cloned repo's `.deir/project.yaml` gets the new
  organization and its agents are re-rendered from that roster, and a `project.move` event is recorded.
  Spend already in the ledger stays recorded under the old scope. It is plumbing for humans only: it
  refuses agent sessions and the guard blocks it.
- `deir project list [--json]` shows every project with its organization or "(standalone)".

## Workspaces: organizations and projects from one file

An organization (a "company" in the CLI and the files) is one business with its own roster, budget and
members, for example Northwind or Sinai Soft. Each organization has projects, one git repo each. A workspace file
lists them all so a fresh install can be set up in one step:

```sh
deir workspace import docs/workspace.example.yaml
```

```yaml
organizations:
  - id: acme                    # lowercase letters, digits, dashes
    name: Acme
    git_owner: acme-inc         # optional, informational
    projects:
      - id: acme-web
        name: Acme website
        status: active          # active | planned
        repo: { url: https://git.example.com/acme-inc/acme-web, path: ../acme-web }
        stack: { frontend: [react, typescript], backend: [node] }   # optional, ids from data/stacks.yaml
        budget: { mode: limited, monthly_usd: 40 }                  # optional; unlimited by default
        notes: optional text
    budget: { mode: unlimited }  # optional, for the whole organization
projects:                        # optional: standalone projects (no organization)
  - id: side-notes
    status: new
    repo: { url: https://git.example.com/me/side-notes }
    stack: { frontend: [nextjs], ai: [claude-api] }
    budget: { mode: limited, monthly_usd: 15 }
```

A file may have `organizations:`, a top-level `projects:` list, or both. A top-level project has no
organization (an `org:` on it is refused); see "Standalone projects".

`status` is `active`, `planned` or `new` (no code yet). `repo.path` may be written for any OS: a Windows
path (`C:\Users\me\site` or `C:/Users/me/site`), WSL (`/mnt/c/Users/me/site`), macOS or Linux. Deir stores
it as given plus a normalized form (`path_normalized`), and translates between Windows and WSL when it runs
on the other side. Relative paths and `~` are resolved from the file's folder.

- The import creates missing organizations (from the software-company template) and adds or updates
  projects in `DEIR_HOME/companies/<org>/projects.yaml`. Nothing is deleted, and fields the file leaves out
  keep their stored values (the path `deir init` wrote stays). A second run changes no file.
- No network calls and no cloning. A project with only `repo.url` is registered as "not cloned yet"; the
  office lists it and answers 409 for its details. After you clone it, add `repo.path`, import again, and run
  `deir init` in the clone, which detects the real stack from the code (the `stack` in the file is only
  what you declared).
- The whole file is checked first (ids, status, stack ids per layer, budgets); a bad file changes nothing.
- Keep your real workspace file outside the repo. `.gitignore` ignores `workspace.local.yaml` and
  `*.private.yaml` anywhere, as a second line of defense.

## Team repos: their own skills, flows and git

**The repo's own skills come first.** `deir init` and `deir sync` scan `.claude/skills`, `.claude/commands`,
`.claude/agents`, `.agents/skills`, AGENTS.md, CLAUDE.md and Spec Kit (`.specify`). Each skill is placed by the words of
its name in the areas it is about, and a conventions skill reaches every role it concerns. The agents read them first and
Deir's beside them ([how the two work together](skills.md#a-projects-own-skills-and-deirs)); the Skills page lists them
under "From this repo". `skill_sources` in project.yaml keeps only one of the two for an area. Deir never overwrites a file it did not make: when a name is taken (the team's own
`.claude/commands/feature.md`), Deir writes its copy as `deir-feature.md` and says so.

**The languages of its screens.** An organization says them once (`languages.ui` in its `company.yaml`). A project that
differs says its own in `.deir/project.yaml`: `languages: { ui: [ar, en] }`. With a right-to-left language in the list, the
designer loads the RTL skill from the start.

**One flow per kind of work.** When the repo has its own feature flow or issue flow, `deir flow` (and the
project's Settings tab) puts it next to Deir's lane, with what each does better and a recommendation. You
choose per flow: `deir flow use feature merge|repo|deir`. `merge` is "Both together", the default: Deir's
steps and approvals, done with the repo's tools, branches and PR rules. `repo` is "This repo's flow only":
the repo's flow from start to end, recorded by Deir. `deir` is "Deir's lane only". On the dashboard the
choice waits for Save, since saving renders the agents' files again. The agents follow that one only. The
fix lane is Deir's issue flow.

**Who works here.** `deir staff` lists it. Departments that work per release (marketing: a lead, Hapi, and
six specialists) stay off in a project until you switch them on: `deir staff enable marketing`, the project
page's Staffing card, or tell Horus in chat ("شغّل الماركتنج على المشروع ده", "enable marketing"). Roles:
`deir staff add|remove <role>`, in marketing too: remove the ones you do not need, or add one while the team is
off. The organization page says which agents its projects can use: owners switch a department or one agent on or
off there, and an agent that is off there is off in every project (each keeps its own list for when it is back). With no lead on, Horus writes the brief for the specialists. A backend with Firebase (or any database) never brings in the mobile builder.

**Your own departments.** The Team page (sidebar) lists every department of an organization with its agents. Owners
and admins add a department there: a name in English and in Arabic, a colour and an icon. It shows on the
organization and project pages at once, and has its own room in the office, closed until an agent of it works on
the project. A department that is off in the organization has a **Switch on** button there, and one that is on has a
switch, the same as on the organization page. A department of your own can be changed any time, and removed once no agent is in it. They are kept in
`DEIR_HOME/companies/<org>/departments.yaml`, which agents cannot write.

**Custom agents.** Add your own agents next to the built-in ones, for one organization (or, with `--none`, for
the standalone projects). An agent file is Markdown with YAML frontmatter, close to a Claude Code subagent file;
`deir agent format` prints the format:

```
---
role: data-analyst            # required; lowercase id, not a built-in role
name: Willow                  # required; the file is .claude/agents/willow.md
description: "Reads the product data and writes a short analysis."   # required, one line
department: product           # required; the id of a department of the organization
runtime: claude-code          # optional; the AI tool it runs on: claude-code (when left out) | codex
tier: sonnet                  # optional; a model of that tool (see below): fable | opus | sonnet | haiku, or one version
effort: high                  # optional; low | medium | high | xhigh | max, as the model allows (left out: the tool decides)
tools: [Read, Grep, Glob, Write]   # optional; the only tools it may use (empty: every tool)
disallowed_tools: [WebFetch]  # optional; tools it may never use
permission_mode: plan         # optional; default | plan (modes that skip your questions are refused)
capabilities: [research]      # optional; its skills come from these
writes: [analysis.md]         # optional; the files it writes in a feature folder
---
You are {{name}}, the data analyst at {{company}}, working on {{project}}. ...
```

`deir agent add --file willow.md` (or `--stdin`, for text pasted from a chat app) checks the file, names every
problem, keeps it in `DEIR_HOME/companies/<org>/agents/<role>.md` and renders the organization's projects again.
`deir agent copy code-reviewer second-reviewer --name Nut` starts a new agent from an existing one;
`deir agent show <role>` prints a file to edit, and `deir agent add --file <f> --replace` saves the change.
`deir agent list` and `deir agent remove <role>` complete it; with no `--org`, the organization of the project in
the folder.

On the Team page, **Add an agent** (owners and admins only) offers four ways: step by step, copy an agent, upload a file
or paste its text. Step by step needs no knowledge of the format. It asks what the agent should do, its name and
department, what it reads, gives back and never does, what it may do (write files, search the web, run commands), and
the AI tool and model. Every way ends on a summary in plain words, where you change anything before it is added.

- **Who writes the instructions.** The chosen AI tool writes them from your answers, or, with **Without AI**, a
  ready template does. The AI way runs the tool on your computer: it sends your answers to it and uses a little of your plan. It
  writes the instructions only; what the agent may do comes from your own ticks. When the tool is missing, signed out
  or too slow, the window says so and your answers stay. A Deir server never runs it: there, the template writes them.
- **AI tools.** Claude Code and Codex run agents today (see [Agents on Codex](#agents-on-codex)). The list also names the tools to come, and which of them are on your
  computer. The tools, their models, versions, effort levels and the descriptions are in `packages/core/data/ai-tools.yaml`.
- **The organization's default.** Tick **Use this tool, model and effort by default in this organization** and the next new agent
  starts with them (`agent_default` in the organization's `company.yaml`).

**Model version and effort.** Next to the AI tool, the window has two more choices; their lists open over the window.

- **Model.** On Claude Code each model (Fable, Opus, Sonnet, Haiku) has a **latest** choice, which is the default: the file
  says `tier: opus`, and the agent moves to each new Opus by itself. Below it are the versions you can pin, with their ids:
  Fable 5.2 (`claude-fable-5-2`), Opus 5.6 (`claude-opus-5-6`), Opus 5.5 (`claude-opus-5-5`), Sonnet 5.6
  (`claude-sonnet-5-6`) and Haiku 5.5 (`claude-haiku-5-5`). A pinned agent stays on that version until you change it.
  Claude Code takes both kinds in a subagent's `model` field ([subagents](https://code.claude.com/docs/en/sub-agents)).
- **Effort.** **Default** leaves it to the tool: no effort is written, as before. Or choose a level the model has. Claude
  Code reads it from the subagent's `effort` field; every Claude model above has `low`, `medium`, `high`, `xhigh` and
  `max` ([model configuration](https://code.claude.com/docs/en/model-config)). The `CLAUDE_CODE_EFFORT_LEVEL` variable, when
  you set it, wins over the agent's effort. On Codex Deir passes `model_reasoning_effort` for that one run, and only where
  the [models page](https://learn.chatgpt.com/docs/models) names levels for every plan: GPT-6.3 Astra (`low`, `medium`)
  and GPT-6 Luna (`low` to `max`). GPT-6.2 Sol and GPT-6.1 Terra show no effort choice: Codex picks it.

An agent saved before these choices keeps its tool and model, with no effort. Ultra effort is not offered: it runs Codex
subagents, which Deir switches off.

**The AI tool and model of any agent.** Every agent on the Team page shows both. Owners and admins press the pencil on its
card to change them, for built-in and custom agents alike; a custom agent opens with its whole file. The window
names the projects the change reaches, and the ones where an open Claude Code session must be closed and reopened to load
it. A built-in agent's choice is kept in the organization's `roster.yaml` (`runtime`, `tier` and `effort`), so an update of Deir
leaves it alone; **Use Deir's default** takes it out again. A custom agent's is in its own file. The chief of staff's
main session keeps the model you pick in it. In a terminal: `deir agent edit code-reviewer --tool claude-code --model opus`,
`deir agent edit code-reviewer --model claude-opus-5-5 --effort high` (a part you leave out stays; `--model latest` goes back
to the version that follows each new one, `--effort default` gives the effort back to the tool), or
`deir agent edit code-reviewer --default`. A phone shows the tool and model but cannot change them.

### Agents on Codex

Any agent except the chief of staff can run on [Codex](https://learn.chatgpt.com/docs/codex/cli), OpenAI's coding agent.
Install it, run `codex login` once in your own terminal, and choose Codex and a model for the agent on the Team page (or
`deir agent edit code-reviewer --tool codex --model gpt-6.2-sol`). Nothing changes for the other agents.

The chief of staff stays in Claude Code. When it is that agent's turn he runs this, and you can too:

```
deir agent run code-reviewer --feature contact-form "Review the contact form"
```

Deir starts `codex exec` for that one task, in the feature's worktree when it has one, with the agent's instructions and
model, and prints its answer. The run shows in the office like any other: started and stopped, its handoff, and its tokens
and cost on the feature. A limit of the organization, project, feature or agent that is used up stops it before it starts
and asks for the same budget raise. `--timeout <minutes>` changes how long it may take (30 minutes by default, at most
120); after that Deir stops it and everything it started. When Codex is missing or signed out, or the run fails, you are
told so: the work is never given to Claude instead. A review of an item with no change, or whose start is not known, does not
start. For an ordinary question add `--question`: the agent writes nothing, and its answer is no handoff and no review.

**What protects your project there.** Deir's guard checks each step of a Claude Code session. It does not see the steps
of an agent on Codex. These hold instead:

- Codex's own sandbox, set by Deir for every run: the agent writes only in the folder it works in and its feature folder (an
  agent whose tools have no Write or Edit writes nothing), has no network, and never asks to go beyond that. `.git`,
  `.claude`, `.codex`, `.agents` and `.deir` are read-only; `.env` files (up to four folders deep) and Deir's own data
  cannot be read. Your Codex settings, MCP servers and command rules are not loaded.
- Deir's gates, pauses and budgets, checked before the run; and the human-only commands, which refuse it.
- After the run Deir names any hook, settings or project file that changed while it worked.

What does **not** hold on Codex: your project's own guard rules, the lock on heavy steps, the rule that the backend builder does
not touch UI files before the design, and any check of a single command. The agent can delete or overwrite files in its
folder and read other files on your computer, and it can run commands even when its tools leave out Bash. So keep the
work committed, and read its changes before you commit them. An agent whose limits Codex cannot keep (`Bash` or `Read` not allowed, or a
rule in brackets such as `Bash(git *)`) cannot be set to Codex.

Also good to know:

- It cannot commit, use the network or run `deir`: it lists such steps, and the chief of staff does them.
- The cost is OpenAI's list price of the tokens, also when you use a ChatGPT plan. Codex reports no tokens for a run that
  failed or was stopped, so that cost is not known and is not in your totals. Fees for web searches are not counted.
- Limits are checked before a run, not during it.
- On Windows, Codex needs its sandbox set up once: `codex sandbox setup --elevated`, which asks for an administrator.
- Codex's permission profiles, which Deir uses, are a beta feature of Codex.

The department comes from the list, or is made there with **New department**. An agent saved before departments were asked for keeps working, in a group of its own at the
end of the Team page, until you choose one.

A custom agent works like a built-in one: `deir sync` renders it, its skills come from its capabilities under the
same rules (at most three from the start, reviewed skills only), and the guard applies to it. A project with its own
staff list gets it once you add it there: `deir staff add data-analyst`. Only people add, copy, change or remove
agents: the CLI refuses agent sessions, and the guard refuses agents `deir agent add|copy|edit|remove` and
the files under `agents/`. A file that fails the checks (after a hand edit, say) is left out and listed by
`deir agent list`; the built-in agents keep working.

**Keep Deir out of a team's git.** `deir sync --git-exclude` lists `.deir/` and every file Deir made that git
does not track in `.git/info/exclude` (local to the clone, never committed, never .gitignore) and keeps the
list current on each sync. `--no-git-exclude` takes the block out.

**Worktrees.** A worktree shares the clone's `.git/info/exclude` but not its untracked files: Deir's agents,
hooks and `.deir/` state are not in a new worktree. Run the flow (Horus, approvals, the board) in the main
clone and use worktrees for parallel builders; run `deir sync --no-githooks` in a worktree only if agents
there need Deir's files (its `.deir/` is then its own). The guard never blocks the team's own git work:
feature-branch pushes, `gh pr create`, `git worktree add`, merging origin/develop into a feature branch.
What it refuses there is the project's own setting ("Guard rules per project" in [overview.md](overview.md)).
