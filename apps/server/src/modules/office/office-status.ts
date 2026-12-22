// The Office screen's agent states: what each event says about the agents it names, and each agent's status
// now from the project's events and the pending approvals. Pure functions (no files, no HTTP).
import type { AgentDef, DeirEvent } from '@deir/core';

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
    case 'agent.started':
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

/** A sub-agent with no stop recorded counts as working for at most this long (a crashed session sends none). */
export const SUBAGENT_MAX_MS = 2 * 60 * 60_000;

/**
 * The roles a running sub-agent keeps busy: an "agent.started" with no "agent.stopped" for the same
 * sub-agent (its id, else the same role in the same session) since, started less than two hours ago.
 * Each Claude Code session has its own desk on the floor (the web adds them from the sessions board), so a
 * session no longer makes the role it runs as (Horus) busy.
 */
export function subagentBusyRoles(events: Pick<DeirEvent, 'type' | 'actor' | 'session' | 'at' | 'data'>[], now: number = Date.now()): Set<string> {
  const open = new Map<string, { role: string; session: string; at: number }>();
  const keyOf = (e: Pick<DeirEvent, 'actor' | 'session' | 'data'>) => {
    const id = typeof e.data?.agent_id === 'string' ? e.data.agent_id : '';
    return id ? `id:${id}` : `role:${e.session ?? ''}:${e.actor ?? ''}`;
  };
  for (const e of events) {
    if (!e.actor) continue;
    if (e.type === 'agent.started') open.set(keyOf(e), { role: e.actor, session: e.session ?? '', at: Date.parse(e.at) || 0 });
    else if (e.type === 'agent.stopped' && !open.delete(keyOf(e))) {
      // a stop without the sub-agent's id: the oldest open one of that role in that session
      const k = [...open].find(([, v]) => v.role === e.actor && v.session === (e.session ?? ''))?.[0];
      if (k) open.delete(k);
    }
  }
  const out = new Set<string>();
  for (const { role, at } of open.values()) if (now - at >= 0 && now - at < SUBAGENT_MAX_MS) out.add(role);
  return out;
}

/**
 * Each agent's status now, from the project's events (oldest first), the roles with a pending approval
 * and the roles a running sub-agent keeps busy (subagentBusyRoles). The latest news about an agent counts while
 * it is fresh: busy and done for ten minutes, blocked and failed for a day; then the agent is idle. A
 * pending approval wins (waiting); a running sub-agent makes its role busy; a disabled agent is off.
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
