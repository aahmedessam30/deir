// Handoffs: an agent finishes its step and hands the feature to the next agent. Deir refuses a handoff
// that would skip a gate the human has not approved (for example building before G2), a handoff to a UI builder
// before the designer and the design critic are done, and one that the runner refuses (runner.ts: the tests-first
// loop of an item with numbered acceptance criteria).
import { findAgent } from './company.js';
import { eventStore } from './events.js';
import { loadFeature, updateFeature } from './features.js';
import { assertDesignReady } from './design-gate.js';
import { assertTypeFits } from './design-type.js';
import { askAboutLooks, looksUsedUp } from './design-look.js';
import { gateApplies, gateHolds, isBuilder, isItemGate, isUiBuilder, loadLane, stepApplies, stepIndexForRole } from './pipelines.js';
import { stackPending } from './stack-approval.js';
import { assertNotPastPause, FeaturePausedError } from './feature-pause.js';
import { checkRunHandoff, recordReview, RunRefusedError } from './runner.js';
import { builtPages, notePictures, picturesDue, pictureTurn, type BuiltPages } from './built-pages.js';
import { ignorePictures } from './pictures.js';
import { recordItemBase } from './item-base.js';
import { acceptPass, reviewsStopped, startsReview } from './review-change.js';
import { assertReproduced, gateApproved, notReproduced, reproduceNote } from './reproduce.js';
import { setActiveFeature, type ProjectContext } from './project.js';
import { nowIso } from './util/fs.js';
import type { AgentProgress, FeatureStatus, Lane } from './types.js';

/** A handoff from one agent to another. */
export interface HandoffInput {
  feature: string;
  from: string;
  to: string;
  files?: string[];
  note?: string;
  /** Status of the sender after the handoff (default: done). */
  status?: AgentProgress['status'];
}

/** Thrown when a handoff would skip an unapproved gate. */
export class GateNotApprovedError extends Error {
  constructor(readonly gate: string, readonly feature: string, why = '') {
    super(`gate ${gate} for ${feature} is not approved yet. ${why}The chief of staff asks the human in the conversation; the hook records their answer.`);
  }
}

/** Thrown when a new project's stack waits for the human's "stack" approval. */
export class StackNotApprovedError extends Error {
  constructor(readonly project: string) {
    super(`the stack of ${project} is not approved yet. Imhotep proposes it ("deir stack propose"); the human approves it in the conversation.`);
  }
}

function roleOf(ctx: ProjectContext, key: string): string {
  if (key === 'human') return 'human';
  const agent = findAgent(ctx.company, key);
  if (!agent) throw new Error(`unknown agent "${key}"`);
  if (!agent.enabled) {
    // A builder of a new project waits for the stack first: that is the reason worth telling.
    if (agent.unstaffed && isBuilder(ctx.project, agent.role) && stackPending(ctx.project)) {
      throw new StackNotApprovedError(ctx.project.id);
    }
    if (agent.unstaffed) {
      throw new Error(
        agent.perRelease && !ctx.project.departments?.[agent.department]
          ? `agent ${agent.name} (${agent.role}) is not switched on for ${ctx.project.id}: the ${agent.department} department is off here. The human switches it on: "deir staff enable ${agent.department}", the project page's Staffing card, or by saying so in chat.`
          : `agent ${agent.name} (${agent.role}) is not staffed on ${ctx.project.id}${agent.perRelease ? '' : ': its stack does not need one'}. The human adds it: "deir staff add ${agent.role}" or the project page's Staffing card.`,
      );
    }
    throw new Error(`agent ${agent.name} (${agent.role}) is switched off for this company`);
  }
  return agent.role;
}

/** Gates that must be approved before `role` may start on the feature. The design (GD) holds only the UI builders. */
export function gatesBefore(ctx: ProjectContext, feature: FeatureStatus, role: string): string[] {
  if (role === 'chief-of-staff' || role === 'human') return [];
  const lane = loadLane(feature.lane);
  const idx = stepIndexForRole(lane, ctx.project, role);
  if (idx < 0) return [];
  return lane.steps
    .slice(0, idx)
    .filter((s) => gateApplies(s, feature, ctx.project))
    .map((s) => s.gate)
    .filter(isItemGate)
    .filter((gate) => gateHolds(gate, ctx.project, role));
}

const buildStep = (lane: Lane) => lane.steps.findIndex((s) => s.role === 'builders');
/** Whether a role works after the build on this lane; the human then gets the finished item. */
const pastBuild = (ctx: ProjectContext, lane: Lane, role: string) =>
  role !== 'chief-of-staff' && buildStep(lane) >= 0 && (role === 'human' || stepIndexForRole(lane, ctx.project, role) > buildStep(lane));

/** Nobody past the build starts while the built pages wait. QA does, for their pictures, also after a fix of them. */
function assertPagesDone(ctx: ProjectContext, feature: FeatureStatus, role: string, pages: BuiltPages | null): void {
  const lane = loadLane(feature.lane);
  if (!pages || pages.ok || !pastBuild(ctx, lane, role)) return;
  // An item goes to the human with a question at any time before the build.
  if (role === 'human' && lane.steps.findIndex((s) => s.id === feature.stage) < buildStep(lane)) return;
  if (role === 'qa-tester' && !pages.who.some((w) => w === 'design-critic' || w === 'human')) return;
  throw new RunRefusedError(`the built pages come before the code review: ${pages.text}. Next: ${pages.who.join(' + ')}.`);
}

/**
 * Throws when `role` may not start on the feature yet: an unapproved gate or stack, no design, a pause before it, or
 * built pages that wait (a handoff checks those itself, after the tests: `pagesWait` false).
 */
export function assertMayStart(ctx: ProjectContext, feature: FeatureStatus, role: string, pagesWait = true): void {
  for (const gate of gatesBefore(ctx, feature, role)) {
    if (!gateApproved(ctx.project.root, gate, feature)) {
      const guess = gate === 'G2' && notReproduced(ctx.project.root, feature);
      throw new GateNotApprovedError(gate, feature.slug, guess ? 'plan.md says the bug was not reproduced, and nobody fixes a guess: tell the human what was tried, and that approving means going on without seeing the bug. ' : '');
    }
  }
  // A new project builds nothing until the human approved the architect's stack.
  if (isBuilder(ctx.project, role) && stackPending(ctx.project)) {
    throw new StackNotApprovedError(ctx.project.id);
  }
  // Visual and UI changes, however small, reach a UI builder only through the designer and the design critic.
  // The architect and the backend builder do not wait for them.
  if (isUiBuilder(ctx.project, role)) assertDesignReady(ctx.project, feature);
  const lane = loadLane(feature.lane);
  // The human asked the work to stop after a step: nobody past it starts until they resume it.
  if (role !== 'chief-of-staff') assertNotPastPause(feature, role === 'human' ? lane.steps.length : stepIndexForRole(lane, ctx.project, role));
  assertReproduced(ctx.project, feature, role);
  if ((role === 'ui-designer' || role === 'design-critic') && looksUsedUp(feature)) throw new RunRefusedError(askAboutLooks(feature));
  if (role === 'design-critic') assertTypeFits(ctx.project, feature);
  const stopped = feature.refused && startsReview(ctx.project, feature, role) ? reviewsStopped(ctx.project, feature) : null;
  if (stopped) throw new RunRefusedError(`${feature.slug}: ${stopped}`);
  if (pagesWait && pastBuild(ctx, lane, role)) assertPagesDone(ctx, feature, role, builtPages(ctx.project, feature));
}

/**
 * Write down the pictures `from` leaves, and say where the built pages are when that matters: for a role past the
 * build, or after QA. `pictures`: QA's turn was only for the pictures, and is no review.
 */
function notePagesOf(ctx: ProjectContext, slug: string, from: string, to?: string): { pages: BuiltPages | null; pictures: boolean } {
  const { project } = ctx;
  const before = loadFeature(project.root, slug);
  const qa = from === 'qa-tester';
  const due = qa && picturesDue(project, before);
  notePictures(project, slug, from);
  if (!qa && !(to && pastBuild(ctx, loadLane(before.lane), to))) return { pages: null, pictures: false };
  const pages = builtPages(project, loadFeature(project.root, slug), from);
  return { pages, pictures: qa && pictureTurn(project, slug, due, pages) };
}

/** Record a handoff: event, sender status, receiver ready, stage moved. Throws on a skipped gate. */
export function handoff(ctx: ProjectContext, input: HandoffInput): FeatureStatus {
  const root = ctx.project.root;
  const from = roleOf(ctx, input.from);
  const to = roleOf(ctx, input.to);
  const { pages, pictures } = notePagesOf(ctx, input.feature, from, to);
  const feature = loadFeature(root, input.feature);
  assertMayStart(ctx, feature, to, false);
  const lane = loadLane(feature.lane);
  const idx = stepIndexForRole(lane, ctx.project, to);
  // A PASS counts only on a change Deir can see; a FAIL always does.
  if (!pictures) acceptPass(ctx.project, feature.slug, from);
  // The tests-first loop: RED before the build, green before the review, per-criterion verdicts, at most 3 failed rounds.
  // QA at work on the pictures is still at the build step.
  const forPictures = to === 'qa-tester' && !!pages && !pages.ok ? (lane.steps[buildStep(lane)]?.id ?? null) : null;
  const runStep = checkRunHandoff(ctx.project, feature, from, to, pictures) ?? forPictures;
  assertPagesDone(ctx, feature, to, pages);
  const at = nowIso();
  const updated = updateFeature(root, feature.slug, (s) => {
    s.agents[from] = { status: input.status ?? 'done', at, ...(input.note ? { note: input.note } : {}) };
    if (to !== 'human') s.agents[to] = { status: 'ready', at };
    const step = runStep ? lane.steps.find((x) => x.id === runStep) : idx >= 0 && to !== 'chief-of-staff' ? lane.steps[idx] : undefined;
    // Design work runs beside the plan and the backend build: it does not take the item back to an earlier stage.
    const now = lane.steps.findIndex((x) => x.id === s.stage);
    const beside = step?.when === 'has_ui' && now > idx && lane.steps[now]?.when !== 'has_ui' && stepApplies(step, ctx.project, s);
    if (step && !beside) s.stage = step.id;
    if (to === 'human') s.stage = 'merge';
  });
  eventStore(root).append({
    type: 'handoff',
    actor: from,
    feature: feature.slug,
    data: { from, to, files: input.files ?? [], note: input.note ?? '', status: input.status ?? 'done' },
  });
  setActiveFeature(root, feature.slug);
  recordItemBase(ctx.project, feature.slug);
  ignorePictures(root);
  return updated;
}

/** What to say about a recorded handoff beside that it was recorded. */
export function handoffNotes(ctx: ProjectContext, slug: string, to: string): string[] {
  const role = findAgent(ctx.company, to)?.role;
  const note = role ? reproduceNote(ctx.project, loadFeature(ctx.project.root, slug), role) : null;
  return note ? [note] : [];
}

/** The fields of the last "HANDOFF: to=... files=... status=... note=..." line in an agent's text, or null. */
export function handoffLine(text: string): Record<string, string> | null {
  const line = [...text.matchAll(/HANDOFF:\s*(.+)$/gm)].at(-1)?.[1];
  if (!line) return null;
  const fields: Record<string, string> = {};
  for (const part of line.matchAll(/(\w+)=("[^"]*"|.*?)(?=\s+\w+=|$)/g)) {
    if (part[1]) fields[part[1]] = (part[2] ?? '').replace(/^"|"$/g, '').trim();
  }
  return fields.to ? fields : null;
}

/** An agent ended its turn on a feature: record the handoff its last line names, or that it stopped. What to say about it. */
export function recordAgentEnd(ctx: ProjectContext, slug: string, role: string, fields: Record<string, string> | null): string[] {
  if (fields?.to) {
    try {
      handoff(ctx, {
        feature: slug,
        from: role,
        to: fields.to,
        status: fields.status === 'blocked' || fields.status === 'failed' ? fields.status : 'done',
        ...(fields.files ? { files: fields.files.split(',').map((f) => f.trim()).filter(Boolean) } : {}),
        ...(fields.note ? { note: fields.note } : {}),
      });
      return [`handoff recorded: ${role} -> ${fields.to}`, ...handoffNotes(ctx, slug, fields.to)];
    } catch (e) {
      return [e instanceof GateNotApprovedError || e instanceof StackNotApprovedError || e instanceof FeaturePausedError || e instanceof RunRefusedError ? e.message : `handoff not recorded: ${e instanceof Error ? e.message : String(e)}`];
    }
  }
  updateFeature(ctx.project.root, slug, (s) => {
    if (s.agents[role]?.status !== 'done') s.agents[role] = { status: 'stopped', at: nowIso() };
  });
  // A reviewer that stopped without a handoff line: its per-criterion verdicts still count for the round.
  try {
    if (notePagesOf(ctx, slug, role).pictures) return [];
    acceptPass(ctx.project, slug, role);
    recordReview(ctx.project, slug, role);
  } catch (e) {
    if (e instanceof RunRefusedError) return [e.message];
  }
  return [];
}
