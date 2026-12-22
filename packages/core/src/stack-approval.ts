// The stack of a project. An existing repo gets its stack detected from the code. A new project (no code
// yet: "deir init --new" or status: new) either declares one (--stack) or leaves it to the architect:
// Imhotep proposes a stack ("deir stack propose"), which becomes a "stack" approval the human decides in
// chat; on approval the stack is written into .deir/project.yaml. After scaffolding, "deir stack detect
// --merge" adds what the code now shows.
import { requestApproval } from './approvals.js';
import { loadScope } from './company.js';
import { staffRoles } from './m3-project-setup.js';
import { deirHome } from './paths.js';
import { eventStore } from './events.js';
import { loadProject, saveProject, type ProjectContext } from './project.js';
import { detectStackReport, emptyStack, normalizeStack, pruneStack, stackIds, stackLine, stackProblems } from './stacks.js';
import { asRecord } from './util/coerce.js';
import { LAYERS, type Approval, type Project, type Stack } from './types.js';

/** True while a new project's stack waits for the architect's proposal and the human's approval. */
export function stackPending(project: Pick<Project, 'stack_proposed_by'>): boolean {
  return project.stack_proposed_by === 'architect';
}

/** True when a stack has a frontend or mobile layer (the project then has a UI). */
export function stackHasUi(stack: Stack): boolean {
  return stack.frontend.length > 0 || stack.mobile.length > 0 || (stack.desktop ?? []).length > 0;
}

/** Throw with every problem of a stack (unknown ids, ids under the wrong layer). */
export function assertValidStack(stack: Stack): void {
  const problems = stackProblems(stack);
  if (problems.length) throw new Error(`stack problems: ${problems.join('; ')}`);
}

/**
 * Write a stack into .deir/project.yaml (has_ui follows the stack; the pending mark is cleared). A project
 * whose staff was chosen from its stack is staffed again for the new stack (the architect of a new project
 * hands over to the builders the stack needs).
 */
export function writeProjectStack(root: string, stack: Stack, opts: { status?: Project['status']; home?: string } = {}): Project {
  assertValidStack(stack);
  const project = loadProject(root);
  const next: Project = { ...project, stack, has_ui: stackHasUi(stack), ...(opts.status ? { status: opts.status } : {}) };
  if (project.agents) next.agents = staffRoles(loadScope(project.company, opts.home ?? deirHome(), project.name), stack, { isNew: next.status === 'new' });
  delete next.stack_proposed_by;
  saveProject(next);
  return loadProject(root);
}

/** Imhotep's proposal: ask the human for a "stack" approval (one pending at a time). */
export function proposeStack(ctx: ProjectContext, stack: Stack, actor = 'architect', note = ''): Approval {
  assertValidStack(stack);
  if (!stackIds(stack).length) throw new Error('the proposed stack is empty');
  const a = requestApproval(ctx.project.root, {
    kind: 'stack',
    title: `Stack for ${ctx.project.name}: ${stackLine(stack)}${note ? ` (${note})` : ''}`,
    ref: 'stack',
    requested_by: actor,
    data: { stack },
  });
  eventStore(ctx.project.root).append({ type: 'stack.proposed', actor, data: { approval: a.id, stack } });
  return a;
}

/** Apply the human's decision on a "stack" approval: on approve, write the stack into project.yaml. */
export function applyStackDecision(ctx: ProjectContext, approval: Approval): void {
  if (approval.status !== 'approved') return;
  const stack = normalizeStack(asRecord(approval.data).stack);
  writeProjectStack(ctx.project.root, stack, { home: ctx.home });
  eventStore(ctx.project.root).append({ type: 'stack.approved', actor: `human:${approval.source ?? 'chat'}`, data: { approval: approval.id, stack } });
}

/** Union of two stacks, layer by layer, keeping order. */
export function unionStack(a: Stack, b: Stack): Stack {
  const out = emptyStack();
  for (const l of LAYERS) out[l] = [...new Set([...(a[l] ?? []), ...(b[l] ?? [])])];
  return out;
}

/**
 * Detect the stack from the code and add it to the project's stack. Only what the code rules out is removed
 * (see detectStackReport); what was declared by hand stays. A new project
 * whose code now shows a stack becomes active, and a pending proposal is no longer needed.
 */
export function mergeDetectedStack(root: string): { before: Stack; detected: Stack; after: Stack; project: Project } {
  const project = loadProject(root);
  const { stack: detected, ruledOut } = detectStackReport(root);
  // What the code rules out leaves the old stack too (Firebase only for push messages, html-css-js once a
  // framework is found); everything else declared by hand stays.
  const union = unionStack(project.stack, detected);
  const kept = emptyStack();
  for (const l of LAYERS) kept[l] = union[l].filter((id) => !ruledOut.includes(id));
  const after = pruneStack(kept);
  const found = stackIds(detected).length > 0;
  const changed = JSON.stringify(after) !== JSON.stringify(project.stack);
  let next = project;
  if (changed || (found && (project.status === 'new' || stackPending(project)))) {
    next = writeProjectStack(root, after, found ? { status: 'active' } : {});
    eventStore(root).append({ type: 'stack.detected', actor: 'deir', data: { detected, stack: after } });
  }
  return { before: project.stack, detected, after, project: next };
}
