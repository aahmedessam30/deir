// PreToolUse guard. Pure rules: given a tool call, return why it is blocked, or null. The hook turns a
// reason into exit code 2 with the reason on stderr. Same rules on Windows, macOS and Linux, for the
// Bash and PowerShell tools, the file tools, and connector (MCP) tools.
import fs from 'node:fs';
import path from 'node:path';
import { DATABASE_CHOICE_FILE } from './db/choice.js';
import { deirHome, findProjectRoot, PROTECTED_BASENAMES } from './paths.js';
import { asRecord, asString } from './util/coerce.js';
import { checkGitTarget, type BranchResolver } from './git-target.js';
import { writesRuleFile } from './guard-files.js';
import { realPath } from './ospath.js';
import { DEFAULT_POLICY, GUARD_RULE_IDS, GUARD_RULES, sourceText, protectedRuleText, type GuardPolicy, type GuardRuleId } from './guard-config.js';

const SEP = String.raw`[\s;&|()]`;

interface CommandRule {
  why: string;
  test: (command: string) => boolean;
}

const re = (why: string, pattern: RegExp): CommandRule => ({ why, test: (c) => pattern.test(c) });

/** `git`, its global options (`-C dir`, `-c k=v`, `--no-pager`), then the verb that follows. */
const GIT = String.raw`\bgit(?:\.exe)?(?:\s+(?:-[Cc]\s+\S+|--[\w-]+(?:=\S+)?))*\s+`;
const git = (rest: string) => new RegExp(GIT + rest, 'i');
const DEIR = String.raw`(?:\bdeir|main\.js)["']?(?:\s+-{1,2}[\w-]*(?:=\S+)?)*\s+`;

const GUARD_SET = new RegExp(DEIR + String.raw`guard\s+set\b`, 'i');
const SKIP_REVIEW = new RegExp(DEIR + String.raw`feature\s+skip-review\b`, 'i');
const TYPE_ALLOW = new RegExp(DEIR + String.raw`design\s+allow\s+\S`, 'i');
/** Quotes do not hide a command: `deir guard "set"`. */
const quotedToo = (pattern: RegExp) => (c: string) => pattern.test(c) || pattern.test(c.replace(/["'`\\]/g, ''));

/** The configurable rules (GUARD_RULES): each project switches them on or off in its guard: block, and .deir/local.yaml switches more on. */
export const CONFIGURABLE_RULES: Record<GuardRuleId, readonly RegExp[]> = {
  'force-push': [/git\s+push\b[^;&|\n]*?(?:\s--force(?:-with-lease)?\b|\s-f(?=\s|$)|\s\+\S)/i],
  'reset-hard': [git(String.raw`reset\b[^;&|\n]*--hard\b`)],
  discard: [
    git(String.raw`checkout\b[^;&|\n]*\s(?:--(?=\s|$)|\.(?=\s|$)|-f\b|--force\b)`),
    git(String.raw`switch\b[^;&|\n]*\s(?:-f\b|--force\b|--discard-changes\b)`),
    git(String.raw`restore\b(?![^;&|\n]*(?:--staged|\s-S)\b)`),
    git(String.raw`clean\b[^;&|\n]*\s-[a-zA-Z]*f`),
  ],
  deploy: [
    /(?:\bwrangler\s+(?:deploy|publish)\b|\bvercel\b[^;&|\n]*--prod\b|\bterraform\s+(?:apply|destroy)\b|\bkubectl\s+(?:apply|delete)\b|\bmigrate\b[^;&|\n]*--force\b|\beas\s+submit\b|\bfly\s+deploy\b|\bnetlify\s+deploy\b[^;&|\n]*--prod\b)/i,
  ],
  stash: [git(String.raw`stash\b(?!\s+(?:list|show)\b)`)],
  'pr-merge': [/\bgh\s+pr\s+merge\b|\bglab\s+mr\s+merge\b/i],
};

/** Deir's own rules: they protect its approvals, secrets and settings, and apply in every project. */
export const COMMAND_RULES: readonly CommandRule[] = [
  re('skipping git hooks (--no-verify)', /\bgit\b[^;&|\n]*\s--no-verify\b|\bgit\s+commit\b[^;&|\n]*\s-(?!-)[a-zA-Z]*n[a-zA-Z]*(?=\s|$)/i),
  re('changing where git hooks live (core.hooksPath)', /core\.hooksPath/i),
  re('approving a pull request (reviews go in review.md; the human approves)', /\bgh\s+pr\s+review\b[^;&|\n]*--approve/i),
  re('installing a skill or plugin (ask for it with "deir cap swap"; the human approves)', /(?:\bskills(?:@[\w.-]+)?\s+add\b|\bplugin\s+(?:install|marketplace\s+add)\b|\bimpeccable\s+install\b|\/plugin\s+install\b|\blibrary-skills\s+install\b)/i),
  re('recording a human decision (the human answers in chat or on the dashboard)', /\bapprovals?\s+decide\b/i),
  re('re-locking reviewed skills (only the human runs "deir cap lock")', /\bcap\s+lock\b/i),
  re('switching optional skills on or off (only the human runs "deir cap on|off")', new RegExp(DEIR + String.raw`cap\s+(?:on|off)\b`, 'i')),
  re('installing skills (the human runs "deir skills install --yes" in their own terminal after reading the plan)', new RegExp(DEIR + String.raw`skills\s+install\b[^;&|\n]*\s--yes\b`, 'i')),
  re('changing the skill sources, or accepting or refusing a skill (the human decides)', new RegExp(DEIR + String.raw`skills\s+(?:sources\s+(?:add|remove|rm)|accept|reject|decline)\b`, 'i')),
  re('managing Deir accounts or members (a human runs "deir user" and "deir member" in their own terminal)', new RegExp(DEIR + String.raw`(?:user|member)s?\s+(?:add|list|ls|passwd|password|remove|rm|del|delete|reset-link|reset|profile|sessions?|revoke)\b`, 'i')),
  re('changing a budget or setting a stack (the human decides: "deir budget set" and "deir stack set" are theirs; agents use "deir stack propose")', new RegExp(DEIR + String.raw`(?:budget|stack)\s+set\b`, 'i')),
  re('resuming paused work (the human runs "deir feature resume" in their own terminal, or approves the gate)', new RegExp(DEIR + String.raw`feature\s+resume\b`, 'i')),
  { why: 'letting a sensitive change through without its full security review (only the human, in their own terminal)', test: quotedToo(SKIP_REVIEW) },
  { why: 'letting this project go over a limit for what is measured on a design (only the owner, in their own terminal)', test: quotedToo(TYPE_ALLOW) },
  re('changing the kind of a work item (the human says it in chat, uses the item\'s page, or runs "deir feature kind" in their own terminal)', new RegExp(DEIR + String.raw`feature\s+kind\b`, 'i')),
  re('resuming a runner that stopped at its limit of failed rounds (the human runs "deir run resume" in their own terminal)', new RegExp(DEIR + String.raw`run\s+resume\b`, 'i')),
  { why: 'changing the guard rules (the human runs "deir guard set" in their own terminal)', test: quotedToo(GUARD_SET) },
  re('changing who works on a project or which flow it follows (the human runs "deir staff" and "deir flow use", uses the dashboard, or says it in chat)', new RegExp(DEIR + String.raw`(?:staff\s+(?:enable|disable|reset|add|remove)|flow\s+use)\b`, 'i')),
  re('creating or changing custom agents (a human runs "deir agent add|copy|edit|remove" in their own terminal, or uses the organization page)', new RegExp(DEIR + String.raw`agents?\s+(?!(?:list|ls|show|format|run)(?=\s|$|[|;&]))\S`, 'i')),
  re('moving a project between organizations (the human runs "deir project move" in their own terminal)', new RegExp(DEIR + String.raw`projects?\s+(?:move|mv)\b`, 'i')),
  re('turning a project\'s sync with the server off or on (the human runs "deir project sync" in their own terminal)', new RegExp(DEIR + String.raw`projects?\s+sync\b[^|;&\n]*\s(?:on|off)(?=\s|$|[|;&])`, 'i')),
  re('linking this laptop to a server or unlinking it (the human runs "deir link" and "deir unlink" in their own terminal)', new RegExp(DEIR + String.raw`(?:link\s+(?!status\b)\S|unlink\b)`, 'i')),
  re('opening the office on a phone or managing paired phones (the human runs "deir share" in their own terminal)', new RegExp(DEIR + String.raw`share\b`, 'i')),
  re("touching the key of this laptop's server link (DEIR_HOME/link.key)", /(?:^|[\s"'=/\\])link\.key\b/i),
  re("touching the phone share's keys and state (DEIR_HOME/share)", /(?:\.deir|DEIR_HOME\}?)[/\\]share\b|(?:^|[\s"'=/\\])share[/\\]tls\b/i),
  re('touching the custom agent files (DEIR_HOME/.../agents; a human runs "deir agent")', /(?:\.deir|DEIR_HOME\}?)[/\\](?:companies[/\\][^/\\\s"']+|workspace)[/\\]agents(?:[/\\]|\b)/i),
  re('touching Deir login data (DEIR_HOME/auth)', /(?:\.deir|DEIR_HOME\}?)[/\\]auth\b|(?:^|[\s"'=/\\])auth[/\\](?:users|sessions|members|resets)\.json\b/i),
  { why: 'reading .env secrets', test: (c) => /(?:^|[\s"'=<>/\\:(])\.env(?:\.(?!example\b)[\w-]+)?(?=$|[\s"';|&)>])/i.test(c) },
  re('skipping permission checks', /--dangerously-(?:skip-permissions|bypass-[\w-]+)\b|\bbypassPermissions\b|\bcodex\b[^;&|\n]*\s--(?:yolo|sandbox[\s=]+danger-full-access)\b/),
  re('touching the approvals log, the spend ledger or the skills lock (use the deir CLI)', /\b(?:approvals\.jsonl|ledger\.jsonl|capabilities\.lock\.json|skills\.lock\.json)\b/i),
  re("touching Deir's database (DEIR_HOME/deir.db: approvals, spend, events; use the deir CLI)", /\bdeir\.db\b/i),
  re('touching the address and password of Deir\'s database server (DEIR_HOME/deir-database.json, DEIR_DATABASE_URL)', /\bdeir-database\.json\b|\bDEIR_DATABASE_URL\b/i),
  re('changing which database Deir uses (the human runs "deir data connect" and "deir data disconnect" in their own terminal)', new RegExp(DEIR + String.raw`data\s+(?:connect|disconnect)\b`, 'i')),
  re('changing the hook settings', /\.claude[/\\]settings(?:\.local)?\.json/i),
];

/** Starting an agent that runs on another AI tool: the chief of staff's step, like starting a subagent. */
const AGENT_RUN = new RegExp(DEIR + String.raw`agents?\s+run\b`, 'i');
export const startsAgent = (command: string): boolean => AGENT_RUN.test(command);

const RULE_FILES = '.deir/project.yaml and .deir/local.yaml';
/** `git clean -x` and `git stash --all` take ignored files with them. */
const REMOVES_IGNORED = [git(String.raw`clean\b(?![^;&|\n]*\s(?:-[a-z]*n|--dry-run))[^;&|\n]*\s-[a-z]*x`), git(String.raw`stash\b[^;&|\n]*\s(?:-[a-z]*a|--all\b)`)];
const hasLocalRules = (policy: GuardPolicy): boolean =>
  [...policy.sources.branches.values(), ...policy.sources.rules.values(), ...policy.extra.map((e) => e.source)].includes('local');

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Why a shell command is blocked, or null: Deir's own rules, then the project's configurable rules, a push
 * that names a protected branch, and the project's extra rules. The git target check is checkGitTarget.
 */
export function checkCommand(command: string, policy: GuardPolicy = DEFAULT_POLICY, at: { cwd?: string; tool?: string } = {}): string | null {
  for (const r of COMMAND_RULES) if (r.test(command)) return r.why;
  if (writesRuleFile(command, at)) return `changing a file that holds the guard rules (${RULE_FILES}; reading it with cat, grep or git is fine)`;
  if (hasLocalRules(policy) && REMOVES_IGNORED.some((p) => p.test(command))) return "removing the files git ignores, this computer's guard rules (.deir/local.yaml) among them";
  for (const id of GUARD_RULE_IDS) {
    if (policy.rules.has(id) && CONFIGURABLE_RULES[id].some((p) => p.test(command))) return `${GUARD_RULES[id].label} (guard rule ${id}; ${sourceText(policy.sources.rules.get(id) ?? 'default')})`;
  }
  if (policy.protectedBranches.length) {
    const names = policy.protectedBranches.map(escapeRe).join('|');
    const named = new RegExp(String.raw`git\s+push\b[^;&|\n]*?(?:\s|:|\+|refs/heads/)(${names})(?=$|${SEP})`, 'i').exec(command);
    if (named) return `pushing to a protected branch (rule: ${protectedRuleText(policy, policy.protectedBranches.find((b) => b.toLowerCase() === named[1]?.toLowerCase()))})`;
  }
  for (const e of policy.extra) if (e.pattern.test(command)) return `${e.why} (${e.source === 'local' ? "this computer's" : "the project's"} own guard rule; ${sourceText(e.source)})`;
  return null;
}

/** True for .env files (not .env.example). */
export function isSecretPath(p: string): boolean {
  if (!p) return false;
  const base = path.basename(p.replace(/\\/g, '/')).toLowerCase();
  if (base.endsWith('.env.example')) return false;
  return base === '.env' || base.startsWith('.env.') || base.endsWith('.env');
}

/** True for files only deir may write: logs, lock, project config, capability overrides, company files, hook settings, git hooks. */
export function isProtectedPath(p: string): boolean {
  if (!p) return false;
  // As the disk reads it: any letter case, `x/../`, and on Windows trailing dots or spaces and `file::$DATA`.
  const norm = path.posix.normalize(p.replace(/\\/g, '/').toLowerCase()).replace(/(?<=[^/:]):[^/]*$/, '').replace(/(?<=[^/. ])[. ]+(?=\/|$)/g, '');
  const base = path.posix.basename(norm);
  if ((PROTECTED_BASENAMES as readonly string[]).includes(base)) return true;
  if (/(?:^|\/)\.deir\/(?:capabilities|project|local)\.yaml$/.test(norm)) return true;
  // DEIR_HOME company files: budgets, roster, project registry (DEIR_HOME is ~/.deir by default).
  if (/(?:^|\/)\.deir\/companies\/[^/]+\/(?:company|projects|roster|capabilities|departments)\.yaml$/.test(norm)) return true;
  // The workspace scope of standalone projects: same files, DEIR_HOME/workspace/.
  if (/(?:^|\/)\.deir\/workspace\/(?:company|projects|roster|capabilities|departments)\.yaml$/.test(norm)) return true;
  // Custom agent files of an organization or of the workspace: only a human adds or changes an agent.
  if (/(?:^|\/)\.deir\/(?:companies\/[^/]+|workspace)\/agents\/[^/]+$/.test(norm)) return true;
  if (/(?:^|\/)\.deir\/githooks\//.test(norm)) return true;
  return /(?:^|\/)\.claude\/settings(?:\.local)?\.json$/.test(norm);
}

/** True for Deir's login data: DEIR_HOME/auth/ (users, members, sessions). */
export function isAuthPath(p: string): boolean {
  if (!p) return false;
  const norm = p.replace(/\\/g, '/');
  return /(?:^|\/)\.deir\/auth(?:\/|$)/.test(norm) || /(?:^|\/)auth\/(?:users|sessions|members|resets)\.json$/.test(norm);
}

/** True for the phone share's keys and state: DEIR_HOME/share/ (its certificate authority key above all). */
export function isSharePath(p: string): boolean {
  if (!p) return false;
  const norm = p.replace(/\\/g, '/');
  return /(?:^|\/)\.deir\/share(?:\/|$)/.test(norm) || /(?:^|\/)share\/tls\/[^/]+\.(?:pem|crt)$/.test(norm);
}

/** True for the file with the address and password of Deir's database server. */
export function isDatabaseChoicePath(p: string): boolean {
  return path.posix.basename(p.replace(/\\/g, '/')).toLowerCase() === DATABASE_CHOICE_FILE;
}

/** True when a search would read that file: it names it, or it searches the whole DEIR_HOME that holds one. */
function searchesDatabaseChoice(p: string, glob: string): boolean {
  if (isDatabaseChoicePath(p) || isDatabaseChoicePath(glob)) return true;
  return !!p && path.resolve(p) === path.resolve(deirHome()) && fs.existsSync(path.join(deirHome(), DATABASE_CHOICE_FILE));
}

// Connector tools that act outside the repo in the human's name. Agents draft; the human sends.
const MCP_ACTION =
  /(?:^|_)(send|reply|forward|post|publish|schedule|tweet|share|invite|write|create_?(?:campaign|contact|deal|invoice|charge|payment|post|event|envelope)|update_?(?:contact|deal|campaign)|delete|charge|pay|refund|sign|submit|merge|approve)(?:_|$)/i;

const COMMAND_TOOLS = new Set(['Bash', 'PowerShell']);
const FILE_TOOLS = new Set(['Read', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const WRITE_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);

/**
 * Why a tool call (Claude Code PreToolUse input) is blocked, or null. A shell command also gets the
 * target-branch check: merge, commit and push are refused only when they write develop or main.
 */
export function decideToolCall(
  input: unknown,
  opts: { branchAt?: BranchResolver; pushBranchAt?: BranchResolver; policy?: GuardPolicy } = {},
): string | null {
  const policy = opts.policy ?? DEFAULT_POLICY;
  const r = asRecord(input);
  const tool = asString(r.tool_name);
  const ti = asRecord(r.tool_input);
  if (COMMAND_TOOLS.has(tool)) {
    const command = asString(ti.command);
    return checkCommand(command, policy, { cwd: asString(r.cwd), tool }) ?? checkGitTarget(command, { cwd: asString(r.cwd) || process.cwd(), tool, branchAt: opts.branchAt, pushBranchAt: opts.pushBranchAt, policy });
  }
  const fp = asString(ti.file_path) || asString(ti.notebook_path);
  if (FILE_TOOLS.has(tool) && isSecretPath(fp)) return 'reading or editing .env secrets';
  if (FILE_TOOLS.has(tool) && isAuthPath(fp)) return 'reading or writing Deir login data (DEIR_HOME/auth)';
  if ((tool === 'Grep' || tool === 'Glob') && isAuthPath(asString(ti.path))) return 'reading Deir login data (DEIR_HOME/auth)';
  if (FILE_TOOLS.has(tool) && isSharePath(fp)) return "reading or writing the phone share's keys and state (DEIR_HOME/share)";
  if ((tool === 'Grep' || tool === 'Glob') && isSharePath(asString(ti.path))) return "reading the phone share's keys and state (DEIR_HOME/share)";
  if (FILE_TOOLS.has(tool) && isDatabaseChoicePath(fp)) return "reading or writing the address and password of Deir's database server (DEIR_HOME/deir-database.json)";
  if ((tool === 'Grep' || tool === 'Glob') && searchesDatabaseChoice(asString(ti.path), asString(ti.glob))) return "reading the address and password of Deir's database server (DEIR_HOME/deir-database.json)";
  // The path as given, and the file it really is (through a link or a path relative to the session).
  if (WRITE_TOOLS.has(tool) && fp && (isProtectedPath(fp) || isProtectedPath(realPath(path.resolve(asString(r.cwd) || process.cwd(), fp))))) return 'writing a file only deir writes (approvals, ledger, skills lock, project config and guard rules, settings of this computer, capability overrides, company budgets, custom agent files, hook settings)';
  if ((tool === 'Grep' || tool === 'Glob') && isSecretPath(asString(ti.path))) return 'reading .env secrets';
  if (tool.startsWith('mcp__')) {
    const action = (tool.split('__').pop() ?? '').replace(/([a-z0-9])([A-Z])/g, '$1_$2');
    if (MCP_ACTION.test(action)) return `using a connector tool that acts outside the repo (${action}); agents only draft`;
  }
  return null;
}

/**
 * The guard applies to Deir work: a session inside a repo with .deir/project.yaml, or everywhere when
 * DEIR_GUARD=always.
 */
export function guardInScope(cwd: string, env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.DEIR_GUARD === 'always') return true;
  // findProjectRoot walks up, then tries the main checkout of a git worktree: a session started in a
  // sibling worktree of a Deir project is guarded like one started at its root.
  return findProjectRoot(cwd) !== null;
}
