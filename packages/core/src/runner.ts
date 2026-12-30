// The runner: the tests-first loop between the plan and the merge, enforced at every handoff.
//   1. tests   QA writes a failing test per acceptance criterion before the build, records the test files
//              ("deir run tests", hashed) and the failing run per criterion ("deir evidence add --stage red").
//   2. build   The builders work until every criterion has a passing tagged test row. They may change a test
//              file of step 1 only with a recorded reason ("deir run edit"), which the reviewers see.
//   3. review  The code reviewer and QA give PASS or FAIL per criterion ("- AC-2: FAIL: <reason>").
//   4. A FAIL goes straight back to the builders with the reason. After 3 failed rounds the runner stops and
//      waits for the human ("deir run resume" is theirs).
// The runner applies to an item whose spec (plan in the fix lane) has numbered criteria, on a lane with a build
// step, in a project with a test framework, also when the item was already in progress (past the build even): it
// then needs its RED runs first. Everything else is checked as before.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { acceptanceMode, acceptanceStatus, evidenceStatus, featureAcceptance, missingCriteria } from './acceptance.js';
import { designPending } from './design-gate.js';
import { eventStore } from './events.js';
import { loadFeature, updateFeature } from './features.js';
import { projectPaths } from './paths.js';
import { builderRoles, isUiBuilder, loadLane, stepIndexForRole } from './pipelines.js';
import { noChange, refusePass, reviewsStopped } from './review-change.js';
import { noTestReason, reproduceMissing, reproducesFirst } from './reproduce.js';
import { hasNoTests } from './test-framework.js';
import { nowIso, readText } from './util/fs.js';
import type { AcVerdict, FeatureStatus, Project, RunState } from './types.js';

/** Failed review rounds before the runner stops and asks the human. */
export const RUN_ROUND_LIMIT = 3;

/** The roles that review each criterion, in lane order; each writes its verdicts in its own step file. */
const REVIEWER_ROLES = ['code-reviewer', 'qa-tester'];

/** Thrown when the runner refuses a handoff or a record; the message says what to do instead. */
export class RunRefusedError extends Error {}

/** Where the loop is: tests to write, build until green, review per criterion, passed, or stopped for the human. */
export type RunStage = 'tests' | 'build' | 'review' | 'passed' | 'stopped';

/** One criterion in the runner's view. */
export interface RunCriterion {
  id: string;
  text: string;
  red: boolean;
  test: 'pass' | 'fail' | 'missing';
  /** The current round's verdict of each reviewer role (null: not given yet). */
  verdicts: Record<string, AcVerdict | null>;
}

/** What the runner sees for an item, and who goes next. */
export interface RunView {
  feature: string;
  active: boolean;
  /** Why the runner does not apply (when not active). */
  inactive?: string;
  stage: RunStage;
  round: number;
  failedRounds: number;
  limit: number;
  criteria: RunCriterion[];
  testFiles: string[];
  /** Test files of step 1 changed with no recorded reason. */
  unexplainedEdits: string[];
  edits: RunState['edits'];
  reviewers: { role: string; file: string }[];
  /** The failures of the last failed round. */
  lastFails: RunState['rounds'][number]['fails'];
  next: { who: string[]; why: string };
  /** The reviews stopped for the human: a PASS was refused twice for the same reason (review-change.ts). */
  held?: boolean;
  /** The state of the built pages (runNext in built-pages.ts); `pages_wait`: they come first, and `next` is about them. */
  pages?: string;
  pages_wait?: boolean;
}

export function emptyRun(): RunState {
  return { tests: {}, red: {}, edits: [], reviews: {}, rounds: [], fixing: false, limit: RUN_ROUND_LIMIT };
}

/** sha256 of a file, line endings normalised (a checkout on Windows hashes the same); "missing" when absent. */
export function fileHash(file: string): string {
  if (!fs.existsSync(file)) return 'missing';
  return crypto.createHash('sha256').update(readText(file).replace(/\r\n/g, '\n')).digest('hex');
}

/** A repo-relative path with forward slashes; throws for a path outside the repo. */
function repoPath(root: string, file: string): string {
  const rel = path.relative(root, path.resolve(root, file)).split(path.sep).join('/');
  if (!rel || rel.startsWith('../') || path.isAbsolute(rel)) throw new RunRefusedError(`${file} is not inside the project`);
  return rel;
}

/**
 * Per-criterion verdicts in a review file: list lines "- AC-1: PASS" and "- AC-2: FAIL: <reason>" (bold around the
 * id or the verdict is accepted, as is "FAIL - <reason>"). A FAIL with no reason is a problem. Fenced code is skipped.
 */
export function parseAcVerdicts(text: string): { verdicts: Record<string, AcVerdict>; problems: string[] } {
  const verdicts: Record<string, AcVerdict> = {};
  const problems: string[] = [];
  let fenced = false;
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    if (fenced) continue;
    const m = line.replace(/\*\*|__/g, '').match(/^\s*[-*+]\s+AC-(\d+)\s*:\s*(PASS|FAIL)\b\s*[:\-–—(]?\s*(.*?)\)?\s*$/i);
    if (!m?.[1] || String(Number(m[1])) !== m[1]) continue;
    const id = `AC-${m[1]}`;
    const verdict = (m[2] ?? '').toUpperCase() === 'PASS' ? 'PASS' : 'FAIL';
    const reason = (m[3] ?? '').trim();
    if (verdict === 'FAIL' && !reason) problems.push(`${id} is FAIL with no reason`);
    verdicts[id] = { verdict, reason };
  }
  return { verdicts, problems };
}

/** Why the runner does not apply to an item, or null when it does. */
function inactiveReason(project: Project, feature: FeatureStatus): string | null {
  const lane = loadLane(feature.lane);
  if (!lane.steps.some((s) => s.role === 'builders')) return `the ${lane.name} lane has no build step`;
  if (acceptanceMode(lane) === 'none') return `the ${lane.name} lane does not check acceptance criteria`;
  if (hasNoTests(project)) return 'the project has no test framework yet, so there is no failing test to write first';
  const ac = featureAcceptance(project, feature.slug);
  const noTest = ac.criteria.length ? undefined : noTestReason(project.root, feature.slug);
  if (noTest && reproducesFirst(feature)) return `plan.md says no test fits: ${noTest}`;
  if (!ac.criteria.length) return reproduceMissing(project, feature) ?? missingCriteria(project, feature.slug, lane) ?? `${ac.file ?? 'spec.md'} has no numbered acceptance criteria`;
  return null;
}

function reviewersOf(feature: FeatureStatus): { role: string; file: string }[] {
  const lane = loadLane(feature.lane);
  return REVIEWER_ROLES.flatMap((role) => {
    const step = lane.steps.find((s) => s.role === role);
    return step?.writes[0] ? [{ role, file: step.writes[0] }] : [];
  });
}

function currentRound(run: RunState): number {
  const last = run.rounds[run.rounds.length - 1];
  return run.rounds.length + (last?.result === 'PASS' ? 0 : 1);
}

const failedRounds = (run: RunState) => run.rounds.filter((r) => r.result === 'FAIL').length;

/** True when the builders worked on the item before the runner had its tests: an item in progress from before. */
function builtBeforeTests(project: Project, feature: FeatureStatus): boolean {
  if (feature.run?.build_started_at) return false;
  const steps = loadLane(feature.lane).steps;
  const past = steps.findIndex((s) => s.id === feature.stage) > steps.findIndex((s) => s.role === 'builders');
  return past || builderRoles(project).some((r) => feature.agents[r]);
}

/** The runner's view of an item. Reads files and the item's status; changes nothing. */
export function runStatus(project: Project, slug: string): RunView {
  const feature = loadFeature(project.root, slug);
  const run = feature.run ?? emptyRun();
  const reviewers = reviewersOf(feature);
  const inactive = inactiveReason(project, feature);
  const ac = acceptanceStatus(project, slug);
  const round = currentRound(run);
  const criteria: RunCriterion[] = ac.coverage.map((c) => ({
    id: c.id,
    text: c.text,
    red: !!run.red[c.id],
    test: c.status,
    verdicts: Object.fromEntries(reviewers.map((r) => {
      const rec = run.reviews[r.role];
      return [r.role, rec && rec.round === round ? (rec.verdicts[c.id] ?? null) : null];
    })),
  }));
  const unexplainedEdits = Object.entries(run.tests)
    .filter(([file, hash]) => {
      const now = fileHash(path.join(project.root, file));
      return now !== hash && !run.edits.some((e) => e.file === file && e.hash === now);
    })
    .map(([file]) => file);
  const lastFail = [...run.rounds].reverse().find((r) => r.result === 'FAIL');
  const view: RunView = {
    feature: slug,
    active: !inactive,
    ...(inactive ? { inactive } : {}),
    stage: 'tests',
    round,
    failedRounds: failedRounds(run),
    limit: run.limit,
    criteria,
    testFiles: Object.keys(run.tests),
    unexplainedEdits,
    edits: run.edits,
    reviewers,
    lastFails: lastFail?.fails ?? [],
    next: { who: [], why: '' },
  };
  const builders = builderRoles(project);
  const builderWho = builders.length ? builders : ['chief-of-staff'];
  const ids = (list: RunCriterion[]) => list.map((c) => c.id).join(', ');
  const noRed = criteria.filter((c) => !c.red);
  const notGreen = criteria.filter((c) => c.test !== 'pass');
  if (run.stopped) {
    view.stage = 'stopped';
    view.next = { who: ['human'], why: `${run.stopped.reason} The runner stopped: ask the human whether to go on ("deir run resume", theirs) or change the spec.` };
  } else if (!view.testFiles.length || noRed.length) {
    view.stage = 'tests';
    const late = noRed.length && builtBeforeTests(project, feature)
      ? `this item was in progress before its tests were written, and follows the runner too: ${ids(noRed)} ${noRed.length === 1 ? 'needs' : 'need'} a failing (RED) run first, against the code from before the change (a worktree of the commit "deir feature base" prints); `
      : '';
    const plan = reproduceMissing(project, feature);
    view.next = plan ? { who: ['architect'], why: plan } : {
      who: ['qa-tester'],
      why: late + (!view.testFiles.length
        ? `write a failing test for each criterion (${ids(criteria)}) before the build, then record the files ("deir run tests --files <paths>") and each failing run ("deir evidence add --stage red ... --ac <ids>")`
        : `no failing (RED) test run is recorded for ${ids(noRed)}: run the new tests before the build and record it ("deir evidence add --stage red --suite <suite> --command <command> --result \\"FAIL (...)\\" --ac ${noRed.map((c) => c.id).join(',')}")`),
    };
  } else if (run.fixing || notGreen.length || ac.problems.length || ac.unknown.length || unexplainedEdits.length) {
    view.stage = 'build';
    const why: string[] = [];
    if (run.fixing && lastFail) why.push(`review round ${lastFail.round} failed: ${lastFail.fails.map((f) => `${f.ac} (${f.by}: ${f.reason})`).join('; ')}`);
    if (notGreen.length) why.push(`not green yet: ${notGreen.map((c) => `${c.id} ${c.test === 'fail' ? 'has a failing test' : 'has no passing test'}`).join(', ')}`);
    if (ac.problems.length || ac.unknown.length) why.push(`acceptance criteria problems: ${[...ac.problems, ...ac.unknown.map((id) => `qa.md tags ${id}`)].join('; ')}`);
    if (unexplainedEdits.length) why.push(`${unexplainedEdits.join(', ')} changed since QA wrote the tests: restore ${unexplainedEdits.length === 1 ? 'it' : 'them'} or record why ("deir run edit --file <path> --reason \\"...\\"")`);
    // The UI builders wait for the design (design-gate.ts); the other builders go on meanwhile.
    const design = designPending(project, feature);
    const free = design.length ? builders.filter((r) => !isUiBuilder(project, r)) : builderWho;
    if (design.length) why.push(`${free.length ? 'the UI builders wait' : 'the build waits'} for the design: ${design.join('; ')}`);
    view.next = { who: free.length ? free : ['ui-designer'], why: why.join('; ') };
  } else if (run.rounds[run.rounds.length - 1]?.result === 'PASS') {
    view.stage = 'passed';
    view.next = { who: [], why: `every criterion passed review in round ${round}: the lane goes on to its next steps and the Definition of Done` };
  } else {
    view.stage = 'review';
    const due = reviewers.filter((r) => run.reviews[r.role]?.round !== round);
    view.next = {
      who: due.map((r) => r.role),
      why: `review round ${round} of at most ${run.limit}: check each criterion by number in ${due.map((r) => r.file).join(' and ')} ("- AC-1: PASS" or "- AC-1: FAIL: <reason>")`,
    };
  }
  // The build goes on; only a review waits for the human here.
  const held = inactive || view.stage === 'review' || view.stage === 'passed' ? reviewsStopped(project, feature) : null;
  if (held) {
    view.held = true;
    view.next = { who: ['human'], why: held };
  }
  return view;
}

/** One line for the chief of staff (and the Stop hook): the next agent and why. */
export function runNextLine(view: RunView): string {
  if (view.held) return `${view.feature} (review): next human: ${view.next.why}`;
  if (view.pages_wait) return `${view.feature} (built pages): next ${view.next.who.join(' + ')}: ${view.next.why}.`;
  const pages = view.pages ? ` ${view.pages[0]!.toUpperCase()}${view.pages.slice(1)}.` : '';
  if (!view.active) return `${view.feature}: the runner does not apply (${view.inactive}).${pages}`;
  if (view.stage === 'passed') return `${view.feature}: ${view.next.why}.${pages}`;
  return `${view.feature} (${view.stage}, round ${view.round}): next ${view.next.who.join(' + ') || 'nobody'}: ${view.next.why}.${pages}`;
}

function save(project: Project, slug: string, change: (run: RunState) => void): RunState {
  const s = updateFeature(project.root, slug, (f) => {
    const run = f.run ?? emptyRun();
    change(run);
    f.run = run;
  });
  return s.run ?? emptyRun();
}

function assertActive(project: Project, slug: string): void {
  const why = inactiveReason(project, loadFeature(project.root, slug));
  if (why) throw new RunRefusedError(`the runner does not apply to ${slug}: ${why}`);
}

/**
 * Record the test files QA wrote before the build, with their hashes. Before the build a file can be recorded
 * again (its hash is replaced); once the build started only new files can be added: a change to a recorded one
 * goes through recordTestEdit, with a reason.
 */
export function recordTests(project: Project, slug: string, files: string[], actor = 'qa-tester'): string[] {
  assertActive(project, slug);
  if (!files.length) throw new RunRefusedError('name the test files: --files <path>[,<path>]');
  const rels = files.map((f) => repoPath(project.root, f));
  for (const f of rels) if (!fs.existsSync(path.join(project.root, f))) throw new RunRefusedError(`no file ${f}`);
  const run = loadFeature(project.root, slug).run;
  const locked = run?.build_started_at ? rels.filter((f) => run.tests[f] !== undefined) : [];
  if (locked.length) {
    throw new RunRefusedError(`the build has started: ${locked.join(', ')} ${locked.length === 1 ? 'is' : 'are'} recorded already; record a change with a reason ("deir run edit --file <path> --reason \\"...\\"")`);
  }
  save(project, slug, (r) => {
    for (const f of rels) r.tests[f] = fileHash(path.join(project.root, f));
  });
  eventStore(project.root).append({ type: 'run.tests', actor, feature: slug, data: { files: rels } });
  return rels;
}

/** Record the failing (RED) run of new tests for some criteria, before the build. */
export function recordRed(project: Project, slug: string, row: { suite: string; command: string; result: string; acs: string[] }, actor = 'qa-tester'): void {
  assertActive(project, slug);
  if (evidenceStatus(row.result) !== 'fail' || !/^FAIL\b/i.test(row.result)) throw new RunRefusedError('a RED run fails: --result starts with FAIL, for example "FAIL (2 failed)"');
  if (!row.acs.length) throw new RunRefusedError('name the criteria the failing run is for: --ac AC-1,AC-2');
  const run = loadFeature(project.root, slug).run;
  const again = run?.build_started_at ? row.acs.filter((id) => run.red[id]) : [];
  if (again.length) throw new RunRefusedError(`the build has started: the RED run of ${again.join(', ')} is recorded already`);
  const at = nowIso();
  save(project, slug, (r) => {
    for (const id of row.acs) r.red[id] = { suite: row.suite, command: row.command, result: row.result, at };
  });
  eventStore(project.root).append({ type: 'run.red', actor, feature: slug, data: { suite: row.suite, command: row.command, result: row.result, acs: row.acs } });
}

/** Record why a test file written before the build was changed; the reviewers see it in "deir run status". */
export function recordTestEdit(project: Project, slug: string, file: string, reason: string, actor = 'agent'): void {
  const rel = repoPath(project.root, file);
  const run = loadFeature(project.root, slug).run;
  if (!run || run.tests[rel] === undefined) throw new RunRefusedError(`${rel} is not a test file QA recorded for ${slug} (deir run status lists them)`);
  if (!reason.trim()) throw new RunRefusedError('--reason is required: say why the test had to change');
  const hash = fileHash(path.join(project.root, rel));
  save(project, slug, (r) => r.edits.push({ file: rel, hash, reason: reason.trim(), by: actor, at: nowIso() }));
  eventStore(project.root).append({ type: 'run.test_edit', actor, feature: slug, data: { file: rel, reason: reason.trim() } });
}

/**
 * Read a reviewer's per-criterion verdicts for the current round and record them. A FAIL closes the round as
 * failed at once and sends the work back to the builders; at the limit of failed rounds the runner stops. The
 * round passes when every reviewer gave PASS for every criterion. Throws when a criterion has no verdict, a FAIL
 * has no reason, or the file is unchanged since the reviewer's previous round.
 */
export function recordReview(project: Project, slug: string, role: string): RunView {
  const before = runStatus(project, slug);
  const reviewer = before.reviewers.find((r) => r.role === role);
  if (!before.active || before.stage !== 'review' || !reviewer) return before;
  const file = path.join(projectPaths(project.root).feature(slug), reviewer.file);
  const parsed = parseAcVerdicts(fs.existsSync(file) ? readText(file) : '');
  const missing = before.criteria.filter((c) => !parsed.verdicts[c.id]).map((c) => c.id);
  if (missing.length || parsed.problems.length) {
    throw new RunRefusedError(
      `${reviewer.file} needs a verdict for each criterion, one list line each ("- AC-1: PASS" or "- AC-2: FAIL: <reason>"): ${[
        ...(missing.length ? [`no verdict for ${missing.join(', ')}`] : []),
        ...parsed.problems,
      ].join('; ')}`,
    );
  }
  const hash = fileHash(file);
  const run = loadFeature(project.root, slug).run ?? emptyRun();
  const prev = run.reviews[role];
  if (prev && prev.round < before.round && prev.hash === hash) {
    throw new RunRefusedError(`${reviewer.file} is unchanged since review round ${prev.round}: check each criterion again for round ${before.round}`);
  }
  const verdicts = Object.fromEntries(before.criteria.map((c) => [c.id, parsed.verdicts[c.id] as AcVerdict]));
  const fails = Object.entries(verdicts).filter(([, v]) => v.verdict === 'FAIL').map(([ac, v]) => ({ ac, by: role, reason: v.reason }));
  const no = fails.length ? null : noChange(project, slug);
  if (no) throw new RunRefusedError(refusePass(project, slug, role, no, hash));
  const at = nowIso();
  let closed: 'PASS' | 'FAIL' | null = null;
  let stopped = false;
  save(project, slug, (r) => {
    r.reviews[role] = { round: before.round, hash, verdicts };
    if (fails.length) {
      r.rounds.push({ round: before.round, result: 'FAIL', fails, at });
      r.fixing = true;
      closed = 'FAIL';
      if (failedRounds(r) >= r.limit) {
        r.stopped = { at, reason: `${failedRounds(r)} review rounds failed (the limit is ${r.limit}); the last: ${fails.map((f) => `${f.ac} (${f.reason})`).join('; ')}.` };
        stopped = true;
      }
    } else if (before.reviewers.every((x) => x.role === role || r.reviews[x.role]?.round === before.round)) {
      r.rounds.push({ round: before.round, result: 'PASS', fails: [], at });
      closed = 'PASS';
    }
  });
  const events = eventStore(project.root);
  events.append({ type: 'run.review', actor: role, feature: slug, data: { round: before.round, fails: fails.map((f) => f.ac) } });
  if (closed) events.append({ type: 'run.round', actor: role, feature: slug, data: { round: before.round, result: closed } });
  if (stopped) events.append({ type: 'run.stopped', actor: role, feature: slug, data: { round: before.round } });
  return runStatus(project, slug);
}

/** Whether the tests are green and only the reviews are left, or done. */
export const reviewLeft = (view: RunView): boolean => view.stage === 'review' || view.stage === 'passed';

/**
 * Whether the round's review is under way when `role` ends its turn: a reviewer gave its verdicts, or `role` wrote its
 * first ones, for every criterion. Its file from an earlier round is no new review.
 */
export function reviewBegun(project: Project, slug: string, role: string): boolean {
  const view = runStatus(project, slug);
  if (!view.active || view.stage !== 'review') return false;
  const reviews = loadFeature(project.root, slug).run?.reviews ?? {};
  if (Object.values(reviews).some((r) => r.round === view.round)) return true;
  const file = view.reviewers.find((r) => r.role === role)?.file;
  if (!file || reviews[role]) return false;
  const { verdicts } = parseAcVerdicts(readText(path.join(projectPaths(project.root).feature(slug), file)));
  return view.criteria.length > 0 && view.criteria.every((c) => verdicts[c.id]);
}

/** The human resumes a stopped run: it gets RUN_ROUND_LIMIT more failed rounds. */
export function resumeRun(project: Project, slug: string, actor = 'human:cli'): RunState {
  const run = loadFeature(project.root, slug).run;
  if (!run?.stopped) throw new RunRefusedError(`the runner of ${slug} is not stopped`);
  const r = save(project, slug, (x) => {
    delete x.stopped;
    x.limit = failedRounds(x) + RUN_ROUND_LIMIT;
  });
  eventStore(project.root).append({ type: 'run.resumed', actor, feature: slug, data: { limit: r.limit } });
  return r;
}

/**
 * Check a handoff against the runner, and record what it implies. A reviewer handing off records its verdicts
 * first. Then: nobody past the build starts while the item waits for its tests; the builders do not start before
 * every criterion has a RED run; nobody past the build starts while a criterion is not green or a test file was
 * changed with no reason; after a failed round only a builder hands the work on; a stopped run goes nowhere but
 * to the chief of staff. Steps before the build (a plan to fix, say) are always allowed. Throws RunRefusedError.
 * Returns the step the item is at when that is not the receiver's own step: QA writing the tests first works
 * at the build step, not at its later qa step. `pictureStep`: QA hands on from the pictures of the built pages,
 * which is no review of the criteria.
 */
export function checkRunHandoff(project: Project, feature: FeatureStatus, from: string, to: string, pictureStep = false): string | null {
  if (to === 'chief-of-staff') return null;
  // A lane that requires criteria starts no code without them, with or without a test framework.
  const missing = builderRoles(project).includes(to) ? missingCriteria(project, feature.slug, loadLane(feature.lane)) : null;
  if (missing) throw new RunRefusedError(`the build of ${feature.slug} cannot start: ${missing}.`);
  if (inactiveReason(project, feature)) return null;
  let view = runStatus(project, feature.slug);
  if (!pictureStep && view.stage === 'review' && view.reviewers.some((r) => r.role === from)) view = recordReview(project, feature.slug, from);
  const lane = loadLane(feature.lane);
  const buildAt = lane.steps.findIndex((s) => s.role === 'builders');
  const toAt = to === 'human' ? lane.steps.length : stepIndexForRole(lane, project, to);
  if (view.stage === 'stopped') throw new RunRefusedError(`${feature.slug}: ${view.next.why}`);
  if (toAt < 0 || toAt < buildAt) return null;
  const refuse = (why: string) => new RunRefusedError(`the runner refuses ${from} -> ${to} on ${feature.slug}: ${why}.`);
  const builders = builderRoles(project);
  if (toAt === buildAt) {
    if (view.stage === 'tests') throw refuse(`the tests come first. ${view.next.why}`);
    if (!feature.run?.build_started_at) save(project, feature.slug, (r) => (r.build_started_at = nowIso()));
    return null;
  }
  if (view.stage === 'tests') {
    if (to === 'qa-tester') return lane.steps[buildAt]?.id ?? null;
    throw refuse(`the tests come first. ${view.next.why}`);
  }
  if (view.stage === 'build') {
    const dirty = view.criteria.some((c) => c.test !== 'pass') || view.unexplainedEdits.length > 0;
    const fixing = loadFeature(project.root, feature.slug).run?.fixing ?? false;
    if (dirty || (fixing && !builders.includes(from))) throw refuse(view.next.why);
    save(project, feature.slug, (r) => (r.fixing = false));
    return null;
  }
  if (view.stage === 'review' && to === 'human') throw refuse(view.next.why);
  return null;
}
