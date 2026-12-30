// deir ac list|check|status: the numbered acceptance criteria of a work item. deir evidence add|list: the rows of
// its "## Test evidence" table, each tagged with the criteria it proves.
import fs from 'node:fs';
import path from 'node:path';
import {
  acceptanceStatus, addTestEvidence, evidenceStatus, featureAcceptance, loadContext, loadFeature, loadLane, missingCriteria, namesPassword, parseAcceptanceCriteria, parseAcTags, projectPaths, readText, recordRed,
  testEvidenceRows, type AcceptanceParse,
} from '@deir/core';
import { out, outJson, parse, UsageError } from '../args.js';
import { featureOrActive } from './feature.js';

const FORMAT = 'write each one as a list line "- AC-<n>: <text>", numbered from AC-1 with no gaps';

/** deir ac list|check|status [--feature <slug>] [--file <path>] [--json] */
export function acCommand(argv: string[]): number {
  const [sub, ...rest] = argv;
  if (sub !== 'list' && sub !== 'check' && sub !== 'status') throw new UsageError('usage: deir ac list|check|status [--feature <slug>] [--json]; deir ac check --file <path>');
  const a = parse(rest, { feature: { type: 'string' }, file: { type: 'string' }, json: { type: 'boolean' } });
  const file = a.str('file');
  if (file && sub !== 'check') throw new UsageError('--file goes with deir ac check only');
  let parsed: AcceptanceParse & { file: string | null };
  let slug: string | undefined;
  let required: string | null = null;
  if (file) {
    const p = path.resolve(file);
    if (!fs.existsSync(p)) throw new UsageError(`no file ${file}`);
    parsed = { file, ...parseAcceptanceCriteria(readText(p)) };
  } else {
    const ctx = loadContext();
    slug = featureOrActive(ctx, a.str('feature') ?? a.positionals[0]);
    required = missingCriteria(ctx.project, slug, loadLane(loadFeature(ctx.project.root, slug).lane));
    if (sub === 'status') {
      const s = acceptanceStatus(ctx.project, slug);
      if (a.bool('json')) outJson({ feature: slug, ...s, ok: s.ok && !required, ...(required ? { problems: [...s.problems, required] } : {}) });
      else if (required && !s.problems.length) out(`${slug}: ${required}`);
      else if (!s.criteria.length && !s.problems.length) out(`${slug}: no acceptance criteria in ${s.file ?? 'spec.md (not written yet)'}`);
      else
        out(
          ...s.coverage.map((c) => `${c.status === 'pass' ? 'PASS' : 'FAIL'}  ${c.id}${c.status === 'pass' ? '' : c.status === 'fail' ? ' has a failing test' : ' has no passing test'}: ${c.text}`),
          ...s.problems.map((p) => `FAIL  ${s.file}: ${p}`),
          ...s.unknown.map((id) => `FAIL  qa.md tags ${id}, which ${s.file} does not have`),
          s.ok ? `${slug}: every acceptance criterion has a passing test.` : `${slug}: not every acceptance criterion has a passing test.`,
        );
      return s.ok && !required ? 0 : 1;
    }
    parsed = featureAcceptance(ctx.project, slug);
    if (!parsed.file) {
      if (a.bool('json')) outJson({ feature: slug, file: null, criteria: [], problems: ['no spec.md or plan.md yet', ...(required ? [required] : [])], ok: false });
      else out(`${slug}: no spec.md or plan.md yet`, ...(required ? [`${slug}: ${required}`] : []));
      return sub === 'check' ? 1 : 0;
    }
  }
  const where = parsed.file ?? 'spec.md';
  const none = parsed.criteria.length === 0;
  const ok = !none && parsed.problems.length === 0;
  if (a.bool('json')) {
    outJson({ ...(slug ? { feature: slug } : {}), file: parsed.file, criteria: parsed.criteria, problems: none && !parsed.problems.length ? [required ?? `no acceptance criteria: ${FORMAT}`] : parsed.problems, ok });
    return sub === 'check' && !ok ? 1 : 0;
  }
  if (sub === 'list') {
    out(...parsed.criteria.map((c) => `${c.id}: ${c.text}`), ...parsed.problems.map((p) => `problem: ${p}`), ...(none ? [`no acceptance criteria in ${where}`] : []));
    return 0;
  }
  if (ok) {
    out(`${where}: ${parsed.criteria.length} acceptance criteria, AC-1 to AC-${parsed.criteria.length}, format OK`);
    return 0;
  }
  out(...parsed.problems.map((p) => `${where}: ${p}`), ...(none ? [required ? `${slug}: ${required}` : `${where}: no acceptance criteria; ${FORMAT}`] : []));
  return 1;
}

/** deir evidence add --suite <s> --command <c> --result <r> [--ac AC-1,AC-2] [--stage red|green] [--feature <slug>] | list [--json] */
export function evidenceCommand(argv: string[]): number {
  const [sub, ...rest] = argv;
  const ctx = loadContext();
  if (sub === 'add') {
    const a = parse(rest, { feature: { type: 'string' }, suite: { type: 'string' }, command: { type: 'string' }, result: { type: 'string' }, ac: { type: 'string' }, stage: { type: 'string' } });
    const stage = a.str('stage') ?? 'green';
    if (stage !== 'red' && stage !== 'green') throw new UsageError('--stage is red (the failing run of new tests, before the build) or green (the default)');
    const slug = featureOrActive(ctx, a.str('feature'));
    const suite = a.need('suite');
    if (!/^[a-z0-9][a-z0-9_-]*$/i.test(suite)) throw new UsageError('--suite is one word, such as backend, frontend, e2e, a11y, build or manual');
    const result = a.need('result');
    if (evidenceStatus(result) === 'fail' && !/^FAIL\b/i.test(result)) throw new UsageError('--result starts with PASS, FAIL or N/A, for example "PASS (12 passed)"');
    const secret = [a.need('command'), result].find(namesPassword);
    if (secret) throw new UsageError('there is a password in this command or its result, and they are kept: run it with the password from the environment (for example "$TEST_PASSWORD"), and record that');
    const tags = parseAcTags(a.str('ac') ?? '');
    if (tags.bad.length) throw new UsageError(`--ac: not an acceptance criterion id: ${tags.bad.join(', ')} (use AC-1,AC-2)`);
    if (tags.ids.length) {
      const known = featureAcceptance(ctx.project, slug);
      const ids = new Set(known.criteria.map((c) => c.id));
      const unknown = tags.ids.filter((id) => !ids.has(id));
      if (unknown.length) throw new UsageError(`--ac: ${unknown.join(', ')} not in ${known.file ?? 'spec.md (not written yet)'}${ids.size ? ` (it has ${[...ids].join(', ')})` : ''}`);
    }
    if (stage === 'red') {
      // The failing run before the build goes to the runner's record, not to the qa.md table the DoD reads.
      recordRed(ctx.project, slug, { suite: suite.toLowerCase(), command: a.need('command'), result, acs: tags.ids });
      out(`RED run recorded for ${tags.ids.join(', ')}: ${suite.toLowerCase()} ${result}`);
      return 0;
    }
    const file = addTestEvidence(ctx.project, slug, { suite, command: a.need('command'), result, acs: tags.ids });
    out(`test evidence recorded in ${path.relative(ctx.project.root, file).replace(/\\/g, '/')}: ${suite.toLowerCase()} ${result}${tags.ids.length ? ` for ${tags.ids.join(', ')}` : ''}`);
    return 0;
  }
  if (sub === 'list') {
    const a = parse(rest, { feature: { type: 'string' }, json: { type: 'boolean' } });
    const slug = featureOrActive(ctx, a.str('feature') ?? a.positionals[0]);
    const qa = path.join(projectPaths(ctx.project.root).feature(slug), 'qa.md');
    const rows = fs.existsSync(qa) ? testEvidenceRows(readText(qa)) : [];
    if (a.bool('json')) outJson({ feature: slug, rows });
    else if (!rows.length) out(`${slug}: no test evidence rows in qa.md yet`);
    else out(...rows.map((r) => `${r.suite}  ${r.command}  ->  ${r.result}${r.acs.length ? `  [${r.acs.join(', ')}]` : ''}`));
    return 0;
  }
  throw new UsageError('usage: deir evidence add --suite <suite> --command <command> --result "PASS (...)" [--ac AC-1,AC-2] [--stage red|green] [--feature <slug>] | list [--feature <slug>] [--json]');
}
