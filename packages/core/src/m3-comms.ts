// Communications: how the agents talk to each other and to the human, read from the project event log.
// Every event that is a message (a handoff, a review comment, a question, an approval request, a block,
// a status report, a human decision) becomes one CommMessage; file reads and writes are not messages but
// show when an agent is working (work spans). Messages are grouped in threads: a feature's messages form
// one thread, an explicit `thread` on a message event its own, and project-level events (stack, skills,
// releases) the project's thread. Pure functions over a list of events, plus postMessage to record a
// message (review comment, question, block, status) from an agent or a person.
import { eventStore } from './events.js';
import { allAgents } from './company.js';
import { asArray, asRecord, asString, optString } from './util/coerce.js';
import type { Approval, Company, DeirEvent } from './types.js';

/** What a message is. The dashboard draws each kind with its own colour and dash. */
export const COMM_KINDS = ['handoff', 'review', 'question', 'approval', 'block', 'status', 'decision', 'message'] as const;
export type CommKind = (typeof COMM_KINDS)[number];

/** Kinds a "message" event may carry (handoffs, approvals and decisions have their own events). */
export const MESSAGE_EVENT_KINDS = ['review', 'question', 'block', 'status', 'message'] as const;
export type MessageEventKind = (typeof MESSAGE_EVENT_KINDS)[number];

/** Roles whose handoff back to a builder is a review comment. */
const REVIEWERS = new Set(['code-reviewer', 'security-reviewer', 'design-critic', 'qa-tester']);

/** The human, as a party of a message. */
export const HUMAN = 'human';
/** Deir itself (events with no agent behind them). */
export const SYSTEM = 'deir';

/** One message between agents (or an agent and the human). */
export interface CommMessage {
  /** "<org|_>~<project>~<n>": the n-th event of the project's log. */
  id: string;
  org: string | null;
  project: string;
  at: string;
  kind: CommKind;
  /** Sender: an agent role ("backend-builder"), "human" or "deir". */
  from: string;
  /** Receiver: an agent role, "human", or null for a status with no one addressed. */
  to: string | null;
  feature?: string;
  thread: string;
  text: string;
  files: string[];
  /** An approval id, a PR, a version: what the message is about. */
  ref?: string;
  /** The approval's kind (G1, G2, stack, skill, release, ...), on approval and decision messages. */
  approval_kind?: string;
  /** The source event's type. */
  event: string;
  /** Handoff status (done, blocked, failed). */
  status?: string;
  /** Waits on the human: a pending approval, or a question to the human nobody answered yet. */
  needs_you?: boolean;
  /** The Claude Code session it came from, by its name (when the session has one). */
  session_name?: string;
}

/** A stretch of time an agent was working, blocked, or waiting on the human. end null: still going. */
export interface WorkSpan {
  org: string | null;
  project: string;
  agent: string;
  state: 'running' | 'blocked' | 'waiting';
  start: string;
  end: string | null;
  feature?: string;
}

/** Thread id parts. */
export interface ThreadRef {
  org: string | null;
  project: string;
  /** "f.<feature>", "t.<name>" or "p" (the project's own thread). */
  key: string;
  feature?: string;
}

const ID_PART = /^[a-z0-9][a-z0-9-]*$/;
const THREAD_NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/;

/** A thread id: "<org|_>~<project>~<key>". Safe in a URL path segment once encoded. */
export function threadId(org: string | null, project: string, key: string): string {
  return `${org ?? '_'}~${project}~${key}`;
}

/** Parse a thread id, or null when it is not one. */
export function parseThreadId(id: string): ThreadRef | null {
  const parts = id.split('~');
  if (parts.length !== 3) return null;
  const [o = '', project = '', key = ''] = parts;
  if (o !== '_' && !ID_PART.test(o)) return null;
  if (!ID_PART.test(project)) return null;
  const org = o === '_' ? null : o;
  if (key === 'p') return { org, project, key };
  if (key.startsWith('f.') && ID_PART.test(key.slice(2))) return { org, project, key, feature: key.slice(2) };
  if (key.startsWith('t.') && THREAD_NAME.test(key.slice(2))) return { org, project, key };
  return null;
}

/** A thread name from free text: lowercase letters, digits, dots, dashes and underscores. */
export function threadName(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[^a-z0-9]+/, '')
    .slice(0, 64)
    .replace(/[-.]+$/, '');
}

/** The party behind an event actor: an agent role, "human" (human:cli, human:dashboard:u-1, ...), or "deir". */
export function partyOf(actor: string | undefined): string {
  if (!actor) return SYSTEM;
  if (actor === HUMAN || actor.startsWith('human:')) return HUMAN;
  return actor;
}

function filesOf(v: unknown): string[] {
  return asArray(v).map((f) => asString(f)).filter(Boolean);
}

function stackText(v: unknown): string {
  const stack = asRecord(v);
  return Object.entries(stack)
    .map(([layer, ids]) => [layer, asArray(ids).map((x) => asString(x)).filter(Boolean)] as const)
    .filter(([, ids]) => ids.length)
    .map(([layer, ids]) => `${layer}=${ids.join(',')}`)
    .join('; ');
}

/** One event as a message (null when the event is not a message: file reads and writes, ...). */
function messageOf(e: DeirEvent, requesters: Map<string, string>): Omit<CommMessage, 'id' | 'org' | 'project' | 'thread'> & { threadName?: string } | null {
  const d = asRecord(e.data);
  const base = { at: e.at, event: e.type, files: [] as string[], ...(e.feature ? { feature: e.feature } : {}) };
  switch (e.type) {
    case 'handoff': {
      const from = partyOf(asString(d.from) || e.actor);
      const to = partyOf(asString(d.to)) || null;
      const status = asString(d.status, 'done');
      const kind: CommKind = status === 'blocked' || status === 'failed' ? 'block' : REVIEWERS.has(from) && to !== HUMAN ? 'review' : 'handoff';
      return { ...base, kind, from, to, text: asString(d.note), files: filesOf(d.files), status };
    }
    case 'message': {
      const k = asString(d.kind, 'message');
      const kind: CommKind = (MESSAGE_EVENT_KINDS as readonly string[]).includes(k) ? (k as CommKind) : 'message';
      const to = optString(d.to);
      const ref = optString(d.ref);
      const thread = optString(d.thread);
      return { ...base, kind, from: partyOf(e.actor), to: to ? partyOf(to) : null, text: asString(d.text), files: filesOf(d.files), ...(ref ? { ref } : {}), ...(thread ? { threadName: thread } : {}) };
    }
    case 'approval.requested': {
      const id = asString(d.id);
      const from = partyOf(e.actor);
      if (id) requesters.set(id, from);
      return { ...base, kind: 'approval', from, to: HUMAN, text: asString(d.title) || `Approval ${asString(d.kind)}`, ...(id ? { ref: id } : {}), ...(asString(d.kind) ? { approval_kind: asString(d.kind) } : {}) };
    }
    case 'stack.proposed': {
      const id = asString(d.approval);
      const from = partyOf(e.actor ?? 'architect');
      if (id) requesters.set(id, from);
      return { ...base, kind: 'approval', from, to: HUMAN, text: `Proposed stack: ${stackText(d.stack) || 'empty'}`, ...(id ? { ref: id } : {}), approval_kind: 'stack' };
    }
    case 'approval.decided': {
      const id = asString(d.id);
      const decision = asString(d.decision);
      const note = asString(d.note);
      const what = asString(d.kind);
      return {
        ...base,
        kind: 'decision',
        from: HUMAN,
        to: requesters.get(id) ?? 'chief-of-staff',
        text: `${decision === 'approved' ? 'Approved' : decision === 'rejected' ? 'Rejected' : decision}${what ? ` ${what}` : ''}${note ? `: ${note}` : ''}`,
        ...(id ? { ref: id } : {}),
        ...(what ? { approval_kind: what } : {}),
        status: decision,
      };
    }
    case 'approval.withdrawn': {
      // Deir closed it (the item started again): a status line, not anyone's decision.
      const id = asString(d.id);
      const what = asString(d.kind);
      const reason = asString(d.reason);
      return { ...base, kind: 'status', from: SYSTEM, to: null, text: `Withdrawn${what ? ` ${what}` : ''}${reason ? `: ${reason}` : ''}`, ...(id ? { ref: id } : {}), ...(what ? { approval_kind: what } : {}), status: 'withdrawn' };
    }
    case 'feature.created': {
      const title = asString(d.title, e.feature ?? '');
      const lane = asString(d.lane);
      return { ...base, kind: 'status', from: partyOf(e.actor ?? 'chief-of-staff'), to: null, text: `Opened ${title}${lane ? ` in the ${lane} lane` : ''}` };
    }
    case 'feature.reclassified': {
      const to = asRecord(d.to);
      return { ...base, kind: 'status', from: partyOf(e.actor), to: null, text: `Moved to ${asString(to.kind)} in the ${asString(to.lane)} lane` };
    }
    case 'gate.result': {
      const ok = d.ok === true;
      const missing = asArray(d.missing).map((m) => asString(m)).filter(Boolean);
      return { ...base, kind: 'status', from: partyOf(e.actor), to: null, text: `${asString(d.gate, 'Gate')} ${ok ? 'passes' : `still misses: ${missing.join('; ')}`}` };
    }
    case 'agent.started':
      return { ...base, kind: 'status', from: 'chief-of-staff', to: partyOf(e.actor), text: 'Started a task' };
    case 'agent.stopped':
      return { ...base, kind: 'status', from: partyOf(e.actor), to: 'chief-of-staff', text: d.status === 'failed' ? 'Stopped before it finished' : 'Stopped and reported back' };
    case 'release.created':
    case 'release.shipped':
    case 'release.feature_added':
    case 'release.marketing_requested': {
      const verb = e.type.slice('release.'.length).replace(/_/g, ' ');
      return { ...base, kind: 'status', from: partyOf(e.actor), to: null, text: `Release ${asString(d.version)}: ${verb}`, ...(asString(d.version) ? { ref: asString(d.version) } : {}) };
    }
    case 'capability.swapped':
      return { ...base, kind: 'status', from: partyOf(e.actor), to: null, text: `Capability ${asString(d.capability)} now uses ${asArray(d.skills).map((s) => asString(s)).join(', ')}` };
    case 'stack.set':
    case 'stack.detected':
      return { ...base, kind: 'status', from: partyOf(e.actor), to: null, text: `Stack ${e.type === 'stack.set' ? 'set' : 'detected'}: ${stackText(d.stack)}` };
    case 'project.init':
    case 'project.reinit':
      return { ...base, kind: 'status', from: partyOf(e.actor), to: null, text: e.type === 'project.init' ? 'Project set up' : 'Project updated' };
    default:
      return null;
  }
}

/**
 * The messages of one project's events, oldest first. `approvals` (the project's approvals) marks
 * approval requests that still wait on the human.
 */
export function messagesOf(org: string | null, project: string, events: DeirEvent[], approvals: Approval[] = []): CommMessage[] {
  const pending = new Set(approvals.filter((a) => a.status === 'pending').map((a) => a.id));
  const requesters = new Map<string, string>();
  const out: CommMessage[] = [];
  const names = new Map<string, string>();
  events.forEach((e, i) => {
    if (e.type === 'session.named' && e.session && typeof e.data?.name === 'string') names.set(e.session, e.data.name);
    const m = messageOf(e, requesters);
    if (!m) return;
    const { threadName: name, ...rest } = m;
    const tname = name ? threadName(name) : '';
    const key = tname ? `t.${tname}` : m.feature && ID_PART.test(m.feature) ? `f.${m.feature}` : 'p';
    const msg: CommMessage = { id: `${org ?? '_'}~${project}~${i}`, org, project, thread: threadId(org, project, key), ...rest, ...(e.session && names.has(e.session) ? { session_name: names.get(e.session)! } : {}) };
    if (msg.kind === 'approval' && msg.ref && pending.has(msg.ref)) msg.needs_you = true;
    out.push(msg);
  });
  // A question to the human waits until it is answered in the same thread: the human writes a message
  // (a decision on an approval is not an answer), someone writes back to the asker (the chief of staff
  // relays the answer from chat), or the asker moves on and sends something else.
  for (const [i, m] of out.entries()) {
    if (m.kind !== 'question' || m.to !== HUMAN) continue;
    const answered = out
      .slice(i + 1)
      .some((later) => later.thread === m.thread && ((later.from === HUMAN && later.event === 'message') || later.to === m.from || later.from === m.from));
    if (!answered) m.needs_you = true;
  }
  return out;
}

/** How long an agent counts as working after its last sign of work, when nothing says it stopped. */
export const LIVE_IDLE_MS = 15 * 60 * 1000;

/**
 * When each agent of a project was working, blocked, or waiting on the human, from its events. A handoff
 * to an agent or its first file read or write starts work; its own handoff, a stop or a long silence ends
 * it. A blocked handoff starts a block until the agent's next sign of life. An approval it requested is
 * waiting time until the human decides.
 */
export function workSpansOf(org: string | null, project: string, events: DeirEvent[], now: Date = new Date()): WorkSpan[] {
  const out: WorkSpan[] = [];
  const open = new Map<string, WorkSpan>();
  const last = new Map<string, string>();
  const waiting = new Map<string, WorkSpan>();
  const close = (agent: string, at: string) => {
    const s = open.get(agent);
    if (!s) return;
    s.end = at;
    open.delete(agent);
  };
  const start = (agent: string, state: WorkSpan['state'], at: string, feature?: string) => {
    if (agent === HUMAN || agent === SYSTEM) return;
    const cur = open.get(agent);
    if (cur && cur.state === state) return;
    if (cur) close(agent, at);
    const s: WorkSpan = { org, project, agent, state, start: at, end: null, ...(feature ? { feature } : {}) };
    open.set(agent, s);
    out.push(s);
  };
  const signal = (agent: string, at: string, feature?: string) => {
    if (agent === HUMAN || agent === SYSTEM) return;
    const cur = open.get(agent);
    const prev = last.get(agent);
    // A long silence ends running work at the last sign of life.
    if (cur?.state === 'running' && prev && Date.parse(at) - Date.parse(prev) > LIVE_IDLE_MS) {
      cur.end = prev;
      open.delete(agent);
    }
    if (open.get(agent)?.state !== 'running') start(agent, 'running', at, feature);
    last.set(agent, at);
  };
  for (const e of events) {
    const d = asRecord(e.data);
    const actor = partyOf(e.actor);
    switch (e.type) {
      case 'file.read':
      case 'file.write':
        signal(actor, e.at, e.feature);
        break;
      case 'handoff': {
        const from = partyOf(asString(d.from) || e.actor);
        const to = partyOf(asString(d.to));
        const status = asString(d.status, 'done');
        if (status === 'blocked' || status === 'failed') start(from, 'blocked', e.at, e.feature);
        else close(from, e.at);
        last.set(from, e.at);
        if (to !== HUMAN) signal(to, e.at, e.feature);
        break;
      }
      case 'agent.started':
        signal(actor, e.at, e.feature);
        break;
      case 'agent.stopped':
        close(actor, e.at);
        last.set(actor, e.at);
        break;
      case 'approval.requested':
      case 'stack.proposed': {
        const id = asString(e.type === 'stack.proposed' ? d.approval : d.id);
        if (actor === HUMAN || actor === SYSTEM || !id) break;
        const s: WorkSpan = { org, project, agent: actor, state: 'waiting', start: e.at, end: null, ...(e.feature ? { feature: e.feature } : {}) };
        waiting.set(id, s);
        out.push(s);
        break;
      }
      case 'approval.decided':
      case 'approval.withdrawn': {
        const s = waiting.get(asString(d.id));
        if (s) {
          s.end = e.at;
          waiting.delete(asString(d.id));
        }
        break;
      }
      case 'message':
        if (asString(d.kind) === 'block') start(actor, 'blocked', e.at, e.feature);
        else if (actor !== HUMAN && actor !== SYSTEM) signal(actor, e.at, e.feature);
        break;
      default:
        break;
    }
  }
  // Running work with no sign of life for a while is over (the session ended without a stop event).
  for (const s of open.values()) {
    const prev = last.get(s.agent);
    if (s.state === 'running' && prev && now.getTime() - Date.parse(prev) > LIVE_IDLE_MS) s.end = prev;
  }
  return out;
}

/** An agent of a company's roster, as the communications screen names it. */
export interface CommAgent {
  key: string;
  name: string;
  department: string;
  department_name: string;
  /** The Arabic name and the colour of a department the organization added. */
  department_name_ar?: string;
  department_colour?: string;
  description: string;
  runtime: string;
  /** Position in the roster (departments in order), for a stable lane order. */
  order: number;
}

/** The roster of a company (an organization or the workspace scope), keyed by role. */
export function commAgentsOf(company: Company): CommAgent[] {
  const depts = new Map(company.departments.map((d) => [d.id, d]));
  return allAgents(company).map((a, i) => ({
    key: a.role,
    name: a.name,
    department: a.department,
    department_name: depts.get(a.department)?.name ?? a.department,
    department_name_ar: depts.get(a.department)?.name_ar,
    department_colour: depts.get(a.department)?.colour,
    description: a.description,
    runtime: a.runtime,
    order: i,
  }));
}

/** What postMessage records. */
export interface PostMessageInput {
  /** Sender: an agent role, or "human:<source>". */
  from: string;
  /** Receiver: an agent role or "human"; leave out for a status to no one in particular. */
  to?: string;
  kind: MessageEventKind;
  text: string;
  feature?: string;
  files?: string[];
  /** A thread of its own (for example "pr-14"); by default the feature's thread. */
  thread?: string;
  ref?: string;
}

/** Record a message (review comment, question, block, status) in a project's event log. */
export function postMessage(root: string, input: PostMessageInput): DeirEvent {
  if (!(MESSAGE_EVENT_KINDS as readonly string[]).includes(input.kind)) throw new Error(`kind must be one of ${MESSAGE_EVENT_KINDS.join(', ')}`);
  if (!input.from.trim()) throw new Error('from is required');
  if (!input.text.trim()) throw new Error('text is required');
  const thread = input.thread ? threadName(input.thread) : '';
  if (input.thread && !thread) throw new Error('thread must have letters or digits');
  return eventStore(root).append({
    type: 'message',
    actor: input.from,
    ...(input.feature ? { feature: input.feature } : {}),
    data: {
      kind: input.kind,
      text: input.text.trim(),
      ...(input.to ? { to: input.to } : {}),
      ...(input.files?.length ? { files: input.files } : {}),
      ...(thread ? { thread } : {}),
      ...(input.ref ? { ref: input.ref } : {}),
    },
  });
}
