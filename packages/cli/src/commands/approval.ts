// deir approval request|list|decide. Agents request; humans decide in chat or on the dashboard.
// "decide" exists for a human at a terminal only: it refuses to run inside an agent session, and the
// PreToolUse guard blocks agents from calling it.
import { APPROVAL_KINDS, decide, describeApproval, isApprovalKind, LIMITS_REF, listApprovals, listFeatures, loadContext, loadFeature, loadLane, missingCriteria, questionsToAsk, request, takeBackLine, type Approval, type ProjectContext } from '@deir/core';
import { err, isAgentSession, out, outJson, parse, UsageError } from '../args.js';

/** A G1 or G2 on a lane that requires acceptance criteria: say so now when the item has none, not at the DoD. */
function criteriaNote(ctx: ProjectContext, ap: Approval): string[] {
  if ((ap.kind !== 'G1' && ap.kind !== 'G2') || !ap.feature || !listFeatures(ctx.project.root).includes(ap.feature)) return [];
  const none = missingCriteria(ctx.project, ap.feature, loadLane(loadFeature(ctx.project.root, ap.feature).lane));
  return none ? [`Before you ask: ${none}. The Definition of Done fails without them.`] : [];
}

/** The open questions about the size limits, shown together; each has its own answer. */
function askAboutLimits(all: Approval[], json: boolean): number {
  if (!all.length) throw new Error('there is nothing to ask the owner about the size limits: they were asked already');
  if (json) outJson(all);
  else {
    out(
      'Ask the human in one message, whole and in their language, with the ids:',
      ...all.map((q, i) => `${i + 1}) ${q.id}: ${q.title}`),
      `Each has its own answer, in a message of its own ("approve ${all[0]!.id}", "reject ${all[0]!.id}") or on the dashboard. Do not wait for it.`,
    );
  }
  return 0;
}

/** deir approval request|list|decide */
export function approvalCommand(argv: string[]): number {
  const [sub, ...rest] = argv;
  if (sub === 'request') {
    const a = parse(rest, { kind: { type: 'string' }, title: { type: 'string' }, feature: { type: 'string' }, ref: { type: 'string' }, by: { type: 'string' }, json: { type: 'boolean' } });
    const kind = a.need('kind');
    if (!isApprovalKind(kind)) throw new UsageError(`--kind must be one of ${APPROVAL_KINDS.join(', ')}`);
    const ctx = loadContext();
    const ask = (ref = a.str('ref')) => request(ctx, {
      kind,
      title: a.need('title'),
      requested_by: a.str('by') ?? 'chief-of-staff',
      ...(a.str('feature') ? { feature: a.str('feature') } : {}),
      ...(ref ? { ref } : {}),
    });
    if (kind === 'other' && a.str('ref') === LIMITS_REF) return askAboutLimits(questionsToAsk(ctx.project.root, a.need('feature')).map(ask), a.bool('json'));
    const ap = ask();
    if (a.bool('json')) outJson(ap);
    else out(`approval ${ap.id} requested: ${describeApproval(ap)}`, ...criteriaNote(ctx, ap), 'Now ask the human in the conversation; their reply is recorded by the hook.');
    return 0;
  }
  if (sub === 'list') {
    const a = parse(rest, { pending: { type: 'boolean' }, feature: { type: 'string' }, json: { type: 'boolean' } });
    const list = listApprovals(loadContext().project.root, {
      ...(a.bool('pending') ? { status: 'pending' as const } : {}),
      ...(a.str('feature') ? { feature: a.str('feature') } : {}),
    });
    if (a.bool('json')) outJson(list);
    else out(...(list.length ? list.map(describeApproval) : ['no approvals']));
    return 0;
  }
  if (sub === 'decide') {
    const a = parse(rest, { note: { type: 'string' } });
    const [id, word] = a.positionals;
    const decision = word === 'approve' ? 'approved' : word === 'reject' ? 'rejected' : null;
    if (!id || !decision) throw new UsageError('usage: deir approval decide <id> approve|reject [--note <text>]');
    if (isAgentSession()) {
      err('deir approval decide is for a human at a terminal, not for an agent session. Ask the human in the conversation.');
      return 3;
    }
    const ap = decide(loadContext(), id, decision, 'cli', a.str('note') ?? '');
    const back = takeBackLine(ap);
    out(`recorded: ${describeApproval(ap)}`, ...(back ? [back] : []));
    return 0;
  }
  throw new UsageError('usage: deir approval request|list|decide');
}
