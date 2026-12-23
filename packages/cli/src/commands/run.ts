// deir run status|next|tests|edit|resume: the runner of a work item, the tests-first loop between the plan and
// the merge (see core runner.ts). The handoffs enforce it; these commands show it and record its inputs.
import { loadContext, recordTestEdit, recordTests, resumeRun, runNextLine, runStatus, type RunView } from '@deir/core';
import { err, isAgentSession, out, outJson, parse, UsageError } from '../args.js';
import { featureOrActive } from './feature.js';

const USAGE =
  'usage: deir run status|next [--feature <slug>] [--json] | tests --files <path>[,<path>] | edit --file <path> --reason "<why>" [--by <agent>] | resume';

function statusLines(v: RunView): string[] {
  if (!v.active) return [runNextLine(v)];
  const roles = v.reviewers.map((r) => r.role);
  return [
    `${v.feature}: ${v.stage}, review round ${v.round} (${v.failedRounds} of ${v.limit} allowed failed rounds used)`,
    ...v.criteria.map((c) => {
      const verdicts = roles.map((r) => `${r} ${c.verdicts[r]?.verdict ?? '-'}`).join(', ');
      return `  ${c.id}  red ${c.red ? 'yes' : 'no'}  test ${c.test}  review: ${verdicts}  ${c.text}`;
    }),
    `test files written first: ${v.testFiles.join(', ') || 'none recorded'}`,
    ...v.edits.map((e) => `test changed: ${e.file} by ${e.by}: ${e.reason}`),
    ...v.unexplainedEdits.map((f) => `test changed with no recorded reason: ${f}`),
    ...v.lastFails.map((f) => `last failed round: ${f.ac} (${f.by}): ${f.reason}`),
    runNextLine(v),
  ];
}

/** deir run <sub> */
export function runCommand(argv: string[]): number {
  const [sub, ...rest] = argv;
  const ctx = loadContext();
  if (sub === 'status' || sub === 'next') {
    const a = parse(rest, { feature: { type: 'string' }, json: { type: 'boolean' } });
    const v = runStatus(ctx.project, featureOrActive(ctx, a.str('feature') ?? a.positionals[0]));
    if (a.bool('json')) outJson(v);
    else out(...(sub === 'next' ? [runNextLine(v)] : statusLines(v)));
    return 0;
  }
  if (sub === 'tests') {
    const a = parse(rest, { feature: { type: 'string' }, files: { type: 'string' } });
    const slug = featureOrActive(ctx, a.str('feature'));
    const files = recordTests(ctx.project, slug, a.list('files'));
    out(`${slug}: ${files.length} test file${files.length === 1 ? '' : 's'} recorded before the build: ${files.join(', ')}`);
    return 0;
  }
  if (sub === 'edit') {
    const a = parse(rest, { feature: { type: 'string' }, file: { type: 'string' }, reason: { type: 'string' }, by: { type: 'string' } });
    const slug = featureOrActive(ctx, a.str('feature'));
    recordTestEdit(ctx.project, slug, a.need('file'), a.need('reason'), a.str('by') ?? (isAgentSession() ? 'agent' : 'human:cli'));
    out(`${slug}: the change to ${a.need('file')} is recorded with its reason; the reviewers see it in "deir run status".`);
    return 0;
  }
  if (sub === 'resume') {
    const a = parse(rest, { feature: { type: 'string' } });
    if (isAgentSession()) {
      err('deir run resume is for the human, not for an agent session. Ask them in the conversation; they resume the runner in their terminal.');
      return 3;
    }
    const slug = featureOrActive(ctx, a.str('feature') ?? a.positionals[0]);
    const r = resumeRun(ctx.project, slug);
    out(`${slug}: the runner goes on; up to ${r.limit} failed review rounds in all.`);
    return 0;
  }
  throw new UsageError(USAGE);
}
