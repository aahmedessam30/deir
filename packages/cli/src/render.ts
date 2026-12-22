// How the CLI invokes itself (for hooks and skills) and how it renders the runtimes of a project.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderRuntimes, type RenderContext, type RenderReport } from '@deir/adapters';
import { describeGuard, enabledAgents, writeDeirGitignore, projectPaths, installGitHooks, isGitRepo, updateGitExclude, installedSkillPaths, readInstalled, readLock, refreshRepoSkills, resolveAll, type CliInvocation, type ProjectContext } from '@deir/core';

/** Absolute path of the CLI entry (dist/main.js). */
export function cliEntry(): string {
  return path.join(path.dirname(fileURLToPath(import.meta.url)), 'main.js');
}

/** Exec-form invocation of this CLI: node + main.js, no shell. */
export function cliInvocation(): CliInvocation {
  return { command: process.execPath, args: [cliEntry()] };
}

/**
 * How agents type the CLI in a shell. DEIR_COMMAND wins (for example "deir" after npm link);
 * otherwise the absolute node and script paths, quoted, with forward slashes.
 */
export function deirCommand(env: NodeJS.ProcessEnv = process.env): string {
  if (env.DEIR_COMMAND) return env.DEIR_COMMAND;
  const q = (p: string) => `"${p.replace(/\\/g, '/')}"`;
  return `${q(process.execPath)} ${q(cliEntry())}`;
}

/** Build the render context of a project. */
export function renderContext(ctx: ProjectContext): RenderContext {
  return {
    company: ctx.company,
    project: ctx.project,
    agents: enabledAgents(ctx.company),
    capabilities: resolveAll(ctx.project, ctx.company, ctx.home),
    lock: readLock(ctx.project.root),
    cli: cliInvocation(),
    deirCommand: deirCommand(),
    repo: refreshRepoSkills(ctx.project.root),
    installed: Object.values(readInstalled(ctx.project.root)).map((r) => ({
      ...r,
      skills: r.skills.filter((s) => fs.existsSync(path.join(ctx.project.root, ...s.path.split('/'), 'SKILL.md'))),
    })),
    ...(fs.existsSync(path.join(projectPaths(ctx.project.root).dir, 'flow.md')) ? { projectFlow: true } : {}),
  };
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
  const guard = describeGuard(ctx.project.guard);
  if (guard.error) lines.push(`guard: ${guard.error}. Until it is fixed the guard refuses every tool call in this project ("deir guard show").`);
  if (opts.githooks && isGitRepo(ctx.project.root)) {
    lines.push(installGitHooks(ctx.project.root, cliInvocation(), { force: opts.forceGithooks ?? false }).message);
  }
  return { report, lines };
}
