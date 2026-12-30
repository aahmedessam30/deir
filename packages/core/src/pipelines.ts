// Pipelines: lanes as YAML (data/pipelines/<name>.yaml). A lane is an ordered list of steps; each step
// has a role (or a check), the files it reads and writes, and an optional gate.
import fs from 'node:fs';
import path from 'node:path';
import { dataDir } from './paths.js';
import { readYaml } from './util/fs.js';
import { asArray, asBool, asRecord, asString, asStringList, isRecord, optString } from './util/coerce.js';
import type { AgentDef, Company, FeatureStatus, Lane, LaneDod, PipelineStep, Project } from './types.js';
import { enabledAgents } from './company.js';
import { designNeedsApproval } from './design-files.js';
import { reproduced } from './reproduce.js';

/** Names of the lanes that ship with Deir. */
export function listLanes(): string[] {
  const dir = path.join(dataDir(), 'pipelines');
  return fs.readdirSync(dir).filter((f) => f.endsWith('.yaml')).map((f) => f.slice(0, -5)).sort();
}

/** Load one lane by name. */
export function loadLane(name: string): Lane {
  const file = path.join(dataDir(), 'pipelines', `${name}.yaml`);
  if (!fs.existsSync(file)) throw new Error(`unknown lane "${name}" (lanes: ${listLanes().join(', ')})`);
  const doc = asRecord(readYaml(file));
  const steps: PipelineStep[] = asArray(doc.steps).map((s) => {
    const r = asRecord(s);
    const step: PipelineStep = { id: asString(r.id), reads: asStringList(r.reads), writes: asStringList(r.writes) };
    const role = optString(r.role);
    const check = optString(r.check);
    const gate = optString(r.gate);
    const when = optString(r.when);
    const after = optString(r.after);
    const note = optString(r.note);
    if (role) step.role = role;
    if (check) step.check = check;
    if (gate) step.gate = gate;
    if (gate && asBool(r.gate_optional, false)) step.gate_optional = true;
    if (gate && (r.gate_by === 'reach' || r.gate_by === 'reproduced')) step.gate_by = r.gate_by;
    if (when) step.when = when;
    if (after) step.after = after;
    if (note) step.note = note;
    return step;
  });
  const lane: Lane = { name: asString(doc.name, name), description: asString(doc.description), steps };
  if (isRecord(doc.dod)) {
    const d = doc.dod;
    const dod: LaneDod = {};
    if (Array.isArray(d.reviews)) dod.reviews = asStringList(d.reviews);
    const tests = asString(d.tests);
    if (tests === 'stack' || tests === 'affected' || tests === 'none') dod.tests = tests;
    if (typeof d.docs === 'boolean') dod.docs = d.docs;
    const acceptance = asString(d.acceptance);
    if (acceptance === 'auto' || acceptance === 'required' || acceptance === 'none') dod.acceptance = acceptance;
    lane.dod = dod;
  }
  return lane;
}

/** Layers whose changes people see: a change to one of them goes through the designer and the design critic. */
export const UI_LAYERS: readonly string[] = ['frontend', 'mobile', 'desktop', 'game'];

/**
 * Whether a work item changes what people see. An item that names its layers (--affects) touches UI when one
 * of them is a UI layer; an item that names none counts as the whole project, so it touches UI when the project has UI.
 */
export function touchesUi(project: Pick<Project, 'has_ui'>, feature: Pick<FeatureStatus, 'affects'>): boolean {
  if (feature.affects.length) return feature.affects.some((l) => UI_LAYERS.includes(l));
  return project.has_ui;
}

/** Gates the human approves for a work item: G1 (spec), G2 (plan) and GD (design). DoD and others are not. */
export function isItemGate(gate: string | undefined): gate is string {
  return !!gate && /^G(\d|D)$/.test(gate);
}

/** Whether a step runs: a "when: has_ui" step runs when the item (or, without one, the project) touches UI. */
export function stepApplies(step: PipelineStep, project?: Pick<Project, 'has_ui'>, feature?: Partial<Pick<FeatureStatus, 'affects'>>): boolean {
  if (step.when !== 'has_ui' || !project) return true;
  return touchesUi(project, { affects: feature?.affects ?? [] });
}

/** Steps of a lane that apply to a project (UI-only steps skipped when the project has no UI). */
export function applicableSteps(lane: Lane, project: Project): PipelineStep[] {
  return lane.steps.filter((s) => stepApplies(s, project));
}

/** Builder roles the project's stack needs. */
export function builderRoles(project: Project): string[] {
  const roles: string[] = [];
  const has = (...layers: (keyof Project['stack'])[]) => layers.some((l) => (project.stack[l] ?? []).length > 0);
  // Backend work includes data, AI/ML code and CMS or shop platforms; client work includes desktop and games.
  if (has('backend', 'database', 'ai', 'cms')) roles.push('backend-builder');
  if (has('frontend', 'desktop', 'game')) roles.push('frontend-builder');
  if (project.stack.mobile.length) roles.push('mobile-builder');
  return roles;
}

const BUILDERS: readonly string[] = ['backend-builder', 'frontend-builder', 'mobile-builder'];

/** Whether a role writes the code. */
export function isBuilder(project: Project, role: string): boolean {
  return BUILDERS.includes(role) || builderRoles(project).includes(role);
}

/** Whether a role builds what people see (frontend, mobile, desktop, game): every builder but the backend one. */
export function isUiBuilder(project: Project, role: string): boolean {
  return role !== 'backend-builder' && isBuilder(project, role);
}

/** Whether an approved gate is needed before a role starts: the design approval (GD) holds only the builders of the UI. */
export function gateHolds(gate: string, project: Project, role: string): boolean {
  return gate !== 'GD' || isUiBuilder(project, role);
}

/**
 * The steps that start when the step at `idx` is done: the one below it and any step marked "after" it. A step
 * whose followers all started elsewhere (the design review, beside the plan) leads to the next step in line.
 */
export function nextSteps(steps: PipelineStep[], idx: number): PipelineStep[] {
  const direct = steps.filter((s, i) => (s.after && steps.some((x) => x.id === s.after) ? s.after === steps[idx]?.id : i === idx + 1));
  if (direct.length) return direct;
  const next = steps.slice(idx + 1).find((s) => !s.after);
  return next ? [next] : [];
}

/**
 * The agents that do a step on this project. "builders" expands to the stack's builders; a step whose
 * agents are all switched off falls back to the chief of staff. Checks and human steps have no agents.
 */
export function stepAgents(step: PipelineStep, project: Project, company: Company): AgentDef[] {
  if (!step.role || step.role === 'human') return [];
  const enabled = enabledAgents(company);
  const roles = step.role === 'builders' ? builderRoles(project) : [step.role];
  const agents = enabled.filter((a) => roles.includes(a.role));
  if (agents.length) return agents;
  const chief = enabled.find((a) => a.role === 'chief-of-staff');
  return chief ? [chief] : [];
}

/** What a gate check reads of an item and its project; the item's name and the project's folder give it the design. */
type GateItem = Pick<FeatureStatus, 'size'> & Partial<Pick<FeatureStatus, 'affects' | 'slug' | 'rules'>>;
type GateProject = Pick<Project, 'has_ui'> & Partial<Pick<Project, 'root'>>;

/**
 * True when a step's gate applies to this item (optional gates apply to large items only). With the project,
 * the gate of a UI-only step applies only when the item touches UI, and the design's own kind and reach decide
 * its approval once design.md names them. A bug that was not reproduced needs the plan approved, whatever its size.
 */
export function gateApplies(step: PipelineStep, feature?: GateItem, project?: GateProject): boolean {
  if (!step.gate || (project && !stepApplies(step, project, feature))) return false;
  if (step.gate_by === 'reproduced' && project?.root && feature?.slug && feature.rules && reproduced(project.root, feature.slug) === 'no') return true;
  const byDesign = step.gate_by === 'reach' && project?.root && feature?.slug ? designNeedsApproval(project.root, feature.slug) : undefined;
  return byDesign ?? (!step.gate_optional || feature?.size === 'large');
}

/**
 * Gates (G1, G2, GD) a lane asks the human to approve before later steps start. Optional gates count
 * only for a large item; without an item they are left out. With the project, UI-only gates count only
 * for an item that touches UI.
 */
export function laneApprovalGates(lane: Lane, feature?: GateItem, project?: GateProject): string[] {
  return lane.steps.filter((s) => gateApplies(s, feature, project)).map((s) => s.gate).filter(isItemGate);
}

/** Index of the step an agent role works on in a lane, or -1. */
export function stepIndexForRole(lane: Lane, project: Project, role: string): number {
  const builders = builderRoles(project);
  return lane.steps.findIndex((s) => s.role === role || (s.role === 'builders' && builders.includes(role)));
}
