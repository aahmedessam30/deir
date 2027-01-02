// The one place approvals are requested and decided, so every path (chat hook, dashboard, terminal)
// records the same events and applies the same effects.
import { appendDecision, listApprovals, requestApproval, withdrawApprovalRow, type ApprovalRequest } from './approvals.js';
import { applySkillDecision } from './capabilities.js';
import { eventStore } from './events.js';
import { BUILT_REF, builtShown } from './built-pages.js';
import { checkDesign, designRequired } from './design-gate.js';
import { askAboutLooks, designState, isJudged, isLooksRequest, lookProblem, looksUsedUp, NOT_ACCEPTED, shownAnyway } from './design-look.js';
import { listFeatures, loadFeature, updateFeature } from './features.js';
import { isItemGate, loadLane } from './pipelines.js';
import { askedBeforeNo, notReproduced, planTitle } from './reproduce.js';
import { markMarketingDone, shipRelease } from './releases.js';
import { applyStackDecision } from './stack-approval.js';
import { LOCAL_USER_ID } from './permissions.js';
import type { ProjectContext } from './project.js';
import { typeRulesAsked } from './type-rules.js';
import type { Approval, Decision, DecisionSource } from './types.js';

/**
 * The human is asked about a design only once the critic accepted the latest pictures, and about those: an older request
 * is withdrawn. After three looks without a yes they are asked whether to see it, and its title then says so.
 */
function designRequest(ctx: ProjectContext, req: ApprovalRequest): ApprovalRequest {
  const { root } = ctx.project;
  const looks = isLooksRequest(req);
  if ((req.kind !== 'GD' && !looks) || !req.feature || !listFeatures(root).includes(req.feature)) return req;
  const feature = loadFeature(root, req.feature);
  if (!isJudged(feature) || !designRequired(ctx.project, feature)) return req;
  if (looks && !looksUsedUp(feature)) throw new Error(`the design of ${feature.slug} has looks left: ${lookProblem(root, feature) ?? 'the design critic accepted it, so ask for GD'}`);
  if (!looks && looksUsedUp(feature)) throw new Error(askAboutLooks(feature));
  const missing = looks ? [] : checkDesign(root, feature.slug).missing;
  if (missing.length) throw new Error(`the design of ${feature.slug} is not ready to be shown to the human: it waits for ${missing.join('; ')}`);
  const shown = designState(root, feature.slug);
  for (const old of listApprovals(root, { feature: feature.slug, status: 'pending' })) {
    if (old.kind === req.kind && old.ref === req.ref && old.data?.shown !== shown) withdraw(ctx, old.id, 'there are newer pictures of the design', req.requested_by);
  }
  const title = (looks || shownAnyway(root, feature)) && !req.title.startsWith(NOT_ACCEPTED) ? `${NOT_ACCEPTED}: ${req.title}` : req.title;
  return { ...req, title, data: { ...req.data, shown } };
}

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
  const rules = req.kind === 'other' && req.ref ? typeRulesAsked(root, req.ref, req.title) : null;
  if (rules) req = { ...req, ref: rules.ref, title: rules.title, data: { ...req.data, sizes: rules.sizes } };
  req = designRequest(ctx, req);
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
  // The human saw the design, or said to go on: the critic's looks count from here.
  if (a.feature && (a.kind === 'GD' || isLooksRequest(a)) && listFeatures(root).includes(a.feature)) {
    updateFeature(root, a.feature, (s) => void (s.design?.seen && (s.design.seen.looks = 0)));
  }
  if (a.kind === 'skill') applySkillDecision(ctx.project, ctx.company, ctx.home, a);
  if (a.kind === 'stack') applyStackDecision(ctx, a);
  if (a.kind === 'release' && decision === 'approved' && a.ref) shipRelease(ctx, a.ref, { actor: `human:${source}` });
  if (a.kind === 'marketing' && decision === 'approved' && a.ref) markMarketingDone(root, a.ref);
  return a;
}
