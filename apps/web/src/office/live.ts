// Real project events -> what the office floor shows. Pure functions (no DOM), shared by the Office screen
// and its tests. The events are core's DeirEvent as /api/events streams them ({ company, project, at,
// type, actor?, feature?, data? }); actors are role ids ("backend-builder"), "human:<source>" or "deir".
//
// Mapping:
//   handoff                      a new task: the sender walks to the receiver's desk, says the task, and
//                                walks back; the receiver turns busy (faience). A review coming back, or a
//                                blocked or failed handoff, is a message instead: nobody walks, a chat
//                                bubble over the sender and a message icon on the receiver's desk. The sender
//                                ends done (malachite), or blocked/failed (red ochre) when the handoff says so.
//                                A handoff to "human" walks to your desk ("Ready for you"), no approval.
//   agent.started                a session started a sub-agent: the session walks over with the task and
//                                that role works (agent.stopped: it messages the session back, done).
//   approval.requested           the requester walks to your desk and waits (gold); Needs you lists it.
//   approval.decided             the waiting agent goes back to work (approved) or to idle (rejected).
//   file.read / file.write       tool use: the agent is busy at the desk (faience; a write also flashes).
//   gate.result                  DoD passes: done; misses: failed (red ochre), with what is missing.
//   feature.created              the chief of staff (or the actor) is busy; the feed names the feature.
//   stack.proposed               the architect is busy; the feed says a stack waits for approval.
//   release.shipped              the actor is done; release.marketing_requested makes the marketer busy.
//   anything else                feed line only (feature.reclassified, release.created, stack.*, ...).
// A working agent's speech bubble says what it does (the `act` of a status action: "Writing spec.md").
//
// Sessions: each Claude Code session has its own desk, under its own name (sessionDesks), in the room of
// the role it runs as (Leadership for a normal session). Its events (actor = the session's role, with its
// session id) move that desk, not the role's agent. A live session keeps its desk busy (sessionHolds), as
// the session tabs count it: the hooks only record tool use on feature files, so a session that talks,
// plans or runs commands leaves no event.

import { t } from '../lib/i18n.js';
import { heavyWhat, staffText } from '../lib/event-words.js';
import { asText } from '../lib/labels.js';
import { sessionName } from '../lib/session-name.js';
import type { OfficeStatus, RosterDepartment } from './plan.js';

/** One project event as the office streams it. */
export interface OfficeEvent {
  company?: string | null;
  project?: string;
  at: string;
  type: string;
  actor?: string;
  feature?: string;
  session?: string;
  data?: Record<string, unknown>;
}

/** What the engine does (engine.ts apply()). */
export type OfficeAction =
  | { t: 'msg'; from: string; to: string; text: string; kind?: 'task' | 'chat'; after?: OfficeStatus; toAfter?: OfficeStatus; quiet?: boolean }
  | { t: 'ask'; id: string; from: string; text: string; after?: OfficeStatus; instant?: boolean; quiet?: boolean }
  | { t: 'resolve'; id: string; decision: 'approved' | 'rejected'; reply?: string }
  | { t: 'status'; who: string; status: OfficeStatus; text?: string; flash?: boolean; ifStatus?: OfficeStatus[]; act?: string }
  | { t: 'block'; who: string; text: string; status?: OfficeStatus; quiet?: boolean };

export type FeedKind = 'msg' | 'ask' | 'blocked' | 'you' | 'done';

/** One line of the live feed. */
export interface FeedLine {
  id: string;
  at: string;
  from: string;
  to?: string | null;
  text: string;
  kind: FeedKind;
}

export interface Mapped {
  actions: OfficeAction[];
  feed: Omit<FeedLine, 'id'> | null;
  /** The pending approvals changed: reload them. */
  approvals?: boolean;
}

/** Who is on the floor: agent id (a role, or a session desk) -> display name; a session desk also has the role it runs as. */
export type Roster = ReadonlyMap<string, { name: string; role?: string }>;

/** The figure id of a session's desk. */
export const sessionFigure = (id: string): string => `session:${id}`;

/** The figure an event's actor is: the session's own desk when the actor is the role that session runs as. */
export function figureOf(actor: string | undefined, session: string | undefined, roster: Roster): string | undefined {
  if (!actor || !session) return actor;
  const id = sessionFigure(session);
  return roster.get(id)?.role === actor ? id : actor;
}

/** Reviewer roles: a handoff to one of them is shown as a review. */
export const REVIEWERS = new Set(['code-reviewer', 'security-reviewer', 'design-critic', 'qa-tester']);

const short = (s: string, n = 90): string => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

/** A role id as words: "backend-builder" -> "Backend builder". */
export function roleWords(role: string): string {
  const s = role.replace(/[-_]+/g, ' ').trim();
  return s ? s[0]!.toUpperCase() + s.slice(1) : role;
}

/** A display name for an actor: the agent's name, "You" for a human, else the raw actor. */
export function actorName(actor: string | undefined, roster: Roster): string {
  if (!actor) return 'Deir';
  if (actor.startsWith('human')) return t('You');
  return roster.get(actor)?.name ?? (actor === 'deir' ? 'Deir' : roleWords(actor));
}

/** Map one event to floor actions and a feed line (its texts in the current language). */
export function eventToOffice(e: OfficeEvent, roster: Roster): Mapped {
  const d = e.data ?? {};
  const on = (id: string | undefined): id is string => !!id && roster.has(id);
  const name = (id: string | undefined) => actorName(id, roster);
  const who = (id: string | undefined) => figureOf(id, e.session, roster);
  // The session that started a sub-agent: its desk, else Horus.
  const boss = e.session && roster.has(sessionFigure(e.session)) ? sessionFigure(e.session) : roster.has('chief-of-staff') ? 'chief-of-staff' : undefined;
  const feat = e.feature ? ` (${e.feature})` : '';
  const base = { at: e.at };
  switch (e.type) {
    case 'handoff': {
      const from = who(asText(d.from) || e.actor || '') ?? '';
      const to = who(asText(d.to)) ?? '';
      const status = asText(d.status);
      const bad = status === 'blocked' || status === 'failed' ? (status as OfficeStatus) : null;
      const files = Array.isArray(d.files) ? d.files.map(asText).filter(Boolean) : [];
      const note = asText(d.note);
      const what = note || (files.length ? t('Handed over {files}', { files: files.join(', ') }) : t('Handoff{feature}', { feature: feat }));
      const review = REVIEWERS.has(asText(d.to));
      const text = short(to === 'human' ? t('Ready for you: {what}', { what }) : review ? t('Review: {what}', { what }) : REVIEWERS.has(asText(d.from)) ? t('Review back: {what}', { what }) : what);
      const after: OfficeStatus = bad ?? 'done';
      const actions: OfficeAction[] = [];
      if (on(from) && to === 'human') actions.push({ t: 'msg', from, to: 'me', text, after, quiet: true });
      else if (on(from) && on(to)) actions.push({ t: 'msg', from, to, text, kind: bad || REVIEWERS.has(asText(d.from)) ? 'chat' : 'task', after, toAfter: 'working', quiet: true });
      else {
        if (on(from)) actions.push({ t: 'status', who: from, status: after, flash: true });
        if (on(to)) actions.push({ t: 'status', who: to, status: 'working', flash: true });
      }
      return { actions, feed: { ...base, from: name(from), to: to === 'human' ? t('You') : to ? name(to) : null, text, kind: bad ? 'blocked' : 'msg' } };
    }
    case 'approval.requested': {
      const id = asText(d.id);
      const title = asText(d.title) || (asText(d.kind) ? t('{kind} approval{feature}', { kind: asText(d.kind), feature: feat }) : t('An approval{feature}', { feature: feat }));
      const asker = on(who(e.actor)) ? who(e.actor) : roster.has('chief-of-staff') ? 'chief-of-staff' : roster.keys().next().value;
      const actions: OfficeAction[] = id && asker ? [{ t: 'ask', id, from: asker, text: short(title), after: 'working', quiet: true }] : [];
      return { actions, feed: { ...base, from: asker ? name(asker) : name(e.actor), to: t('You'), text: t('Needs your approval: {title}', { title: short(title) }), kind: 'ask' }, approvals: true };
    }
    case 'approval.decided': {
      const id = asText(d.id);
      const decision = asText(d.decision) === 'rejected' ? 'rejected' : 'approved';
      const note = asText(d.note);
      const what = `${t(decision === 'rejected' ? 'Rejected {kind}{feature}' : 'Approved {kind}{feature}', { kind: asText(d.kind) || t('approval'), feature: feat })}${note ? `: ${short(note, 60)}` : ''}`;
      return { actions: id ? [{ t: 'resolve', id, decision }] : [], feed: { ...base, from: name(e.actor), to: null, text: what, kind: 'you' }, approvals: true };
    }
    case 'file.write':
    case 'file.read': {
      const file = asText(d.file);
      const leaf = file.split('/').pop() ?? '';
      const act = leaf ? t(e.type === 'file.write' ? 'Writing {file}' : 'Reading {file}', { file: leaf }) : t(e.type === 'file.write' ? 'Writing a file' : 'Reading a file');
      const actor = who(e.actor);
      const actions: OfficeAction[] = on(actor) ? [{ t: 'status', who: actor, status: 'working', flash: e.type === 'file.write', act }] : [];
      return { actions, feed: e.type === 'file.write' ? { ...base, from: name(actor), to: null, text: file ? t('Wrote {file}{feature}', { file, feature: feat }) : t('Wrote a file{feature}', { feature: feat }), kind: 'msg' } : null };
    }
    case 'agent.started': {
      // Only metadata comes with it (role, session, time): the bubble names the task by its feature, else the role.
      const role = e.actor;
      const text = short(e.feature ? t('New task: {feature}', { feature: e.feature }) : t('New task for {name}', { name: name(role) }), 60);
      const actions: OfficeAction[] = !on(role)
        ? []
        : boss && boss !== role
          ? [{ t: 'msg', from: boss, to: role, text, kind: 'task', after: 'working', toAfter: 'working', quiet: true }]
          : [{ t: 'status', who: role, status: 'working', flash: true, act: t('On a task') }];
      return { actions, feed: { ...base, from: name(boss ?? e.actor), to: name(role), text: e.feature ? t('Started a task on {feature}', { feature: e.feature }) : t('Started a task'), kind: 'msg' } };
    }
    case 'agent.stopped': {
      const role = e.actor;
      const back = boss && boss !== role && e.session ? boss : undefined; // a sub-agent reports back to its session
      const actions: OfficeAction[] = !on(role)
        ? []
        : back
          ? [{ t: 'msg', from: role, to: back, text: t('Done, over to you'), kind: 'chat', after: 'done', quiet: true }]
          : [{ t: 'status', who: role, status: 'done', ifStatus: ['working', 'idle'] }];
      return { actions, feed: back ? { ...base, from: name(role), to: name(back), text: t('Finished and reported back'), kind: 'done' } : null };
    }
    case 'session.named':
      return { actions: [], feed: null };
    case 'gate.result': {
      const ok = d.ok === true;
      const missing = Array.isArray(d.missing) ? d.missing.map(asText).filter(Boolean) : [];
      const gate = asText(d.gate) || t('Gate');
      const text = ok ? t('{gate} passes{feature}', { gate, feature: feat }) : short(t('{gate} misses{feature}: {missing}', { gate, feature: feat, missing: missing.join('; ') || t('see the feature') }));
      return {
        actions: on(e.actor) ? [{ t: 'status', who: e.actor, status: ok ? 'done' : 'failed', text: short(text, 60) }] : [],
        feed: { ...base, from: name(e.actor), to: null, text, kind: ok ? 'done' : 'blocked' },
      };
    }
    case 'feature.created': {
      const opener = on(who(e.actor)) ? who(e.actor) : roster.has('chief-of-staff') ? 'chief-of-staff' : undefined;
      const title = asText(d.title) || e.feature || t('a feature');
      return { actions: opener ? [{ t: 'status', who: opener, status: 'working', flash: true, act: t('Opening {title}', { title: short(title, 40) }) }] : [], feed: { ...base, from: name(opener ?? e.actor), to: null, text: short(asText(d.kind) ? t('New {kind}: {title}', { kind: asText(d.kind), title }) : t('New feature: {title}', { title })), kind: 'msg' } };
    }
    case 'stack.proposed':
      return { actions: on(e.actor) ? [{ t: 'status', who: e.actor, status: 'working', flash: true, act: t('Proposing a stack') }] : [], feed: { ...base, from: name(e.actor), to: t('You'), text: t('Proposed a stack for this project'), kind: 'msg' } };
    case 'release.shipped':
      return { actions: on(e.actor) ? [{ t: 'status', who: e.actor, status: 'done', flash: true }] : [], feed: { ...base, from: name(e.actor), to: null, text: asText(d.version) ? t('Shipped release {version}', { version: asText(d.version) }) : t('Shipped a release'), kind: 'done' } };
    case 'release.marketing_requested':
      return { actions: roster.has('marketer') ? [{ t: 'status', who: 'marketer', status: 'working', flash: true, act: t('Writing launch notes') }] : [], feed: { ...base, from: name('marketer'), to: null, text: asText(d.version) ? t('Launch notes requested for {version}', { version: asText(d.version) }) : t('Launch notes requested for the release'), kind: 'msg' } };
    default:
      // The heavy lock is taken for a session: the line names that session when it has a desk.
      return { actions: [], feed: { ...base, from: name(e.type.startsWith('heavy.') && e.session && roster.has(sessionFigure(e.session)) ? sessionFigure(e.session) : who(e.actor)), to: null, text: describe(e), kind: 'msg' } };
  }
}

/** First letter up, for a line that starts the feed row (Arabic has no case: unchanged). */
function capital(s: string): string {
  return s ? s[0]!.toUpperCase() + s.slice(1) : s;
}

/** A plain line for the events that only show in the feed. */
function describe(e: OfficeEvent): string {
  const d = e.data ?? {};
  const version = asText(d.version);
  switch (e.type) {
    case 'feature.reclassified':
      return e.feature ? t('Reclassified {feature}', { feature: e.feature }) : t('Reclassified');
    case 'release.created':
      return t('Release {version} opened', { version });
    case 'release.feature_added':
      return e.feature ? t('Added {feature} to release {version}', { feature: e.feature, version }) : t('Added to release {version}', { version });
    case 'stack.approved':
      return t('Stack approved');
    case 'stack.detected':
      return t('Stack detected from the code');
    case 'stack.set':
      return t('Stack set');
    case 'capability.swapped':
      return t('Skills swapped for {capability}', { capability: asText(d.capability) || t('a capability') });
    case 'project.move':
      return t('Project moved');
    case 'project.staff_changed':
      return capital(staffText(d));
    case 'session.started':
      return t('Started a session');
    case 'heavy.taken':
      return capital(t('took the heavy lock to run {what}', { what: heavyWhat(asText(d.kind)) }));
    case 'heavy.released':
      return d.auto === true ? capital(t('the heavy lock freed itself')) : capital(t('released the heavy lock'));
    default:
      return t('Recorded an event');
  }
}

/** One session card as the sessions board gives it (components/sessions: SessionCard), the fields used here. */
export interface HoldCard {
  id: string;
  name?: string;
  kind: 'horus' | 'work' | 'direct';
  role: string;
  title: string;
  feature?: string;
  status: string;
  live: boolean;
  last_at: string;
}

/** At most this many session desks; working sessions always get one. */
export const MAX_SESSION_DESKS = 12;
/** A session not live and not waiting on you keeps its desk this long after it was last seen. */
const DESK_KEEP_MS = 12 * 60 * 60_000;

/**
 * The sessions that get a desk: working and waiting ones always, then the ones seen in the last twelve
 * hours, most recent first, up to MAX_SESSION_DESKS. The same cards as the tabs, so the counts agree.
 */
export function floorSessions<C extends HoldCard>(cards: readonly C[], now: number = Date.now()): C[] {
  const must = cards.filter((c) => (c.status === 'working' && c.live) || c.status === 'waiting');
  const rest = cards
    .filter((c) => !must.includes(c) && c.status !== 'ended' && now - (Date.parse(c.last_at) || 0) < DESK_KEEP_MS)
    .sort((a, b) => b.last_at.localeCompare(a.last_at));
  return [...must, ...rest.slice(0, Math.max(0, MAX_SESSION_DESKS - must.length))];
}

/**
 * The roster with a desk for each session (floorSessions): under the session's own name, in the department
 * of the role it runs as (Leadership for a normal session), else the first department. The desk works while
 * its session is live and waits while the session waits on you.
 */
export function sessionDesks(departments: RosterDepartment[], cards: readonly HoldCard[]): RosterDepartment[] {
  if (!cards.length) return departments;
  const out = departments.map((d) => ({ ...d, agents: [...d.agents] }));
  const lead = out.find((d) => d.agents.some((a) => a.id === 'chief-of-staff')) ?? out[0];
  for (const c of cards) {
    const home = out.find((d) => d.agents.some((a) => a.id === c.role && a.status !== 'off')) ?? lead;
    if (!home) continue;
    const status: OfficeStatus = c.status === 'waiting' ? 'waiting' : c.status === 'working' && c.live ? 'working' : 'idle';
    home.agents.push({ id: sessionFigure(c.id), name: sessionName(c), role: 'Claude Code session', status, enabled: true });
  }
  return out;
}

/**
 * Who the live sessions keep busy: session desk -> what the session works on (its speech bubble when it has
 * no fresher news). A card counts when the tabs show it Working (live, nothing waits on you, no PR in review).
 * Sessions without a desk on the floor are left out.
 */
export function sessionHolds(cards: readonly HoldCard[], roster: Roster): Record<string, string> {
  const out: Record<string, string> = {};
  for (const c of cards) {
    const id = sessionFigure(c.id);
    if (c.status !== 'working' || !c.live || !roster.has(id)) continue;
    out[id] = c.kind === 'horus' || !c.feature ? t('In a session with you') : short(t('Working on {title}', { title: c.title }), 40);
  }
  return out;
}

/** The floor's asks for the approvals pending at load: each requester waits at your desk already. */
export function pendingAsks(approvals: { id: string; title: string; requested_by: string }[], roster: Roster): OfficeAction[] {
  const fallback = roster.has('chief-of-staff') ? 'chief-of-staff' : roster.keys().next().value;
  return approvals.flatMap((a) => {
    const from = roster.has(a.requested_by) ? a.requested_by : fallback;
    return from ? [{ t: 'ask' as const, id: a.id, from, text: short(a.title || t('Approval')), after: 'working' as const, instant: true, quiet: true }] : [];
  });
}
