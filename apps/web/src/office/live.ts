// Real project events -> what the office floor shows. Pure functions (no DOM), shared by the Office screen
// and its tests. The events are core's DeirEvent as /api/events streams them ({ company, project, at,
// type, actor?, feature?, data? }); actors are role ids ("backend-builder"), "human:<source>" or "deir".
//
// Mapping (see also the M4 report):
//   handoff                      the sender walks to the receiver's desk with the note (a review when the
//                                receiver is a reviewer); sender ends done (malachite), or blocked/failed
//                                (red ochre) when the handoff says so; the receiver turns busy (faience).
//                                A handoff to "human" walks to your desk ("Ready for you"), no approval.
//   approval.requested           the requester walks to your desk and waits (gold); Needs you lists it.
//   approval.decided             the waiting agent goes back to work (approved) or to idle (rejected).
//   file.read / file.write       tool use: the agent is busy at the desk (faience; a write also flashes).
//   agent.stopped                a busy agent finished its turn: done (malachite).
//   gate.result                  DoD passes: done; misses: failed (red ochre), with what is missing.
//   feature.created              the chief of staff (or the actor) is busy; the feed names the feature.
//   stack.proposed               the architect is busy; the feed says a stack waits for approval.
//   release.shipped              the actor is done; release.marketing_requested makes the marketer busy.
//   anything else                feed line only (feature.reclassified, release.created, stack.*, ...).
// A working agent's speech bubble says what it does (the `act` of a status action: "Writing spec.md").
//
// Sessions (sessionHolds): a live session keeps its agent busy on the floor, as the session tabs count it.
// The hooks only record tool use on feature files, so a session that talks, plans or runs commands leaves
// no event; without this the tabs said "Working" while the floor said everybody was idle.

import { t } from '../lib/i18n.js';
import { heavyWhat, staffText } from '../lib/event-words.js';
import { asText } from '../lib/labels.js';
import type { OfficeStatus } from './plan.js';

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
  | { t: 'msg'; from: string; to: string; text: string; after?: OfficeStatus; toAfter?: OfficeStatus; quiet?: boolean }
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

/** Who is on the floor: agent id (role) -> display name. */
export type Roster = ReadonlyMap<string, { name: string }>;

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
  const feat = e.feature ? ` (${e.feature})` : '';
  const base = { at: e.at };
  switch (e.type) {
    case 'handoff': {
      const from = asText(d.from) || e.actor || '';
      const to = asText(d.to);
      const status = asText(d.status);
      const bad = status === 'blocked' || status === 'failed' ? (status as OfficeStatus) : null;
      const files = Array.isArray(d.files) ? d.files.map(asText).filter(Boolean) : [];
      const note = asText(d.note);
      const what = note || (files.length ? t('Handed over {files}', { files: files.join(', ') }) : t('Handoff{feature}', { feature: feat }));
      const review = REVIEWERS.has(to);
      const text = short(to === 'human' ? t('Ready for you: {what}', { what }) : review ? t('Review: {what}', { what }) : REVIEWERS.has(from) ? t('Review back: {what}', { what }) : what);
      const after: OfficeStatus = bad ?? 'done';
      const actions: OfficeAction[] = [];
      if (on(from) && to === 'human') actions.push({ t: 'msg', from, to: 'me', text, after, quiet: true });
      else if (on(from) && on(to)) actions.push({ t: 'msg', from, to, text, after, toAfter: 'working', quiet: true });
      else {
        if (on(from)) actions.push({ t: 'status', who: from, status: after, flash: true });
        if (on(to)) actions.push({ t: 'status', who: to, status: 'working', flash: true });
      }
      return { actions, feed: { ...base, from: name(from), to: to === 'human' ? t('You') : to ? name(to) : null, text, kind: bad ? 'blocked' : 'msg' } };
    }
    case 'approval.requested': {
      const id = asText(d.id);
      const title = asText(d.title) || (asText(d.kind) ? t('{kind} approval{feature}', { kind: asText(d.kind), feature: feat }) : t('An approval{feature}', { feature: feat }));
      const who = on(e.actor) ? e.actor : roster.has('chief-of-staff') ? 'chief-of-staff' : roster.keys().next().value;
      const actions: OfficeAction[] = id && who ? [{ t: 'ask', id, from: who, text: short(title), after: 'working', quiet: true }] : [];
      return { actions, feed: { ...base, from: who ? name(who) : name(e.actor), to: t('You'), text: t('Needs your approval: {title}', { title: short(title) }), kind: 'ask' }, approvals: true };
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
      const actions: OfficeAction[] = on(e.actor) ? [{ t: 'status', who: e.actor, status: 'working', flash: e.type === 'file.write', act }] : [];
      return { actions, feed: e.type === 'file.write' ? { ...base, from: name(e.actor), to: null, text: file ? t('Wrote {file}{feature}', { file, feature: feat }) : t('Wrote a file{feature}', { feature: feat }), kind: 'msg' } : null };
    }
    case 'agent.stopped':
      return { actions: on(e.actor) ? [{ t: 'status', who: e.actor, status: 'done', ifStatus: ['working', 'idle'] }] : [], feed: null };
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
      const who = on(e.actor) ? e.actor : roster.has('chief-of-staff') ? 'chief-of-staff' : undefined;
      const title = asText(d.title) || e.feature || t('a feature');
      return { actions: who ? [{ t: 'status', who, status: 'working', flash: true, act: t('Opening {title}', { title: short(title, 40) }) }] : [], feed: { ...base, from: name(who ?? e.actor), to: null, text: short(asText(d.kind) ? t('New {kind}: {title}', { kind: asText(d.kind), title }) : t('New feature: {title}', { title })), kind: 'msg' } };
    }
    case 'stack.proposed':
      return { actions: on(e.actor) ? [{ t: 'status', who: e.actor, status: 'working', flash: true, act: t('Proposing a stack') }] : [], feed: { ...base, from: name(e.actor), to: t('You'), text: t('Proposed a stack for this project'), kind: 'msg' } };
    case 'release.shipped':
      return { actions: on(e.actor) ? [{ t: 'status', who: e.actor, status: 'done', flash: true }] : [], feed: { ...base, from: name(e.actor), to: null, text: asText(d.version) ? t('Shipped release {version}', { version: asText(d.version) }) : t('Shipped a release'), kind: 'done' } };
    case 'release.marketing_requested':
      return { actions: roster.has('marketer') ? [{ t: 'status', who: 'marketer', status: 'working', flash: true, act: t('Writing launch notes') }] : [], feed: { ...base, from: name('marketer'), to: null, text: asText(d.version) ? t('Launch notes requested for {version}', { version: asText(d.version) }) : t('Launch notes requested for the release'), kind: 'msg' } };
    default:
      return { actions: [], feed: { ...base, from: name(e.actor), to: null, text: describe(e), kind: 'msg' } };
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
  kind: 'horus' | 'work' | 'direct';
  role: string;
  title: string;
  feature?: string;
  status: string;
  live: boolean;
}

/**
 * Who the live sessions keep busy: agent id -> what the session works on (the agent's speech bubble when it
 * has no fresher news). A card counts when the tabs show it Working (live, nothing waits on you, no PR in
 * review); its agent is the role the session runs as. Agents not on the floor are left out.
 */
export function sessionHolds(cards: readonly HoldCard[], roster: Roster): Record<string, string> {
  const out: Record<string, string> = {};
  for (const c of cards) {
    if (c.status !== 'working' || !c.live || !roster.has(c.role) || out[c.role]) continue;
    out[c.role] = c.kind === 'horus' || !c.feature ? t('In a session with you') : short(t('Working on {title}', { title: c.title }), 40);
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
