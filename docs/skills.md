# Skills and capabilities

## Skills

Each capability (code review, security audit, design, ...) is bound to one or more agent skills, pinned to a
commit in `.deir/capabilities.lock.json`. The skills are files: `deir skills install` puts them in the
project's `.claude/skills/`.

```bash
deir skills install                  # the plan: each skill, its source, the commit it pins
deir skills install --yes            # install it (from your own terminal; agents never install skills)
deir skills install --all --yes      # every project on this machine
deir skills status                   # installed, missing or changed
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

Each agent loads up to three installed skills from the start (Claude Code's `skills:` list in its agent file),
once they are reviewed: installing a skill, from the dashboard or `deir skills install --yes`, is that review.
When the catalog moves a capability to another skill or version, its skill shows **Update** until you install
it again; until then agents still call it on demand.
For most agents Deir picks one skill per capability in turn. The design agents' cards name theirs:

| Agent | Loads from the start | On call |
| --- | --- | --- |
| Khepri (UI designer) | `impeccable`, `design-look`, and `arabic-rtl` when a screen language is right to left | `ui-ux-pro-max`, `frontend-design` |
| Bastet (design critic) | `design-look`, `design-critique`, `accessibility-review` | `unslop` (its lists of signs), `webapp-testing` |
| Hathor (visual identity) | `ui-ux-pro-max`, `frontend-design` | `impeccable` |

`design-look` comes with Deir; `deir sync` writes it, and never over a skill folder of that name you made. A skill you chose
for one of their capabilities (`deir cap swap`, your organization's or project's `capabilities.yaml`, or the repo's own)
loads before these.

Every other installed skill stays on call: any agent can use it when it needs one, and it costs tokens only
when used. The project page's **Skills** card shows both, per agent, and which skills load only once
installed.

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
  when you merge and pull. It works from a paired phone too.
- **Leave the changes in the repo**: Deir installs them in your checkout, not committed, at the computer only.

A branch needs a commit to start from and an `origin` remote to push to: a new repo with neither installs in
place only, and the panel says why. A repo that keeps Deir's files out of git (`git_exclude: true`) installs in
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
- The template's `security-audit` (used by Sekhmet) binds four skills checked on their repo pages on
  2026-12-19: Cloudflare's security-audit (MIT), Anthropic's claude-security plugin from
  claude-plugins-official (pinned to the commit Anthropic's docs give for version 0.13.1), Trail of Bits'
  differential-review (CC-BY-SA-4.0) and OWASP's code-review-security from the secure-agent-playbook
  (CC-BY-4.0). Anthropic's security-guidance plugin is hooks only (no skill); install it yourself if you want it.

These are guardrails for agents that follow their tools, not a sandbox: a determined process with shell
access can still write files. The git hooks re-check the Definition of Done at push time for that reason.
