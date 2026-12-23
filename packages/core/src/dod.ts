// Definition of Done (data/dod.yaml): lane approvals, the design work of an item that touches UI, review
// verdicts, a test evidence row for each layer the stack needs, and docs. No git host or CI is consulted: everything is read from files.
import { hasNoTests, NO_TEST_CHECKS } from './test-framework.js';
import fs from 'node:fs';
import path from 'node:path';
import { dataDir, projectPaths } from './paths.js';
import { readText, readYaml } from './util/fs.js';
import { asBool, asRecord, asString, asStringList } from './util/coerce.js';
import { isApproved } from './approvals.js';
import { checkDesign, designRequired } from './design-gate.js';
import { loadFeature, updateFeature } from './features.js';
import { laneApprovalGates, loadLane } from './pipelines.js';
import { eventStore } from './events.js';
import type { ApprovalKind, FeatureStatus, GateLine, GateResult, Lane, Project } from './types.js';

interface DodConfig {
  approvalsFromLane: boolean;
  reviews: string[];
  tests: { suite: string; when: string }[];
  docsFile: string;
  docsMustContain: string;
}

function loadDod(): DodConfig {
  const d = asRecord(readYaml(path.join(dataDir(), 'dod.yaml')));
  const docs = asRecord(d.docs);
  return {
    approvalsFromLane: asBool(asRecord(d.approvals).from_lane, true),
    reviews: asStringList(d.reviews),
    tests: Object.entries(asRecord(d.tests)).map(([suite, rule]) => ({ suite, when: asString(asRecord(rule).when) })),
    docsFile: asString(docs.file, 'docs.md'),
    docsMustContain: asString(docs.must_contain, 'Docs updated:'),
  };
}

/** Last non-empty line of a file. */
export function lastLine(file: string): string {
  const lines = readText(file).split('\n').filter((l) => l.trim() !== '');
  return (lines[lines.length - 1] ?? '').trim();
}

/** Rows of the "## Test evidence" table: suite -> { command, result }. */
export function testEvidence(text: string): Record<string, { command: string; result: string }> {
  const rows: Record<string, { command: string; result: string }> = {};
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => /^#+\s*Test evidence\s*$/i.test(l.trim()));
  if (start < 0) return rows;
  for (const line of lines.slice(start + 1)) {
    if (/^#+\s/.test(line.trim())) break;
    if (!line.includes('|')) continue;
    const cells = line.split('|').map((c) => c.trim());
    if (cells[0] === '') cells.shift();
    if (cells[cells.length - 1] === '') cells.pop();
    const [suite, command, result] = cells;
    if (!suite || command === undefined || result === undefined || /^-+$/.test(suite) || suite.toLowerCase() === 'suite') continue;
    rows[suite.toLowerCase()] = { command, result };
  }
  return rows;
}

/** Test suites the Definition of Done requires for a project's stack. */
export function requiredSuites(project: Project): string[] {
  return loadDod()
    .tests.filter(({ when }) => {
      // "stack has backend" or several layers: "stack has backend|ai|cms".
      const m = when.match(/^stack has ([\w|]+)$/);
      if (m?.[1]) return m[1].split('|').some((l) => (project.stack[l as keyof Project['stack']] ?? []).length > 0);
      if (when === 'has_ui') return project.has_ui;
      return when === 'always';
    })
    .map((t) => t.suite);
}

/** Layers each test suite stands for (for the fix lane's "affected" tests). */
const SUITE_LAYER: Record<string, string> = { backend: 'backend', frontend: 'frontend', e2e: 'frontend', a11y: 'frontend', mobile: 'mobile', desktop: 'desktop', game: 'game' };

/** Suites a feature must show: the lane decides (whole stack, affected layers only, or none). */
export function suitesFor(project: Project, lane: Lane, feature: Pick<FeatureStatus, 'affects'>): string[] {
  const mode = lane.dod?.tests ?? 'stack';
  if (mode === 'none') return [];
  const all = requiredSuites(project);
  if (mode === 'stack' || !feature.affects.length) return all;
  const layers = new Set<string>(feature.affects);
  return all.filter((s) => layers.has(SUITE_LAYER[s] ?? s));
}

/** Check a feature against the Definition of Done. Reads files only; changes nothing. */
export function checkDod(project: Project, slug: string): GateResult {
  const dod = loadDod();
  const feature = loadFeature(project.root, slug);
  const lane = loadLane(feature.lane);
  const dir = projectPaths(project.root).feature(slug);
  const lines: GateLine[] = [];
  const missing: string[] = [];
  const pass = (text: string) => lines.push({ ok: true, text });
  const fail = (text: string, what: string) => {
    lines.push({ ok: false, text });
    missing.push(what);
  };

  if (dod.approvalsFromLane) {
    for (const gate of laneApprovalGates(lane, feature, project)) {
      if (isApproved(project.root, gate as ApprovalKind, slug)) pass(`approval ${gate}`);
      else fail(`approval ${gate} not given`, `${gate} approval from the human (ask in chat)`);
    }
  }

  if (designRequired(project, feature)) {
    const design = checkDesign(project.root, slug);
    lines.push(...design.lines);
    missing.push(...design.missing);
  }

  for (const f of lane.dod?.reviews ?? dod.reviews) {
    const p = path.join(dir, f);
    if (!fs.existsSync(p)) {
      fail(`${f} missing`, f);
      continue;
    }
    const last = lastLine(p);
    if (/^Verdict:\s*PASS$/i.test(last)) pass(`${f} Verdict: PASS`);
    else fail(`${f} (${last || 'empty'})`, `${f} with "Verdict: PASS"`);
  }

  const qa = path.join(dir, 'qa.md');
  const evidence = fs.existsSync(qa) ? testEvidence(readText(qa)) : {};
  const suites = suitesFor(project, lane, feature);
  if (suites.length && hasNoTests(project)) {
    // No test framework yet: the build, lint and type check stand in for the suites. A check the project does
    // not have may be "N/A"; at least one must pass. The QA report suggests the first tests.
    pass('no test framework in this repo: build, lint and typecheck stand in for test suites');
    let passed = 0;
    for (const check of NO_TEST_CHECKS) {
      const row = evidence[check];
      if (!row) fail(`test evidence: no "${check}" row in qa.md`, `a ${check} row (PASS, or N/A when the project has no ${check})`);
      else if (/^PASS\b/i.test(row.result)) {
        passed++;
        pass(`${check}: ${row.command} -> ${row.result}`);
      } else if (/^N\/A\b/i.test(row.result)) pass(`${check}: ${row.result}`);
      else fail(`test evidence: ${check} = ${row.result}`, `a passing ${check}`);
    }
    if (!passed && NO_TEST_CHECKS.every((c) => evidence[c])) fail('build, lint and typecheck are all N/A', 'at least one of build, lint, typecheck passing');
  } else for (const suite of suites) {
    const row = evidence[suite];
    if (!row) fail(`test evidence: no "${suite}" row in qa.md`, `test evidence for ${suite}`);
    else if (!/^PASS\b/i.test(row.result)) fail(`test evidence: ${suite} = ${row.result}`, `passing ${suite} tests`);
    else pass(`tests ${suite}: ${row.command} -> ${row.result}`);
  }

  const docs = path.join(dir, dod.docsFile);
  if (lane.dod?.docs === false) {
    // this lane asks for no docs file
  } else if (!fs.existsSync(docs)) fail(`${dod.docsFile} missing`, dod.docsFile);
  else if (!readText(docs).includes(dod.docsMustContain)) fail(`${dod.docsFile} has no "${dod.docsMustContain}" line`, `"${dod.docsMustContain}" in ${dod.docsFile}`);
  else pass(`docs: ${dod.docsFile}`);

  return { ok: missing.length === 0, feature: slug, lines, missing };
}

/** Run the Definition of Done, record the result (event + feature status), and return it. */
export function runGate(project: Project, slug: string, actor = 'deir'): GateResult {
  const result = checkDod(project, slug);
  updateFeature(project.root, slug, (s) => {
    s.gates.DoD = result.ok ? 'pass' : 'fail';
    if (result.ok && s.stage !== 'merge') s.stage = 'merge';
  });
  eventStore(project.root).append({ type: 'gate.result', feature: slug, actor, data: { gate: 'DoD', ok: result.ok, missing: result.missing } });
  return result;
}

/** Text lines for a gate result, PASS/FAIL prefixed. */
export function formatGate(result: GateResult): string[] {
  return [
    ...result.lines.map((l) => `${l.ok ? 'PASS' : 'FAIL'}  ${l.text}`),
    result.ok ? `DoD passed for ${result.feature}: ready for the human to merge.` : `DoD failed for ${result.feature}. Missing: ${result.missing.join('; ')}`,
  ];
}
