// How the CLI invokes itself (for hooks and skills) and how it renders the runtimes of a project.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { planRuntimes, renderRuntimes, type FileChange, type RenderContext, type RenderReport } from '@deir/adapters';
import { backupBeforeUpdate, deirGitignore, describeProjectGuard, enabledAgents, ensureLocalIgnored, ignorePictures, trackedPicturesNote, writeDeirGitignore, projectPaths, installGitHooks, isGitRepo, updateGitExclude, installedSkillPaths, loadContext, orgOf, readInstalled, readLock, refreshRepoSkills, resolveAll, scanRepo, staleGitHooks, type CliInvocation, type ProjectContext } from '@deir/core';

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
    installed: Object.values(readInstalled(ctx.project.root)).map((r) => ({
      ...r,
      skills: r.skills.filter((s) => fs.existsSync(path.join(ctx.project.root, ...s.path.split('/'), 'SKILL.md'))),
    })),
    ...(fs.existsSync(path.join(projectPaths(ctx.project.root).dir, 'flow.md')) ? { projectFlow: true } : {}),
  };
}

/** What "deir sync" would change in the project's files now, without writing anything. */
export function planSync(ctx: ProjectContext): FileChange[] {
  const root = ctx.project.root;
  const changes = planRuntimes(renderContext(ctx, scanRepo(root)), ctx.project.runtimes);
  const ignore = path.join(root, '.deir', '.gitignore');
  if (fs.existsSync(ignore) && fs.readFileSync(ignore, 'utf8').replace(/\r\n/g, '\n') !== deirGitignore()) changes.push({ path: '.deir/.gitignore', kind: 'update' });
  changes.push(...staleGitHooks(root, cliInvocation()));
  return changes;
}

/** Bring one project's files up to date, after copying the ones that change aside. Null: nothing to change. */
export function updateProject(root: string, home: string): { changes: FileChange[]; backup: string } | null {
  const ctx = loadContext(root, home);
  const changes = planSync(ctx);
  if (!changes.length) return null;
  const backup = backupBeforeUpdate(home, { root: ctx.project.root, org: orgOf(ctx.company), id: ctx.project.id }, changes);
  syncProject(ctx, { githooks: changes.some((c) => c.path.startsWith('.deir/githooks/')) });
  return { changes, backup };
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
