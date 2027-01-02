#!/usr/bin/env node
// deir: internal plumbing that agents and hooks call to record state and handoffs. Humans need it
// only for init and, if they like, a terminal view; approvals happen in the conversation.
import { err, out, UsageError } from './args.js';
import { acCommand, evidenceCommand } from './commands/ac.js';
import { runCommand } from './commands/run.js';
import { approvalCommand } from './commands/approval.js';
import { capCommand } from './commands/cap.js';
import { featureCommand, gateCommand, graphCommand, handoffCommand } from './commands/feature.js';
import { hookCommand } from './commands/hook.js';
import { initCommand, stackCommand, syncCommand } from './commands/init.js';
import { budgetCommand, githookCommand, githooksCommand, officeCommand, privacyCommand } from './commands/misc.js';
import { releaseCommand } from './commands/release.js';
import { memberCommand, userCommand } from './commands/auth.js';
import { workspaceCommand } from './commands/workspace.js';
import { projectCommand } from './commands/project.js';
import { skillsCommand } from './commands/skills.js';
import { flowCommand, staffCommand } from './commands/staff.js';
import { agentCommand } from './commands/agent.js';
import { serviceCommand } from './commands/service.js';
import { prefsCommand } from './commands/prefs.js';
import { chatCommand, sessionCommand } from './commands/session.js';
import { heavyCommand } from './commands/heavy.js';
import { dataCommand } from './commands/data.js';
import { guardCommand } from './commands/guard.js';
import { linkCommand, unlinkCommand } from './commands/link.js';
import { shareCommand } from './commands/share.js';
import { shotCommand } from './commands/shot.js';
import { designCommand } from './commands/design.js';
import { deirVersion } from '@deir/core';

const HELP = `deir: an AI company of agents (v0)

Set up
  deir init [--company <id>] --project <id> [--repo <path>] [--template software-company] [--new] [--all-agents]
            [--runtimes claude-code,codex,generic] [--stack "frontend=react;backend=laravel"] [--name <text>]
                                    no --company: a standalone project (no organization, its own budget only)
                                    --new: no code yet; the stack is --stack, or the architect proposes one
                                    --repo takes Windows (C:\\x, C:/x), WSL (/mnt/c/x), macOS and Linux paths
  deir --version                    the installed version
  deir sync                         re-render agents, skills, hooks and git hooks
  deir sync --all | --org <id> [--dry-run]   bring every project (or one organization's) up to date, with a backup first
  deir stack detect [--merge] [--repo <path>] | propose --stack "<layer=ids;...>" [--note <text>]
  deir stack catalog [<search>] [--layer <l>] [--popular] [--json]   every stack by layer, or a search
  deir stack set --stack "<layer=ids;...>"           humans at a terminal only
  deir workspace import <file.yaml> create or update organizations and projects (no network calls)
  deir project list [--json]        every project, with its organization or "(standalone)"
  deir project move [<project>] --org <id> | --none [--from <org> | --from-none]   humans at a terminal only
  deir project sync [on|off] [<project>] [--org <id> | --none]   show, or turn off/on, sending a project to the linked server
                                    on|off: humans at a terminal only

Work (called by agents and hooks)
  deir feature new "<title>" [--kind feature|fix|docs|design] [--lane <lane>] [--size small|large] [--affects backend,frontend]
  deir feature classify "<request>" | status [<slug>] | preview [<slug>] [<url> | --clear] | list
  deir feature pause --after <step> [--feature <slug>]   stop the work after a step until you resume it or approve its gate
  deir feature resume [--feature <slug>]               go on after a pause (humans only)
  deir feature kind [<slug>] feature|fix|docs|design   change the kind before the build starts; the item starts again
                                    on the new kind's lane (humans only)
  deir feature base [<slug>] [--set <branch>] [--json]   where the item's change starts, the git diff to review and the new files;
                                    --set names the branch it was made from, when Deir cannot tell
  deir handoff --feature <slug> --from <agent> --to <agent> [--files a,b] [--note text] [--status done|blocked|failed]
  deir gate [--feature <slug>]      Definition of Done of the item's lane (exit 1 when it fails)
  deir gate --design [--feature <slug>]   only the design work (design.md, mockups, the critic's verdict); records nothing
  deir shot <url|file> [--out <folder>] [--name <name>] [--view desktop|phone] [--json]   pictures of a page or a mockup,
                                    at 1440 and 390 pixels wide, with the browser on this computer (no logins)
  deir shot --side <example.png> <design.png> [--out <folder>] [--name <name>]   both pictures next to each other
  deir design allow [<limit> --reason "<why>" | <limit> --undo]   let this project go over a limit for what is measured on a design
                                    (heading, section, body, line, space, contrast, target, cut, scroll, arabic); humans at a terminal only, the reason is kept in project.yaml
  deir ac list|check|status [--feature <slug>] [--json] | ac check --file <path>
                                    the item's acceptance criteria ("- AC-1: <text>" in spec.md, plan.md in the fix lane);
                                    check: exit 1 on a bad format or none; status: exit 1 until each has a passing test
  deir evidence add --suite <s> --command <c> --result "PASS (...)" [--ac AC-1,AC-2] [--feature <slug>] | list [--json]
                                    a row of the qa.md test evidence table, tagged with the criteria it proves;
                                    --stage red --result "FAIL (...)": the failing run of new tests, before the build
  deir run status|next [--feature <slug>] [--json]   the runner: tests first, build until green, review per criterion,
                                    at most 3 failed rounds; next: which agent goes next and why
  deir run tests --files <a,b> | edit --file <path> --reason "<why>"   the test files written before the build; a
                                    recorded reason for changing one of them
  deir run resume [--feature <slug>]   go on after the runner stopped at its limit of failed rounds (humans only)
  deir approval request --kind G1|G2|GD|skill|budget|stack|release|marketing|other --title <text> [--feature <slug>]
  deir approval list [--pending]
  deir approval decide <id> approve|reject [--note]   humans at a terminal only
  deir release new <v> | add <v> <slug> | ship <v> [--marketing] | list
  deir cap list | add <cap> --skill <ref> --description <t> | swap <cap> --skill <ref> [--source <url>] [--ref <commit>] [--member <skill>]
           [--path <dir>] [--stack <id>] | add-skill <cap> <source>@<ref> --skill <name> | verify | lock
  deir cap on|off <capability>      switch an optional capability (such as lean-build) on or off; humans at a terminal only
  deir service install|uninstall|start|stop|restart|status   the office always on, per user, no admin
  deir service domain <name.test> [--https-port <n>] | --remove   optional local domain with https
  deir session start <feature> [--lane <l>] | list | board | close <feature> | cleanup <feature>   a work session in its own worktree
  deir heavy run [--no-wait] [--timeout <min>] -- <command>   a heavy step (full tests, build, Docker), one session at a time
  deir heavy status [--json] | release   who holds the heavy lock and who waits; release: humans only
  deir chat <agent> [--feature <slug>]   talk to one agent directly (deir chat ptah, deir chat backend)
  deir prefs [language <en|ar>] [persona <on|off>] [name "<your name>"]   how the agents talk to you, and your name
  deir staff [list] | enable|disable <department> | add|remove <role>   who works here (humans only to change)
  deir agent list | show <role> | format [--org <id> | --none]   custom agents of the organization (or standalone projects)
  deir agent add --file <agent.md> | --stdin [--replace] | copy <existing> <role> --name <Name> | remove <role>
  deir agent edit <role> [--tool <id>] [--model <id>|latest] [--effort <level>|default] | --default
                                    the AI tool, model and effort of any agent (built-in or custom)
                                    humans at a terminal only
  deir agent run <agent> [--feature <slug>] [--timeout <min>] [--question] ("<task>" | --file <task.md> | stdin)
                                    one task for an agent that runs on Codex; prints its answer
  deir guard [show] [--json]        the guard rules here: protected branches, blocked and allowed commands
  deir guard set [--local] [--protect develop,main | none] [--block stash,pr-merge] [--allow deploy] [--extra <regex> --why <t>] [--reset]
                                    humans at a terminal only; --local adds stricter rules for this computer (.deir/local.yaml)
  deir flow | flow use <feature|fix> <deir|repo|merge>   the repo's own flows next to Deir's, and your choice
  deir feature skip-review [<slug>] --reason "<why>"   let a change to money, sign-in or permissions through without its full
                                    security review; humans at a terminal only, the reason is kept
  deir skills install [--all] [--repo <path>]       the plan: every skill the staffed agents use, its source and ref
  deir skills install [--all] --yes [--allow-flagged a,b]   fetch, pin, scan, copy to .claude/skills (humans only)
  deir skills status [--all]                         installed skills, the missing ones with the reason, and any changed
  deir skills compare [--all] [--json]               per agent: the skills it starts with now, after an update and after an
                                                     install, with their size; changes nothing
  deir skills decline <skill>... [--undo]            you do not want a skill in this project; humans only
  deir skills find [--query a,b] | proposals [--all] search registries for this project's stack and roles
  deir skills accept <id> --cap <c> --skill <s> | reject <id> | sources [list|add <url>|remove <url>]   humans only
  deir budget [--json]              spend today and this month; budgets ("unlimited" unless capped)
  deir budget --feature <slug>      what one feature cost: in all, by agent and by day
  deir budget reprice [--dry-run]  correct, once, the costs recorded before the price fix; humans at a terminal only
                                    (agents: --dry-run)
  deir budget set --feature <slug> unlimited | limited --max <usd>
  deir budget set unlimited | limited --monthly <usd> [--daily <usd>] [--org <id>] [--project <id>] [--agent-daily <usd>]
                                    humans at a terminal only; a standalone project: --project <id> (no --org)
  deir data status [--json] | import [--dry-run] [--json]   the state database, and the one-time import of the
                                    old state files (kept as <name>.migrated-<date>); import: humans only
  deir data connect [--copy] | disconnect   keep the state in a Postgres or MySQL database instead of deir.db; the address
                                    is asked for, never an argument; --copy brings deir.db's rows along (humans only)
  deir graph [--feature <slug>] [--json|--mermaid] | githooks install [--force]
  deir privacy check [--all] [--json]   files and paths of this machine in the staged (or all tracked) files;
                                    the pre-commit hook runs it
  deir hook <event>                 Claude Code hooks (stdin JSON; exit 2 blocks)
  deir office [--port 4417]         local dashboard on 127.0.0.1 (per-run token, no login)
  deir office --mode server [--host 0.0.0.0] [--trust-proxy] [--origin https://office.example.com]
                                    logins, roles and a one-time setup link (env: DEIR_OFFICE_MODE, DEIR_OFFICE_HOST)

Link this laptop to a Deir server (humans at a terminal only, except status)
  deir link <server-url> [--name <device name>]   asks for the one-time code made on the server (Settings, Devices)
                                    https only (http for localhost); the code is never an argument
  deir link status [--json] | deir unlink

Open this office on your phone (humans at a terminal only)
  deir share [--lan] [--port 4419] [--address <ip>]   while it runs, open this office to your phone over Tailscale
                                    (--lan: the home network instead); scan the QR code to pair (one-time, 5 minutes)
  deir share --keep [--lan] [--port 4419] [--no-tailscale]   the office shares by itself whenever it runs
  deir share stop | list [--json] | revoke <id>   stop sharing, the paired phones, unpair one
  deir share tailscale [status|reset]   whether Deir may run your installed tailscale for a certificate (asked once)

Accounts (server mode; humans at a terminal only)
  deir user add --email <e> [--name <n>] [--workspace-owner] | list | passwd --email <e>
  deir user reset-link <email> [--base-url https://office.example.com]   single-use link, 30 minutes
  deir member add --org <id> --email <e> --role owner|admin|approver|billing|member|viewer | remove --org <id> --email <e> | list --org <id>
  deir member add --project <id> [--org <id>] --email <e> --role ... | remove --project <id> ... | list --project <id>
                                    a role on one project; the only way besides the workspace owner into a standalone one`;

type Handler = (argv: string[]) => number | Promise<number>;

const COMMANDS: Record<string, Handler> = {
  init: initCommand,
  sync: syncCommand,
  stack: stackCommand,
  feature: featureCommand,
  handoff: handoffCommand,
  gate: gateCommand,
  ac: acCommand,
  evidence: evidenceCommand,
  run: runCommand,
  approval: approvalCommand,
  release: releaseCommand,
  cap: capCommand,
  budget: budgetCommand,
  graph: graphCommand,
  githooks: githooksCommand,
  githook: githookCommand,
  privacy: privacyCommand,
  hook: hookCommand,
  office: officeCommand,
  user: userCommand,
  member: memberCommand,
  workspace: workspaceCommand,
  project: projectCommand,
  skills: skillsCommand,
  staff: staffCommand,
  agent: agentCommand,
  flow: flowCommand,
  service: serviceCommand,
  prefs: prefsCommand,
  session: sessionCommand,
  chat: chatCommand,
  heavy: heavyCommand,
  data: dataCommand,
  guard: guardCommand,
  link: linkCommand,
  unlink: unlinkCommand,
  share: shareCommand,
  shot: shotCommand,
  design: designCommand,
};

async function main(argv: string[]): Promise<number> {
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h') {
    out(HELP);
    return 0;
  }
  if (cmd === '--version' || cmd === '-v' || cmd === 'version') {
    out(deirVersion());
    return 0;
  }
  const handler = COMMANDS[cmd];
  if (!handler) {
    err(`unknown command "${cmd}"`, '', HELP);
    return 64;
  }
  try {
    return await handler(rest);
  } catch (e) {
    if (e instanceof UsageError) {
      err(`deir ${cmd}: ${e.message}`);
      return 64;
    }
    err(`deir ${cmd}: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

// A closed pipe (for example "deir graph | head") is not an error.
process.stdout.on('error', (e: NodeJS.ErrnoException) => {
  if (e.code === 'EPIPE') process.exit(process.exitCode ?? 0);
  throw e;
});

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (e: unknown) => {
    err(String(e));
    process.exitCode = 1;
  },
);
