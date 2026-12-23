// Communications: what the agents say to each other and to the human, from every project event store
// the person can read. Read-only. Each project is checked with canProject(user, 'read', ...) before any of
// its events leave the server.
//
//   GET /api/communications?org=<id|none>&project=&feature=&agent=&kinds=&since=&until=&limit=
//     Messages (oldest first, the newest `limit` of the window), work spans, the roster, the pending
//     approvals in view, and the projects, organizations and features the filters can offer.
//   GET /api/communications/threads/:id
//     One thread's messages in order (a feature, a named thread, or the project's own thread).
import { Controller, Get, Inject, Param, Query } from '@nestjs/common';
import {
  allProjectRoots, allScopes, can, canDecideOn, canProject, commAgentsOf, eventStore, listApprovals, listCompanies, listFeatures, loadCompany, loadContext,
  loadFeature, messagesOf, orgOf, parseThreadId, workSpansOf, COMM_KINDS, type Approval, type CommAgent, type CommMessage, type Principal,
  type ProjectContext, type WorkSpan,
} from '@deir/core';
import { hasSyncedData, syncKey } from '../../common/synced.js';
import { HttpError } from '../../common/errors/http-error.js';
import { User } from '../../common/http/request.js';
import { SERVER_OPTIONS, type ServerOptions } from '../../server-options.js';

type Q = Record<string, string | undefined>;

const MAX_LIMIT = 5000;
const DEFAULT_LIMIT = 1500;

/** Every initialized project the user can read, with its context (on a server, not the synced ones). Broken ones are skipped. */
function readableContexts(home: string, user: Principal, server: boolean): ProjectContext[] {
  const out: ProjectContext[] = [];
  for (const { org, entry } of allProjectRoots(home, allScopes(home, listCompanies(home)))) {
    if (!canProject(user, 'read', org, entry.id) || (server && hasSyncedData(home, syncKey(org, entry.id)))) continue;
    try {
      out.push(loadContext(entry.local_path ?? entry.path, home));
    } catch {
      // a project.yaml that does not load is not shown here
    }
  }
  return out;
}

function featuresOf(root: string): { slug: string; title: string }[] {
  return listFeatures(root).map((slug) => {
    try {
      return { slug, title: loadFeature(root, slug).title };
    } catch {
      return { slug, title: slug };
    }
  });
}

function isoParam(q: Q, name: string): string | null | undefined {
  const v = q[name];
  if (!v) return undefined;
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}

/** A pending approval as the communications screen shows it. */
function approvalRow(user: Principal, ctx: ProjectContext, a: Approval) {
  const org = orgOf(ctx.company);
  return {
    id: a.id,
    kind: a.kind,
    title: a.title,
    ...(a.feature ? { feature: a.feature } : {}),
    requested_by: a.requested_by,
    requested_at: a.requested_at,
    org,
    project: ctx.project.id,
    canDecide: canDecideOn(user, a.kind, org, ctx.project.id),
  };
}

function rosterOf(contexts: ProjectContext[]): CommAgent[] {
  const seen = new Map<string, CommAgent>();
  for (const ctx of contexts) for (const a of commAgentsOf(ctx.company)) if (!seen.has(a.key)) seen.set(a.key, a);
  return [...seen.values()].sort((a, b) => a.order - b.order);
}

@Controller('api/communications')
export class CommunicationsController {
  constructor(@Inject(SERVER_OPTIONS) private readonly options: ServerOptions) {}

  @Get()
  list(@User() user: Principal, @Query() q: Q): unknown {
    const home = this.options.home;
    const orgQ = q.org ?? '';
    const projectQ = q.project ?? '';
    const featureQ = q.feature ?? '';
    const agentQ = q.agent ?? '';
    const kindsQ = (q.kinds ?? '').split(',').map((k) => k.trim()).filter(Boolean);
    const bad = kindsQ.filter((k) => !(COMM_KINDS as readonly string[]).includes(k));
    if (bad.length) throw new HttpError(400, `kinds must be among ${COMM_KINDS.join(', ')}`);
    const since = isoParam(q, 'since');
    const until = isoParam(q, 'until');
    if (since === null || until === null) throw new HttpError(400, 'since and until must be dates (ISO 8601)');
    const limitRaw = Number(q.limit ?? DEFAULT_LIMIT);
    const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(Math.floor(limitRaw), MAX_LIMIT) : DEFAULT_LIMIT;
    const all = readableContexts(home, user, this.options.mode === 'server');
    if (orgQ && orgQ !== 'none' && !can(user, 'read', orgQ) && !all.some((ctx) => orgOf(ctx.company) === orgQ)) {
      throw new HttpError(403, `not allowed: read in ${orgQ}`);
    }
    const inScope = all.filter((ctx) => {
      const org = orgOf(ctx.company);
      if (orgQ === 'none' && org !== null) return false;
      if (orgQ && orgQ !== 'none' && org !== orgQ) return false;
      if (projectQ && ctx.project.id !== projectQ) return false;
      return true;
    });

    const now = new Date();
    let messages: CommMessage[] = [];
    let spans: WorkSpan[] = [];
    let historyTotal = 0;
    let first: string | null = null;
    let last: string | null = null;
    const approvals: ReturnType<typeof approvalRow>[] = [];
    for (const ctx of inScope) {
      const org = orgOf(ctx.company);
      const events = eventStore(ctx.project.root).list();
      const projectApprovals = listApprovals(ctx.project.root);
      let msgs = messagesOf(org, ctx.project.id, events, projectApprovals);
      if (featureQ) msgs = msgs.filter((m) => m.feature === featureQ);
      if (agentQ) msgs = msgs.filter((m) => m.from === agentQ || m.to === agentQ);
      if (kindsQ.length) msgs = msgs.filter((m) => kindsQ.includes(m.kind));
      historyTotal += msgs.length;
      for (const m of msgs) {
        if (!first || m.at < first) first = m.at;
        if (!last || m.at > last) last = m.at;
      }
      messages.push(...msgs.filter((m) => (!since || m.at >= since) && (!until || m.at <= until)));
      spans.push(
        ...workSpansOf(org, ctx.project.id, events, now).filter(
          (s) =>
            (!featureQ || s.feature === featureQ) &&
            (!agentQ || s.agent === agentQ) &&
            (!since || s.end === null || s.end >= since) &&
            (!until || s.start <= until),
        ),
      );
      for (const a of projectApprovals) {
        if (a.status !== 'pending') continue;
        if (featureQ && a.feature !== featureQ) continue;
        approvals.push(approvalRow(user, ctx, a));
      }
    }
    messages.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.id < b.id ? -1 : 1));
    const more = messages.length > limit;
    if (more) messages = messages.slice(messages.length - limit);
    spans = spans.sort((a, b) => (a.start < b.start ? -1 : 1));

    const orgIds = listCompanies(home).filter((id) => can(user, 'read', id) || all.some((ctx) => orgOf(ctx.company) === id));
    return {
      now: now.toISOString(),
      window: { since: since ?? null, until: until ?? null },
      messages,
      more,
      history: { total: historyTotal, first, last },
      spans,
      approvals,
      agents: rosterOf(inScope.length ? inScope : all),
      organizations: orgIds.map((id) => ({ id, name: loadCompany(id, home).name })),
      has_standalone: all.some((ctx) => orgOf(ctx.company) === null),
      projects: all.map((ctx) => ({ org: orgOf(ctx.company), org_name: orgOf(ctx.company) ? ctx.company.name : null, id: ctx.project.id, name: ctx.project.name, features: featuresOf(ctx.project.root) })),
    };
  }

  @Get('threads/:id')
  thread(@User() user: Principal, @Param('id') id: string): unknown {
    const home = this.options.home;
    const ref = parseThreadId(id);
    if (!ref) throw new HttpError(400, 'not a thread id');
    const label = ref.org ? `${ref.org}/${ref.project}` : `${ref.project} (standalone)`;
    if (!canProject(user, 'read', ref.org, ref.project)) throw new HttpError(403, `not allowed: read on ${label}`);
    const ctx = readableContexts(home, user, this.options.mode === 'server').find((x) => orgOf(x.company) === ref.org && x.project.id === ref.project);
    if (!ctx) throw new HttpError(404, `no project ${label} with events on this machine`);
    const events = eventStore(ctx.project.root).list();
    const projectApprovals = listApprovals(ctx.project.root);
    const messages = messagesOf(ref.org, ref.project, events, projectApprovals).filter((m) => m.thread === id);
    let title = `${ctx.project.name}: project`;
    let featureTitle: string | null = null;
    if (ref.feature) {
      featureTitle = listFeatures(ctx.project.root).includes(ref.feature) ? loadFeature(ctx.project.root, ref.feature).title : ref.feature;
      title = featureTitle;
    } else if (ref.key.startsWith('t.')) title = ref.key.slice(2);
    if (!messages.length && !featureTitle) throw new HttpError(404, `no thread ${id}`);
    const participants = [...new Set(messages.flatMap((m) => [m.from, ...(m.to ? [m.to] : [])]))];
    const refs = new Set(messages.map((m) => m.ref).filter(Boolean));
    return {
      thread: {
        id,
        org: ref.org,
        org_name: ref.org ? ctx.company.name : null,
        project: ref.project,
        project_name: ctx.project.name,
        feature: ref.feature ?? null,
        feature_title: featureTitle,
        title,
        participants,
      },
      messages,
      spans: workSpansOf(ref.org, ref.project, events).filter((s) => (ref.feature ? s.feature === ref.feature : true)),
      agents: commAgentsOf(ctx.company),
      approvals: projectApprovals
        .filter((a) => a.status === 'pending' && ((ref.feature && a.feature === ref.feature) || refs.has(a.id)))
        .map((a) => approvalRow(user, ctx, a)),
    };
  }
}
