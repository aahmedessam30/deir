// Pipelines: lanes as YAML (data/pipelines/<name>.yaml). A lane is an ordered list of steps; each step
// has a role (or a check), the files it reads and writes, and an optional gate.
import fs from 'node:fs';
import path from 'node:path';
import { dataDir } from './paths.js';
import { readYaml } from './util/fs.js';
import { asArray, asBool, asRecord, asString, asStringList, isRecord, optString } from './util/coerce.js';
import type { AgentDef, Company, FeatureStatus, Lane, LaneDod, PipelineStep, Project } from './types.js';
import { enabledAgents } from './company.js';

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
    const note = optString(r.note);
    if (role) step.role = role;
    if (check) step.check = check;
    if (gate) step.gate = gate;
    if (gate && asBool(r.gate_optional, false)) step.gate_optional = true;
    if (when) step.when = when;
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

/** Steps of a lane that apply to a project (UI-only steps skipped when the project has no UI). */
export function applicableSteps(lane: Lane, project: Project): PipelineStep[] {
  return lane.steps.filter((s) => s.when !== 'has_ui' || project.has_ui);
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

/** True when a step's gate applies to this item (optional gates apply to large items only). */
export function gateApplies(step: PipelineStep, feature?: Pick<FeatureStatus, 'size'>): boolean {
  return !!step.gate && (!step.gate_optional || feature?.size === 'large');
}

/**
 * Gates (G1, G2, ...) a lane asks the human to approve before later steps start. Optional gates count
 * only for a large item; without an item they are left out.
 */
export function laneApprovalGates(lane: Lane, feature?: Pick<FeatureStatus, 'size'>): string[] {
  return lane.steps.filter((s) => gateApplies(s, feature)).map((s) => s.gate).filter((g): g is string => !!g && /^G\d$/.test(g));
}

/** Index of the step an agent role works on in a lane, or -1. */
export function stepIndexForRole(lane: Lane, project: Project, role: string): number {
  const builders = builderRoles(project);
  return lane.steps.findIndex((s) => s.role === role || (s.role === 'builders' && builders.includes(role)));
}
