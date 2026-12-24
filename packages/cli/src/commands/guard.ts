// deir guard: a project's guard rules. "show" is for anyone; "set" is the human's, at a terminal. Plain "set"
// writes the team's rules (.deir/project.yaml); "set --local" writes this computer's, which only add to them.
import {
  describeProjectGuard, eventStore, git, GUARD_RULE_IDS, guardPolicy, isGitRepo, loadContext, readLocalGuard, setLocalGuard, setProjectGuard,
  type GuardConfig, type GuardRuleId, type GuardSource, type Project,
} from '@deir/core';
import { err, isAgentSession, out, outJson, parse, UsageError, type Parsed } from '../args.js';

const USAGE =
  'usage: deir guard [show] [--json] | set [--local] [--protect <branches> | --protect none] [--block <rules>] [--allow <rules>]\n' +
  `                  [--extra <regex> --why <text>] [--clear-extra] [--reset]   rules: ${GUARD_RULE_IDS.join(', ')}\n` +
  "       set writes the team's rules (.deir/project.yaml); set --local adds stricter ones for this computer (.deir/local.yaml)";

const FROM: Record<GuardSource, string> = { default: "Deir's default", project: 'the team', local: 'this computer' };

/** True when the team's file is not in git, so teammates do not get its rules. */
function notShared(project: Project): boolean {
  return project.guard !== undefined && isGitRepo(project.root) && git(project.root, ['ls-files', '--error-unmatch', '.deir/project.yaml']).status !== 0;
}

function showGuard(project: Project, json: boolean): void {
  const d = describeProjectGuard(project);
  if (json) return outJson(d);
  const local = [...Object.values(d.branch_sources), ...d.rules.map((r) => r.source), ...d.extra.map((e) => e.source)].includes('local');
  out(
    `guard rules (${d.source === 'project' ? 'set in .deir/project.yaml' : "Deir's defaults"}${local ? ', and stricter ones for this computer in .deir/local.yaml' : ''})`,
    ...(d.error ? [`  error: ${d.error}. The guard refuses every tool call until it is fixed.`] : []),
    `  protected branches: ${d.protected_branches.length ? d.protected_branches.join(', ') : 'none'}`,
    ...(d.protected_branches.length ? [`    from: ${d.protected_branches.map((b) => `${b} (${FROM[d.branch_sources[b] ?? 'default']})`).join(', ')}`] : []),
    ...d.rules.map((r) => `  ${r.on ? 'blocked' : 'allowed'}  ${r.id.padEnd(10)} ${r.label} [${FROM[r.source]}]`),
    ...d.extra.map((e) => `  blocked  /${e.pattern}/ ${e.why} [${FROM[e.source]}]`),
    ...(d.ignored.length ? [`  note: .deir/local.yaml allows ${d.ignored.join(', ')}; that has no effect, because this computer's rules can only be stricter.`] : []),
    ...(notShared(project) ? ['  note: .deir/project.yaml is not in git, so teammates do not get these rules. Commit it to share them (git add -f .deir/project.yaml where .deir is ignored).'] : []),
  );
}

/** The local block after these flags. Refuses anything that would loosen what the team or Deir set. */
function nextLocal(project: Project, a: Parsed): GuardConfig {
  const { allow: _noEffect, ...next } = a.bool('reset') ? {} : structuredClone(readLocalGuard(project.root) ?? {});
  const shared = guardPolicy(project.guard);
  const protect = a.str('protect');
  if (protect === 'none' && shared.protectedBranches.length) {
    throw new Error(`${shared.protectedBranches.join(', ')} stay protected (${FROM[shared.sources.branches.get(shared.protectedBranches[0]!) ?? 'default']}): this computer's rules can only be stricter. To drop only the ones added here, use "deir guard set --local --reset".`);
  }
  if (protect === 'none') delete next.protected_branches;
  else if (protect !== undefined) next.protected_branches = a.list('protect');
  const allow = a.list('allow');
  const block = a.list('block');
  guardPolicy({ block, allow }); // an unknown rule, or one both blocked and allowed
  const kept = allow.filter((id) => shared.rules.has(id as GuardRuleId));
  if (kept.length) {
    const from = [...new Set(kept.map((id) => FROM[shared.sources.rules.get(id as GuardRuleId) ?? 'default']))].join(', ');
    throw new Error(`${kept.join(', ')} stays blocked (${from}): this computer's rules can only be stricter. The team changes it with "deir guard set --allow ${kept.join(',')}".`);
  }
  next.block = [...new Set([...(next.block ?? []), ...block])].filter((id) => !allow.includes(id));
  return next;
}

/** The team's block after these flags. */
function nextShared(project: Project, a: Parsed): GuardConfig {
  const next: GuardConfig = a.bool('reset') ? {} : structuredClone(project.guard ?? {});
  const protect = a.str('protect');
  if (protect !== undefined) next.protected_branches = protect === 'none' ? [] : a.list('protect');
  for (const [flag, into, from] of [['block', 'block', 'allow'], ['allow', 'allow', 'block']] as const) {
    for (const id of a.list(flag)) {
      next[from] = (next[from] ?? []).filter((x) => x !== id);
      if (!(next[into] ?? []).includes(id)) next[into] = [...(next[into] ?? []), id];
    }
  }
  return next;
}

export function guardCommand(argv: string[]): number {
  const [sub = 'show', ...rest] = argv;
  const a = parse(rest, {
    repo: { type: 'string' }, json: { type: 'boolean' }, protect: { type: 'string' }, block: { type: 'string' }, allow: { type: 'string' },
    extra: { type: 'string' }, why: { type: 'string' }, 'clear-extra': { type: 'boolean' }, reset: { type: 'boolean' }, local: { type: 'boolean' },
  });
  const ctx = loadContext(a.str('repo') ?? process.cwd());
  if (sub === 'show') {
    showGuard(ctx.project, a.bool('json'));
    return 0;
  }
  if (sub !== 'set') throw new UsageError(USAGE);
  if (isAgentSession()) {
    err('deir guard set is the human\'s decision; run it from your own terminal.');
    return 3;
  }
  const local = a.bool('local');
  const next = local ? nextLocal(ctx.project, a) : nextShared(ctx.project, a);
  if (a.bool('clear-extra')) delete next.extra;
  const extra = a.str('extra');
  if (extra !== undefined) next.extra = [...(next.extra ?? []), { pattern: extra, why: a.need('why') }];
  for (const k of ['block', 'allow', 'extra'] as const) if (next[k]?.length === 0) delete next[k];
  const guard = Object.keys(next).length === 0 ? undefined : next;
  let project = ctx.project;
  if (local) setLocalGuard(project.root, guard);
  else project = setProjectGuard(project.root, guard);
  eventStore(project.root).append({ type: 'guard.set', actor: 'human:cli', data: { guard: guard ?? null, ...(local ? { local: true } : {}) } });
  out(`${project.id}:`);
  showGuard(project, a.bool('json'));
  return 0;
}
