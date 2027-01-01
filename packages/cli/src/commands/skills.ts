// deir skills install|status|find|sources|proposals|accept|reject: the skills a project's agents use, on
// disk. "install" prints the plan (each skill, its source and the ref it pins) and installs only with
// --yes, from a human's own terminal: agents never install skills. "find" searches skill registries for
// the project's stack and roles and stores proposals; the human accepts one into a capability, which goes
// through the usual "skill" approval and scan.
import path from 'node:path';
import {
  agentSkills, allProjectRoots, deirHome, enabledAgents, missingSkills, preloadSource, readRepoSkills, setSkillDeclined, unplacedSkills, installPlan, repoCoveredCapabilities, installSkills, listCompanies, loadContext, readInstalled, verifyInstalled,
  type InstallItem, type InstallResult, type MissingReason, type ProjectContext,
} from '@deir/core';
import { isAgentSession, out, outJson, parse, UsageError } from '../args.js';
import { syncProject } from '../render.js';
import { compareLines, compareProject, type CompareProblem, type ProjectCompare } from '../skills-compare.js';
import { skillsDiscoveryCommand } from './skills-discovery.js';

type TargetArgs = { str(n: string): string | undefined; bool(n: string): boolean };

const oneTarget = (a: TargetArgs): ProjectContext => loadContext(a.str('repo') ? path.resolve(a.str('repo') ?? '.') : process.cwd());

/** Every cloned project, each read only when asked. */
function allTargets(): { org: string | null; project: string; root: string; load: () => ProjectContext }[] {
  const home = deirHome();
  return allProjectRoots(home, [...listCompanies(home), null]).map(({ org, entry }) => {
    const root = entry.local_path ?? entry.path;
    return { org, project: entry.id, root, load: () => loadContext(root, home) };
  });
}

/** The projects a command works on: the one around the cwd (or --repo), or with --all every cloned one. */
const targets = (a: TargetArgs): ProjectContext[] => (a.bool('all') ? allTargets().map((t) => t.load()) : [oneTarget(a)]);

/** Compare every cloned project; one that cannot be read is named and the rest go on. */
function compareAll(): (ProjectCompare | CompareProblem)[] {
  return allTargets().map(({ load, ...which }) => {
    try {
      return compareProject(load());
    } catch (e) {
      return { ...which, error: (e instanceof Error ? e.message : String(e)).split('\n')[0] ?? '' };
    }
  });
}

function planLines(ctx: ProjectContext, plan: InstallItem[]): string[] {
  const installed = readInstalled(ctx.project.root);
  const lines = [`${ctx.project.company ? `${ctx.project.company}/` : ''}${ctx.project.id}  (${ctx.project.root})`];
  for (const i of plan) {
    const have = installed[i.id];
    const what = i.names.join(', ');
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

const REASONS: Record<MissingReason, string> = {
  scan: 'stopped by the scan',
  template: "a template: its package makes it in the project",
  closed: 'closed to agents (only a person can run it)',
  declined: 'you said no ("deir skills decline --undo" takes it back)',
  'not-in-source': 'not in the source',
  'own-folder': 'the project has another folder of that name',
  'by-hand': 'install it by hand',
  failed: 'the download failed',
  'not-installed': 'not installed yet',
};

/** What the agents miss and why, and what a person has to order or place. */
function gapLines(ctx: ProjectContext): string[] {
  const lines: string[] = [];
  const all = missingSkills(ctx);
  const missing = all.filter((m) => m.reason !== 'not-installed');
  const waiting = all.filter((m) => m.reason === 'not-installed').map((m) => m.name);
  if (waiting.length) lines.push(`  not installed yet (${waiting.length}): ${waiting.join(', ')}`);
  if (missing.length) lines.push(`  not available to the agents (${missing.length}):`);
  for (const m of missing) {
    lines.push(`    ${m.name}  (${m.capabilities.join(', ')}; ${m.agents.join(', ') || 'no agent'}): ${REASONS[m.reason]}`);
    for (const f of m.findings ?? []) lines.push(`        ${f}`);
    if (m.message) lines.push(`        ${m.message}`);
  }
  const src = preloadSource(ctx);
  for (const a of enabledAgents(ctx.company)) {
    const { undecided } = agentSkills(a, src);
    if (undecided.length) lines.push(`  equally important for ${a.name}, so none of them starts: ${undecided.join(', ')}. Name the ones to start in project.yaml, agent_skills: { ${a.role}: [...] }`);
  }
  const unplaced = unplacedSkills(readRepoSkills(ctx.project.root));
  if (unplaced.length) lines.push(`  no area for: ${unplaced.join(', ')} (on call for the architect and the builders)`);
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
      // The agents learn of them at once: no "deir sync" to run after.
      syncProject(loadContext(ctx.project.root, ctx.home), { githooks: false });
      if (!a.bool('json')) out(`${ctx.project.company ? `${ctx.project.company}/` : ''}${ctx.project.id}`, ...resultLines(results), '');
    }
    if (a.bool('json')) outJson(all);
    return all.some((p) => p.results.some((r) => r.status === 'failed')) ? 1 : 0;
  }
  if (sub === 'status') {
    const a = parse(rest, { all: { type: 'boolean' }, repo: { type: 'string' }, json: { type: 'boolean' } });
    const rows = targets(a).map((ctx) => ({ ctx, installed: readInstalled(ctx.project.root), check: verifyInstalled(ctx.project.root), plan: installPlan(ctx.project, ctx.company, ctx.home) }));
    if (a.bool('json')) {
      outJson(rows.map((r) => ({ org: r.ctx.project.company, project: r.ctx.project.id, installed: r.installed, ...r.check, planned: r.plan.length, missing_skills: missingSkills(r.ctx) })));
      return 0;
    }
    for (const r of rows) {
      const notYet = r.plan.filter((i) => i.kind === 'github' && !r.installed[i.id]).length;
      out(
        `${r.ctx.project.company ? `${r.ctx.project.company}/` : ''}${r.ctx.project.id}: ${r.check.total} skills installed${notYet ? `, ${notYet} sources not installed yet` : ''}${r.check.changed.length ? `; CHANGED since install: ${r.check.changed.join(', ')}` : ''}${r.check.missing.length ? `; missing: ${r.check.missing.join(', ')}` : ''}`,
        ...gapLines(r.ctx),
      );
    }
    return rows.some((r) => r.check.changed.length || r.check.missing.length) ? 1 : 0;
  }
  if (sub === 'compare') {
    const a = parse(rest, { all: { type: 'boolean' }, repo: { type: 'string' }, json: { type: 'boolean' } });
    const all = a.bool('all') ? compareAll() : [compareProject(oneTarget(a))];
    if (a.bool('json')) outJson(all);
    else out(...compareLines(all));
    return all.some((p) => 'error' in p) ? 1 : 0;
  }
  if (sub === 'decline') {
    const a = parse(rest, { undo: { type: 'boolean' }, repo: { type: 'string' } });
    if (isAgentSession()) throw new UsageError('agents do not refuse skills: the human runs "deir skills decline" in their own terminal');
    const names = a.positionals.flatMap((n) => n.split(',')).filter(Boolean);
    if (!names.length) throw new UsageError('usage: deir skills decline <skill>... [--undo]');
    const ctx = loadContext(a.str('repo') ? path.resolve(a.str('repo') ?? '.') : process.cwd());
    setSkillDeclined(ctx, names, !a.bool('undo'));
    syncProject(loadContext(ctx.project.root, ctx.home), { githooks: false });
    out(a.bool('undo') ? `${names.join(', ')}: offered again in ${ctx.project.id}.` : `${names.join(', ')}: not offered or used in ${ctx.project.id} again.`, 'The agent files are written again. A copy that was installed stays until you remove it on the Updates page.');
    return 0;
  }
  return skillsDiscoveryCommand(sub, rest);
}
