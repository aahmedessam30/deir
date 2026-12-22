// deir guard: a project's guard rules. "show" is for anyone; "set" is the human's, at a terminal.
import { describeGuard, eventStore, GUARD_RULE_IDS, loadContext, setProjectGuard, type GuardConfig } from '@deir/core';
import { err, isAgentSession, out, outJson, parse, UsageError } from '../args.js';

const USAGE =
  'usage: deir guard [show] [--json] | set [--protect <branches> | --protect none] [--block <rules>] [--allow <rules>]\n' +
  `                  [--extra <regex> --why <text>] [--clear-extra] [--reset]   rules: ${GUARD_RULE_IDS.join(', ')}`;

function showGuard(guard: GuardConfig | undefined, json: boolean): void {
  const d = describeGuard(guard);
  if (json) return outJson(d);
  out(
    `guard rules (${d.source === 'project' ? 'set in .deir/project.yaml' : "Deir's defaults"})`,
    ...(d.error ? [`  error: ${d.error}. The guard refuses every tool call until it is fixed.`] : []),
    `  protected branches: ${d.protected_branches.length ? d.protected_branches.join(', ') : 'none'}`,
    ...d.rules.map((r) => `  ${r.on ? 'blocked' : 'allowed'}  ${r.id.padEnd(10)} ${r.label}${r.on === r.default_on ? '' : ' (changed from the default)'}`),
    ...d.extra.map((e) => `  blocked  /${e.pattern}/ ${e.why}`),
  );
}

export function guardCommand(argv: string[]): number {
  const [sub = 'show', ...rest] = argv;
  const a = parse(rest, {
    repo: { type: 'string' }, json: { type: 'boolean' }, protect: { type: 'string' }, block: { type: 'string' }, allow: { type: 'string' },
    extra: { type: 'string' }, why: { type: 'string' }, 'clear-extra': { type: 'boolean' }, reset: { type: 'boolean' },
  });
  const ctx = loadContext(a.str('repo') ?? process.cwd());
  if (sub === 'show') {
    showGuard(ctx.project.guard, a.bool('json'));
    return 0;
  }
  if (sub !== 'set') throw new UsageError(USAGE);
  if (isAgentSession()) {
    err('deir guard set is the human\'s decision; run it from your own terminal.');
    return 3;
  }
  const next: GuardConfig = a.bool('reset') ? {} : structuredClone(ctx.project.guard ?? {});
  const protect = a.str('protect');
  if (protect !== undefined) next.protected_branches = protect === 'none' ? [] : a.list('protect');
  for (const [flag, into, from] of [['block', 'block', 'allow'], ['allow', 'allow', 'block']] as const) {
    for (const id of a.list(flag)) {
      next[from] = (next[from] ?? []).filter((x) => x !== id);
      if (!(next[into] ?? []).includes(id)) next[into] = [...(next[into] ?? []), id];
    }
  }
  if (a.bool('clear-extra')) delete next.extra;
  const extra = a.str('extra');
  if (extra !== undefined) next.extra = [...(next.extra ?? []), { pattern: extra, why: a.need('why') }];
  for (const k of ['block', 'allow', 'extra'] as const) if (next[k]?.length === 0) delete next[k];
  const empty = Object.keys(next).length === 0;
  const project = setProjectGuard(ctx.project.root, empty ? undefined : next);
  eventStore(project.root).append({ type: 'guard.set', actor: 'human:cli', data: { guard: project.guard ?? null } });
  out(`${project.id}:`);
  showGuard(project.guard, a.bool('json'));
  return 0;
}
