// Reproduce before fixing: on a lane whose plan step is held by "gate_by: reproduced" (the fix lane), plan.md says
// whether the bug was seen to happen. "Reproduced: no" needs the human's approval of the plan (G2), whatever the
// size, so nobody fixes a guess. A plan with no criteria says why no test fits ("No test: <reason>").
import fs from 'node:fs';
import path from 'node:path';
import { featureAcceptance } from './acceptance.js';
import { isApproved, listApprovals } from './approvals.js';
import { lineValue } from './design-files.js';
import { approvalIsOld } from './design-look.js';
import { projectPaths } from './paths.js';
import { isBuilder, loadLane } from './pipelines.js';
import { flowMode, scanRepo } from './repo-skills.js';
import { hasNoTests } from './test-framework.js';
import type { ApprovalKind, FeatureStatus, Project } from './types.js';
import { readText } from './util/fs.js';

/** Thrown when a fix would start before the bug was reproduced. */
export class NotReproducedError extends Error {}

const planOf = (root: string, slug: string) => readText(path.join(projectPaths(root).feature(slug), 'plan.md'));

/** What plan.md says about the bug: seen to happen, or not. Undefined when it does not say. */
export const reproduced = (root: string, slug: string): 'yes' | 'no' | undefined => lineValue(planOf(root, slug), 'Reproduced', ['yes', 'no']);

/** The reason plan.md gives for a fix without a test, if any. */
export const noTestReason = (root: string, slug: string): string | undefined => /^[\s>*_-]*No test[*_]*[ \t]*:[ \t*_]*(\S.*?)\s*$/im.exec(planOf(root, slug))?.[1];

/** Whether an item has to be reproduced first: a new item (an older one keeps the checks it started with) on such a lane. */
export const reproducesFirst = (feature: Pick<FeatureStatus, 'lane' | 'rules'>): boolean =>
  Boolean(feature.rules) && loadLane(feature.lane).steps.some((s) => s.gate_by === 'reproduced');

/** What plan.md of a fix still has to say before a test or the fix is written, or null. */
export function reproduceMissing(project: Project, feature: FeatureStatus): string | null {
  if (!reproducesFirst(feature)) return null;
  const { root } = project;
  if (!reproduced(root, feature.slug)) {
    return `plan.md does not say whether the bug was reproduced: the architect runs it, changes no code, and writes the steps and a line "Reproduced: yes" or "Reproduced: no"`;
  }
  if (!hasNoTests(project) && !featureAcceptance(project, feature.slug).criteria.length && !noTestReason(root, feature.slug)) {
    return 'plan.md has no criteria for a failing test ("- AC-1: <the bug no longer happens when ...>"); when no sensible test exists, it says why: "No test: <reason>"';
  }
  return null;
}

/** Whether the repo's own way of fixing leads: Deir then only says what its own lane would ask. */
const repoLeads = (project: Project): boolean =>
  fs.existsSync(path.join(projectPaths(project.root).dir, 'flow.md')) || flowMode(project, scanRepo(project.root), 'fix').mode === 'repo';

const startsFix = (project: Project, role: string) => role === 'qa-tester' || isBuilder(project, role);

/** Throws when `role` would write the test or the fix of a bug nobody reproduced. */
export function assertReproduced(project: Project, feature: FeatureStatus, role: string): void {
  const missing = startsFix(project, role) ? reproduceMissing(project, feature) : null;
  if (missing && !repoLeads(project)) throw new NotReproducedError(`${feature.slug} is not ready to be fixed: ${missing}. Hand it to the architect first.`);
}

/** What to say about a handoff that went through on a project whose own flow leads. */
export function reproduceNote(project: Project, feature: FeatureStatus, role: string): string | null {
  const missing = startsFix(project, role) ? reproduceMissing(project, feature) : null;
  return missing && repoLeads(project) ? `note: ${missing}. The project's own flow leads, so the work goes on.` : null;
}

/** Whether the plan now says the bug was not seen, on an item that has to say so. */
export const notReproduced = (root: string, feature: FeatureStatus): boolean => reproducesFirst(feature) && reproduced(root, feature.slug) === 'no';

/** The item's last plan approval was asked for while plan.md did not yet say "Reproduced: no": it is no yes to going on without seeing the bug. */
export function askedBeforeNo(root: string, feature: FeatureStatus): boolean {
  if (!notReproduced(root, feature)) return false;
  const last = listApprovals(root, { feature: feature.slug }).filter((a) => a.kind === 'G2').at(-1);
  return !!last && last.data?.reproduced !== 'no';
}

/** Whether a gate of an item is approved, for what its files say now. */
export const gateApproved = (root: string, gate: string, feature: FeatureStatus): boolean =>
  isApproved(root, gate as ApprovalKind, feature.slug) && !(gate === 'G2' && askedBeforeNo(root, feature)) && !(gate === 'GD' && approvalIsOld(root, feature));

/** The title of a plan approval: its first words say that the bug was not reproduced. */
export function planTitle(root: string, feature: FeatureStatus, title: string): string {
  return notReproduced(root, feature) && !/^not reproduced\b/i.test(title) ? `Not reproduced: ${title}` : title;
}
