// A review passes only a change Deir can see. A PASS of the code reviewer, the security reviewer or QA is refused when
// nothing changed since the item's start, or that start is not known: at the handoff, in the runner's round and in the
// Definition of Done, whichever AI tool the reviewer runs on. A FAIL always counts. A refused PASS is no review round;
// refused twice for the same reason, the reviews stop until the reason is gone and the human is asked.
import fs from 'node:fs';
import path from 'node:path';
import { lastTextLine } from './design-files.js';
import { loadFeature, updateFeature } from './features.js';
import { hasHistory, ItemBaseError, itemChange, mergedAlready, nothingChanged, seenByBranch } from './item-base.js';
import { projectPaths } from './paths.js';
import { loadLane } from './pipelines.js';
import { parseAcVerdicts, RunRefusedError, runStatus } from './runner.js';
import type { FeatureStatus, Project } from './types.js';
import { nowIso, readText } from './util/fs.js';
import { sha256 } from './util/hash.js';

export const REVIEW_ROLES: readonly string[] = ['code-reviewer', 'security-reviewer', 'qa-tester'];
/** How often a PASS is refused for one reason before the reviews stop and the human is asked. */
const REFUSED_LIMIT = 2;

/** Why there is no change to review. `merged`: the work went into its base, or its branch is gone. */
export interface NoChange {
  why: 'empty' | 'unknown';
  text: string;
  merged: boolean;
}

/** Why a PASS cannot be accepted now, with the way on; null when the item has a change to review. */
export function noChange(project: Project, slug: string, from?: string): NoChange | null {
  if (!hasHistory(project)) return null;
  const again = 'Then review it again.';
  try {
    const c = itemChange(project, slug, from);
    const empty = nothingChanged(c);
    if (!empty) return null;
    return {
      why: 'empty',
      merged: mergedAlready(c),
      text: `${empty} Work in another folder: run the review there. A wrong start: ask the human, then "deir feature base ${slug} --set <branch or commit>". Nothing built yet: hand it to the builder. ${again}`,
    };
  } catch (e) {
    if (!(e instanceof ItemBaseError)) throw e;
    const elsewhere = seenByBranch(project, slug, from);
    return elsewhere === 'changed' ? null : { why: 'unknown', merged: elsewhere === 'gone', text: `${e.message} ${again}` };
  }
}

/** The file a reviewer's verdict is in, on the item's lane. */
export function verdictFile(feature: Pick<FeatureStatus, 'lane'>, role: string): string | undefined {
  return REVIEW_ROLES.includes(role) ? loadLane(feature.lane).steps.find((s) => s.role === role)?.writes[0] : undefined;
}

/** The reviewer's file when it says PASS (and no criterion in it fails), else null. */
function passFile(project: Project, feature: FeatureStatus, role: string): string | null {
  const name = verdictFile(feature, role);
  const file = name && path.join(projectPaths(project.root).feature(feature.slug), name);
  if (!file || !fs.existsSync(file)) return null;
  const text = readText(file);
  return /^Verdict:\s*PASS$/i.test(lastTextLine(text)) && !Object.values(parseAcVerdicts(text).verdicts).some((v) => v.verdict === 'FAIL') ? file : null;
}

/** Count a refused PASS and say why. `attempt` tells one review from the next: the same one handed off again counts once. */
export function refusePass(project: Project, slug: string, role: string, no: NoChange, attempt: string): string {
  const s = updateFeature(project.root, slug, (f) => {
    const had = f.refused?.[role];
    if (had?.why === no.why && had.attempt === attempt) return;
    f.refused = { ...f.refused, [role]: { why: no.why, times: had?.why === no.why ? had.times + 1 : 1, attempt, at: nowIso() } };
  });
  const stop = (s.refused?.[role]?.times ?? 0) >= REFUSED_LIMIT ? 'The PASS was refused twice for the same reason, so the reviews stop here: ask the human what to do. ' : '';
  return `the PASS of the ${role} on ${slug} is not accepted, and counts as no review round. ${stop}Why: ${no.text}`;
}

const attemptOf = (file: string) => sha256(`${fs.statSync(file).mtimeMs} ${readText(file)}`);

/** Throws when the change a reviewer passes is empty or unknown. Else the PASS, if there is one, is written down on the item. */
export function acceptPass(project: Project, slug: string, role: string, from?: string): void {
  const file = passFile(project, loadFeature(project.root, slug), role);
  if (!file) return;
  const no = noChange(project, slug, from);
  if (no) throw new RunRefusedError(refusePass(project, slug, role, no, attemptOf(file)));
  updateFeature(project.root, slug, (s) => {
    s.reviewed = { ...s.reviewed, [role]: nowIso() };
    delete s.refused;
  });
}

/** Why the reviews of an item stopped for the human, or null. Over as soon as there is a change to review. */
export function reviewsStopped(project: Project, feature: FeatureStatus, from?: string): string | null {
  const twice = Object.entries(feature.refused ?? {}).find(([, r]) => r.times >= REFUSED_LIMIT);
  const no = twice && noChange(project, feature.slug, from);
  return no && no.why === twice[1].why ? `the PASS of the ${twice[0]} was refused twice for the same reason, so the reviews stop: ask the human. ${no.text}` : null;
}

/**
 * Why the PASS in a reviewer's file does not count in the Definition of Done, or null. One accepted on a real change
 * stands once the work is merged, and an item from before this check keeps a gate it already passed.
 */
export function passProblem(feature: FeatureStatus, role: string, no: NoChange | null): string | null {
  if (!no || (no.merged && feature.reviewed?.[role])) return null;
  return !feature.rules && feature.gates.DoD === 'pass' ? null : no.text;
}

/** Whether `role`, started now on an item, reviews its change: QA first writes the tests, before there is one. */
export function startsReview(project: Project, feature: FeatureStatus, role: string): boolean {
  if (role !== 'qa-tester') return REVIEW_ROLES.includes(role);
  const run = runStatus(project, feature.slug);
  if (run.active) return run.stage === 'review' || run.stage === 'passed';
  const steps = loadLane(feature.lane).steps;
  return steps.findIndex((s) => s.id === feature.stage) > steps.findIndex((s) => s.role === 'builders');
}
