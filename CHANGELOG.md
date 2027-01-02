# Changelog

Every notable change to Deir is recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- **A project's own skills work beside Deir's.** Where a project has skills for an area, its agents read those first and
  Deir's beside them, instead of only the project's. A project's conventions reach every role they concern, the designer and
  the design critic included. Choose per area, for a project or a whole organization, to use only one of the two
  (`skill_sources`). A project's own setting stays as it is.
- **Agents start with the skills that matter most.** At most three, by an order kept in a file (`skill-order.yaml`): your
  choice first (`agent_skills`), then the project's conventions, its skills for the agent's work, and the role's own list. Each role
  keeps one essential skill. The others are on call, each with when to read it. Skills that are equally important are
  reported for you to order, never picked by the alphabet.
- **Update a project in one step.** The Updates page shows the files that change, the skills to install with their sources
  and the skills no longer used, then does it all at once, with a backup first. A skill that is in git, that you
  edited or that you chose is never removed. A project set to Deir's skills only has a button to use its own again.
- **Every missing skill says why.** Stopped by the scan (with the file and line), made by its package, no longer in its
  source, closed to agents, not installed, or refused by you, on the Updates page and in `deir skills status`. Refuse one for
  a project with "I don't want it" or `deir skills decline`. Agents are never told they have a skill that is not there.
- **Arabic and Urdu pages start from the Arabic skill.** The designer must open it before drawing, the project's own first,
  and says so in the handoff. The design critic checks direction and Arabic type in the pictures, and sends the design
  back when the skill was not opened.
- **`deir skills compare`.** What each agent starts with now and after an update, with about how many tokens it takes, for
  one project or all of them. It changes nothing. A project it cannot read is named, and the others are still compared.
- **A full security review for money, sign-in and permissions.** When a change touches one of them, `deir gate` asks for a
  full review of that change, however small it is: one that names the files Deir found and is of the code as it is now. A
  protection that is removed or switched off, also from inside its own function, is found in every stack Deir supports; what Deir cannot read or does not know
  counts as sensitive. Only a person can let one through, with a reason that is kept
  (`deir feature skip-review`). Items opened before the update are not affected.
- **The built page against the design.** After the build of an item with UI, QA pictures the built pages on desktop and
  phone. For a new page, or a change that reaches a whole page or shared parts, the design critic compares them with the
  accepted design before the code review; two looks at most, then you decide about the pictures you are shown. A local change has
  no critic: you get the pictures before and after. With no pictures the work goes on, and you are told the page was not reviewed.
  `deir budget --feature` shows what the comparison cost. Items already open keep the checks they started with.
- **A way of working for new websites.** The `website-design` skill comes with Deir. The designer and the design critic must
  open it for a new website or a full redesign: one idea taken from the client, sections chosen by real content, one version,
  the home page first, and rules for motion, speed, search and keyboard use. It is not for apps, dashboards or small changes.
- **Designs are measured against published standards.** `deir shot` measures text sizes by kind of page (marketing, content,
  app), contrast, the size of targets, cut text, sideways scrolling, and Arabic letters and direction, with a script and no model. The critic
  gets a design only when nothing breaks a limit, and then judges the hierarchy, the clarity and the look. A product that
  exists is held against its own pages, and its type rules win over the sizes, once you said so:
  asked once per project, each with its own answer that you can change later. `deir design allow` opens one limit for a project. `docs/design-limits.md` names the sources.
- **Only the designer draws, and you see only what the critic accepted.** While a design is open, Deir refuses pages
  written by anyone else, in any folder and through the shell, and design skills loaded by the chief of staff. The critic's yes
  counts only for the pictures they saw: after any change they look again, and after three looks without a yes you decide.
  Until then the approval request and sending the pictures are refused. The designer picks the references and writes what
  came from whom; you are asked only for photos and missing facts. A new project has the designer and the critic from the start, before its stack is chosen. Items
  already open keep the checks they started with.
- **Every session knows the heavy lock from its start.** One line says to run heavy steps through `deir heavy run`, to stop
  the containers it started and to leave other sessions' alone. Before, a session learned it when the guard stopped it.
- **Containers a heavy run leaves running are named.** `docker compose up -d` frees the heavy lock while its containers still
  use memory. The next session to take the lock, and `deir heavy status`, now say whose containers run. Nobody waits for them.
- **Item pictures stay out of git.** Mockups, pictures, videos and traces of work items are ignored in every project, and
  the pre-commit check refuses new ones; `pictures.json` keeps their names and dates. A computer without them relies on the
  written verdicts. Pictures already in git are named, never removed.
- **No password in the evidence.** `deir evidence add` refuses a command or a result with a password in it, and `deir gate` names the
  lines of qa.md and the evidence files that show one.
- **A fix starts with the bug seen to happen.** The architect runs the bug, changes no code, and writes the steps and
  `Reproduced: yes` or `Reproduced: no` in plan.md; then QA writes the test that fails because of it, then the builder fixes.
  A bug that could not be reproduced stops there, and only your approval (G2, on a small fix too) lets it go on; one you gave before the plan said so does not count. A fix with
  no sensible test says why in plan.md (`No test: <reason>`). Fixes already open keep the checks they started with.
- **Reviews of this item's change only.** Deir writes down the branch and the commit an item's work started from as soon
  as it has a branch. `deir feature base` prints the `git diff` to read, with files not committed yet and new files, and
  the code reviewer, the security reviewer and QA use it instead of a fixed `git diff main...HEAD`. When Deir cannot
  tell where an older item started, it asks; `--set <branch>` keeps the answer. An empty change is an error, not a pass.
- **No PASS without a change to review.** Deir refuses a PASS of the code reviewer, the security reviewer or QA when nothing
  changed or it does not know where the work started, at the handoff and in the Definition of Done, on Claude Code and on
  Codex. It says why and how to go on (`deir feature base <slug> --set <branch or commit>`, then the review again). A FAIL still
  counts; a refused PASS is no review round; refused twice for the same reason, it stops and asks you. An accepted PASS stands
  after the merge, and older items that passed their gate keep it.
- **`deir agent run --question`.** An ordinary question to an agent on Codex: it writes nothing and counts as no review. A review
  with nothing to review no longer starts there, so it costs nothing.
- **The Work page.** One list of every work item across your organizations and projects, of every kind: features,
  fixes, docs changes and designs. It shows what waits for you, what is being built (its step, who works on it, its
  criteria passed so far, what it waits for, its cost) and what is done, with a kind choice that counts each kind, an
  organization and a project choice, and a search. Each row says its kind where kinds are mixed. Each item has its own
  page: its kind, its steps in its lane's words (a fix is reproduced, gets a failing test, then the fix), the acceptance
  criteria with the test and reviewer verdicts, why a criterion was sent back, each round, the brief and the plan, and
  its cost. The flow page stays, one click away. An organization's page has a Work tab with its own items, and a
  project's Features card links to its items on the Work page. Search results open an item's page. Links to the old
  `/features` addresses still work.
- **One approval for the criteria and the plan.** "Approve and start" on a draft records its pending G1 and G2, each as its
  own approval; the design gate stays apart. Before that, change, add or remove a criterion in place: it is written to
  the spec. A run that stopped after three failed rounds gets three more with one button. Both work in the laptop's office;
  a server shows them read only.
- **Change an item's kind before its build.** "Change" beside the kind on an item's page, or
  `deir feature kind <slug> <kind>` in a terminal, turns a feature into a fix (or docs, or a design) until the build
  starts (a docs item until its writer starts). The item starts again from the first step of the new kind's lane: its
  pending approvals are withdrawn, earlier approvals no longer count, and the drafts are set aside in the item's folder;
  the request, cost and history stay. The page says who set the kind: the person who typed `--kind` or said it in
  chat, or Horus. Saying "make it a fix" in chat does the same. Laptop only; agents cannot do it.
- **Withdrawn approvals.** An approval can now be withdrawn as well as approved or sent back: Deir closes it when
  the item it waits for starts again. It shows as "Withdrawn" on the item's page, on Approvals and in the
  communications feed, and counts as nobody's decision. The database moves older approvals over on its own
  (SQLite, Postgres and MySQL), and a synced server takes the new status from laptops.
- **Where a feature was started.** A feature asked for in a Claude Code session says so on its page and in the list.
- **Share criteria and plan text with the server.** A per-project switch, off by default. When it is on, a linked laptop
  also sends the text of each feature's criteria, brief and plan, and the reviewers' reasons; when it is off, the server
  gets the criteria ids, verdicts and rounds only, and says the text stays on the laptop.
- **An agent can run on Codex.** Choose Codex and one of its models for any agent except the chief of staff, on the Team page or with
  `deir agent edit <role> --tool codex --model <id>`. The chief of staff, or you with `deir agent run <agent> "<task>"`, gives it one
  task at a time; its events, handoff, tokens and cost are recorded like any other agent's, and your limits stop it before
  it starts. It works in Codex's own sandbox, with no network and no commits. Deir's guard does not check its steps there:
  see "Agents on Codex" in docs/projects.md. Agents you do not change stay on Claude Code.
- **Change the AI tool and model of any agent.** Every agent on the Team page shows the tool and model it runs on, and owners and
  admins edit them there, for built-in and custom agents. The window names the projects that get the change and the ones where an
  open session should be reopened. Updates of Deir keep your choice, and "Use Deir's default" goes back. An agent file can name its
  tool (`runtime`; Claude Code when left out). In a terminal: `deir agent edit <role> --tool <id> --model <id>`, or `--default`.
- **"Show all" in the search.** When more organizations, projects, features, sessions or agents match than the list
  shows, "Show all" opens the whole list of that kind (up to 100), with the mouse, the arrow keys or a tap. Escape goes back.
- **What each feature cost.** Every spend is now linked to the feature that was worked on, sub-agents included. The
  feature's page shows its cost in all, by agent and by day, the project page shows it on each card, and
  `deir budget --feature <slug>` prints it. Earlier spend is shown as not linked to a feature. A linked server gets
  the feature too, once it runs this version.
- **A limit per feature.** Unlimited by default, or the most the whole feature may cost, set on its page or with
  `deir budget set limited --feature <slug> --max <usd>` by whoever may set the project's budget. At the limit, work on
  that feature stops and asks for a raise, as with every other budget.
- **Guard rules a team shares, and stricter ones for one computer.** The `guard:` block of `.deir/project.yaml` is the
  team's: commit the file, and a teammate who pulls new rules has them on the next tool call. `deir guard set --local`
  adds rules for this computer in `.deir/local.yaml`, which git never gets and which holds in every worktree. They can
  only be stricter: more protected branches, more rules on, more refusals. `deir guard show`, the project page and each
  refusal say who set a rule: Deir's default, the team or this computer. Existing `guard:` blocks work as before.
- **Postgres or MySQL instead of SQLite, if you want one.** SQLite stays the default and nothing changes for it. For a
  team server, `deir data connect` (or `DEIR_DATABASE_URL` in a container) keeps Deir's state in a Postgres or MySQL
  database, and `deir data connect --copy` brings the rows of `deir.db` along, leaving the file as it was. The address
  is asked for, kept private to you, and out of the agents' reach. See [The database](docs/database.md).
- **Pin a model version and choose the effort of an agent.** Next to the AI tool, "Edit the agent", "Add an agent" and the
  summary of a custom agent now have a model list with each exact version (Opus 5.6, Opus 5.5, Fable 5.2, Sonnet 5.6, Haiku
  5.5) and an effort list (low to max, as the model allows). "Latest" stays the default and follows each new version;
  "Default" effort leaves it to the tool, so agents you do not touch run as before. Claude Code reads both from the agent's
  file; on Codex the effort goes with the run, for the models whose levels are known. In a terminal:
  `deir agent edit <role> --model claude-opus-5-5 --effort high`, `--model latest`, `--effort default`. Agent files and
  `roster.yaml` take a new `effort` field. Fable is in the model list too.
- **Pictures of a page: `deir shot <url|file>`.** At 1440 and 390 pixels wide, with the Chrome, Edge or Chromium already on
  the computer (Windows, macOS, Linux) and nothing to install. Long pages also come in readable parts, a page wider than the
  screen gives a warning, and `--side <example.png> <design.png>` puts two pictures next to each other. No browser, a page
  behind a login or a phone app: the agents ask you for a screenshot.
- **Design notes.** `.deir/design-notes.md` keeps the design rules you approved for a project, one line each. Khepri and Bastet
  read it first. A line is written only after you see it and say yes.
- **A project can name the languages of its screens** (`languages: { ui: [ar, en] }` in `.deir/project.yaml`), over its
  organization's.
- **A catalog skill can be installed without some of its files** (`omit`), with the license files of its source.

### Changed

- **The project page is in three tabs, each with its own address.** Overview keeps the project's address (what waits on
  you, the features board with the releases, the budget, the activity), Team adds `/team` (staffing and skills) and
  Settings adds `/settings` (stack, lanes, flows, repository, guard rules, server sync). Old links land on Overview, and the
  back button moves between tabs. The tabs show how many approvals wait on you, budget raises included, how many agents
  are on, and a dot when a choice waits in Settings.
- **The features board has wider stage columns** and scrolls inside its card both ways, with the stage names kept in
  view. What waits on you and the releases scroll inside their cards too, up to a most height, and fade at the edge
  while more is hidden. On a phone the lists run in the page and the board swipes a column at a time.
- **One clear choice per flow.** The flows are now a group of cards with a check on the chosen one and the recommended
  one marked: "Both together", "This repo's flow only" and "Deir's lane only" (still `merge`, `repo` and `deir` in
  `deir flow use`). A choice waits for Save, since saving renders the agents' files again, and Cancel goes back. The
  comparison of the two flows is open until a flow is chosen. `deir flow` and its explanation use the same names.
- **Leaving Settings with a flow choice not saved asks first.** Another tab, another page or the back button opens a
  dialog to stay or leave without saving; closing or reloading the window gets the browser's own question.
- **The Done column shows the last 10 items done**, newest first, with "Show all" for the rest and "Show fewer" to go back.
- **On a phone, "Waits on you here" shows the first 5 approvals**, with "Show all" for the rest. A computer keeps the
  card that scrolls.
- **The comparison of the two flows is in Arabic** in the Arabic dashboard. The project's API now also gives each line
  of the comparison and its reason as a stable key (`repo_facts`, `deir_facts`, `reason_key`) next to the English text,
  which `deir flow` prints as before.
- The lists of a choice (the AI tool, model and effort of an agent, a department, the agent to copy) open over the page
  instead of stretching the window they are in. They open upward when there is no room below and stay inside the window,
  on a phone too.
- The template's `company.yaml` no longer lists model prices: Deir knows the list price of each model. Prices you
  edited are kept; the ones Deir wrote there itself are replaced by the list prices.
- **Khepri designs like a designer and Bastet judges like one.** Khepri names the kind of work (a change, a new page, a new
  product), starts from real pages or an example you give and asks you when there is none, makes one version, looks at it on
  desktop and phone and fixes the weakest part. For a change, only what you asked for changes; other problems are written
  down. Bastet takes the pictures again and first answers whether this is professional work or looks AI-made, then lists the
  issues. The verdict has three grades: `ACCEPTED`, `ACCEPTED WITH CHANGES` and `REJECTED`, with two rounds at most.
- **What waits for your approval of the design (GD).** Every new page or product, in every lane, small fixes included. A
  change waits when it reaches a whole page or shared parts, and no longer when it is in one place (Khepri and Bastet must
  both say so). You get the pictures before and after either way.
- **`design.md` is shorter and the pictures lead.** Its headings follow the kind of work, mockups are rendered pictures (PNG, JPG
  or WebP; no longer SVG, HTML or PDF), and an existing page is pictured as it was. Designs that already passed stay passed.
  `deir gate --design` also names the design skills the agents work without.
- **The design agents load the skills their cards name.** Khepri: `impeccable` and the new `design-look`, which comes with Deir, and
  `arabic-rtl` for a right-to-left language. Bastet: `design-look`, `design-critique` and `accessibility-review`. A skill you
  chose yourself still loads first, and the other agents load what they did. `impeccable` is now installed without its
  scripts, hooks and make-several-versions guides, and `unslop` joins the catalog: install skills again to get them.

### Fixed

- **A skill install that was not saved no longer says "Installed".** With a branch and pull request, a commit git refused, or
  a branch it could not push, looked like a success, and the skills came back as new. Now it is a failure with git's reason and the way
  out, and the branch is not offered where git ignores the folders of the skills.
- **The design lane asks for the design.** It asked for a code review, QA and docs, which a design has none of, and never for the
  design itself.
- **The pre-commit privacy check blocks only what a commit adds.** It read whole files, so a path of your machine
  committed long ago refused every later change to that file. Now only the lines a commit adds or edits count, also
  after a rename or a merge with conflicts; `deir privacy check --all` still reads whole files. The shared heavy lock is
  matched by its own path, no longer by the folder it sits in. A refusal names the file, the line, the path and how
  to fix it. Line numbers are right in files that start with blank lines, and files between 1 and 2 MB, skipped before,
  are checked.
- A long file path in a project's activity, a long project name and a long budget pause reason no longer run past the
  card on a phone.
- **Spend is worked out at the right prices.** Each model has its own price (one price per tier made Opus 5.5 and
  5.6 too expensive and Fable too cheap), cache reads use the model's own rate, a cache write kept for an hour costs
  2x input instead of 1.25x, and fast mode, US-only inference and web searches count. A message whose lines arrive around
  a hook is counted once, with its final output. To correct the spend recorded before, run `deir budget reprice`
  once from your own terminal (`--dry-run` first shows the totals before and after): it prices each session's
  transcripts again and keeps rows whose transcript is gone. It refuses on a laptop linked to a server, which keeps
  the costs it was sent.
- Agents can no longer write, move or delete `.deir/project.yaml` or `.deir/local.yaml` with a shell command
  (a redirection, `sed -i`, `cp`, `rm -rf .deir` and the like). Reading, diffing and committing them still works. The file tools also
  refuse Deir's protected files when they are named in another letter case, through a link or with `..` in the path.
- Installing a skill no longer copies `node_modules` folders inside it, which the scan does not read.
- A design the critic sent back after the build no longer stops the handoff to the builders who fix it.

## 0.2.0 - 2026-12-24

After updating, open the dashboard's Updates page (or run `deir sync --all`) to bring the agent files of your projects
up to date. Node.js 24 or newer is required.

### Added

- **A Team page, and departments of your own.** The sidebar's Team page lists every department of an organization
  with its agents. Owners and admins add a department (English and Arabic names, a colour and an icon, each
  from a wide choice), switch a whole department on or off for the organization, and add custom
  agents to any department. A new department shows on the organization and project pages and has its own room in
  the office. A custom agent now needs a department; it has a small "custom" label, and any project can add it from
  its own page. In server mode, the page with the people of an organization is now called Members.
- **Add an agent without knowing the file format.** The window opens with four clear ways: step by step, copy an agent,
  upload a file (drop it there or choose it) or paste its text. Step by step asks five short questions, and your AI
  tool writes the instructions from the answers, or a ready template does, without AI. What the agent may do comes only
  from what you tick. You choose the AI tool from a searchable list, then its model, and can keep both as the
  organization's default. Every way ends on a summary in plain words before anything is added.
- **Find an organization fast, however many you have.** The Team and Members pages have an organization switcher at the
  end of the title's row: it shows the organization's name and agent count, and opens a list with a search box and the
  organizations you opened last on top. The sidebar lists the five you opened last, with "Show all" for the rest. Add
  project uses the same list.
- **See which projects are behind, and update them together.** After Deir itself is updated, Home shows an Updates card
  with how many projects have out-of-date agent files and how many are missing skills. Its page lists them by
  organization, with a search and an organization filter, and says what would change in each. Pick some or all, then
  update their agents: Deir copies the files it changes to `DEIR_HOME/backups/updates/` first, and names the projects
  where an open session should be reopened. Installing the missing skills is a separate button that shows every source
  and asks first. Owners and admins, at the computer; a phone shows the counts. In a terminal: `deir sync --all`,
  `deir sync --org <id>`, and `--dry-run` to only look.
- **Choose an organization's agents on its page.** Owners switch a department (Operations, say) or one agent on or
  off for every project there; an agent that is off in the organization is off in all its projects, and each
  project keeps its own choice for when it is back. Each agent shows how many projects it is in. On a project page,
  a department that is off in the organization is one line with a link there.
- **Nothing of your machine goes in git.** Agent files and skills call the CLI `deir` instead of the full node
  and script paths of your laptop, so a team can commit `.claude/`. A new pre-commit hook, and
  `deir privacy check [--all]`, refuse a commit that adds `.claude/settings.local.json`, `.deir/local.yaml` or the
  hook scripts, or that names your home folder, the clone's own path, `DEIR_HOME` or the Deir install.
- `.deir/local.yaml` holds the settings of one machine. `heavy_lock` moved there from `.deir/project.yaml`
  (the old place is still read, and the next save moves it).
- `deir sync` keeps `.claude/settings.local.json` out of git in every clone when no rule of the repo ignores it.
- Numbered acceptance criteria: spec.md (plan.md in the fix lane) lists each one as `- AC-1: <text>`, numbered from
  AC-1. `deir ac check` checks the format (exit 1 on a gap, a duplicate or a malformed line), `deir ac list` and
  `deir ac status` show them. `deir evidence add ... --ac AC-1,AC-2` records a test evidence row in qa.md tagged with
  the criteria it proves. The Definition of Done fails while a criterion has no passing tagged row
  ("AC-2 has no passing test") or a failing one. The full lane requires criteria (`dod: { acceptance: required }`),
  and features already in progress follow the rule too: with none, the Definition of Done says to add `- AC-1: <text>`
  lines to spec.md, `deir ac check` and the G1/G2 request say it earlier, and no builder can start on the feature. On
  the other lanes a spec with no criteria is checked as before. The product manager, architect, QA and builders are told to write and tag them.
- The runner: for an item whose spec has numbered criteria (in a project with a test framework), Deir drives the
  work from the plan to the merge as a loop and refuses handoffs that break it. QA writes a failing test per
  criterion before the build and records the files (`deir run tests`, hashed) and the failing runs
  (`deir evidence add --stage red`); the builders cannot start until every criterion has one. The handoff to review
  is refused while a criterion is not green or a test file QA wrote changed with no reason (`deir run edit`). The code
  reviewer and QA give PASS or FAIL per criterion (`- AC-2: FAIL: <reason>`); a FAIL goes straight back to the
  builders, and after 3 failed rounds the runner stops and waits for you (`deir run resume`, yours only).
  `deir run next` tells the chief of staff which agent goes next and why; `deir run status` shows each criterion.
  The Definition of Done asks for the passed round. Features already in progress follow the runner too: `deir run next`
  names the criteria that need a failing run first. The agents are told their part.
- **Custom agents.** Add your own agents to an organization from an agent file (Markdown with frontmatter: role,
  name, description, department, model tier, tools, disallowed tools, permission mode, capabilities). `deir agent
  add --file <f> | --stdin`, `deir agent copy <existing> <role> --name <Name>`, `deir agent list|show|remove`, and
  the Team page's Custom agents card (owners and admins).
  They render, pick skills and are guarded like the built-in agents. Only people create or change them: the CLI
  and the guard refuse agents.
- **Pages for synced projects on a server.** A project on a server shows what the linked laptops sent:
  its page (features by stage, approvals, spend, activity, and who synced it and when), each feature's flow, the Office floor and feed, and the sessions board with cost per session. Read
  only, with the organization's roles: only admins and owners approve or reject. When the server has its own
  clone too, the laptops' data is still what is shown, never mixed with the clone, and the project page and
  the sessions board say so. A project no laptop has synced keeps showing the server's clone.
- The sessions board on a server shows each linked laptop's heavy lock, read only: who holds it, since when and
  how many wait. A laptop never sends the command, and only sends the lock to servers that say they accept it.
- A linked laptop also sends each feature's agent states and gate states (never the notes), to servers that
  say they accept them; older servers get what they got before.
- `deir feature pause --after <step>` stops the work after a step until you approve its gate or run
  `deir feature resume` (yours only). Horus records it when you ask him to stop after a step.
- **Two more roles: approver and billing.** An approver decides the gates (G1, G2 and the design gate GD) and
  works on projects, but decides no budget raise, skill or release, and does not invite people or swap
  skills. Billing reads and sets budgets, nothing else. Both work for organizations and single projects, in
  invites, `deir member add --role` and the Members page, whose Roles card now shows the office's own rule table. Stored roles keep working.

### Changed

- The project page has no switch for the whole Marketing team: its agents are added and removed like any other.
  A closed room on the Office floor opens that department there, instead of switching the whole team on.
- Organization cards on the home page have one height and their projects scroll inside; with five organizations or
  more, a search shows above them. The skills list scrolls inside its card.
- **Engineering is two departments.** Engineering keeps the architect, the builders, the code reviewer and the tech
  writer; the new Quality & Operations has the QA tester, the security reviewer and devops. The team page, the office
  floor and the agents' roster show both. Every organization gets this with the update; names, models and who is on a
  project stay as they were, and a project that had switched Engineering on or off keeps that choice for both.
- Only owners approve budget raises. Admins could before; they still decide every other approval.
- A project role adds to the organization role: whatever either allows counts on that project.
- **Design before code.** Every change people can see, however small, goes through a design step and its
  critique before a UI builder starts. Khepri, a new UI and UX designer (role `ui-designer`), writes `design.md`
  with filled Layouts (desktop and phone per section), Type scale, Spacing, Colour, Components and states, Motion
  and RTL and Arabic text sections, plus at least one desktop and one phone mockup in the feature's `design/`
  folder (Figma frames exported, or static PNG, SVG or HTML mockups). Bastet reviews it against stated principles
  and ends `design-review.md` with a verdict. `deir handoff` refuses a handoff to a UI builder (frontend,
  mobile, desktop, game) until all of that exists, and the Definition of Done checks it too. `deir gate --design`
  shows what is missing.
- The design holds only the build of the UI: the architect plans beside the designer, and the backend builder
  works on the API once the plan allows it. Until the design is ready, the guard refuses the backend builder's
  file edits to pages, components, templates and styles (`design.ui_files` in `packages/core/data/dod.yaml`).
- A new gate, **GD**, for your approval of the design of a new page or section (full and design lanes, and a
  large fix or fast item). Horus requests it like G1 (`deir approval request --kind GD`) and you approve it in
  chat ("approve the design", "موافق على التصميم"). A small fix skips GD, not the design steps. It holds the UI builders,
  not the plan or the backend.
- The fix and fast lanes have design and design review steps for an item that touches UI (`--affects` names
  frontend, mobile, desktop or game, or no `--affects` on a project with UI).
- Hathor is now the brand and visual identity designer (role `visual-identity`, on request, writes `brand.md`)
  and no longer designs pages; Khepri holds `ui-designer`. The design critic's card lists the principles it
  reviews against and ends with a PASS or FAIL verdict. A roster override in `roster.yaml` keyed by
  `ui-designer` now applies to Khepri.
- Deir needs Node.js 24 or newer, and is tested on Node 24 and 26. Node 22 is no longer supported.

### Fixed

- Saving twice in a row from a window (two agents, say) no longer ends in "Something went wrong on this page".
- **Skills from very large repositories install.** Deir wrote a source's whole repository to disk to copy a few skill
  folders out of it, which failed on Windows when the repository had very long paths (vercel/next.js). It now writes
  only the skill folders. A failed install no longer leaves its partial download behind, and says why it failed.
- **Marketing agents come and go one by one.** Switching Marketing on brought in all seven, with no way to take one
  out. Each now has Remove and Add on the project page (`deir staff remove|add <role>`), so a project can keep only
  the content writer and the SEO specialist. With no marketing lead on, Horus writes their brief. The Marketing
  section on the project and organization pages is open from the start, like the others.
- **What a button did is now shown on top of the page.** Results and errors of actions (the team, flows, skills,
  approvals, budgets, sessions, sharing, notifications, members) come up as a message at the top of the screen,
  wherever the page is scrolled and above an open dialog. Before, they were written at the end of a card and were
  easy to miss. A problem with a form still shows beside the form.
- **A paired phone no longer shows buttons it cannot use.** Adding agents, switching teams, flows, skills and
  budgets, and adding projects stay on the computer; the phone says so in a short line instead of failing on a tap.
- When the work waits for you, at a requested G1 or G2 or after a step you paused it at, the Stop hook says so
  in one line instead of listing the whole Definition of Done. A written spec whose G1 is not requested yet
  gets the command to request it.

## 0.1.1 - 2026-12-23

### Added

- The Skills card names a tool the project's stack expects but lacks, such as Laravel Boost in a Laravel app,
  with the commands to add it and a copy button for each. Deir does not run them.
- **Install skills from the dashboard.** The project page's Skills card says how many skills are new or
  updated, and **Review and install** opens a panel (a bottom sheet on a phone) with each skill's source,
  version and agents. Save the install on a branch with a pull request (your checkout is left alone; works from
  a paired phone) or leave the changes in the repo. A repo that keeps Deir's files out of git installs in
  place only.
- The **Skills** page lists each project's skills, installed or waiting, with a filter, the same install
  panel, and per skill its capability, pinned version, content hash, scan and swap.

### Changed

- The Skills card shows a skill's whole name on a phone, and the installed skills right after an install.

### Fixed

- On a phone, the Office page's sessions bar keeps the **All sessions** tab whole and puts the "No open
  sessions" note on its own line under the tabs.
- When skills do not install, the dashboard says why: how many the scan stopped and what it found, and which
  come with Laravel Boost, instead of "Nothing was installed". **I read it: install** installs a skill the scan
  stopped, at the computer.
- A skill the scan stopped and a person then allowed in (**I read it: install**, or `--allow-flagged`) now loads
  into its agents from the start like the others, instead of showing "Not installed" on the Skills card.
- An install in a repository with no commit, no branch or no remote yet no longer hangs: the panel says why a
  branch and pull request are not offered, and installs in place.
- Agents load their installed skills from the start again after the catalog moves a capability to another
  skill or version: the skill shows **Update**, and installing it records your review.

## 0.1.0 - 2026-12-22

The first release.

### Added

- **Install it** from the repository (`npm ci && npm run build`, then `npm link` in `packages/cli`): the
  `deir` command with the office server and the dashboard (Node.js 22.13 or newer). The npm package comes later. `deir --version` prints the version. `deir service install` keeps the office
  running in the background, without admin rights, at `http://deir.localhost:4417` (or `https://deir.test` with
  `deir service domain`).
- **Run a team server with Docker.** A server-mode image (non-root, data on a `/data` volume, health check on
  `/api/health`) and a `compose.yaml` with Caddy for HTTPS. See "Run with Docker" in the README.
- **Your data in one database.** Events, approvals, sessions, features, releases, spend, preferences and
  accounts live in `DEIR_HOME/deir.db`, readable only by you. Older state files are imported on first use, or
  all at once with `deir data import [--dry-run]`; `deir data status` shows what is left.
- **Local or server mode.** Local: one person on their own computer, no login. Server: people sign in to a
  shared office. Screens that only make sense on a server are hidden in local mode.
- **Accounts and roles.** Setup creates the first owner. After that people join by invite only: an owner or an
  admin invites an email to an organization with a role (Team, Invite a person); the link works once and
  expires after 7 days. Roles are owner, admin, member and viewer, per organization and per project. The
  workspace owner can make a one-time password reset link on the Team page or with `deir user reset-link`.
- **Link a laptop to a server.** Make a one-time code on the server (Settings, Devices), then run
  `deir link <server-url>` on the laptop or use Settings, Server link. Sessions, features, events, approvals
  and spend go up (metadata only: never code, diffs, prompts or message text). An approval decided on the
  server reaches the laptop within seconds, and a laptop that was offline catches up when it is back. The
  laptop says it is online once a minute, so the online dot stays right. **Don't sync this project** on a
  project's page (or `deir project sync off`) keeps one project on the laptop. `deir link status` and
  `deir unlink` show and remove the link; Devices on the server can revoke a laptop at once.
- **The office on your phone.** `deir share` opens your local office on your phone with a QR code, over
  Tailscale (recommended) or your home network (`--lan`). `deir share --keep` shares whenever the office runs.
  A paired phone can approve or reject, search, read member lists and runtimes, and switch the language;
  settings that change the office stay on the computer. `deir share list` and `deir share revoke <id>` manage
  phones.
- **Install the dashboard as an app, with notifications.** Add it to your phone's or computer's home screen,
  and get a notification when an approval waits on you or an agent is blocked: from a server, or from your own
  laptop to a paired phone. A notification names only the project and the feature.
- **Search.** The header search finds organizations, projects, features, agents and sessions you can read
  (Ctrl+K, Cmd+K or `/`), in English and Arabic. An agent result opens the Office on that agent.
- **The Office floor.** Every agent at a desk, room by room, in 3D or 2D, light or dark. One tab per session
  shows who works in it, sub-agents show by role while they run, and a handed-off task walks to the next
  desk. An orange mark shows who waits on you; click it to reach the approval. After updating, run
  `deir sync` in each project to add the new hooks.
- **Sessions and the heavy lock.** Work sessions in their own git worktrees, and `deir chat <agent>` for a
  direct session. Sessions run in parallel; a heavy step (full tests, a build, Docker) runs one at a time
  (`deir heavy run|status|release`). The sessions board (Office, or `deir session board`) shows status, pull
  request, preview, cost and time per session.
- **Guard rules per project.** A `guard:` block in `.deir/project.yaml` sets the protected branches and which
  rules are on. `deir guard show` prints them, `deir guard set` changes them, and the project page shows them.
- **A repo's own flow.** A `.deir/flow.md` describes how one repo works and wins over the generic steps.
- **Project page.** Staffing by department with each agent's model and state, a Stack card with the runtime,
  frameworks, services and versions found in the code (`deir stack detect --merge`), and the guard rules.
- **Skills that agents really use.** Each agent preloads up to three of its installed skills. Ponytail
  (`lean-build`, `lean-review`) is on by default; caveman (`terse-output`) stays off until you run
  `deir cap on terse-output`. `deir cap off <capability>` keeps one off for a project.
- **Skills card on the project page.** What each agent loads from the start, installed or not yet, and
  switches for the optional skills (owner or admin, at the computer; read-only on a phone).
- **Communications.** Messages between agents, by time and type, with a timeline, swimlanes and a detail drawer.
- **Profile and language.** Your name, an initials avatar, English or Arabic, and the agents' persona.
- **Docs.** Install, overview, projects, sessions, skills, office, phone, share and reference pages under
  `docs/`, and a README in English and Arabic.

### Changed

- Node.js 22.13 or later is required. CI runs on Ubuntu, Windows and macOS with Node 22 and 24.
- Every agent runs on Claude by default; code review runs on a different model from the builders.
- The researcher, the tech writer and the QA tester are on in every project. With no test framework yet, QA
  runs the build, lint and type check and lists the tests to add.
- Home counts a feature as done when its pull request is merged or a shipped release holds it, and counts
  running sub-agents as working.

### Fixed

- A folder reached through a symlink (such as `/var` on macOS) or a Windows short name is recognised as the
  same project.
- The guard reads the command shapes sessions really use (`cd <dir> &&`, `git -C`, wrappers such as
  `timeout`, PowerShell `;`) and judges each git write by the branch it writes to.
- The sessions board only offers actions you are allowed to take.
- Mixed Arabic and English text, keyboard focus, dialogs, contrast, reduced motion, phone layouts and error
  pages.
