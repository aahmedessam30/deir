// Text the hooks inject into the conversation: who is who at session start, and the pending approvals.
import { ownerName } from './identity.js';
import { describeApproval, listApprovals } from './approvals.js';
import { preferenceLines, readPreferences } from './preferences.js';
import { enabledAgents } from './company.js';
import { verifyCapabilities, verifyWarnings } from './capabilities.js';
import { listFeatures, loadFeature } from './features.js';
import { activeFeature, type ProjectContext } from './project.js';
import { stackLine } from './stacks.js';
import { stackPending } from './stack-approval.js';
import { describeBudget } from './budget-policy.js';
import { projectBudget } from './budget.js';
import type { Approval } from './types.js';

/** The pending approvals, one per line. */
export function pendingLines(pending: Approval[]): string[] {
  return pending.map((a) => `- ${describeApproval(a)}`);
}

/** Session start context: company, project, stack, agents, active feature, approvals, skill warnings. */
export function sessionContext(ctx: ProjectContext): string {
  const { company, project } = ctx;
  const agents = enabledAgents(company);
  const chief = agents.find((a) => a.role === 'chief-of-staff');
  const pending = listApprovals(project.root, { status: 'pending' });
  const active = activeFeature(project.root);
  const lines = [
    company.standalone
      ? `Deir: project ${project.name} ("${project.id}"), standalone (no organization; workspace roster).`
      : `Deir: ${company.name} (company "${company.id}"), project ${project.name} ("${project.id}").`,
    `Stack: ${stackPending(project) ? 'not chosen yet (new project: Imhotep proposes a stack, the human approves it in chat)' : stackLine(project.stack)}.${project.status === 'new' ? ' Status: new (no code yet).' : ''}`,
    `Lanes: ${project.lanes.allowed.join(', ')}; defaults: ${Object.entries(project.lanes.default_for).map(([k, v]) => `${k} -> ${v}`).join(', ')}. Classify each request (feature, fix, docs, design), tell the human the lane in one line, and let them override it.`,
    company.standalone
      ? `Budget: project ${describeBudget(projectBudget(ctx.home, company, project))} (standalone: no organization budget).`
      : `Budget: organization ${describeBudget(company.budget)}; project ${describeBudget(projectBudget(ctx.home, company, project))}.`,
    `${chief ? `You are ${chief.name}, chief of staff. ` : ''}Staff: ${agents.map((a) => `${a.name} (${a.role}${a.runtime !== 'claude-code' ? `, ${a.runtime}` : ''})`).join(', ')}.`,
    'Approvals happen in this conversation: ask the human, and their own reply is recorded by a hook. Never record a decision yourself.',
    ...(project.heavy?.length === 0 ? [] : [`Run heavy steps (${project.heavy?.join(', ') ?? 'full tests, builds, Docker'}) through "deir heavy run -- <command>": other sessions share this computer. Stop the containers you started when you finish, and never touch another session's.`]),
    ...preferenceLines(readPreferences(ctx.home), chief ? { name: chief.name, company: company.standalone ? project.name : company.name } : undefined, ownerName(ctx.home).name),
  ];
  const features = listFeatures(project.root);
  if (features.length) {
    lines.push(`Features: ${features.map((f) => {
      const s = loadFeature(project.root, f);
      return `${f} (${s.stage})`;
    }).join(', ')}.${active ? ` Active: ${active}.` : ''}`);
  }
  if (pending.length) lines.push('Pending approvals:', ...pendingLines(pending));
  const warnings = verifyWarnings(verifyCapabilities(project, company, ctx.home));
  if (warnings.length) lines.push('Skill warnings (tell the human):', ...warnings.map((w) => `- ${w}`));
  return lines.join('\n');
}
