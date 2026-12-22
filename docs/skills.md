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
and pass `--allow-flagged <name>`. Search only reads: nothing it finds is used until you accept it, and only
from an **allowed source** (the catalog's own, plus the ones you add in `DEIR_HOME/skills/sources.yaml`). The
**Skills** page shows the same registry per project, the discovery proposals, and the allowed sources
(`github.com/owner/repo` links).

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
