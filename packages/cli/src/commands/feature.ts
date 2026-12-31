// deir feature new|status|kind|list, deir handoff, deir gate, deir graph.
import {
  activeFeature, assertLaneAllowed, skipFullReview, enabledAgents, preloadPlan, preloadSource, checkDesign, designPending, designRequired, featureWait, featureWaitLine, setFeaturePause, updateFeature, previewFor, classifyRequest, createFeature, describeClassification, formatGate, handoff, isWorkKind, LAYERS,
  handoffNotes, trackedPicturesNote, itemChange, itemChangeLines, ItemBaseError, nothingChanged, fullReviewLines, setItemBase, changeKind, KindChangeError, LOCAL_USER_ID, takeKindOverride, laneFor, listApprovals, listFeatures, loadContext, loadFeature, loadLane, buildGraph, runGate, toMermaid, describeApproval,
  type AgentProgress, type FeatureOrigin, type Layer, type ProjectContext,
} from '@deir/core';
import { err, isAgentSession, out, outJson, parse, UsageError } from '../args.js';

export function featureOrActive(ctx: ProjectContext, given: string | undefined): string {
  const slug = given ?? activeFeature(ctx.project.root);
  if (!slug) throw new UsageError('no feature given and no active feature (use --feature <slug>)');
  if (!listFeatures(ctx.project.root).includes(slug)) throw new UsageError(`no feature "${slug}"`);
  return slug;
}

/** Where "deir feature new" runs: a Claude Code session, or a person's terminal (another agent tool: not said). */
function originOf(): { origin?: FeatureOrigin } {
  if (process.env.CLAUDECODE) return { origin: 'claude_code' };
  return isAgentSession() ? {} : { origin: 'terminal' };
}

/** deir feature new|status|list */
export function featureCommand(argv: string[]): number {
  const [sub, ...rest] = argv;
  const ctx = loadContext();
  if (sub === 'new') {
    const a = parse(rest, {
      kind: { type: 'string' }, lane: { type: 'string' }, size: { type: 'string' }, affects: { type: 'string' },
      slug: { type: 'string' }, brief: { type: 'string' }, json: { type: 'boolean' },
    });
    const title = a.positionals.join(' ').trim();
    if (!title) throw new UsageError('usage: deir feature new "<title>" [--kind feature|fix|docs|design] [--lane <lane>] [--size small|large] [--affects backend,frontend] [--slug <slug>] [--brief <text>]');
    const given = a.str('kind');
    if (given && !isWorkKind(given)) throw new UsageError('--kind must be feature, fix, docs or design');
    // The human's --kind wins; otherwise deir classifies the request from its words.
    const c = given && isWorkKind(given) ? { kind: given, source: 'override' as const } : classifyRequest(`${title} ${a.str('brief') ?? ''}`);
    const lane = a.str('lane') ?? laneFor(ctx.project, c.kind);
    loadLane(lane);
    try {
      assertLaneAllowed(ctx.project, lane);
    } catch (e) {
      throw new UsageError(e instanceof Error ? e.message : String(e));
    }
    const size = a.str('size') ?? 'small';
    if (size !== 'small' && size !== 'large') throw new UsageError('--size must be small or large');
    const affects = a.list('affects');
    for (const l of affects) if (!(LAYERS as readonly string[]).includes(l)) throw new UsageError(`--affects: unknown layer "${l}" (layers: ${LAYERS.join(', ')})`);
    // Who set the kind: a person who typed --kind, or who said it in chat before Horus opened the item; otherwise Horus.
    const byPerson = c.source === 'override' && given && (!isAgentSession() || takeKindOverride(ctx.project.root, c.kind, ctx.home));
    const s = createFeature(ctx.project.root, {
      title, kind: c.kind, lane, size, affects: affects as Layer[], ...originOf(), ...(byPerson ? { kind_set_by: LOCAL_USER_ID } : {}),
      ...(a.str('slug') ? { slug: a.str('slug') } : {}), ...(a.str('brief') ? { brief: a.str('brief') } : {}),
    });
    if (a.bool('json')) outJson(s);
    else out(`${s.kind} ${s.slug} created (lane ${s.lane}, branch ${s.branch})`, describeClassification(c, s.lane), `brief: .deir/features/${s.slug}/brief.md`);
    return 0;
  }
  if (sub === 'classify') {
    const a = parse(rest, { json: { type: 'boolean' } });
    const text = a.positionals.join(' ').trim();
    if (!text) throw new UsageError('usage: deir feature classify "<request text>" [--json]');
    const c = classifyRequest(text);
    const lane = laneFor(ctx.project, c.kind);
    if (a.bool('json')) outJson({ ...c, lane, allowed: ctx.project.lanes.allowed.includes(lane) });
    else out(describeClassification(c, lane));
    return 0;
  }
  if (sub === 'status') {
    const a = parse(rest, { json: { type: 'boolean' }, feature: { type: 'string' } });
    const slug = featureOrActive(ctx, a.positionals[0] ?? a.str('feature'));
    const s = loadFeature(ctx.project.root, slug);
    const approvals = listApprovals(ctx.project.root, { feature: slug });
    if (a.bool('json')) {
      outJson({ ...s, approvals });
      return 0;
    }
    out(
      `${s.slug}: ${s.title}`,
      `${s.kind}, lane ${s.lane}${s.size === 'large' ? ', large' : ''}${s.affects.length ? `, affects ${s.affects.join(',')}` : ''}, stage ${s.stage}, branch ${s.branch}${s.release ? `, release ${s.release}` : ''}`,
      `gates: ${Object.entries(s.gates).map(([g, v]) => `${g}=${v}`).join(', ') || 'none yet'}`,
      `agents: ${Object.entries(s.agents).map(([r, p]: [string, AgentProgress]) => `${r}=${p.status}`).join(', ') || 'none yet'}`,
      ...(previewFor(ctx.project, s) ? [`preview: ${previewFor(ctx.project, s)}`] : []),
      ...(() => {
        if (!designRequired(ctx.project, s)) return [];
        const pending = designPending(ctx.project, s);
        return [pending.length ? `design: not ready, the UI builders wait (missing: ${pending.join('; ')}); planning and backend work do not wait for it` : 'design: ready, the UI builders may start'];
      })(),
      ...(s.pause_after ? [`paused after: ${s.pause_after}`] : []),
      ...(() => {
        const w = featureWait(ctx.project.root, s);
        return w ? [`waiting: ${featureWaitLine(s, w)}`] : [];
      })(),
      ...approvals.map((x) => `approval ${describeApproval(x)}`),
    );
    return 0;
  }
  if (sub === 'preview') {
    // A feature's preview link (a deploy preview, a staging URL, a local dev URL). The sessions board shows it.
    const a = parse(rest, { clear: { type: 'boolean' }, feature: { type: 'string' }, json: { type: 'boolean' } });
    const [first, second] = a.positionals;
    const looksUrl = (v: string | undefined) => !!v && /^https?:\/\//i.test(v);
    const slug = featureOrActive(ctx, looksUrl(first) ? a.str('feature') : (first ?? a.str('feature')));
    const url = looksUrl(first) ? first : second;
    if (!url && !a.bool('clear')) {
      const link = previewFor(ctx.project, loadFeature(ctx.project.root, slug));
      if (a.bool('json')) outJson({ feature: slug, preview_url: link ?? null });
      else out(link ? `${slug}: ${link}` : `${slug}: no preview link (set one: deir feature preview ${slug} <url>)`);
      return 0;
    }
    if (url) {
      let ok = false;
      try { ok = ['http:', 'https:'].includes(new URL(url).protocol); } catch { ok = false; }
      if (!ok) throw new UsageError('the preview link must be an http:// or https:// URL');
    }
    const s = updateFeature(ctx.project.root, slug, (f) => {
      if (url) f.preview_url = url;
      else delete f.preview_url;
    });
    if (a.bool('json')) outJson({ feature: slug, preview_url: s.preview_url ?? null });
    else out(url ? `${slug}: preview ${url}` : `${slug}: preview link cleared${previewFor(ctx.project, s) ? ` (the project template still gives ${previewFor(ctx.project, s)})` : ''}`);
    return 0;
  }
  if (sub === 'pause') {
    // The human asked the work to stop after a step (for example after the spec, or after research): Horus
    // records it, and no handoff goes past that step until the human resumes it or approves its gate.
    const a = parse(rest, { after: { type: 'string' }, feature: { type: 'string' } });
    const after = a.str('after');
    if (!after) throw new UsageError('usage: deir feature pause --after <step> [--feature <slug>]');
    const slug = featureOrActive(ctx, a.positionals[0] ?? a.str('feature'));
    setFeaturePause(ctx.project.root, slug, after, isAgentSession() ? 'chief-of-staff' : 'human:cli');
    out(`${slug}: the work stops after ${after} until you resume it (deir feature resume) or approve its gate.`);
    return 0;
  }
  if (sub === 'resume') {
    const a = parse(rest, { feature: { type: 'string' } });
    if (isAgentSession()) {
      err('deir feature resume is for the human, not for an agent session. Ask them in the conversation; they resume it in their terminal or approve the gate.');
      return 3;
    }
    const slug = featureOrActive(ctx, a.positionals[0] ?? a.str('feature'));
    setFeaturePause(ctx.project.root, slug, null, 'human:cli');
    out(`${slug}: resumed; the work goes on from ${loadFeature(ctx.project.root, slug).stage}.`);
    return 0;
  }
  if (sub === 'skip-review') {
    // The human lets a change to money, sign-in or permissions through without the full security review.
    const a = parse(rest, { reason: { type: 'string' }, feature: { type: 'string' } });
    if (isAgentSession()) {
      err('deir feature skip-review is for the human, not for an agent session. Do the full review, or ask them in the conversation; they run it in their own terminal.');
      return 3;
    }
    const reason = a.str('reason')?.trim();
    if (!reason) throw new UsageError('usage: deir feature skip-review [<slug>] --reason "<why this change needs no full security review>"');
    const slug = featureOrActive(ctx, a.positionals[0] ?? a.str('feature'));
    const { found, unread } = skipFullReview(ctx.project, loadFeature(ctx.project.root, slug), reason, 'human:cli');
    out(
      `${slug}: let through without a full security review. The reason is kept with the item: ${reason}`,
      ...(unread ? ['Deir could not read what changed.'] : found.length ? found.map((f) => `  ${f.area}: ${f.file}`) : ['Deir finds no sensitive file in this change now.']),
      'Another sensitive file in this change asks for the review again.',
    );
    return 0;
  }
  if (sub === 'kind') {
    // The human changes an item's kind before its build starts; the item starts again on the new kind's lane.
    const a = parse(rest, { feature: { type: 'string' }, json: { type: 'boolean' } });
    const kind = a.positionals.length > 1 ? a.positionals[1] : a.positionals[0];
    if (!kind || !isWorkKind(kind)) throw new UsageError('usage: deir feature kind [<slug>] feature|fix|docs|design');
    if (isAgentSession()) {
      err('deir feature kind is for the human, not for an agent session. Ask them in the conversation; they say "make it a fix" there, or change it on the item\'s page or in their terminal.');
      return 3;
    }
    const slug = featureOrActive(ctx, a.positionals.length > 1 ? a.positionals[0] : a.str('feature'));
    let r: ReturnType<typeof changeKind>;
    try {
      r = changeKind(ctx, slug, kind, { actor: 'human:cli', by: LOCAL_USER_ID });
    } catch (e) {
      if (e instanceof KindChangeError) {
        err(e.message);
        return 1;
      }
      throw e;
    }
    if (a.bool('json')) outJson(r);
    else
      out(
        `${slug} is now a ${r.feature.kind} on lane ${r.feature.lane} (was a ${r.from.kind} on ${r.from.lane}); it starts again at ${r.feature.stage}.`,
        ...(r.withdrawn.length ? [`withdrawn: ${r.withdrawn.map((x) => `${x.id} ${x.kind}`).join(', ')}`] : []),
        ...(r.moved_to ? [`earlier documents: ${r.moved_to}`] : []),
      );
    return 0;
  }
  if (sub === 'base') {
    // Where the item's change starts, for the reviewers and for QA. An unknown start or an empty change is an error.
    const a = parse(rest, { set: { type: 'string' }, feature: { type: 'string' }, json: { type: 'boolean' } });
    const slug = featureOrActive(ctx, a.positionals[0] ?? a.str('feature'));
    try {
      const ref = a.str('set');
      if (ref) setItemBase(ctx.project, slug, ref);
      const c = itemChange(ctx.project, slug);
      const empty = nothingChanged(c);
      if (a.bool('json')) outJson({ ...c, empty: Boolean(empty) });
      else out(...itemChangeLines(c), ...fullReviewLines(ctx.project, loadFeature(ctx.project.root, slug)));
      if (empty && !ref) err(empty);
      return empty && !ref ? 1 : 0;
    } catch (e) {
      if (!(e instanceof ItemBaseError)) throw e;
      err(e.message);
      return 1;
    }
  }
  if (sub === 'list') {
    const active = activeFeature(ctx.project.root);
    for (const f of listFeatures(ctx.project.root)) {
      const s = loadFeature(ctx.project.root, f);
      out(`${f === active ? '*' : ' '} ${f}  ${s.kind}/${s.lane}  ${s.stage}  ${s.title}`);
    }
    return 0;
  }
  throw new UsageError('usage: deir feature new|classify|status|preview|base|pause|resume|kind|list');
}

const STATUSES: readonly AgentProgress['status'][] = ['done', 'blocked', 'failed'];

/** deir handoff --feature <slug> --from <agent> --to <agent> [--files a,b] [--note text] [--status done|blocked|failed] */
export function handoffCommand(argv: string[]): number {
  const a = parse(argv, {
    feature: { type: 'string' }, from: { type: 'string' }, to: { type: 'string' }, files: { type: 'string' },
    note: { type: 'string' }, status: { type: 'string' },
  });
  const ctx = loadContext();
  const status = a.str('status') ?? 'done';
  if (!(STATUSES as readonly string[]).includes(status)) throw new UsageError('--status must be done, blocked or failed');
  const s = handoff(ctx, {
    feature: featureOrActive(ctx, a.str('feature')),
    from: a.need('from'),
    to: a.need('to'),
    files: a.list('files'),
    status: status as AgentProgress['status'],
    ...(a.str('note') ? { note: a.str('note') } : {}),
  });
  out(`handoff recorded: ${a.need('from')} -> ${a.need('to')} on ${s.slug} (stage ${s.stage})`, ...handoffNotes(ctx, s.slug, a.need('to')));
  return 0;
}

/** deir gate [--feature <slug>] [--json]: run the Definition of Done. Exit 1 when it fails. */
export function gateCommand(argv: string[]): number {
  const a = parse(argv, { feature: { type: 'string' }, json: { type: 'boolean' }, design: { type: 'boolean' } });
  const ctx = loadContext();
  const slug = featureOrActive(ctx, a.str('feature') ?? a.positionals[0]);
  if (a.bool('design')) {
    // The designer's own check before the handoff: design.md, the pictures and the critic's verdict. Records nothing.
    const d = checkDesign(ctx.project.root, slug);
    const src = preloadSource(ctx);
    const without = enabledAgents(ctx.company)
      .filter((g) => g.role === 'ui-designer' || g.role === 'design-critic')
      .map((g) => ({ name: g.name, role: g.role, skills: preloadPlan(g, src, { pending: true }).filter((s) => !s.ready).map((s) => s.name) }))
      .filter((g) => g.skills.length);
    const r = { ok: d.missing.length === 0, feature: slug, ...d, without };
    if (a.bool('json')) outJson(r);
    else out(...d.lines.map((l) => `${l.ok ? 'PASS' : 'FAIL'}  ${l.text}`), ...without.map((g) => `NOTE  ${g.name} (${g.role}) works without these skills, which are not installed: ${g.skills.join(', ')}`), r.ok ? `Design ready for ${slug}.` : `Design not ready for ${slug}. Missing: ${d.missing.join('; ')}`);
    return r.ok ? 0 : 1;
  }
  const r = runGate(ctx.project, slug, 'cli');
  if (a.bool('json')) outJson(r);
  else out(...formatGate(r), ...trackedPicturesNote(ctx.project.root));
  return r.ok ? 0 : 1;
}

/** deir graph [--feature <slug>] [--json|--mermaid] */
export function graphCommand(argv: string[]): number {
  const a = parse(argv, { feature: { type: 'string' }, json: { type: 'boolean' }, mermaid: { type: 'boolean' } });
  const ctx = loadContext();
  const g = buildGraph(ctx, featureOrActive(ctx, a.str('feature') ?? a.positionals[0]));
  if (a.bool('json')) outJson(g);
  else out(toMermaid(g));
  return 0;
}
