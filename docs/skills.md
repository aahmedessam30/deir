# Skills and capabilities

## Skills

Each capability (code review, security audit, design, ...) is bound to one or more agent skills, pinned to a
commit in `.deir/capabilities.lock.json`. The skills are files: `deir skills install` puts them in the
project's `.claude/skills/`.

```bash
deir skills install                  # the plan: each skill, its source, the commit it pins
deir skills install --yes            # install it (from your own terminal; agents never install skills)
deir skills install --all --yes      # every project on this machine
deir skills status                   # installed or changed, and why each missing one is missing
deir skills compare --all            # what each agent starts with now and after an update; changes nothing
deir skills decline <skill>          # not wanted in this project (--undo takes it back)
deir skills find                     # search public registries for the project's stack and roles
deir skills proposals                # what the search found
deir skills accept <id> --cap <capability> --skill <folder>   # adopt one (asks for a "skill" approval)
deir skills sources add https://github.com/owner/repo --note "why"   # allow a source
```

Every source is fetched at one commit, scanned and copied; a skill the scan flags is skipped until you read it
and pass `--allow-flagged <name>`. A catalog entry can leave files out (`omit: [scripts]`): they are not
installed, the scan reads the copy that is, and the source's license files go in with it. `impeccable` comes without its scripts
and hooks this way. Search only reads: nothing it finds is used until you accept it, and only
from an **allowed source** (the catalog's own, plus the ones you add in `DEIR_HOME/skills/sources.yaml`). The
**Skills** page shows the same registry per project, the discovery proposals, and the allowed sources
(`github.com/owner/repo` links).

## What each agent loads

Each agent starts with at most three skills (Claude Code's `skills:` list in its agent file). The rest are on call: its
card names each one with when to read it, and it costs tokens only when used. A catalog skill counts once it is reviewed:
installing it, from the dashboard or with `deir skills install --yes`, is that review.

The three places are filled in this order:

1. The skills you chose for the agent: `agent_skills: { <role>: [<skill>, ...] }` in `.deir/project.yaml`, else in the
   organization's `company.yaml`, else `skills:` in a custom agent's own file.
2. The project's conventions skill (a name with a word such as `conventions` or `guidelines`). It reaches every role it
   concerns, the designer and the design critic included.
3. The project's own skills for the agent's areas.
4. The role's list in Deir.

Each role has one **essential** skill that keeps a place whatever the project has. It gives way only when you chose the
agent's skills, refused it, or the project has a skill of the same name.

The order is data, in `packages/core/templates/software-company/skill-order.yaml`: each role's list, the words that place
a project's skill in an area, which one matters more there, and when to read a skill that is on call. Words are matched
whole: `preact-tips` is not about `react`. Nothing is ever picked by the alphabet. When two of a project's skills are
equally important for the last place, neither starts: both stay on call, and `deir skills status` asks you to choose. A
skill whose name fits no area is on call for the architect and the builders, and is listed there too.

| Agent | Starts with | On call |
| --- | --- | --- |
| Khepri (UI designer) | `impeccable`, `design-look`, and `arabic-rtl` when a screen language is right to left and a place is left | `website-design`, `ui-ux-pro-max`, `frontend-design` |
| Bastet (design critic) | `design-look`, `design-critique`, `accessibility-review` | `website-design`, `unslop` (its lists of signs), `webapp-testing` |
| Sekhmet (security) | `differential-review`, `code-review-security`: they review a change | the audits of a whole project: before a first release, or when you ask |

For a page in Arabic, Urdu or another right-to-left language, Khepri must open the Arabic skill before drawing, the
project's own first, and writes it in the handoff. Bastet checks the direction and the Arabic type in the pictures, and
sends the design back when the skill was not opened.

For a new website or a full redesign of one, both must open `website-design` first, and `deir gate --design` checks that they
did. It gives the order of the work: know the client, one idea that fits no competitor, sections chosen by the content there
is, then motion, speed, search and keyboard use. The idea stands on the first screen, and no frame stays empty. `impeccable` helps with the details and `design-look` decides the look. It is not
for dashboards, app screens or small changes.

`ui-ux-pro-max` is a reference for single rules, for Khepri and for Hathor (brand): it never chooses a style, a palette or a page
pattern. Deir installs it without its scripts, its style generator included, and without its notes per framework.

`design-look` and `website-design` come with Deir; `deir sync` writes them, and never over a skill folder of that name you made.

### A project's own skills and Deir's

Where a project has skills of its own for an area, agents use **both**: the project's first, and they win where the two
differ. Of a skill with the same name in both, only the project's is used. Deir then offers to install only its essential
skills there. Choose otherwise per area in `.deir/project.yaml`, or for a whole organization in its `company.yaml`
(a project's choice wins):

```yaml
skill_sources:
  backend-build: both      # the default
  ui-design: repo          # only the project's
  devops: catalog          # only Deir's
```

### Skills that are missing

`deir skills status` and the Updates page name every skill an agent would use and does not have, with the reason: not
installed yet, stopped by the scan (with the file and line of what it found), made by its package, no longer in its
source, closed to agents, or refused by you. An agent is never told it has one of them.

Refuse a skill with **I don't want it** on the Updates page or `deir skills decline <skill>` (`--undo` takes it back). It
is remembered for that project (`skills_declined`) and not offered again.

### Compare before you update

`deir skills compare` lists, per project and agent, what it starts with now and what it will start with after an update
that installs what is missing, with about how many tokens each takes (worked out from the size of the files). `--all`
does it for every project, `--json` prints the data. It changes nothing and sends nothing.

### Optional skills

| Capability | Skill | Used by | Default |
| --- | --- | --- | --- |
| `lean-build` (Lean build) | Ponytail | builders | on |
| `lean-review` (Lean review) | Ponytail review | code reviewer | on |
| `terse-output` (Short replies) | caveman | builders, reviewer, QA, security, devops | off |

```bash
deir cap off lean-build      # switch it off here; it stays off (optional_capabilities_off in project.yaml)
deir cap on terse-output     # switch it on here (optional_capabilities)
```

The Skills card has the same switches for the owner or an admin, at the computer (read-only on a phone).
A skill you switch on waits to be installed. Agents can't add or switch on skills.

## Install from the dashboard

When skills are new or updated since the last install, the project page's **Skills** card says how many, with
**Review and install**. The panel lists each skill, its source and version, and the agents that use it; tick
the ones to install. It saves them one of two ways:

- **Branch and pull request** (the default): Deir installs the skills in a worktree of the current branch
  under `DEIR_HOME`, commits them on a new `deir/skills-...` branch, pushes it and opens a pull request with
  the GitHub CLI (`gh`), or links to GitHub's page to open one. Your checkout is not touched: the skills arrive
  when you merge and pull, with the agent files that list them where the team keeps those in git. It works from a
  paired phone too.
- **Leave the changes in the repo**: Deir installs them in your checkout, not committed, at the computer only.

A branch needs a commit to start from and an `origin` remote to push to: a new repo with neither installs in
place only, and the panel says why. The same goes for a repo whose git ignores `.claude/skills` or `.deir`. When git refuses
the commit, the install failed: nothing is installed, and you read git's reason. When only the push fails, the branch stays
on this computer and the message says so. A repo that keeps Deir's files out of git (`git_exclude: true`) installs in
place only too, and the skills join the block in `.git/info/exclude`. The **Skills** page lists the same skills per project, installed or not,
with the same panel; open a row for its capability, pinned version, content hash, scan and **Swap**. Only
the owner or an admin installs; `deir skills install --yes` does the same from a terminal.

A skill the scan stops (risky text such as reading `.env`) is not installed: the panel and the Skills page say
what the scan found, and **I read it: install** installs it once you have read it (at the computer, like
`--allow-flagged`). A skill its package renders in the project (Laravel Boost's `SKILL.blade.php`) says so: it
arrives with `php artisan boost:install` in a Laravel app.

A stack can expect a tool in the project whose skills come with it: Laravel expects Laravel Boost. When the
project lacks it, the Skills card says so, with the commands to run in the project
(`composer require laravel/boost --dev`, then `php artisan boost:install`) and a copy button for each. Deir
never runs them, since `boost:install` writes `CLAUDE.md`, `AGENTS.md` and `.mcp.json`; review the diff. A
repository with no Laravel app yet gets the same note, to run once the app is there. The tools a stack
expects are listed under `tooling` in `data/stacks.yaml`.

## Capabilities with several skills

A capability can use one skill or several together:

```yaml
security-audit:
  description: Security review of a diff or a codebase, OWASP-mapped, confirmed findings only.
  default:
    skills:
      - { skill: "cloudflare-security-audit:security-audit", source: https://github.com/cloudflare/security-audit-skill, ref: to-pin, license: MIT }
      - { skill: "trailofbits:differential-review", source: https://github.com/trailofbits/skills, ref: to-pin, license: CC-BY-SA-4.0 }
```

- Each skill has its own lock entry and is verified on its own (`deir cap verify` names `security-audit/<skill>`).
- `deir cap swap <cap> --skill X` replaces the whole set; `--member <skill>` replaces only that one.
- `deir cap add-skill <cap> <source>@<ref> --skill X` adds one. Both mark only the changed skills
  pending-review and ask you for a `skill` approval; rejecting it restores the previous set.
  The office has `POST .../capabilities/<cap>/swap` (with `skills: [...]` or `member`) and
  `POST .../capabilities/<cap>/skills`.
- `ref: to-pin` means no commit was reviewed yet: pin it to the commit you review.
- The template's `security-audit` (used by Sekhmet) binds skills checked on their repo pages on
  2026-12-19: Cloudflare's security-audit (MIT), Anthropic's claude-security plugin from
  claude-plugins-official (pinned to the commit Anthropic's docs give for version 0.13.1), Trail of Bits'
  differential-review (CC-BY-SA-4.0) and OWASP's code-review-security from the secure-agent-playbook
  (CC-BY-4.0). Anthropic's security-guidance plugin is hooks only (no skill); install it yourself if you want it.

These are guardrails for agents that follow their tools, not a sandbox: a determined process with shell
access can still write files. The git hooks re-check the Definition of Done at push time for that reason.
