// Where a feature waits on purpose: at a gate the human has to approve (G1 after the spec, G2 after the
// plan, GD after the design review), or after a step the human asked to stop at ("deir feature pause --after research"). The Stop hook
// says that in one line instead of listing the whole Definition of Done, and a handoff past a pause is refused.
import fs from 'node:fs';
import path from 'node:path';
import { eventStore } from './events.js';
import { loadFeature, updateFeature } from './features.js';
import { projectPaths } from './paths.js';
import { designPending, designRequired } from './design-gate.js';
import { approvalIsOld } from './design-look.js';
import { gateApplies, isItemGate, loadLane, stepApplies } from './pipelines.js';
import { loadProject } from './project.js';
import { askedBeforeNo } from './reproduce.js';
import type { FeatureStatus } from './types.js';

/** Thrown when a handoff would go past the step the human asked the work to stop after. */
export class FeaturePausedError extends Error {
  constructor(readonly feature: string, readonly step: string) {
    super(`${feature} is paused after ${step}, as the human asked. Ask them in the conversation before going on; they resume it with "deir feature resume".`);
  }
}

/** Why a feature is waiting for the human now, or null when it is not. */
export type FeatureWait =
  | { kind: 'gate'; gates: { gate: string; step: string; requested: boolean }[]; meanwhile?: string }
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
 * Where the feature waits for the human: the G1/G2/GD approvals that are requested and not decided, the gate steps
 * whose files are written but whose approval is not requested yet, or the step the human asked to stop after. The
 * plan and the design run beside each other, so both can wait at once, or one can wait while the other goes on.
 */
export function featureWait(root: string, feature: FeatureStatus): FeatureWait | null {
  const steps = loadLane(feature.lane).steps;
  const project = loadProject(root);
  const at = steps.findIndex((s) => s.id === feature.stage);
  const needsDesign = designRequired(project, feature);
  const pending = needsDesign ? designPending(project, feature) : [];
  const gates: { gate: string; step: string; requested: boolean }[] = [];
  for (const s of steps) {
    if (!isItemGate(s.gate) || !gateApplies(s, feature, project)) continue;
    const state = (s.gate === 'G2' && askedBeforeNo(root, feature)) || (s.gate === 'GD' && approvalIsOld(root, feature)) ? undefined : feature.gates[s.gate];
    if (state === 'pending') gates.push({ gate: s.gate, step: s.id, requested: true });
    else if (state !== 'approved' && (s.id === feature.stage || !state) && stepWritten(root, feature.slug, s.writes)) {
      // The design is ready for the human only once nothing but their approval is missing.
      if (s.gate !== 'GD' || !needsDesign || pending.length === 1) gates.push({ gate: s.gate, step: s.id, requested: false });
    }
  }
  if (gates.length) {
    const waits = (g: string) => gates.some((x) => x.gate === g);
    let meanwhile: string | undefined;
    if (needsDesign && waits('GD') && gates.length === 1) meanwhile = 'Planning and backend work go on; only the UI builders wait for it.';
    else if (pending.length && waits('G2') && !waits('GD') && steps.some((s) => s.gate === 'G2' && s.after)) meanwhile = 'The design goes on meanwhile.';
    return { kind: 'gate', gates, ...(meanwhile ? { meanwhile } : {}) };
  }
  if (feature.pause_after) {
    const p = steps.findIndex((s) => s.id === feature.pause_after);
    const paused = steps[p];
    const beside = paused?.when !== undefined && stepApplies(paused, project, feature);
    if (paused && ((at > p && !beside) || (at >= p && (stepWritten(root, feature.slug, paused.writes) || paused.writes.length === 0)))) return { kind: 'pause', step: paused.id };
  }
  return null;
}

/** One line for the Stop hook: what the feature waits for, and nothing else. */
export function featureWaitLine(feature: FeatureStatus, wait: FeatureWait): string {
  if (wait.kind === 'pause') return `${feature.slug} is paused after ${wait.step}, as the human asked: waiting for them.`;
  const requested = wait.gates.filter((g) => g.requested);
  const lines = requested.length ? [`${feature.slug} waits for the human's approval on ${requested.map((g) => `${g.gate} (${g.step})`).join(' and ')}.`] : [];
  for (const g of wait.gates.filter((x) => !x.requested)) lines.push(requestLine(feature, g));
  if (wait.meanwhile) lines.push(wait.meanwhile);
  else if (requested.length === wait.gates.length) lines.push('Nothing else is due until then.');
  return lines.join(' ');
}

const GATE_TITLES: Record<string, string> = { spec: 'Spec', plan: 'Plan', 'design-review': 'Design' };

function requestLine(feature: FeatureStatus, { gate, step }: { gate: string; step: string }): string {
  return `${feature.slug}: ${step} is written and waits for ${gate}, which is not requested yet. Run: deir approval request --kind ${gate} --feature ${feature.slug} --title "${GATE_TITLES[step] ?? step} for ${feature.title}", then ask the human.`;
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
