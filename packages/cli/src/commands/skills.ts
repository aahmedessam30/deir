// deir skills install|status|find|sources|proposals|accept|reject: the skills a project's agents use, on
// disk. "install" prints the plan (each skill, its source and the ref it pins) and installs only with
// --yes, from a human's own terminal: agents never install skills. "find" searches skill registries for
// the project's stack and roles and stores proposals; the human accepts one into a capability, which goes
// through the usual "skill" approval and scan.
import path from 'node:path';
import {
  allProjectRoots, deirHome, installedSkillPaths, installPlan, readGitExclude, updateGitExclude, repoCoveredCapabilities, installSkills, listCompanies, loadContext, readInstalled, verifyInstalled,
  type InstallItem, type InstallResult, type ProjectContext,
} from '@deir/core';
import { isAgentSession, out, outJson, parse, UsageError } from '../args.js';
import { skillsDiscoveryCommand } from './skills-discovery.js';

/** The projects a command works on: the one around the cwd (or --repo), or with --all every cloned one. */
function targets(a: { str(n: string): string | undefined; bool(n: string): boolean }): ProjectContext[] {
  if (!a.bool('all')) return [loadContext(a.str('repo') ? path.resolve(a.str('repo') ?? '.') : process.cwd())];
  const home = deirHome();
  return allProjectRoots(home, [...listCompanies(home), null]).map(({ entry }) => loadContext(entry.local_path ?? entry.path, home));
}

function planLines(ctx: ProjectContext, plan: InstallItem[]): string[] {
  const installed = readInstalled(ctx.project.root);
  const lines = [`${ctx.project.company ? `${ctx.project.company}/` : ''}${ctx.project.id}  (${ctx.project.root})`];
  for (const i of plan) {
    const have = installed[i.id];
    const what = i.names.length ? i.names.join(', ') : 'every skill in the source';
    const ref = i.kind === 'github' ? (i.ref ? `pinned ${i.ref.slice(0, 12)}` : `${i.fetchRef === 'HEAD' ? 'default branch' : i.fetchRef}, pinned to its commit at install`) : 'manual';
    lines.push(`  ${have ? '✓' : i.kind === 'github' ? '+' : '!'} ${what}`);
    lines.push(`      from ${i.source || '(no source)'}${i.subpath && !i.source.includes(i.subpath) ? ` (${i.subpath})` : ''}  [${ref}]  for ${i.capabilities.join(', ')}`);
    if (have) lines.push(`      installed at ${have.commit.slice(0, 12)}: ${have.skills.map((s) => s.name).join(', ')}`);
    if (i.note) lines.push(`      ${i.note}`);
  }
  return lines;
}

function resultLines(results: InstallResult[]): string[] {
  const lines: string[] = [];
  for (const r of results) {
    const head = `  ${r.status.padEnd(10)} ${r.item.skill}${r.commit ? ` @ ${r.commit.slice(0, 12)}` : ''}`;
    lines.push(head);
    if (r.installed.length) lines.push(`      ${r.installed.map((s) => s.path).join(', ')}`);
    if (r.missing.length) lines.push(`      not in the source: ${r.missing.join(', ')}`);
    for (const f of r.flagged) lines.push(`      flagged, not installed: ${f.name} (${f.findings.join('; ')}). Read it, then --allow-flagged ${f.name}`);
    if (r.conflicts.length) lines.push(`      kept your own folder, not overwritten: ${r.conflicts.map((c) => `.claude/skills/${c}`).join(', ')}`);
    if (r.message) lines.push(`      ${r.message}`);
  }
  return lines;
}

/** deir skills ... */
export async function skillsCommand(argv: string[]): Promise<number> {
  const [sub, ...rest] = argv;
  if (sub === 'install') {
    const a = parse(rest, { all: { type: 'boolean' }, repo: { type: 'string' }, yes: { type: 'boolean' }, json: { type: 'boolean' }, 'allow-flagged': { type: 'string' } });
    const ctxs = targets(a);
    if (!a.bool('yes')) {
      const plans = ctxs.map((ctx) => ({ ctx, plan: installPlan(ctx.project, ctx.company, ctx.home) }));
      if (a.bool('json')) {
        outJson(plans.map(({ ctx, plan }) => ({ org: ctx.project.company, project: ctx.project.id, root: ctx.project.root, plan })));
        return 0;
      }
      for (const { ctx, plan } of plans) {
        out(...planLines(ctx, plan));
        for (const c of repoCoveredCapabilities(ctx.project, ctx.company, ctx.home)) out(`  = ${c.capability}: this repo's own ${c.repo.join(', ')} (only Deir's essential skills are offered beside them)`);
        out('');
      }
      out(
        'Nothing was installed. Legend: + will be installed, ✓ already installed, ! install by hand, = the repo has its own.',
        `To install, run this in your own terminal: deir skills install ${a.bool('all') ? '--all' : ''} --yes`.replace('  ', ' '),
        'Each source is fetched at one commit (pinned in .deir/skills.lock.json), scanned, and copied to .claude/skills/<name>/. Flagged skills are skipped until you read them.',
      );
      return 0;
    }
    if (isAgentSession()) throw new UsageError('agents do not install skills: the human runs "deir skills install --yes" in their own terminal after reading the plan');
    const all: { project: string; results: InstallResult[] }[] = [];
    for (const ctx of ctxs) {
      const results = installSkills(ctx.project, ctx.company, ctx.home, { allowFlagged: a.list('allow-flagged') });
      all.push({ project: ctx.project.id, results });
      // A team repo keeps Deir's files out of git: the copied skills join the block in .git/info/exclude.
      if (ctx.project.git_exclude) updateGitExclude(ctx.project.root, [...readGitExclude(ctx.project.root), ...installedSkillPaths(ctx.project.root)]);
      if (!a.bool('json')) out(`${ctx.project.company ? `${ctx.project.company}/` : ''}${ctx.project.id}`, ...resultLines(results), '');
    }
    if (a.bool('json')) outJson(all);
    return all.some((p) => p.results.some((r) => r.status === 'failed')) ? 1 : 0;
  }
  if (sub === 'status') {
    const a = parse(rest, { all: { type: 'boolean' }, repo: { type: 'string' }, json: { type: 'boolean' } });
    const rows = targets(a).map((ctx) => ({ ctx, installed: readInstalled(ctx.project.root), check: verifyInstalled(ctx.project.root), plan: installPlan(ctx.project, ctx.company, ctx.home) }));
    if (a.bool('json')) {
      outJson(rows.map((r) => ({ org: r.ctx.project.company, project: r.ctx.project.id, installed: r.installed, ...r.check, planned: r.plan.length })));
      return 0;
    }
    for (const r of rows) {
      const notYet = r.plan.filter((i) => i.kind === 'github' && !r.installed[i.id]).length;
      out(
        `${r.ctx.project.company ? `${r.ctx.project.company}/` : ''}${r.ctx.project.id}: ${r.check.total} skills installed${notYet ? `, ${notYet} sources not installed yet` : ''}${r.check.changed.length ? `; CHANGED since install: ${r.check.changed.join(', ')}` : ''}${r.check.missing.length ? `; missing: ${r.check.missing.join(', ')}` : ''}`,
      );
    }
    return rows.some((r) => r.check.changed.length || r.check.missing.length) ? 1 : 0;
  }
  return skillsDiscoveryCommand(sub, rest);
}
