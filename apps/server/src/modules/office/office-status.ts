// The Office screen's agent states: what each event says about the agents it names, and each agent's status
// now from the project's events and the pending approvals. Pure functions (no files, no HTTP).
import { LIVE_MS, type AgentDef, type DeirEvent, type SessionRecord } from '@deir/core';

/** An agent's state on the office floor. */
export type OfficeAgentStatus = 'working' | 'done' | 'idle' | 'waiting' | 'blocked' | 'failed' | 'off';

/** How long news keeps an agent busy (working), finished (done) or stopped (blocked, failed), in ms. */
export const OFFICE_WINDOWS = { working: 10 * 60_000, done: 10 * 60_000, stopped: 24 * 60 * 60_000 };

/** Events the screen shows in its feed when it opens. */
export const OFFICE_RECENT = 25;

/** What an event says about the agents it names: [role, status] pairs, earliest first. */
export function statusesOf(e: DeirEvent): [string, OfficeAgentStatus][] {
  const d = e.data ?? {};
  const s = (v: unknown) => (typeof v === 'string' ? v : '');
  switch (e.type) {
    case 'handoff': {
      const st = s(d.status);
      const out: [string, OfficeAgentStatus][] = [];
      const from = s(d.from) || e.actor;
      if (from) out.push([from, st === 'blocked' || st === 'failed' ? st : 'done']);
      if (s(d.to) && s(d.to) !== 'human') out.push([s(d.to), 'working']);
      return out;
    }
    case 'file.read':
    case 'file.write':
    case 'feature.created':
    case 'stack.proposed':
      return e.actor ? [[e.actor, 'working']] : [];
    case 'agent.stopped':
    case 'release.shipped':
      return e.actor ? [[e.actor, 'done']] : [];
    case 'gate.result':
      return e.actor ? [[e.actor, d.ok === true ? 'done' : 'failed']] : [];
    case 'release.marketing_requested':
      return [['marketer', 'working']];
    default:
      return [];
  }
}

/**
 * The roles a live session keeps busy: a session not ended and seen by a hook within LIVE_MS (the
 * sessions board's "live"), with no pending approval for its feature (that card waits on you instead).
 * Hooks only record file events for feature files, so a Horus session that talks, plans or runs commands
 * leaves no event; its session record is the only sign it works. The sessions board counts it the same way.
 */
export function sessionBusyRoles(
  sessions: Pick<SessionRecord, 'role' | 'feature' | 'last_at' | 'ended_at'>[],
  pending: { feature?: string | null }[],
  now: number = Date.now(),
): Set<string> {
  const out = new Set<string>();
  for (const s of sessions) {
    if (s.ended_at) continue;
    const age = now - (Date.parse(s.last_at) || 0);
    if (age < 0 || age >= LIVE_MS) continue;
    if (pending.some((a) => (s.feature ? a.feature === s.feature : !a.feature))) continue;
    out.add(s.role);
  }
  return out;
}

/**
 * Each agent's status now, from the project's events (oldest first), the roles with a pending approval
 * and the roles a live session keeps busy (sessionBusyRoles). The latest news about an agent counts while
 * it is fresh: busy and done for ten minutes, blocked and failed for a day; then the agent is idle. A
 * pending approval wins (waiting); a live session makes its agent busy; a disabled agent is off.
 */
export function officeStatuses(
  agents: Pick<AgentDef, 'role' | 'enabled'>[],
  events: DeirEvent[],
  waitingRoles: Set<string>,
  now: number = Date.now(),
  busyRoles: Set<string> = new Set(),
): Map<string, { status: OfficeAgentStatus; since: string | null }> {
  const last = new Map<string, { status: OfficeAgentStatus; at: string }>();
  for (const e of events) for (const [role, status] of statusesOf(e)) last.set(role, { status, at: e.at });
  const out = new Map<string, { status: OfficeAgentStatus; since: string | null }>();
  for (const a of agents) {
    if (!a.enabled) {
      out.set(a.role, { status: 'off', since: null });
      continue;
    }
    if (waitingRoles.has(a.role)) {
      out.set(a.role, { status: 'waiting', since: null });
      continue;
    }
    const l = last.get(a.role);
    if (busyRoles.has(a.role)) {
      out.set(a.role, { status: 'working', since: l?.at ?? null });
      continue;
    }
    const age = l ? now - Date.parse(l.at) : Infinity;
    const window = !l ? 0 : l.status === 'working' ? OFFICE_WINDOWS.working : l.status === 'done' ? OFFICE_WINDOWS.done : OFFICE_WINDOWS.stopped;
    out.set(a.role, l && age >= 0 && age <= window ? { status: l.status, since: l.at } : { status: 'idle', since: null });
  }
  return out;
}
