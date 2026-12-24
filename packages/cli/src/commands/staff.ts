// deir staff [list] | enable|disable <department> | add|remove <role>   who works on this project
// deir flow [--json] | use <feature|fix> <deir|repo|merge>             the repo's flows next to Deir's
// Changing either is the human's decision: agents are refused here and by the guard.
import path from 'node:path';
import {
  allAgents, compareFlows, FLOW_MODE_NAMES, loadContext, loadScope, refreshRepoSkills, saveProject, setProjectDepartment, setProjectRole, staffedCompany, type FlowMode, type ProjectContext,
} from '@deir/core';
import { isAgentSession, out, outJson, parse, UsageError } from '../args.js';
import { syncProject } from '../render.js';

function humanOnly(what: string): void {
  if (isAgentSession()) throw new UsageError(`${what} is the human's decision: run it in your own terminal, use the dashboard, or say it in chat`);
}

function ctxOf(repo: string | undefined): ProjectContext {
  return loadContext(repo ? path.resolve(repo) : process.cwd());
}

function staffLines(ctx: ProjectContext): string[] {
  const roster = loadScope(ctx.project.company, ctx.home, ctx.project.name);
  const seen = staffedCompany(roster, ctx.project.agents, ctx.project.departments, ctx.project.agents_off);
  const lines: string[] = [];
  for (const d of seen.departments) {
    const flag = ctx.project.departments?.[d.id];
    lines.push(`${d.name}${flag === true ? ' (switched on here)' : flag === false ? ' (switched off here)' : ''}`);
    for (const a of d.agents) lines.push(`  ${a.enabled ? '✓' : '·'} ${a.name.padEnd(10)} ${a.role}${a.perRelease ? ' (per release)' : ''}`);
  }
  return lines;
}

export function staffCommand(argv: string[]): number {
  const [sub, ...rest] = argv;
  const a = parse(rest, { repo: { type: 'string' }, json: { type: 'boolean' } });
  const ctx = ctxOf(a.str('repo'));
  if (!sub || sub === 'list') {
    if (a.bool('json')) outJson(allAgents(ctx.company).map((x) => ({ role: x.role, name: x.name, department: x.department, enabled: x.enabled, per_release: x.perRelease })));
    else out(...staffLines(ctx));
    return 0;
  }
  const target = a.positionals[0];
  if (!target) throw new UsageError('usage: deir staff [list] | enable|disable <department> | add|remove <role> [--repo <path>]');
  if (sub === 'enable' || sub === 'disable' || sub === 'reset') {
    humanOnly('switching a department');
    if (!ctx.company.departments.some((d) => d.id === target)) throw new UsageError(`no department "${target}" (${ctx.company.departments.map((d) => d.id).join(', ')})`);
    setProjectDepartment(ctx.project.root, target, sub === 'reset' ? null : sub === 'enable', 'human:cli');
  } else if (sub === 'add' || sub === 'remove') {
    humanOnly('changing the staff');
    setProjectRole(ctx.project.root, loadScope(ctx.project.company, ctx.home, ctx.project.name), target, sub === 'add', 'human:cli');
  } else throw new UsageError('usage: deir staff [list] | enable|disable|reset <department> | add|remove <role>');
  const next = loadContext(ctx.project.root, ctx.home);
  const { lines } = syncProject(next, { githooks: false });
  out(...staffLines(next), '', ...lines);
  return 0;
}

/** A mode's name with the value to type: "Both together (merge)". */
function modeName(mode: FlowMode): string {
  return `${FLOW_MODE_NAMES[mode]} (${mode})`;
}

export function flowCommand(argv: string[]): number {
  const [sub, ...rest] = argv;
  const a = parse(sub === 'use' ? rest : argv, { repo: { type: 'string' }, json: { type: 'boolean' } });
  const ctx = ctxOf(a.str('repo'));
  if (sub === 'use') {
    humanOnly('choosing a flow');
    const [flow, mode] = a.positionals;
    if ((flow !== 'feature' && flow !== 'fix') || (mode !== 'deir' && mode !== 'repo' && mode !== 'merge')) {
      throw new UsageError('usage: deir flow use <feature|fix> <deir|repo|merge>');
    }
    const p = ctx.project;
    saveProject({ ...p, flows: { ...(p.flows ?? {}), [flow]: mode } });
    const { lines } = syncProject(loadContext(p.root, ctx.home), { githooks: false });
    out(`The ${flow === 'feature' ? 'feature flow' : 'issue flow'} of ${p.id} is now ${modeName(mode)}. Agents follow that one only.`, ...lines);
    return 0;
  }
  const scan = refreshRepoSkills(ctx.project.root);
  const rows = compareFlows(ctx.project.root, ctx.project, scan);
  if (a.bool('json')) {
    outJson(rows);
    return 0;
  }
  if (!rows.length) {
    out(`${ctx.project.id} has no flow of its own: agents use Deir's lanes.`);
    return 0;
  }
  for (const r of rows) {
    out(
      `${r.flow === 'feature' ? 'Feature flow' : 'Issue flow (fix lane)'}: repo ${r.repo.join(', ')}  now: ${modeName(r.mode)}${r.decided ? '' : ' (default, not chosen)'}  recommended: ${modeName(r.recommended)}`,
      '  This repo:',
      ...r.repo_strengths.map((x) => `    - ${x}`),
      "  Deir's lane:",
      ...r.deir_strengths.map((x) => `    - ${x}`),
      `  Why: ${r.reason}`,
      '',
    );
  }
  out(
    'Choose per flow: deir flow use <feature|fix> <merge|repo|deir>',
    `  merge  ${FLOW_MODE_NAMES.merge}: Deir's steps and approvals, done with the repo's tools`,
    `  repo   ${FLOW_MODE_NAMES.repo}: the repo's flow from start to end, recorded by Deir`,
    `  deir   ${FLOW_MODE_NAMES.deir}: the repo's flow is skipped, its other skills still apply`,
  );
  return 0;
}
