// One work item as the Features page shows it: its acceptance criteria with the test and reviewer verdicts, the
// review rounds, the request in the human's words (brief.md) and the plan (plan.md). Also editing a criterion
// in place while the criteria are still a draft. Reads and writes the item's files and its status only.
import fs from 'node:fs';
import path from 'node:path';
import { acceptanceFile, acceptanceStatus } from './acceptance.js';
import { eventStore } from './events.js';
import { loadFeature, updateFeature } from './features.js';
import { projectPaths } from './paths.js';
import { readText, writeText } from './util/fs.js';
import type { FeatureOrigin, FeatureStatus, Project } from './types.js';

/** A verdict as the page shows it. */
export type Verdict = 'PASS' | 'FAIL' | null;

/** One criterion and how far it is. `text` is null where it is not known (a server the text is not shared with). */
export interface CriterionFacts {
  id: string;
  text: string | null;
  /** QA recorded a failing run of its test before the build. */
  red: boolean;
  /** Its tagged test rows in qa.md. */
  test: 'pass' | 'fail' | 'missing';
  /** The latest verdict of the code reviewer and of QA. */
  review: Verdict;
  qa: Verdict;
}

/** A closed review round. A reason is null where it is not known. */
export interface RoundFacts {
  round: number;
  result: 'PASS' | 'FAIL';
  at: string;
  fails: { ac: string; by: string; reason: string | null }[];
}

export interface FeatureFacts {
  criteria: CriterionFacts[];
  /** The round the work is in (1 before any review). */
  round: number;
  failed_rounds: number;
  /** Failed rounds allowed before the runner stops. */
  limit: number;
  /** The runner stopped at its limit and waits for the human. */
  stopped_at: string | null;
  rounds: RoundFacts[];
  /** The request in the human's words, and the plan, as written (null when not written or not known). */
  brief: string | null;
  plan: string | null;
  origin: FeatureOrigin | null;
}

/** The most of a brief and of a plan that is shown (and sent, where the project shares its text). */
export const BRIEF_MAX = 4_000;
export const PLAN_MAX = 20_000;
/** The longest criterion text the page writes. */
export const CRITERION_MAX = 500;

const PLACEHOLDER = /^\(The chief of staff writes the request here/;

/** brief.md without its title line, or null when only the placeholder is there. */
function briefText(file: string): string | null {
  if (!fs.existsSync(file)) return null;
  const body = readText(file).replace(/\r\n/g, '\n').replace(/^#[^\n]*\n+/, '').trim();
  return body && !PLACEHOLDER.test(body) ? body.slice(0, BRIEF_MAX) : null;
}

function planText(file: string): string | null {
  if (!fs.existsSync(file)) return null;
  const body = readText(file).replace(/\r\n/g, '\n').trim();
  return body ? body.slice(0, PLAN_MAX) : null;
}

/** The item as the Features page shows it, from its files and status. */
export function featureFacts(project: Pick<Project, 'root'>, status: FeatureStatus): FeatureFacts {
  const dir = projectPaths(project.root).feature(status.slug);
  const ac = acceptanceStatus(project as Project, status.slug);
  const run = status.run;
  const latest = (role: string, id: string): Verdict => run?.reviews[role]?.verdicts[id]?.verdict ?? null;
  const last = run?.rounds[run.rounds.length - 1];
  const failed = run ? run.rounds.filter((r) => r.result === 'FAIL').length : 0;
  return {
    criteria: ac.coverage.map((c) => ({ id: c.id, text: c.text, red: !!run?.red[c.id], test: c.status, review: latest('code-reviewer', c.id), qa: latest('qa-tester', c.id) })),
    // A stopped run stays at its last round; otherwise the next one is under way after a failed one.
    round: run ? run.rounds.length + (last?.result === 'PASS' || run.stopped || !last ? 0 : 1) || 1 : 1,
    failed_rounds: failed,
    limit: run?.limit ?? 3,
    stopped_at: run?.stopped?.at ?? null,
    rounds: (run?.rounds ?? []).map((r) => ({ round: r.round, result: r.result, at: r.at, fails: r.fails.map((f) => ({ ac: f.ac, by: f.by, reason: f.reason || null })) })),
    brief: briefText(path.join(dir, 'brief.md')),
    plan: planText(path.join(dir, 'plan.md')),
    origin: status.origin ?? null,
  };
}

/** Thrown when the criteria cannot be changed any more; the message says why. */
export class CriteriaLockedError extends Error {}

/** Thrown for a change that is not right: no text, too long, or an id the item does not have. */
export class CriterionInputError extends Error {}

/**
 * Why the criteria of an item can no longer be changed here, or null while they are a draft: the gate of the
 * file they are in is approved (G1 for spec.md, G2 for plan.md in the fix lane), or QA has recorded tests.
 */
export function criteriaLocked(project: Pick<Project, 'root'>, status: FeatureStatus): string | null {
  const src = acceptanceFile(project as Project, status.slug);
  if (!src.file) return 'there is no spec yet: the criteria are written by the product manager first';
  const gate = src.file === 'spec.md' ? 'G1' : 'G2';
  if (status.gates[gate] === 'approved') return `the criteria are approved (${gate}); change them in ${src.file} and ask for a new approval`;
  if (status.run && Object.keys(status.run.tests).length) return 'QA has written tests for them already';
  return null;
}

/** A change to one criterion: new text for `id`, a new criterion (no id), or removing `id` (text null). */
export interface CriterionChange {
  id?: string;
  text: string | null;
  actor?: string;
}

/**
 * Change a criterion in the item's spec.md (plan.md in the fix lane), in place. A removed criterion's followers
 * are numbered down so the ids still run from AC-1. Bumps the item's status so the change is seen and synced.
 * Throws CriteriaLockedError when the criteria are locked, or for an unknown id or text that is empty or too long.
 */
export function changeCriterion(project: Pick<Project, 'root'>, slug: string, change: CriterionChange): FeatureFacts {
  const status = loadFeature(project.root, slug);
  const locked = criteriaLocked(project, status);
  if (locked) throw new CriteriaLockedError(`${slug}: ${locked}`);
  const text = change.text === null ? null : change.text.replace(/\s+/g, ' ').trim();
  if (text !== null && !text) throw new CriterionInputError('a criterion needs some text');
  if (text !== null && text.length > CRITERION_MAX) throw new CriterionInputError(`a criterion is at most ${CRITERION_MAX} characters`);
  const file = acceptanceFile(project as Project, slug).path!;
  const lines = readText(file).replace(/\r\n/g, '\n').split('\n');
  const criteria = acceptanceStatus(project as Project, slug).criteria;
  const indent = (line: string) => line.match(/^\s*/)?.[0] ?? '';
  let action: 'add' | 'edit' | 'remove';
  let id: string;
  if (!change.id) {
    if (text === null) throw new CriterionInputError('say which criterion to remove');
    const n = criteria.reduce((m, c) => Math.max(m, c.n), 0) + 1;
    const after = criteria[criteria.length - 1];
    id = `AC-${n}`;
    if (after) lines.splice(after.line, 0, `${indent(lines[after.line - 1] ?? '')}- ${id}: ${text}`);
    else lines.push('', '## Acceptance criteria', '', `- ${id}: ${text}`);
    action = 'add';
  } else {
    const c = criteria.find((x) => x.id === change.id);
    if (!c) throw new CriterionInputError(`${slug} has no criterion ${change.id}`);
    id = c.id;
    if (text !== null) {
      lines[c.line - 1] = `${indent(lines[c.line - 1] ?? '')}- ${c.id}: ${text}`;
      action = 'edit';
    } else {
      for (const x of criteria) if (x.n > c.n) lines[x.line - 1] = `${indent(lines[x.line - 1] ?? '')}- AC-${x.n - 1}: ${x.text}`;
      lines.splice(c.line - 1, 1);
      action = 'remove';
    }
  }
  writeText(file, lines.join('\n'));
  const actor = change.actor ?? 'human:dashboard';
  const s = updateFeature(project.root, slug, () => undefined);
  eventStore(project.root).append({ type: 'criteria.edited', actor, feature: slug, data: { id, action } });
  return featureFacts(project, s);
}
