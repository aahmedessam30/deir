// Where a feature waits on purpose: at a gate the human has to approve (G1 after the spec, G2 after the
// plan, GD after the design review), or after a step the human asked to stop at ("deir feature pause --after research"). The Stop hook
// says that in one line instead of listing the whole Definition of Done, and a handoff past a pause is refused.
import fs from 'node:fs';
import path from 'node:path';
import { eventStore } from './events.js';
import { loadFeature, updateFeature } from './features.js';
import { projectPaths } from './paths.js';
import { gateApplies, isItemGate, loadLane } from './pipelines.js';
import { loadProject } from './project.js';
import type { FeatureStatus } from './types.js';

/** Thrown when a handoff would go past the step the human asked the work to stop after. */
export class FeaturePausedError extends Error {
  constructor(readonly feature: string, readonly step: string) {
    super(`${feature} is paused after ${step}, as the human asked. Ask them in the conversation before going on; they resume it with "deir feature resume".`);
  }
}

/** Why a feature is waiting for the human now, or null when it is not. */
export type FeatureWait =
  | { kind: 'gate'; gate: string; step: string; requested: boolean }
  | { kind: 'pause'; step: string };

/** The ids of a feature's lane steps, in order. */
function stepIds(feature: FeatureStatus): string[] {
  return loadLane(feature.lane).steps.map((s) => s.id);
}

/** Whether a step's own files are written (its work is done even if no handoff was recorded yet). */
function stepWritten(root: string, slug: string, writes: string[]): boolean {
  return writes.length > 0 && writes.every((f) => fs.existsSync(path.join(projectPaths(root).feature(slug), f)));
}

/**
 * Where the feature waits for the human: a G1/G2/GD approval that is requested and not decided, a gate step whose
 * file is written but whose approval is not requested yet, or the step the human asked to stop after.
 */
export function featureWait(root: string, feature: FeatureStatus): FeatureWait | null {
  const steps = loadLane(feature.lane).steps;
  const project = loadProject(root);
  const at = steps.findIndex((s) => s.id === feature.stage);
  for (const s of steps) {
    if (!isItemGate(s.gate) || !gateApplies(s, feature, project)) continue;
    if (feature.gates[s.gate] === 'pending') return { kind: 'gate', gate: s.gate, step: s.id, requested: true };
  }
  const step = at >= 0 ? steps[at] : undefined;
  if (step && isItemGate(step.gate) && gateApplies(step, feature, project) && feature.gates[step.gate] !== 'approved' && stepWritten(root, feature.slug, step.writes)) {
    return { kind: 'gate', gate: step.gate, step: step.id, requested: false };
  }
  if (feature.pause_after) {
    const p = steps.findIndex((s) => s.id === feature.pause_after);
    const paused = steps[p];
    if (paused && (at > p || (at === p && (stepWritten(root, feature.slug, paused.writes) || paused.writes.length === 0)))) return { kind: 'pause', step: paused.id };
  }
  return null;
}

/** One line for the Stop hook: what the feature waits for, and nothing else. */
export function featureWaitLine(feature: FeatureStatus, wait: FeatureWait): string {
  if (wait.kind === 'pause') return `${feature.slug} is paused after ${wait.step}, as the human asked: waiting for them.`;
  if (wait.requested) return `${feature.slug} waits for the human's approval on ${wait.gate} (${wait.step}). Nothing else is due until then.`;
  return `${feature.slug}: ${wait.step} is written and waits for ${wait.gate}, which is not requested yet. Run: deir approval request --kind ${wait.gate} --feature ${feature.slug} --title "${wait.step === 'spec' ? 'Spec' : wait.step === 'plan' ? 'Plan' : wait.step === 'design-review' ? 'Design' : wait.step} for ${feature.title}", then ask the human.`;
}

/** Stop the work after `step` until the human resumes it (null clears the pause). */
export function setFeaturePause(root: string, slug: string, step: string | null, actor: string): FeatureStatus {
  const feature = loadFeature(root, slug);
  if (step !== null && !stepIds(feature).includes(step)) {
    throw new Error(`no step "${step}" in the ${feature.lane} lane (steps: ${stepIds(feature).join(', ')})`);
  }
  const updated = updateFeature(root, slug, (s) => {
    if (step) s.pause_after = step;
    else delete s.pause_after;
  });
  eventStore(root).append({ type: step ? 'feature.paused' : 'feature.resumed', actor, feature: slug, data: step ? { after: step } : {} });
  return updated;
}

/** Throws FeaturePausedError when a handoff to the step at `toIndex` would go past the pause. */
export function assertNotPastPause(feature: FeatureStatus, toIndex: number): void {
  if (!feature.pause_after || toIndex < 0) return;
  const p = stepIds(feature).indexOf(feature.pause_after);
  if (p >= 0 && toIndex > p) throw new FeaturePausedError(feature.slug, feature.pause_after);
}
