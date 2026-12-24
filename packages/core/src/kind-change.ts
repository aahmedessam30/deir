// Changing a work item's kind (a feature that is really a fix, say) before its build starts. A new kind means a
// new lane, so the item starts again from the first step of that lane, as a new item would: its pending G1, G2
// and GD approvals are withdrawn, approvals from before no longer count, its gates, agents and runner record are
// cleared, and the documents the agents wrote move to previous/<time>-<old kind>/ in the item's folder. The
// item keeps its slug, title, brief (the request in the person's words), branch, budget, cost and history.
import fs from 'node:fs';
import path from 'node:path';
import { listApprovals } from './approvals.js';
import { decide } from './decisions.js';
import { eventStore } from './events.js';
import { loadFeature, updateFeature } from './features.js';
import { projectPaths } from './paths.js';
import { isBuilder, isItemGate, loadLane, stepIndexForRole } from './pipelines.js';
import { laneFor, type ProjectContext } from './project.js';
import { ensureDir, nowIso } from './util/fs.js';
import type { Approval, DecisionSource, FeatureStatus, Lane, Project, WorkKind } from './types.js';
import { WORK_KINDS } from './types.js';

/** Why a kind change was refused: the build started, the lane is not allowed here, or the kind is the same. */
export type KindChangeRefusal = 'build_started' | 'lane_not_allowed' | 'kind_unchanged';

/** Thrown when an item's kind may not change; `code` says why. */
export class KindChangeError extends Error {
  constructor(readonly code: KindChangeRefusal, message: string) {
    super(message);
  }
}

/** What stays in an item's folder when it starts again: the request and the evidence folder. */
const KEPT = new Set(['brief.md', 'evidence', 'previous', 'status.json']);

/**
 * The step where a lane's work on the repository starts: its builders' step; in a lane without builders, the
 * tech writer's step (docs) or the designer's (design).
 */
export function buildStepIndex(lane: Lane): number {
  for (const role of ['builders', 'tech-writer', 'ui-designer']) {
    const i = lane.steps.findIndex((s) => s.role === role);
    if (i >= 0) return i;
  }
  return lane.steps.length;
}

/**
 * Why the item's kind can no longer change, or null while it can. It can while the item is at a step before its
 * lane's build step (buildStepIndex): nobody has been handed the build (that moves the stage to it, QA writing
 * the tests first included), no agent of the build step or a later one has worked on it, and the runner has not
 * recorded a build or a test file. A stage the lane does not have (merge, or an older lane's) counts as past.
 */
export function kindChangeBlock(project: Project, f: FeatureStatus): string | null {
  const lane = loadLane(f.lane);
  const buildAt = buildStepIndex(lane);
  const at = lane.steps.findIndex((s) => s.id === f.stage);
  const past = `${f.slug} is past the start of its build (stage ${f.stage}); its kind stays ${f.kind}`;
  if (at < 0 || at >= buildAt) return past;
  if (f.run?.build_started_at || Object.keys(f.run?.tests ?? {}).length) return past;
  const started = Object.keys(f.agents).some((role) => isBuilder(project, role) || stepIndexForRole(lane, project, role) >= buildAt);
  return started ? past : null;
}

/** One kind the item could change to: its lane in this project, and why not when the project does not allow it. */
export interface KindChoice {
  kind: WorkKind;
  lane: string;
  allowed: boolean;
  reason: string | null;
}

/** The four kinds with the lane each runs on in this project; kinds whose lane the project does not allow are marked. */
export function kindChoices(project: Project): KindChoice[] {
  return WORK_KINDS.map((kind) => {
    const lane = laneFor(project, kind);
    const allowed = project.lanes.allowed.includes(lane);
    return { kind, lane, allowed, reason: allowed ? null : `lane "${lane}" is not allowed in this project (allowed: ${project.lanes.allowed.join(', ')})` };
  });
}

/** Who changes the kind: the event's actor ("human:dashboard"), the decision source, and the person's id ("local": at this laptop). */
export interface KindChangeBy {
  actor: string;
  source: DecisionSource;
  by: string;
}

/** What a kind change did. */
export interface KindChangeResult {
  feature: FeatureStatus;
  from: { kind: WorkKind; lane: string; stage: string };
  withdrawn: Approval[];
  /** Where the earlier documents went, relative to the repo root; null when there were none. */
  moved_to: string | null;
}

/** Move the item's documents (everything but the brief and the evidence) to previous/<time>-<kind>/. */
function setAsideDrafts(root: string, f: FeatureStatus, at: string): string | null {
  const dir = projectPaths(root).feature(f.slug);
  if (!fs.existsSync(dir)) return null;
  const entries = fs.readdirSync(dir).filter((e) => !KEPT.has(e));
  if (!entries.length) return null;
  const target = path.join(dir, 'previous', `${at.replace(/[:.]/g, '-')}-${f.kind}`);
  ensureDir(target);
  for (const e of entries) fs.renameSync(path.join(dir, e), path.join(target, e));
  return path.relative(root, target).split(path.sep).join('/');
}

/**
 * Change an item's kind and start it again from the first step of the new kind's lane. Refused (KindChangeError)
 * once the build started, for a lane the project does not allow, and for the kind it has. The caller checks who
 * may do it (the people who approve the item's criteria and plan).
 */
export function changeKind(ctx: ProjectContext, slug: string, kind: WorkKind, who: KindChangeBy): KindChangeResult {
  const root = ctx.project.root;
  const before = loadFeature(root, slug);
  if (before.kind === kind) throw new KindChangeError('kind_unchanged', `${slug} is a ${kind} already`);
  const choice = kindChoices(ctx.project).find((c) => c.kind === kind)!;
  if (!choice.allowed) throw new KindChangeError('lane_not_allowed', `${slug} cannot become a ${kind}: ${choice.reason}`);
  const blocked = kindChangeBlock(ctx.project, before);
  if (blocked) throw new KindChangeError('build_started', `${blocked}. The kind changes only before the build starts.`);
  const lane = loadLane(choice.lane);
  const first = lane.steps[0]?.id ?? 'brief';
  // The approvals that wait for the earlier lane's documents are withdrawn, each recorded as itself; they were
  // asked for before the restart and decided at or after it, which is how a page tells them apart.
  const at = nowIso();
  const note = `Withdrawn: the kind changed to ${kind}, so the item starts again.`;
  const withdrawn = listApprovals(root, { feature: slug, status: 'pending' })
    .filter((a) => isItemGate(a.kind))
    .map((a) => decide(ctx, a.id, 'rejected', who.source, note, who.by));
  const moved = setAsideDrafts(root, before, at);
  const feature = updateFeature(root, slug, (f) => {
    f.kind = kind;
    f.lane = choice.lane;
    f.stage = first;
    f.gates = {};
    f.agents = {};
    delete f.run;
    if (f.pause_after && !lane.steps.some((s) => s.id === f.pause_after)) delete f.pause_after;
    f.restarted_at = at;
    f.kind_set_by = who.by;
  });
  eventStore(root).append({
    type: 'feature.reclassified',
    feature: slug,
    actor: who.actor,
    data: { from: { kind: before.kind, lane: before.lane, stage: before.stage }, to: { kind, lane: choice.lane, stage: first }, by: who.by, restarted: true, withdrawn: withdrawn.map((a) => a.id) },
  });
  return { feature, from: { kind: before.kind, lane: before.lane, stage: before.stage }, withdrawn, moved_to: moved };
}
