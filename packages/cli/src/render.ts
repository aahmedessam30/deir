// How the CLI invokes itself (for hooks and skills) and how it renders the runtimes of a project.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { planRuntimes, renderRuntimes, type FileChange, type RenderContext, type RenderReport } from '@deir/adapters';
import { addToBackup, afterInstall, backupBeforeUpdate, deirGitignore, extraSkills, installPlan, installProblem, installSkills, readInstalled, removeExtraSkills, type Fetcher, type InstallProblem, describeProjectGuard, enabledAgents, ensureLocalIgnored, ignorePictures, trackedPicturesNote, writeDeirGitignore, projectPaths, installedForAgents, installGitHooks, isGitRepo, updateGitExclude, installedSkillPaths, loadContext, orgOf, readLock, refreshRepoSkills, resolveAll, scanRepo, staleGitHooks, type CliInvocation, type ProjectContext } from '@deir/core';

/** Absolute path of the CLI entry (dist/main.js). */
export function cliEntry(): string {
  return path.join(path.dirname(fileURLToPath(import.meta.url)), 'main.js');
}

/** Exec-form invocation of this CLI: node + main.js, no shell. */
export function cliInvocation(): CliInvocation {
  return { command: process.execPath, args: [cliEntry()] };
}

/**
 * How the CLI is typed on this machine: DEIR_COMMAND wins; then "deir" when it is on PATH; otherwise the
 * absolute node and script paths, quoted, with forward slashes. Only for text that stays on this machine
 * (a hook's message, the session context): files that may be committed use portableDeirCommand().
 */
export function deirCommand(env: NodeJS.ProcessEnv = process.env): string {
  if (env.DEIR_COMMAND) return env.DEIR_COMMAND;
  if (deirOnPath(env)) return 'deir';
  const q = (p: string) => `"${p.replace(/\\/g, '/')}"`;
  return `${q(process.execPath)} ${q(cliEntry())}`;
}

/** How agent files and skills (which a team may commit) name the CLI: never a path of this machine. */
export function portableDeirCommand(env: NodeJS.ProcessEnv = process.env): string {
  const c = env.DEIR_COMMAND?.trim();
  return c && !/[\\/]/.test(c) ? c : 'deir';
}

/** True when a "deir" command is on PATH (npm link, npm install -g). */
export function deirOnPath(env: NodeJS.ProcessEnv = process.env): boolean {
  const names = process.platform === 'win32' ? ['deir.cmd', 'deir.ps1', 'deir.exe', 'deir'] : ['deir'];
  for (const dir of (env.PATH ?? env.Path ?? '').split(path.delimiter)) {
    if (dir && names.some((n) => fs.existsSync(path.join(dir, n)))) return true;
  }
  return false;
}

/** The folder of the installed CLI package (the one that holds dist/main.js), a path of this machine. */
export function deirInstallDir(): string {
  return path.resolve(path.dirname(cliEntry()), '..');
}

/** Build the render context of a project. The scan of the repo's own skills is saved, unless it is given. */
export function renderContext(ctx: ProjectContext, repo = refreshRepoSkills(ctx.project.root)): RenderContext {
  return {
    company: ctx.company,
    project: ctx.project,
    agents: enabledAgents(ctx.company),
    capabilities: resolveAll(ctx.project, ctx.company, ctx.home),
    lock: readLock(ctx.project.root),
    cli: cliInvocation(),
    deirCommand: portableDeirCommand(),
    repo,
    installed: installedForAgents(ctx.project.root),
    ...(fs.existsSync(path.join(projectPaths(ctx.project.root).dir, 'flow.md')) ? { projectFlow: true } : {}),
  };
}

/**
 * What "deir sync" would change in the project's files now, without writing anything. With `installed`, what it
 * would change once the missing skills are installed.
 */
export function planSync(ctx: ProjectContext, opts: { installed?: boolean } = {}): FileChange[] {
  const root = ctx.project.root;
  const { installed, lock } = opts.installed ? afterInstall(ctx) : { installed: undefined, lock: undefined };
  const changes = planRuntimes({ ...renderContext(ctx, scanRepo(root)), ...(installed && lock ? { installed, lock } : {}) }, ctx.project.runtimes);
  const ignore = path.join(root, '.deir', '.gitignore');
  if (fs.existsSync(ignore) && fs.readFileSync(ignore, 'utf8').replace(/\r\n/g, '\n') !== deirGitignore()) changes.push({ path: '.deir/.gitignore', kind: 'update' });
  changes.push(...staleGitHooks(root, cliInvocation()));
  return changes;
}

export interface UpdateOptions {
  /** Items of the install plan the person approved. */
  install?: string[];
  /** Skills nothing asks for any more (extraSkills) that the person agreed to remove. */
  remove?: string[];
  fetch?: Fetcher;
}

export interface UpdateDone {
  changes: FileChange[];
  backup: string;
  installed: string[];
  removed: string[];
  problems: ({ id: string } & InstallProblem)[];
}

/**
 * Bring one project up to date in one step: copy aside what changes, install and remove the skills the person
 * approved, then write the agents once. Null: nothing to change.
 */
export async function updateProject(root: string, home: string, opts: UpdateOptions = {}): Promise<UpdateDone | null> {
  let ctx = loadContext(root, home);
  const install = opts.install ?? [];
  const remove = opts.remove ?? [];
  const skills = install.length + remove.length > 0;
  // Everything asked for is checked before the first write.
  const plan = installPlan(ctx.project, ctx.company, home);
  const unknown = install.filter((id) => !plan.some((i) => i.id === id));
  if (unknown.length) throw new Error(`not in this project's install plan: ${unknown.join(', ')}`);
  const extra = extraSkills(ctx).map((e) => e.name);
  const kept = remove.filter((n) => !extra.includes(n));
  if (kept.length) throw new Error(`not a skill Deir may remove here: ${kept.join(', ')}`);
  const done: UpdateDone = { changes: [], backup: '', installed: [], removed: [], problems: [] };
  const who = { root: ctx.project.root, org: orgOf(ctx.company), id: ctx.project.id };
  if (skills) {
    const had = readInstalled(ctx.project.root);
    const replaced = Object.values(had).flatMap((r) => r.skills).filter((s) => install.some((id) => had[id]?.skills.includes(s) || plan.some((i) => i.id === id && i.names.includes(s.name)))).map((s) => s.path);
    done.backup = backupBeforeUpdate(home, who, [
      ...['.deir/skills.lock.json', '.deir/capabilities.lock.json', ...replaced].map((p) => ({ path: p, kind: 'update' })),
      ...remove.map((n) => ({ path: `.claude/skills/${n}`, kind: 'remove' })),
    ]);
    for (const id of install) {
      // A download holds the process: let what else is waiting go first.
      await new Promise((r) => setImmediate(r));
      for (const r of installSkills(ctx.project, ctx.company, home, { only: [id], ...(opts.fetch ? { fetch: opts.fetch } : {}) })) {
        done.installed.push(...r.installed.map((s) => s.name));
        const why = installProblem(r);
        if (why) done.problems.push({ id, ...why });
      }
    }
    // Installing one may have put a skill to use again: only what is still left over goes.
    const still = extraSkills(ctx).map((e) => e.name);
    done.removed = removeExtraSkills(ctx, remove.filter((n) => still.includes(n)));
    ctx = loadContext(root, home);
  }
  done.changes = planSync(ctx);
  if (!done.changes.length && !skills) return null;
  if (done.backup) addToBackup(done.backup, ctx.project.root, done.changes);
  else done.backup = backupBeforeUpdate(home, who, done.changes);
  syncProject(ctx, { githooks: done.changes.some((c) => c.path.startsWith('.deir/githooks/')) });
  return done;
}

/** Write the agents into a worktree of the project (an install on a branch); returns the files that changed. */
export function renderInto(ctx: ProjectContext, worktree: string): string[] {
  const at = { ...ctx, project: { ...ctx.project, root: worktree } };
  const render = renderContext(at, scanRepo(worktree));
  const files = planRuntimes(render, at.project.runtimes).map((c) => c.path).filter((p) => p !== '.claude/settings.local.json');
  renderRuntimes(render, at.project.runtimes);
  return files;
}

/** Render the project's runtimes and (optionally) install the git hooks. Returns printable lines. */
export function syncProject(ctx: ProjectContext, opts: { githooks: boolean; forceGithooks?: boolean }): { report: RenderReport; lines: string[] } {
  // Deir owns .deir/.gitignore: bring an older one up to date (the state database and migrated files).
  if (fs.existsSync(path.join(ctx.project.root, '.deir', '.gitignore'))) writeDeirGitignore(ctx.project.root);
  const report = renderRuntimes(renderContext(ctx), ctx.project.runtimes);
  const lines = [
    `rendered ${report.written.length} files for ${ctx.project.runtimes.join(', ')}`,
    ...(report.settings ? [`hooks merged into ${report.settings}`] : []),
    ...(report.removed.length ? [`removed stale: ${report.removed.join(', ')}`] : []),
    ...report.clashes.map((c) =>
      c.renamedTo ? `kept your ${c.path}; Deir's copy is ${c.renamedTo}` : `kept your ${c.path}; Deir's copy was not written (that name is taken too)`,
    ),
  ];
  if (ctx.project.git_exclude) {
    const listed = updateGitExclude(ctx.project.root, [...report.written, ...(report.settings ? [path.relative(ctx.project.root, report.settings)] : []), ...installedSkillPaths(ctx.project.root)]);
    if (listed) lines.push(`kept out of git in this clone (.git/info/exclude, all worktrees): ${listed.length} paths`);
  }
  // This machine's files (hooks with its paths) never go in git, team repo or not.
  const local = [...(report.settings ? [path.relative(ctx.project.root, report.settings)] : []), 'CLAUDE.local.md'];
  const kept = isGitRepo(ctx.project.root) ? ensureLocalIgnored(ctx.project.root, local) : null;
  ignorePictures(ctx.project.root);
  lines.push(...trackedPicturesNote(ctx.project.root));
  if (kept?.length) lines.push(`kept this machine's files out of git (.git/info/exclude): ${kept.join(', ')}`);
  if (!deirOnPath() && !process.env.DEIR_COMMAND) {
    lines.push('note: "deir" is not on PATH, and the agent files call it by that name. Run "npm link" in the Deir folder (or install it globally) so agents can run it.');
  }
  const guard = describeProjectGuard(ctx.project);
  if (guard.error) lines.push(`guard: ${guard.error}. Until it is fixed the guard refuses every tool call in this project ("deir guard show").`);
  if (opts.githooks && isGitRepo(ctx.project.root)) {
    lines.push(installGitHooks(ctx.project.root, cliInvocation(), { force: opts.forceGithooks ?? false }).message);
  }
  return { report, lines };
}
