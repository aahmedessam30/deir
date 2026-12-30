// The one place approvals are requested and decided, so every path (chat hook, dashboard, terminal)
// records the same events and applies the same effects.
import { appendDecision, listApprovals, requestApproval, withdrawApprovalRow, type ApprovalRequest } from './approvals.js';
import { applySkillDecision } from './capabilities.js';
import { eventStore } from './events.js';
import { BUILT_REF, builtShown } from './built-pages.js';
import { listFeatures, loadFeature, updateFeature } from './features.js';
import { isItemGate, loadLane } from './pipelines.js';
import { askedBeforeNo, notReproduced, planTitle } from './reproduce.js';
import { markMarketingDone, shipRelease } from './releases.js';
import { applyStackDecision } from './stack-approval.js';
import { LOCAL_USER_ID } from './permissions.js';
import type { ProjectContext } from './project.js';
import type { Approval, Decision, DecisionSource } from './types.js';

/** Request an approval, record the event, and mark the feature's gate as pending. */
export function request(ctx: ProjectContext, req: ApprovalRequest): Approval {
  const { root } = ctx.project;
  const known = req.kind === 'G2' && req.feature && listFeatures(root).includes(req.feature) ? loadFeature(root, req.feature) : null;
  // One that waits from before plan.md said "Reproduced: no" asks the human something else: it is asked again.
  if (known && askedBeforeNo(root, known)) {
    for (const old of listApprovals(root, { feature: known.slug, status: 'pending' })) {
      if (old.kind === 'G2') withdraw(ctx, old.id, 'the plan now says that the bug was not reproduced', req.requested_by);
    }
  }
  // The answer about the built pages covers the pictures it was asked about: one that waits for older ones is asked again.
  const shown = req.kind === 'other' && req.ref === BUILT_REF && req.feature ? builtShown(ctx.project, req.feature) : null;
  if (shown) {
    for (const old of listApprovals(root, { feature: req.feature!, status: 'pending' })) {
      if (old.kind === 'other' && old.ref === BUILT_REF && old.data?.shown !== shown) withdraw(ctx, old.id, 'there are newer pictures of the built pages', req.requested_by);
    }
    req = { ...req, data: { ...req.data, shown } };
  }
  const guess = known && notReproduced(root, known);
  const a = requestApproval(root, known ? { ...req, title: planTitle(root, known, req.title), ...(guess ? { data: { ...req.data, reproduced: 'no' } } : {}) } : req);
  eventStore(ctx.project.root).append({
    type: 'approval.requested',
    actor: req.requested_by,
    ...(a.feature ? { feature: a.feature } : {}),
    data: { id: a.id, kind: a.kind, title: a.title, ref: a.ref ?? null },
  });
  if (a.feature && isItemGate(a.kind) && listFeatures(ctx.project.root).includes(a.feature)) {
    updateFeature(ctx.project.root, a.feature, (s) => {
      s.gates[a.kind] = 'pending';
    });
  }
  return a;
}

/** Withdraw a pending approval that no longer applies: its event, and the feature's gate no longer waits. Nobody decided it. */
export function withdraw(ctx: ProjectContext, id: string, reason: string, actor: string): Approval {
  const root = ctx.project.root;
  const a = withdrawApprovalRow(root, id, reason);
  eventStore(root).append({
    type: 'approval.withdrawn',
    actor,
    ...(a.feature ? { feature: a.feature } : {}),
    data: { id: a.id, kind: a.kind, reason },
  });
  if (a.feature && isItemGate(a.kind) && listFeatures(root).includes(a.feature)) {
    updateFeature(root, a.feature, (s) => {
      delete s.gates[a.kind];
    });
  }
  return a;
}

/**
 * Record a human decision and apply its effects: the feature's gate state, the capability lock
 * (skill swaps), the project's stack (a new project's approved stack), shipping a release, or closing a release's marketing. `by` is the deciding person's id
 * ("local" for the person at this machine: chat in their own session, or their terminal).
 */
export function decide(ctx: ProjectContext, id: string, decision: Decision, source: DecisionSource, note = '', by: string = LOCAL_USER_ID): Approval {
  const root = ctx.project.root;
  const a = appendDecision(root, id, decision, source, note, by);
  eventStore(root).append({
    type: 'approval.decided',
    actor: `human:${source}`,
    ...(a.feature ? { feature: a.feature } : {}),
    data: { id: a.id, kind: a.kind, decision, source, by, note },
  });
  if (a.feature && isItemGate(a.kind) && listFeatures(root).includes(a.feature)) {
    updateFeature(root, a.feature, (s) => {
      s.gates[a.kind] = decision;
      // Approving the gate of the step the work was paused after is the human's go-ahead: the pause ends.
      if (decision === 'approved' && s.pause_after && loadLane(s.lane).steps.find((st) => st.id === s.pause_after)?.gate === a.kind) delete s.pause_after;
    });
  }
  if (a.kind === 'skill') applySkillDecision(ctx.project, ctx.company, ctx.home, a);
  if (a.kind === 'stack') applyStackDecision(ctx, a);
  if (a.kind === 'release' && decision === 'approved' && a.ref) shipRelease(ctx, a.ref, { actor: `human:${source}` });
  if (a.kind === 'marketing' && decision === 'approved' && a.ref) markMarketingDone(root, a.ref);
  return a;
}
