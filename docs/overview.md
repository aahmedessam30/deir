# How Deir works

An AI company whose staff are AI agents, working with the AI coding tools you use (Claude Code, Codex,
Gemini CLI, Cursor, or a mix). One install holds several companies; each company has
departments with named agents (Horus, Thoth, Ptah, Maat, ...) and projects (git repos) with a detected
stack, or, for a project with no code yet, a stack the architect proposes and you approve. A project can
also stand alone, outside any organization, and move into one later. Horus decides
what each request is (a feature, a fix, docs or design), tells you the lane in one line, and you can
override it. A feature goes brief → spec (G1) → design and its critique (GD, when it has UI) beside the plan (G2) →
build → code review on a different model → QA with test evidence per layer → security review → Definition of
Done → the human merges; a fix skips the spec gate and needs G2 only when it is large. Every change people can
see, however small, goes through the UI designer (Khepri) and the design critic (Bastet) before its UI is built. Work ships in releases; marketing runs per release
when you ask for it. Budgets are optional: unlimited unless you cap them, with spend always recorded.

**Status: v0.** The core, the CLI, the Claude Code hooks, the git hooks, the office API, accounts and
roles, budgets, lanes per work item, new projects, standalone projects, the full stack catalog, multi-skill
capabilities, account self-service and workspace import work and are tested (`npm test`). It has not yet run a real feature end to end
with live agents, and server mode has not been run behind a real reverse proxy. The React dashboard
(`apps/web`) is complete in English and Arabic, light and dark, desktop and phone: Home, organizations,
projects, feature flows, approvals, budget, skills, team, communications, the live Office floor with its
sessions board, settings and profile, plus sign-in, setup and password reset.

## How it runs

- **Claude Code** has the fullest integration. `deir init` renders `.claude/agents/*.md` (one subagent per enabled
  agent, model from its tier), `.claude/skills/deir-feature-flow` (the chief of staff's flow),
  `.claude/skills/deir-handoff-<agent>` (one per agent), the `/feature` command, and merges seven hooks
  (PreToolUse, PostToolUse, UserPromptSubmit, SessionStart, SubagentStart, SubagentStop, Stop) into
  `.claude/settings.local.json` in exec form. Your other settings are kept.
- **Codex** runs any agent you set to it, one task at a time (`deir agent run`), in Codex's own sandbox: the guard does not see
  its steps (see [Agents on Codex](projects.md#agents-on-codex)). A project rendered for Codex also gets an `AGENTS.md`
  section and `.agents/skills`. **Cursor, OpenCode, Gemini CLI** and other
  tools that read `AGENTS.md` and Agent Skills use the `generic` runtime. They have no Deir hooks.
- **Gates are local.** The PreToolUse guard and git hooks (`core.hooksPath=.deir/githooks`: pre-commit, pre-push
  and pre-merge-commit) work with any git host or none: no protected branches, no required CI, no `gh`.
- **What is this machine's stays on it.** The agent files and skills call the CLI `deir` (no paths of your
  laptop), so a team can commit `.claude/`. Paths of this machine live in files git never gets:
  `.claude/settings.local.json` (the hooks; `deir sync` lists it in `.git/info/exclude` when no rule of the repo
  ignores it) and `.deir/local.yaml` (`heavy_lock`, this computer's guard rules). The pre-commit hook, and `deir privacy check`
  (`--all` for every tracked file), refuse a commit that adds one of these files or names your home folder, the
  clone's own path, `DEIR_HOME`, the Deir install or the `heavy_lock` file. Only the lines a commit adds or edits
  count; `--all` reads whole files. If `deir` is not on PATH, run `npm link` in the Deir folder;
  until then the session start tells the agents the full command.
- **Files are the source of truth.** YAML, Markdown and JSONL in `DEIR_HOME` (default `~/.deir`) and in each
  repo's `.deir/`. No database in v0 (events go through an `EventStore` interface so SQLite can come later).

## Work items and lanes

A project has no single lane. `.deir/project.yaml` lists the lanes it allows and the default lane for each
kind of work item:

```yaml
lanes:
  allowed: [full, fix, docs, design, release]
  default_for: { feature: full, fix: fix, docs: docs, design: design }
```

- **Horus classifies every request** and tells you the lane in one line ("Treating this as a fix: lane fix").
  Words decide it, in English and Egyptian Arabic: "fix", "bug", "crash", "مشكلة", "صلّح", "باظ" → fix;
  "docs", "README", "توثيق" → docs; "design", "mockup", "تصميم" → design; anything else → feature.
  `deir feature classify "<request>"` shows the guess.
- **You can override it** until the build starts: "make it a fix", "treat it as a feature", "خليها fix" in chat
  (the UserPromptSubmit hook records it on the open item), **Change** beside the kind on the item's page, or
  `deir feature kind <slug> fix` in your terminal (agents cannot). Horus passes
  `deir feature new "<title>" --kind fix` for a new one. A lane the project does not allow is refused.
- **A new kind starts the item again** from the first step of the new kind's lane, as a new item would. Its
  pending G1, G2 and GD approvals are withdrawn (their own status: nobody decided them), approvals given before no
  longer count, and the documents the agents wrote (spec, plan, research, design) move to
  `.deir/features/<slug>/previous/<time>-<old kind>/`. The brief (your request), the slug, the branch, the budget,
  the cost so far and the history stay. "Before the build" means the item is at a step before its lane's build
  step (the builders' step; the tech writer's in the docs lane, the designer's in the design lane), nobody has
  been handed that step or a later one, and no tests are recorded for it. In the docs and design lanes the item
  can also change at that step while its writer has only been handed it and has not started. The item records who
  set the kind: you, when you typed `--kind`, said it in chat or used Change; otherwise Horus, from your wording.
- Each item records `kind` (feature, fix, docs, design), `lane`, `size` (small or large) and `affects` (the
  layers it touches).
- **fix lane**: brief → reproduce and plan (Imhotep) → design and its critique when the fix touches UI → a test that
  fails because of the bug (QA) → the fix → code review → QA for the affected layers only (`--affects backend`) → security review
  of what the fix touches → Definition of Done → your merge. No G1; G2 for a large fix (`--size large`) or a bug that was
  not reproduced; GD as in [Design before code](#design-before-code). No docs.md needed.
  - Imhotep runs the bug, changes no code, and writes the steps and `Reproduced: yes` or `Reproduced: no` in plan.md.
    Without that line no test and no fix starts.
  - `Reproduced: no` stops the work, also on a small fix. Horus tells you what was tried, and the request for G2 starts
    with "Not reproduced". Approve it to go on without seeing the bug. A G2 you gave
    before plan.md said `no` does not count: it is asked again.
  - When no sensible test exists (a typo in a word), `No test: <reason>` in plan.md takes the place of the criteria.
  - Where the repo's own fix flow or `.deir/flow.md` leads, a missing line is only a note. Fixes opened before this keep
    the checks they started with.
- **docs lane**: brief → the tech writer writes the docs → the code reviewer checks them against the code →
  Definition of Done (review.md and docs.md only) → your merge.
- **full** (features) and **design** work as before, with GD after the design review (a local
  change in the full lane skips it). `fast` still exists for a
  project that allows it, with the same design steps as the fix lane.
- A lane can set its own Definition of Done in its YAML (`dod: { reviews, tests: stack|affected|none, docs, acceptance: auto|required|none }`).

## Numbered acceptance criteria

The product manager writes each acceptance criterion in `spec.md` as one list line, numbered from AC-1 with no
gaps or duplicates (the fix lane has no spec: the architect writes them in `plan.md`):

```
## Acceptance criteria
- AC-1: Given a guest, when they send the contact form, then the message reaches the inbox.
- AC-2: Given an empty email field, when they send, then the form shows the error inline.
```

- `deir ac check [--feature <slug>]` checks the format and exits 1 on a gap, a duplicate, a line that looks like a
  criterion but is written another way (`AC1`, `1. AC-1:`, `AC-01`), a criterion with no text, or no criteria at
  all. `--file <path>` checks a draft anywhere. `deir ac list` prints them.
- QA and the builders tag each test evidence row with the criteria it proves, in an `ac` column of the qa.md table:
  `deir evidence add --suite backend --command "php artisan test" --result "PASS (118 passed)" --ac AC-1,AC-2`.
  It creates qa.md or the table when missing, adds the column to an older three-column table, keeps a closing
  `Verdict:` line last, and replaces the row of a re-run (same suite and command). Unknown ids are refused.
- The Definition of Done then asks for each criterion: at least one PASS row tagged with it and no FAIL row
  ("AC-2 has no passing test", "AC-3 has a failing test"), a right format, and no tag naming a criterion the spec
  does not have. `deir ac status` shows the same per criterion (exit 1 until all pass).
- The full lane requires criteria, and features already in progress follow the rule too: with none, the Definition of
  Done fails and says to add `- AC-1: <text>` lines to spec.md. Deir also refuses to hand such a feature to a builder,
  and `deir ac check`, `deir ac status` and `deir approval request --kind G1` (or G2) say it earlier.
- A lane's `dod.acceptance` picks the rule: `required` (the full lane: a spec without criteria fails), `auto` (the
  default: checked when the spec has criteria) or `none`; a lane with `tests: none` defaults to `none`.
- A suite may now have several rows (one per command). For the suite checks the first failing row wins, then the
  first passing one.

## The runner: tests first, build until green, review per criterion

When the spec (plan in the fix lane) has numbered criteria, the lane has a build step and the project has a test
framework, Deir runs the work from the plan to the merge as a loop, and checks every handoff against it. The chief
of staff does not decide the order: `deir run next --feature <slug>` names the agent that goes next and why, and
`deir run status` shows each criterion (RED run, test result, each reviewer's verdict, the round).

1. **Tests first.** After G2 (after the brief in the fast lane) QA writes at least one failing test per criterion,
   and no app code. It records the test files, which Deir hashes (`deir run tests --files tests/Feature/ContactTest.php`),
   and the failing run of each criterion (`deir evidence add --stage red --suite backend --command "php artisan test --filter Contact" --result "FAIL (2 failed)" --ac AC-1,AC-2`).
   The RED runs are kept with the item's status, not in the qa.md table. A handoff to the builders is refused until
   every criterion has one.
2. **Build until green.** The handoff from the builders to review (or to any later step) is refused while a criterion
   has no passing tagged test row, or while a test file QA recorded changed with no recorded reason. A builder records
   one with `deir run edit --file <path> --reason "<why>"`; the reviewers see it in `deir run status`.
3. **Review by criterion.** The code reviewer (review.md) and QA (qa.md), on a different model from the builders,
   give each criterion a verdict, one list line each:
   ```
   ## Acceptance criteria
   - AC-1: PASS
   - AC-2: FAIL: the thank-you note does not show on a phone
   ```
   Deir reads them when the reviewer hands off (or stops). A missing line, a FAIL with no reason, or a file unchanged
   since the reviewer's previous round is refused.
4. **FAIL loop.** A FAIL closes the round at once and sends the work back to the builders with its reason: nobody but
   a builder hands it on. The round passes when every reviewer passes every criterion. After 3 failed rounds the runner
   stops: no handoff goes on, the Stop hook says so in one line, and only you go on with `deir run resume` (3 more
   rounds), or change the spec.
5. The Definition of Done asks for the passed round as well.

Features already in progress follow the runner too, even past the build. Such an item goes back to QA first:
`deir run next` names the criteria that still need a RED run. QA writes their tests and runs them against the code from
before the change (a worktree of the commit `deir feature base` prints), records both, and the loop goes on from there. An item without
criteria on a lane that does not require them, or a project without a test framework, is checked as before.

## Reviewing only this item's change

The code reviewer, the security reviewer and QA read one item's change, not everything between two branches. Deir writes
down the branch an item was made from and its start commit as soon as the work has a branch: when `deir session start`
makes it, or at the first handoff or file written on a branch a builder made. `deir feature base <slug>` prints that
commit, the `git diff` to run (it shows files that are not committed yet too) and the files git does not know yet.

- A branch made from another feature branch starts there, not at main.
- When the branch takes its base in later (a merge or a rebase), what came from there is left out.
- An older item with nothing written down uses the project's own base branch: the one its flow names for PRs, or the
  only main-type branch there is. With `main` and `develop` both there, or on another item's branch, the command fails
  and Horus asks you; `deir feature base <slug> --set <branch>` keeps your answer.
- **No PASS without a change.** A PASS of the code reviewer, the security reviewer or QA is refused while nothing changed or the
  start is unknown, at the handoff and in `deir gate`; a FAIL counts. The message says how to go on: name the start with `--set`
  (a branch, or for work done on main itself the last commit before it), then review again. A refused PASS is none of the three
  rounds. Refused twice for the same reason, the reviews stop and Horus asks you; they go on once there is a change to review.
  An accepted PASS is written down and stands after the merge. Items from before that passed their gate keep it.
- When nothing changed since the start, the command fails: an empty review is not a pass.

## Design before code

An item touches UI when its `--affects` names a UI layer (frontend, mobile, desktop, game), or, with no
`--affects`, when the project has UI. For such an item, in every lane that builds code, and for every item of the design
lane (also before the project has a stack):

1. **Khepri, the UI designer**, names the kind of work first: a **change** to a page that exists, a **new page**, or a
   **new product**. For a change, only what you asked for changes; another problem Khepri sees is written down, not fixed. For a
   new page in a product that exists, Khepri follows that product's look and asks you nothing about it. For a new product Khepri
   picks the references without asking you, and writes what came from whom. For a new website Horus then sends you one message:
   where your photos are, and the facts that are missing. "Go on without" is an answer. You get one version, unless you ask for more, and a new website starts with its home page. Khepri looks at each mockup on a desktop and a phone screen, fixes the weakest part, and hands over
   the pictures in `.deir/features/<slug>/design/` with a short `design.md`.
2. **Bastet, the design critic**, takes the pictures again and judges the look before reading the designer's reasons:
   professional work, or AI-made? Then the issues. `design-review.md` ends with `Verdict: ACCEPTED`,
   `Verdict: ACCEPTED WITH CHANGES` (a list of exact changes, which Khepri makes) or `Verdict: REJECTED` (the look itself has
   to change). A good page is not rejected over a small fault. Any change after the look needs another look. After three
   looks without a yes Deir stops and asks you: see it as it is, marked as not accepted, or go on.
3. **You approve the design (GD)** for every new page or product, in every lane. For a change it depends on the
   `Reach:` line both of them write: `page` (the look of a whole page) and `shared` (a component on three pages or more,
   or global styles, the header or the menu) wait for you; `local` (one place) goes on. When they disagree, or one of
   them does not say, it waits. Horus sends you the pictures before and after either way, and you answer in chat
   ("approve the design", "موافق على التصميم").

`deir gate --design --feature <slug>` shows what is missing without recording anything, and names the design skills Khepri
and Bastet work without because they are not installed. It asks for:

| Kind | `design.md` | Pictures (PNG, JPG or WebP) |
| --- | --- | --- |
| change | `Kind:` and `Reach:` lines, and `Page:` until the page as it is now is the measure; New and reused, States, Phone, RTL | the page as it is now (`current-*`) and the design, desktop and phone |
| new page | `Kind:`, `Surface: website` or `app`, and `Page:` lines; the same sections | the closest page as it is now (`current-*`) and the design, desktop and phone |
| new product | `Kind:`, `Surface:`, `Page:` and `References:` lines; Idea, Type, Colour, Spacing, Components and states, Motion, Phone, RTL | the design, desktop and phone |

**Who draws, who judges, and when you see it.** Deir checks these itself, for items opened since this rule:

- While a design is open, only Khepri writes pages and styles, in any folder and through the shell too. Horus and helper
  agents are refused, and so is Horus loading a design skill, also when a brief you paste names one or asks Horus to design. The
  UI builders keep their own rule below. Only Bastet writes `design-review.md`.
- Deir keeps what `design/` holds when Bastet starts and ends. A yes counts for those files only: a later change, one made
  during the look, or a review somebody else wrote needs another look.
- Until then Deir refuses the request for GD, and sending you the pictures through a tool. Your approval covers the
  pictures you were asked about; newer ones are asked about again.
- For a new product, `design.md` has the line `References:` with what Khepri took from whom. For a new website `brief.md` has
  `Photos:` with their folder or "none, go on without". Without photos the page has to look finished all the same: an empty frame
  is not accepted. `design/` holds one version (`Versions: 2` in `brief.md` when you asked for two). Deir knows versions by their file names.
- A new website needs the `website-design` skill, opened by both of them.
- On a new website the first screen carries the page's best moment, on a desktop and on a phone. Bastet opens the pictures of it
  before the brief, and answers in `design-review.md` what stays in mind, whether a competitor could use it, and whether the best
  moment is there. Deir does not count a yes to the design when one of these answers is a no.
- Nothing that is measured breaks a limit (below).

**What is measured.** `deir shot` measures a page when it pictures it in `design/`, with a script and no model, and says at once
what breaks a limit. The design goes to Bastet only when nothing does. Bastet then judges what no script sees: the hierarchy,
whether the page is clear, and the look. The `Page:` line (`marketing`, `content`, `app` for a dashboard or a web app, or
`mobile app`) decides the sizes:

| | Marketing | Content | App (dashboard, web app) | Mobile app |
| --- | --- | --- | --- | --- |
| Largest heading, desktop | 56 to 72 px | 36 to 48 px | 24 to 32 px | 24 to 34 px |
| Largest heading, phone | 34 to 42 px | 27 to 34 px | 24 to 28 px | 24 to 34 px |
| Every later heading over 28 px, compared with the main one | 80% at most | 85% at most | 85% at most | 85% at most |
| Body text | 16 px or more | 16 px or more | 14 px or more | 14 px on a desktop, 16 on a phone |

| Limit | What is refused |
| --- | --- |
| `heading`, `section`, `body` | the sizes above. Arabic has the same sizes, and a wide typeface counts as larger. On a phone also a field to type in under 16 px, on every kind of page, as an iPhone zooms in on it |
| `line` | running text with a line height under 1.4, or 1.5 in Arabic. Latin text up to 12 px and from 18 px may have 1.3. Headings are free |
| `space` | a heading whose space above is less than twice the space below. A note on a content page; not in an app |
| `contrast` | text under 4.5:1, or 3:1 from 24 px, or from 18.66 px in bold |
| `target` | something to press under 24 x 24 px without that much room around it. Not for links inside a sentence |
| `cut` | text cut off by the box around it |
| `scroll` | a page that scrolls sideways at 1440, 390 or 320 px wide |
| `arabic` | space between Arabic letters, a word whose letters no longer join, or Arabic that runs from the left |

Every refusal names the element, how far down the page it is, what was found and the limit, so only that element needs a
change.

These are notes only: a largest heading under the usual sizes, Arabic body text under 16 px in a web app on a phone, targets under 44 px on a phone, a wide table that makes the
page scroll, large headings that fill more than 10% of the page, and a "…" whose full text Deir does not find in a title, a label,
behind a link or elsewhere on the page. Deir lists the text whose contrast it cannot measure (over a picture, a gradient or a
veil), and Bastet looks at it. It does not see words inside pictures, the contrast of icons and of the edges of fields, arrows,
or the order inside a line that mixes languages: Bastet checks those by eye too. [Where the numbers come from](design-limits.md).

What comes before the limits:

Two of these need your yes, as agents write the files that claim them. Deir asks once per project, and only
when a design breaks a limit. When both are needed they come together, and each has its own answer. The work goes on meanwhile,
within the limits, and a no is not asked again. Agents cannot answer. To change one answer later, run `deir approval decide <id> reject` (or `approve`) at your own terminal; `deir design allow`
shows what you approved, with its command, and `deir approval list` shows every answer.

- **Your written type rules.** When `.deir/design-notes.md`, the item's `brand.md`, a `DESIGN.md` or `design-system.md`, or the
  file `design.md` names (`Type rules: <file>`) gives sizes for headings or text, Deir only notes the differences in size.
  That counts once you approved the file; the question shows you its lines with sizes, and a later change of a size asks again.
- **A product that exists.** Once you confirmed that it does, its page or change is held against its current pages (`current-*`):
  nothing that is no worse than today is refused. That counts per screen size, desktop or phone, once Deir measured a page of
  today there (`deir shot <address or file> --name current-<page>`). Until then the limits hold as for a new one. When it cannot be measured,
  you can still allow an exception, as below.
- **Your exception for one project:** `deir design allow heading --reason "<why>"`, at your own terminal (`--undo` takes it
  back). The limit's name and your reason stay in `.deir/project.yaml`. Agents cannot run it.

Pictures from a design tool, and a computer with no browser, cannot be measured: Bastet then checks all of it by eye.
Work that was open before these rules goes on without them.

A script can hide a page well enough to pass the first check, and nothing stops an agent from describing a design in words.
The other checks still hold: without Khepri's files and Bastet's look, nothing is ready.

A design that already passed under the earlier rules (no `Kind:` line, `Verdict: PASS`) stays passed.

**Pictures.** `deir shot <url|file>` pictures a page at 1440 and 390 pixels wide with the Chrome, Edge or Chromium on this
computer (`DEIR_BROWSER` names another). For a long page it adds the first screen as a visitor sees it (`-first.png`) and parts. It warns when the page
is wider than the screen, or when the site answered with an error.
`deir shot --side <example.png> <design.png>` puts two pictures next to each other. The browser starts with an empty
profile: it has no logins, and it cannot open a phone or desktop app. For those, or with no browser, the agents ask you for a
screenshot.

**Design notes.** `.deir/design-notes.md` holds the design rules you approved for the project, one line each with its reason;
both agents read it first. Horus offers a line when you ask for the same kind of thing again, shows it to you, and writes it only
after your yes. Rejecting a design never writes a rule. The file is committed with the project, so your team gets it on their next pull. In a project with `git_exclude` it stays out of
git like Deir's other files: it is on that computer only.

The design holds only the build of the UI:

- **Planning goes on.** After G1 the architect writes the plan beside the designer; it waits for neither the design
  nor GD. G2 works as before.
- **The backend goes on.** The backend builder starts on the API and the data once the plan allows it. Until the
  design is ready (and GD approved where it applies), the guard refuses its Write and Edit calls on UI files: pages,
  components, templates and styles, listed in `design.ui_files` of `packages/core/data/dod.yaml`. The guard reads file
  names, so it does not see a file written by a shell command, or UI in plain code files such as Dart or Swift.
- **The UI waits.** `deir handoff` refuses a handoff to the frontend or mobile builder (desktop and game work is the
  frontend builder's) until all three steps hold, so Horus cannot send a visual change straight to one.

`deir feature status` says whether the design is ready, and the Stop hook says what waits for you and what goes on.
`deir gate` checks the design again in the Definition of Done, and the built pages (below). The rules are in `packages/core/data/dod.yaml`
(`design`). Hathor is the brand and visual identity designer: on request she writes `brand.md` (palette,
typefaces, logo direction, imagery) for Khepri to build on; she does not design pages.

### The built page against the design

After the build of an item with UI, and before the code review, `deir run next` sends QA to picture each changed page on
a desktop and a phone screen, into `.deir/features/<slug>/evidence/built/`. QA uses `deir shot`, or its own browser run when
the page needs a login, with a test account and made-up data. That turn is no review.

- **A new page, or a change whose reach is page or shared:** Bastet compares the pictures with the accepted design. A
  difference goes back to the builders. Two looks at most, a later change of the look included; then Deir asks you (an
  approval of kind `other`, ref `built-pages`). In chat: "approve built pages", or "موافق على الصفحة المبنية". Approve to accept
  the page as it is; reject to send it back to the builders, and the new pictures come to you. Your answer covers the pictures
  you were asked about: when the look changes after it, you are asked again.
- **A local change:** no critic. `deir run next` and `deir gate` name the pictures before and after, and Horus sends them to you.
- **No pictures:** QA writes `Built pages: not pictured: <reason>` in qa.md, the work goes on, and Deir says that the page was
  NOT REVIEWED.
- When a later fix changes the UI files, QA takes new pictures, and Bastet looks again only when they differ. The comparison is
  exact: a page that shows the time differs every time. Deir knows UI files by their name, so it does not see a look that
  changed in a plain code file; and when it does not know where the item's change starts, it says that it cannot see any.
- The pictures, and those of the design, never go in git: `.deir/.gitignore`, this clone's `.git/info/exclude` and the
  pre-commit check keep them out. Only their names and dates do, in the item's `pictures.json`. On another computer Deir says
  that the pictures are not there, or not known, the written verdicts stand, and nothing waits for them. Pictures that are in git
  from before are named by `deir gate` and `deir sync`, and never removed for you.
- `deir evidence add` refuses a command or a result with a password in it, and `deir gate` names each line of qa.md and of the text
  files in `evidence/` that shows one. Both know only the clear forms, such as `--password <value>`.
- `deir budget --feature <slug>` shows what the look at the built pages cost: what Bastet spent on the item after the first
  handoff to a UI builder. QA's time for the pictures is part of QA's own cost.

Items opened before this keep the checks they started with.

## New projects without code

`deir init --company northwind --project northwind-web --new` (or `status: new` in a workspace file) sets up a
project that has no code yet. No stack is detected:

- Declare it with `--stack "frontend=react,tailwind;backend=laravel"`, or
- leave it empty. Project config then says `stack: { proposed_by: architect }`, and the first step of the
  flow is Imhotep proposing a stack from the catalog (`deir stack catalog [<search>]`, or `GET /api/stacks`
  in the office; see [The stack catalog](projects.md#the-stack-catalog)) with `deir stack propose --stack "..." --note "..."`. That is an approval of
  kind `stack`: you answer in chat ("approve stack", "موافق على الستاك"), and deir writes the stack into
  `.deir/project.yaml` and re-renders the agents. Until then deir refuses to hand work to a builder.
- After the builders scaffold the code, `deir stack detect --merge` adds what the code shows (nothing is
  removed) and marks the project active.
- `deir stack set --stack "..."` writes a stack directly; it is for you at a terminal (it refuses agent
  sessions and the guard blocks it).

## How approvals work

You approve in the conversation, in your own words, from a terminal or from your phone (Claude Code remote).

1. Horus registers the gate (`deir approval request --kind G1 --feature <slug>`) and asks you.
2. You answer: `approve G2`, `موافق`, `تمام وافق`, `reject G1: needs a phone field`, or an approval id like `ap-3f9c1a`.
3. The UserPromptSubmit hook reads your prompt text (the model cannot write it) and records the decision
   with source `chat`. If several approvals are pending and you named none, it records nothing and tells
   Horus to ask which one. Questions ("should I approve?") never count.

To stop the work after a step, tell Horus ("stop after the spec", "وقف بعد الريسيرش"): he records it with
`deir feature pause --after <step>`. No handoff goes past that step until you approve its gate or run
`deir feature resume` yourself (agents cannot). While the work waits for you, at a requested gate or at your
pause, the Stop hook says so in one line ("<slug> waits for the human's approval on G1 (spec)") instead of
listing the whole Definition of Done; a written spec whose G1 is not requested yet gets the command to request it.

The dashboard (`deir office`) has Approve and Reject buttons (source `dashboard`; in server mode only
people whose role decides that kind of approval see and can use them: owners all kinds, admins all but
budget raises, approvers G1, G2 and GD). `deir approval decide`
exists for a human at a terminal (source `cli`); it refuses to run inside an agent session, and the guard
blocks agents from running it or from writing the state database `deir.db`, from reading or changing the address of a
[database server](database.md), and from writing `capabilities.lock.json`,
`.deir/capabilities.yaml` or the hook settings.

## What the guard and gates enforce

These rules hold in Claude Code. For an agent on Codex, see [Agents on Codex](projects.md#agents-on-codex).

- Blocked for agents in every project: `--no-verify`, changing `core.hooksPath`, approving a pull request,
  skill or plugin installs, `.env` reads, permission-bypass flags, recording approvals, re-locking
  skills, `deir user ...` (including `reset-link`) and `deir member ...` (which also refuse to run in an agent
  session), `deir budget set`, `deir stack set`, `deir guard set` and `deir project move`, reading or writing `DEIR_HOME/auth/`,
  writing `.deir/project.yaml` or `.deir/local.yaml` (also from a shell command) or the company files in `DEIR_HOME/companies/` and `DEIR_HOME/workspace/`, and
  connector (MCP) tools that send, post, pay or delete.
- The backend builder's Write and Edit calls on UI files while the design of its item is not ready (see "Design
  before code").
- Each project's own guard rules (see "Guard rules per project" below). By default: a merge, commit or push
  into main or master, force push, `git reset --hard`, discarding changes (`git checkout --`, `git restore`,
  `git clean -f`) and deploys.
- A handoff that would skip an unapproved G1, G2 or GD of the item's lane is refused (`deir handoff`; GD
  holds only the UI builders), and so is a handoff to a builder while a new project's stack waits for your
  approval, a handoff to a UI builder on an item that touches UI before its design, mockups and the critic's
  PASS exist, or one past a step you paused the work after.
- **A change to money, sign-in or permissions needs a full security review**, in every lane. `deir gate` reads what the item
  changed: the paths of its files, the lines added or removed, and the body of functions that protect, such as `authorize()` (`sensitive` in `packages/core/data/dod.yaml`). When it
  touches one of the three, `security.md` needs the line `Full review: read <every file Deir found> (code <version>)` above its
  verdict, in this form only: `deir feature base <slug>` prints it, and the findings go below it. Once the code changes, the
  review is done again. The review is of the change and what it touches, not of the whole project. Documents, translations (files that
  hold only texts), styles and tests (by file name, or a tests folder at the top of the repo, an app or a package) alone do not ask for it, and a word in the request alone only adds a note. What Deir
  cannot judge counts as sensitive too, and the gate says so: a start it does not know, code it cannot read, or a language it
  does not know. Only you can let one through, in your own terminal:
  `deir feature skip-review <slug> --reason "<why>"`. The reason stays with the item, and another sensitive file asks
  again. Items opened before this rule are left as they were.
- `deir gate` checks the Definition of Done (`packages/core/data/dod.yaml`, which a lane can narrow): the
  lane's gates approved, the design work of an item that touches UI (as above), `review.md`, `qa.md` and
  `security.md` ending in `Verdict: PASS`, a PASS test
  evidence row per required layer (backend, frontend, e2e, a11y, mobile, desktop, game, from the stack; the fix lane only
  for the affected layers), and `docs.md`. The Stop hooks print what is missing, unless the item waits for you.
  A repo with no test framework yet (none found in package.json, composer.json, pytest, Cargo, Go or a
  tests folder; or `tests: none` in `.deir/project.yaml`) passes on `build`, `lint` and `typecheck` rows
  instead: each PASS, or `N/A` when the project has no such check, at least one PASS. `qa.md` then lists
  the first tests to add. `tests: present` always asks for the suites.
- The pre-commit hook refuses a commit that would put a path or a settings file of this machine in git.
- The pre-push and pre-merge-commit hooks refuse to put a feature on main/master while its DoD fails.
  A feature is found by its branch (`deir/<slug>`) or a `Deir-Feature: <slug>` commit trailer.
- Budget: optional. Stop/SubagentStop hooks estimate spend from Claude Code transcripts into
  the ledger in `~/.deir/deir.db`, always, whatever the budget. See "Budgets" below.
- Skills: agents name capabilities; `capabilities.yaml` binds them to one skill or to several used together,
  per stack (template, then company, then project). `.deir/capabilities.lock.json` records, skill by skill,
  the reviewed reference and ref, a sha256 of a local skill folder and a static scan. A swap or an added skill
  is pending until you approve it; SessionStart warns when a reviewed skill changed. See "Capabilities with
  several skills" below.

## Guard rules per project

The PreToolUse hook refuses some git and shell commands for agents. Deir's defaults are generic; a team
sets its own in the `guard:` block of `.deir/project.yaml`, which only `deir guard set` writes (a human at a
terminal; agents are refused). Commit that file and everyone has the same rules: a teammate who pulls a change
gets it on the next tool call, with no command to run.

```yaml
guard:
  protected_branches: [develop, main]   # absent: main, master; [] protects none
  block: [stash, pr-merge]              # rules to switch on
  allow: [deploy]                       # rules to switch off
  extra:                                # the project's own refusals: a pattern on the command line
    - { pattern: '\bnpm\s+publish\b', why: 'publishing a package (the release job publishes)' }
```

A person can add rules for one computer with `deir guard set --local`. They go in a `guard:` block of
`.deir/local.yaml`, which git never gets, and hold in every worktree of the clone. They can only be stricter:
more protected branches, more rules switched on, more refusals. `--local --allow` works only on a rule this
computer switched on itself. An `allow` written there by hand, for a rule that the team or Deir's defaults keep on, has
no effect, and `deir guard show` says so. This is also true in a project where the team set nothing: to loosen a
default, use `deir guard set`, which writes the file the team can see.

| Rule | Default | What it refuses |
| --- | --- | --- |
| `force-push` | on | `git push --force`, `--force-with-lease`, `+refspec` |
| `reset-hard` | on | `git reset --hard` |
| `discard` | on | `git checkout --` / `.` / `-f`, `git restore` (not `--staged`), `git switch --discard-changes`, `git clean -f` |
| `deploy` | on | `wrangler deploy`, `vercel --prod`, `terraform apply`, `kubectl apply`, `fly deploy` and the like |
| `stash` | off | `git stash` (not `list` or `show`) |
| `pr-merge` | off | `gh pr merge`, `glab mr merge` |

A merge, commit or push into a protected branch is refused. The branch is the one checked out where the
command runs: the session's directory, a `cd <dir> &&`, `git -C <dir>`, or a variable the same line sets.
A push goes where its refspec says, or `@{push}` when it names none. What the guard cannot read from the
text is refused. A session started in a sibling worktree of the project follows the project's rules too.
`deir guard show` prints the rules in effect and who set each one (Deir's default, the team, this computer); the
project page in the dashboard shows the same, and a refusal names the file. A `guard:` block with a mistake (an
unknown rule, a pattern that does not compile) in either file makes the guard refuse every call until it is
fixed, and `deir sync` says so.

In a project that keeps `.deir/` out of git (`deir sync --git-exclude`), the rules stay on your computer, and
`deir guard show` says so. To share them, commit that one file: `git add -f .deir/project.yaml`. It also holds the
project's staff, stack and lanes. A teammate who already has a `.deir/project.yaml` of their own moves it away
before pulling.

Agents may read, diff and commit the two files. Every other shell command that names one is refused, and so is
one that removes or moves `.deir`. A script that an agent writes and then runs is not read by the guard, so review
changes to `.deir/project.yaml` in a pull request like any other rule of the team.

```sh
deir guard set --protect develop,main --block stash,pr-merge   # a team that merges everything by pull request
deir guard set --allow deploy                                   # agents may deploy here
deir guard set --reset                                          # back to Deir's defaults
deir guard set --local --protect staging --block stash          # stricter, on this computer only
deir guard set --local --reset                                  # remove this computer's own rules
```

## Budgets

An organization (in `company.yaml`) and a project (in the DEIR_HOME registry, else in `.deir/project.yaml`)
each have a budget:

```yaml
budget: { mode: unlimited }                                   # the default: nothing is ever blocked
budget: { mode: limited, monthly_usd: 200, daily_usd: 20 }    # daily_usd is optional
budget: { mode: unlimited, per_agent: { daily_usd: 5 } }      # per-agent caps are optional in both modes
```

- Spend is recorded in the ledger either way. `deir budget` shows today's and this month's spend and says
  "unlimited" when there is no cap; `GET /api/budget` in the office does the same.
- The hard stop applies only to a cap: the organization's or the project's monthly or daily cap, or an agent's
  cap. At a cap the PreToolUse hook blocks every tool call and registers one `budget` approval for that cap and
  period. When you approve it in chat ("approve budget"), the cap is raised by its own amount for that day or
  month, and work continues.
- A standalone project has only its own budget: no organization cap applies to it.
- You set budgets yourself: `deir budget set unlimited` or `deir budget set limited --monthly 200 --daily 20`
  (`--org <id>`, `--project <id>`, `--agent-daily <usd>`, `--agent-monthly <usd>`; `--project <id> --clear`
  removes a project's budget), a `budget:` in a workspace file, or the office (owners only). Agents cannot:
  the command refuses agent sessions and the guard blocks it and the files.
- **Each feature's cost.** Spend is linked to the feature the session works on when the hook runs: the one of its
  worktree or its session, else the project's active feature while that is not done; a sub-agent's spend goes to
  the same feature. The feature's page shows the cost in all, by agent and by day, and each card on the project
  page shows its total. `deir budget --feature <slug>` prints the same. Spend with no feature (from before Deir
  recorded it, or from work outside one) is shown as not linked to a feature, never shared out.
- **Costs recorded before the price fix.** `deir budget reprice --dry-run` shows what they come to at the right
  prices; `deir budget reprice` (a person at a terminal, once) corrects them. Each session's transcripts are read
  again up to where they were counted, what was recorded after the fix stays, and the rest is shared among the older
  rows of the same session and agent as before. Rows whose transcript is gone stay as recorded. On a laptop linked to a
  server it refuses, since the server keeps the costs it was sent.
- **A limit per feature.** Unlimited by default, or the most the whole feature may cost:
  `deir budget set limited --feature <slug> --max 10`, or **Set a limit** on its page (whoever may set the project's
  budget). At the limit, work on that feature stops and asks for a `budget` raise like any other cap; other
  features go on. Setting the limit again starts afresh, without the earlier raises.
- **How the cost is worked out.** From the tokens in the transcripts, at Anthropic's
  [list price](https://platform.claude.com/docs/en/about-claude/pricing) of each model, with cache reads, 5-minute and
  1-hour cache writes, fast mode, US-only inference and web searches at their own rates. It is an estimate of the
  API price, not your bill: a subscription is not charged per token. If you pay another price, set it in
  `company.yaml` per model family, in USD per million tokens (`prices: { opus: { input: 3.2, output: 16 } }`).
  The prices Deir itself used to write there (opus 5/25, sonnet 3/15, haiku 1/5) count as not set. Spend already
  recorded is not worked out again.
- The old `per_*_daily_*` keys from earlier v0 files are no longer read; `deir budget` notes them.
