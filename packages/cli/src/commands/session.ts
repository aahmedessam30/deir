// deir session start <feature> [--lane <l>] [--path <dir>] [--base <ref>] [--no-open]   a work session in its own worktree
// deir session list [--json] | board [--json] | close <feature> [--force] | cleanup <feature>
//
// Work sessions start at once, as many as the human wants: only the heavy step (a full test run, a build,
// Docker) waits, for the heavy lock ("deir heavy run").
// deir chat <agent> [--feature <slug>]                                                    one agent as the main session
//
// A plain `claude` in the project is Horus (the main session). A work session runs in a git worktree on
// the feature's branch: Deir renders the agents there and the worktree shares the main clone's .deir, so
// the office and Horus see it. `deir chat ptah` (or `deir chat backend`) opens Claude Code with that agent
// as the main thread, recorded as a direct session.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { renderRuntimes } from '@deir/adapters';
import {
  addWorktree, agentTool, buildSessionBoard, cleanupFeatureSession, createFeature, currentBranch, recordNewBranch, laneFor, listFeatures,
  listSessions, listWorktrees, loadContext, loadFeature, registerWorktree, resolveAgent, roleTitle,
  installedSkillPaths, readGitExclude, settleSessionBoard, unregisterWorktree, updateGitExclude, type ProjectContext,
} from '@deir/core';
import { isAgentSession, out, outJson, parse, UsageError } from '../args.js';
import { renderContext } from '../render.js';

function ctxOf(repo: string | undefined): ProjectContext {
  return loadContext(repo ? path.resolve(repo) : process.cwd());
}

/** Start Claude Code in `cwd` and wait for it (the human's terminal). Returns its exit code. */
function runClaude(cwd: string, args: string[], env: Record<string, string>): number {
  const r = spawnSync('claude', args, { cwd, stdio: 'inherit', env: { ...process.env, ...env }, shell: process.platform === 'win32' });
  if (r.error) throw new Error(`could not start claude (${r.error.message}); is Claude Code installed and on PATH?`);
  return r.status ?? 0;
}

/** Render the agents, hooks and installed skills of the main clone into a worktree. */
function renderInto(ctx: ProjectContext, wt: string): number {
  const rc = renderContext(ctx);
  const report = renderRuntimes({ ...rc, project: { ...ctx.project, root: wt } }, ctx.project.runtimes);
  // Skills installed by "deir skills install" are copied, not rendered: bring the untracked ones along.
  const from = path.join(ctx.project.root, '.claude', 'skills');
  if (fs.existsSync(from)) {
    for (const name of fs.readdirSync(from)) {
      const dest = path.join(wt, '.claude', 'skills', name);
      if (!fs.existsSync(dest)) fs.cpSync(path.join(from, name), dest, { recursive: true });
    }
  }
  if (ctx.project.git_exclude) updateGitExclude(ctx.project.root, [...readGitExclude(ctx.project.root), ...report.written, ...(report.settings ? [path.relative(wt, report.settings)] : []), ...installedSkillPaths(ctx.project.root)]);
  return report.written.length;
}

async function start(argv: string[]): Promise<number> {
  const a = parse(argv, {
    lane: { type: 'string' }, path: { type: 'string' }, base: { type: 'string' }, title: { type: 'string' },
    repo: { type: 'string' }, 'no-open': { type: 'boolean' }, json: { type: 'boolean' },
  });
  const slug = a.positionals[0];
  if (!slug) throw new UsageError('usage: deir session start <feature> [--lane <lane>] [--path <dir>] [--base <ref>] [--no-open]');
  const ctx = ctxOf(a.str('repo'));
  const root = ctx.project.root;
  if (!fs.existsSync(path.join(root, '.git'))) throw new UsageError('a work session needs a git repository (it runs in a worktree)');
  if (!listFeatures(root).includes(slug)) {
    const title = a.str('title');
    if (!title) throw new UsageError(`no feature "${slug}" in this project: create it with --title "<title>" or ask Horus first`);
    createFeature(root, { title, slug, lane: a.str('lane') ?? laneFor(ctx.project, 'feature'), actor: isAgentSession() ? 'chief-of-staff' : 'human:cli' });
  }
  const feature = loadFeature(root, slug);
  const lane = a.str('lane') ?? feature.lane;
  const known = listWorktrees(root).find((w) => w.feature === slug && fs.existsSync(w.path));
  const wt = path.resolve(a.str('path') ?? known?.path ?? path.join(path.dirname(root), `${path.basename(root)}-${slug}`));
  if (!fs.existsSync(wt)) {
    const from = a.str('base') ?? currentBranch(root);
    if (addWorktree(root, wt, feature.branch, a.str('base'))) recordNewBranch(root, slug, wt, from);
  }
  else if (!fs.existsSync(path.join(wt, '.git'))) throw new UsageError(`${wt} exists and is not a git worktree; pick another --path`);
  const rendered = renderInto(ctx, wt);
  const entry = registerWorktree(root, { path: wt, feature: slug, branch: feature.branch, ...(lane ? { lane } : {}) });
  if (a.bool('json')) {
    outJson({ ...entry, rendered });
    return 0;
  }
  out(
    `work session for "${slug}"${lane ? ` (lane ${lane})` : ''}: worktree ${wt} on branch ${feature.branch}`,
    `rendered ${rendered} files there; it shares this project's .deir, so Horus and the office see it`,
  );
  if (isAgentSession() || a.bool('no-open') || !process.stdin.isTTY) {
    out('', 'Open it in a new terminal:', `  cd "${wt}"`, '  claude');
    return 0;
  }
  return runClaude(wt, [], { DEIR_SESSION_FEATURE: slug });
}

function list(argv: string[]): number {
  const a = parse(argv, { json: { type: 'boolean' }, repo: { type: 'string' } });
  const ctx = ctxOf(a.str('repo'));
  const sessions = listSessions(ctx.project.root);
  const worktrees = listWorktrees(ctx.project.root);
  if (a.bool('json')) {
    outJson({ sessions, worktrees });
    return 0;
  }
  out('Worktrees (work sessions):', ...(worktrees.length ? worktrees.map((w) => `  ${w.feature.padEnd(24)} ${w.branch.padEnd(28)} ${w.path}${fs.existsSync(w.path) ? '' : ' (missing)'}`) : ['  none']));
  out('', 'Recent sessions:', ...(sessions.length ? sessions.slice(0, 15).map((s) => `  ${s.last_at.slice(0, 16).replace('T', ' ')}  ${s.kind.padEnd(6)} ${s.role.padEnd(18)} ${s.feature ?? ''}`) : ['  none yet']));
  return 0;
}

function close(argv: string[]): number {
  const a = parse(argv, { force: { type: 'boolean' }, repo: { type: 'string' } });
  const slug = a.positionals[0];
  if (!slug) throw new UsageError('usage: deir session close <feature> [--force]');
  if (isAgentSession()) throw new UsageError('closing a work session removes its worktree: the human runs it');
  const ctx = ctxOf(a.str('repo'));
  const entry = listWorktrees(ctx.project.root).find((w) => w.feature === slug);
  if (!entry) throw new UsageError(`no work session for "${slug}"`);
  if (fs.existsSync(entry.path)) {
    // git refuses a worktree with changes unless --force; the branch and its commits stay.
    const r = spawnSync('git', ['worktree', 'remove', ...(a.bool('force') ? ['--force'] : []), entry.path], { cwd: ctx.project.root, encoding: 'utf8' });
    if (r.status !== 0) throw new UsageError(`git kept the worktree: ${(r.stderr || '').trim() || 'it has changes'} (commit them, or --force to drop them)`);
  }
  unregisterWorktree(ctx.project.root, entry.path);
  out(`closed the work session for "${slug}"; branch ${entry.branch} is kept`);
  return 0;
}

function board(argv: string[]): number {
  const a = parse(argv, { json: { type: 'boolean' }, repo: { type: 'string' } });
  const ctx = ctxOf(a.str('repo'));
  const b = buildSessionBoard(ctx.project, { home: ctx.home });
  if (!isAgentSession()) settleSessionBoard(ctx.project.root, b);
  if (a.bool('json')) {
    outJson(b);
    return 0;
  }
  const m = b.machine;
  const h = b.heavy.holder;
  out(
    `RAM: ${m.free_gb} of ${m.total_gb} GB free (information only). Cleanup after merge: ${b.settings.cleanup}.`,
    h ? `Heavy lock: ${h.label}${h.sha ? ` @ ${h.sha}` : ''} since ${h.since.slice(11, 16)} (${h.command})${h.stale ? `, dead: ${h.stale}` : ''}` : 'Heavy lock: free',
    ...b.heavy.waiting.map((w, i) => `  ${i + 1}. waiting: ${w.label} since ${w.since.slice(11, 16)} (${w.command})`),
    '',
  );
  const line = (c: (typeof b.cards)[number]) =>
    `  ${c.status.padEnd(8)} ${(c.feature ?? c.kind).padEnd(24)} ${(c.pr ? `PR #${c.pr.number} ${c.pr.state.toLowerCase()}` : '').padEnd(18)} $${c.cost.usd.toFixed(2).padStart(6)}  ${String(c.minutes).padStart(4)} min${c.preview ? `  ${c.preview}` : ''}${c.cleanup === 'ready' ? `  (clean up: deir session cleanup ${c.feature})` : c.cleanup === 'dirty' ? '  (worktree has changes)' : ''}`;
  out('Sessions:', ...(b.cards.length ? b.cards.map(line) : ['  none open']));
  if (b.finished.length) out('', 'Finished:', ...b.finished.map(line));
  return 0;
}

function cleanup(argv: string[]): number {
  const a = parse(argv, { repo: { type: 'string' } });
  const slug = a.positionals[0];
  if (!slug) throw new UsageError('usage: deir session cleanup <feature>   (after its PR is merged: takes the worktree away, keeps the branch)');
  if (isAgentSession()) throw new UsageError('cleaning up takes a worktree away: the human runs it, or presses Clean up on the sessions board');
  const ctx = ctxOf(a.str('repo'));
  out(cleanupFeatureSession(ctx.project.root, slug).message);
  return 0;
}

export async function sessionCommand(argv: string[]): Promise<number> {
  const [sub, ...rest] = argv;
  if (sub === 'start') return start(rest);
  if (!sub || sub === 'list') return list(rest);
  if (sub === 'board') return board(rest);
  if (sub === 'close') return close(rest);
  if (sub === 'cleanup') return cleanup(rest);
  throw new UsageError('usage: deir session start <feature> [--now] | list | board | close <feature> | cleanup <feature>');
}

export async function chatCommand(argv: string[]): Promise<number> {
  const a = parse(argv, { feature: { type: 'string' }, repo: { type: 'string' }, print: { type: 'boolean' } });
  const key = a.positionals[0];
  if (!key) throw new UsageError('usage: deir chat <agent> [--feature <slug>]   (an agent name such as ptah, or a role such as backend)');
  const ctx = ctxOf(a.str('repo'));
  const agent = resolveAgent(ctx.company, key);
  if (!agent) throw new UsageError(`no agent "${key}" in this company; "deir staff" lists them`);
  if (!agent.enabled) throw new UsageError(`${agent.name} (${agent.role}) is not staffed on this project: "deir staff add ${agent.role}" first`);
  const tool = agentTool(agent.runtime);
  if (tool) throw new UsageError(`${agent.name} (${agent.role}) runs on ${tool.name}, one task at a time: deir agent run ${agent.slug} "<task>"`);
  const args = agent.role === 'chief-of-staff' ? [] : ['--agent', agent.slug];
  if (a.bool('print') || isAgentSession()) {
    out(`${agent.name} · ${roleTitle(agent.role)}`, `  cd "${process.cwd()}"`, `  claude ${args.join(' ')}`.trimEnd());
    return 0;
  }
  out(`Opening a direct session with ${agent.name} · ${roleTitle(agent.role)} (Horus is not in the loop; approvals still go through him).`);
  return runClaude(process.cwd(), args, { DEIR_SESSION_KIND: agent.role === 'chief-of-staff' ? 'horus' : 'direct', ...(a.str('feature') ? { DEIR_SESSION_FEATURE: a.str('feature')! } : {}) });
}
