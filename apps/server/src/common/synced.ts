// A synced project on a server: one that linked laptops sent something for, or that has no clone on this
// machine. Its pages are built from what the laptops sent (sessions, features, events, approvals, spend, the
// heavy lock), stored under the key "org/id" ("-/id" standalone). When the server has its own clone too, the
// laptops' data is what counts: the clone is not read and not mixed in, and `server_copy` makes the pages say
// so. The pages are read only: the routes that change a project's files answer 409 for it, as for any project
// not cloned here. Every caller checks read permission first.
import {
  applicableSteps, asRecord, asString, enabledAgents, getUser, homeDb, LIVE_MS, loadLane, OPEN_WINDOW_MS, readLedger, readSetting, runningSubagents, writeSetting,
  type Approval, type ApprovalKind, type Company, type DecisionSource, type DeirEvent, type FeatureFacts, type FeatureGraph, type FeatureOrigin, type FeatureStatus, type GraphEdge,
  type GraphNode, type Project, type Release,
} from '@deir/core';

/** A finished session stays on the board this long, as on a laptop. */
const DONE_WINDOW_MS = 7 * 86_400_000;

/** The server's key of a synced project. */
export function syncKey(org: string | null, id: string): string {
  return `${org ?? '-'}/${id}`;
}

/** True when a linked laptop sent anything for this project. */
export function hasSyncedData(home: string, key: string): boolean {
  const slash = key.indexOf('/');
  const org = key.slice(0, slash);
  const from = (table: string) => `SELECT 1 AS x FROM ${table} WHERE project = ? AND device_id IS NOT NULL`;
  return !!homeDb(home).get(
    `SELECT 1 AS x WHERE EXISTS (${from('events')}) OR EXISTS (${from('work_sessions')}) OR EXISTS (${from('features')}) OR EXISTS (${from('approvals')})
       OR EXISTS (SELECT 1 FROM ledger_entries WHERE company = ? AND project = ? AND device_id IS NOT NULL)`,
    key, key, key, key, org === '-' ? '' : org, key.slice(slash + 1),
  );
}

/** A laptop's heavy lock of one project, as it last sent it. `received_at` is this server's clock. */
export interface StoredLock {
  user_id: string;
  at: string;
  received_at: string;
  holder: { label: string; session: string | null; since: string } | null;
  waiting: number;
}

const lockSetting = (key: string) => `sync:lock:${key}`;

/** The heavy locks of a project by laptop (device id). */
export function readLocks(home: string, key: string): Record<string, StoredLock> {
  return asRecord(readSetting(home, lockSetting(key))) as Record<string, StoredLock>;
}

export function writeLock(home: string, key: string, device: string, lock: StoredLock): void {
  writeSetting(home, lockSetting(key), { ...readLocks(home, key), [device]: lock });
}

/** A lock in use is sent again every minute; after this long without it, the state is only the last one known. */
const LOCK_FRESH_MS = 3 * 60_000;
/** A last known state older than this is not shown. */
const LOCK_KEEP_MS = 86_400_000;

/** The heavy lock of each linked laptop (each has its own), those in use first. */
export function syncedLocks(home: string, key: string, now = Date.now()) {
  const revoked = new Set(homeDb(home).all<{ id: string }>('SELECT id FROM devices WHERE revoked_at IS NOT NULL').map((d) => d.id));
  return Object.entries(readLocks(home, key))
    .filter(([device]) => !revoked.has(device))
    .map(([, l]) => {
      const age = now - Date.parse(l.received_at);
      const busy = !!l.holder || l.waiting > 0;
      return { person: getUser(l.user_id, home)?.name ?? l.user_id, holder: l.holder, waiting: l.waiting, reported_at: l.received_at, last_known: busy && age > LOCK_FRESH_MS, gone: busy && age > LOCK_KEEP_MS };
    })
    .filter((l) => !l.gone)
    .map(({ gone: _gone, ...l }) => l)
    .sort((a, b) => Number(!!b.holder) - Number(!!a.holder) || b.waiting - a.waiting || a.person.localeCompare(b.person));
}

type Row = Record<string, string | number | null>;

const parse = (v: unknown): Record<string, unknown> => {
  if (typeof v !== 'string' || !v) return {};
  try {
    return asRecord(JSON.parse(v));
  } catch {
    return {};
  }
};

/** Who sent the project and when it last changed: the laptops, their people, the newest synced row. */
export interface SyncedSource {
  devices: number;
  people: string[];
  last_at: string | null;
  /** The server has its own clone of the project too, which the pages do not show. */
  server_copy: boolean;
}

export function syncedSource(home: string, key: string, serverCopy: boolean): SyncedSource {
  const db = homeDb(home);
  const rows = db.all<{ user_id: string; device_id: string; at: string | null }>(
    `SELECT user_id, device_id, MAX(at) AS at FROM (
       SELECT user_id, device_id, at FROM events WHERE project = ? AND device_id IS NOT NULL
       UNION ALL SELECT user_id, device_id, last_at FROM work_sessions WHERE project = ? AND device_id IS NOT NULL
       UNION ALL SELECT user_id, device_id, updated_at FROM features WHERE project = ? AND device_id IS NOT NULL
     ) sent GROUP BY user_id, device_id`,
    key, key, key,
  );
  const people = [...new Set(rows.map((r) => r.user_id))].map((id) => getUser(id, home)?.name ?? id).sort();
  const last = rows.reduce<string | null>((m, r) => (r.at && (!m || r.at > m) ? r.at : m), null);
  return { devices: new Set(rows.map((r) => r.device_id)).size, people, last_at: last, server_copy: serverCopy };
}

/** The synced features, as FeatureStatus (no branch: it stays on the laptop). */
export function syncedFeatures(home: string, key: string): FeatureStatus[] {
  return homeDb(home)
    .all<Row>('SELECT slug, status_json, created_at, updated_at FROM features WHERE project = ? AND device_id IS NOT NULL ORDER BY created_at, slug', key)
    .map((r) => {
      const s = parse(r.status_json);
      return {
        slug: asString(r.slug),
        title: asString(s.title, asString(r.slug)),
        kind: (asString(s.kind) || 'feature') as FeatureStatus['kind'],
        lane: asString(s.lane) || 'full',
        size: s.size === 'large' ? 'large' : 'small',
        affects: [],
        stage: asString(s.stage),
        branch: '',
        created_at: asString(s.created_at) || asString(r.created_at),
        updated_at: asString(r.updated_at),
        gates: asRecord(s.gates) as FeatureStatus['gates'],
        agents: asRecord(s.agents) as FeatureStatus['agents'],
        ...(s.origin === 'claude_code' || s.origin === 'terminal' ? { origin: s.origin as FeatureOrigin } : {}),
      };
    });
}

/** A synced feature's facts (see featureFacts), whether its laptop shares the criteria and plan text, and the laptop. */
export interface SyncedFacts {
  facts: FeatureFacts;
  text_shared: boolean;
  device_id: string | null;
}

/**
 * The facts of a synced project's features, from what the laptops sent (feature.run, feature.text). A criterion's
 * text, a reason, the brief and the plan are null when the project does not share its text.
 */
export function syncedFactsOf(home: string, key: string): Map<string, SyncedFacts> {
  const out = new Map<string, SyncedFacts>();
  for (const r of homeDb(home).all<Row>('SELECT slug, status_json, device_id FROM features WHERE project = ? AND device_id IS NOT NULL', key)) {
    const s = parse(r.status_json);
    const run = asRecord(s.run);
    const text = s.text && typeof s.text === 'object' ? asRecord(s.text) : null;
    const said = (k: string, id: string): string | null => {
      const v = text ? asRecord(text[k])[id] : undefined;
      return typeof v === 'string' ? v : null;
    };
    const verdict = (v: unknown) => (v === 'PASS' || v === 'FAIL' ? v : null);
    const list = (v: unknown) => (Array.isArray(v) ? v.map(asRecord) : []);
    out.set(asString(r.slug), {
      facts: {
        criteria: list(run.criteria).map((c) => ({
          id: asString(c.id), text: said('criteria', asString(c.id)), red: c.red === true,
          test: c.test === 'pass' || c.test === 'fail' ? c.test : 'missing', review: verdict(c.review), qa: verdict(c.qa),
        })),
        round: Number(run.round) || 1,
        failed_rounds: Number(run.failed_rounds) || 0,
        limit: Number(run.limit) || 3,
        stopped_at: asString(run.stopped_at) || null,
        rounds: list(run.rounds).map((x) => ({
          round: Number(x.round) || 0, result: x.result === 'PASS' ? 'PASS' : 'FAIL', at: asString(x.at),
          fails: list(x.fails).map((f) => ({ ac: asString(f.ac), by: asString(f.by), reason: said('reasons', `${Number(x.round) || 0}:${asString(f.ac)}:${asString(f.by)}`) })),
        })),
        brief: text && typeof text.brief === 'string' ? text.brief : null,
        plan: text && typeof text.plan === 'string' ? text.plan : null,
        origin: s.origin === 'claude_code' || s.origin === 'terminal' ? s.origin : null,
      },
      text_shared: text !== null,
      device_id: r.device_id ? asString(r.device_id) : null,
    });
  }
  return out;
}

/** The synced events, oldest first (by time, then arrival), optionally of one feature. */
export function syncedEvents(home: string, key: string, feature?: string): DeirEvent[] {
  const where = feature ? 'AND feature = ?' : '';
  return homeDb(home)
    .all<Row>(`SELECT at, type, actor, feature, session, data_json FROM events WHERE project = ? AND device_id IS NOT NULL ${where} ORDER BY at, id`, ...(feature ? [key, feature] : [key]))
    .map((r) => ({
      at: asString(r.at),
      type: asString(r.type),
      ...(r.actor ? { actor: asString(r.actor) } : {}),
      ...(r.feature ? { feature: asString(r.feature) } : {}),
      ...(r.session ? { session: asString(r.session) } : {}),
      ...(r.data_json ? { data: parse(r.data_json) } : {}),
    }));
}

/** The last `limit` synced events, newest first. */
export function recentSyncedEvents(home: string, key: string, limit: number, feature?: string): DeirEvent[] {
  const all = syncedEvents(home, key, feature);
  return all.slice(Math.max(0, all.length - limit)).reverse();
}

/** The synced approvals of the project, oldest first. */
export function syncedApprovals(home: string, key: string, status?: Approval['status']): Approval[] {
  return homeDb(home)
    .all<Row>(`SELECT * FROM approvals WHERE project = ? AND device_id IS NOT NULL ${status ? 'AND status = ?' : ''} ORDER BY seq`, ...(status ? [key, status] : [key]))
    .map((r) => ({
      id: asString(r.id),
      kind: asString(r.kind) as ApprovalKind,
      title: asString(r.title),
      requested_by: asString(r.requested_by),
      requested_at: asString(r.requested_at),
      status: asString(r.status) as Approval['status'],
      ...(r.feature ? { feature: asString(r.feature) } : {}),
      ...(r.ref ? { ref: asString(r.ref) } : {}),
      ...(r.data_json ? { data: parse(r.data_json) } : {}),
      ...(r.source ? { source: asString(r.source) as DecisionSource } : {}),
      ...(r.decided_by ? { decided_by: asString(r.decided_by) } : {}),
      ...(r.decided_at ? { decided_at: asString(r.decided_at) } : {}),
    }));
}

/** The synced sessions (no folder: it stays on the laptop). */
export function syncedSessions(home: string, key: string) {
  return homeDb(home)
    .all<Row>('SELECT id, kind, role, feature, lane, started_at, last_at, ended_at, ended_reason FROM work_sessions WHERE project = ? AND device_id IS NOT NULL ORDER BY started_at', key)
    .map((r) => ({
      id: asString(r.id),
      kind: asString(r.kind) as 'horus' | 'work' | 'direct',
      role: asString(r.role),
      ...(r.feature ? { feature: asString(r.feature) } : {}),
      ...(r.lane ? { lane: asString(r.lane) } : {}),
      started_at: asString(r.started_at),
      last_at: asString(r.last_at),
      ...(r.ended_at ? { ended_at: asString(r.ended_at) } : {}),
      ...(r.ended_reason ? { ended_reason: asString(r.ended_reason) } : {}),
    }));
}

/** Releases from the synced release events (version and items; the title is the version). */
export function syncedReleases(events: DeirEvent[]): Release[] {
  const out = new Map<string, Release>();
  for (const e of events) {
    if (!e.type.startsWith('release.')) continue;
    const version = asString(e.data?.version);
    if (!version) continue;
    const r = out.get(version) ?? { version, title: version, status: 'draft' as const, features: [], marketing: 'none' as const, created_at: e.at };
    const items = Array.isArray(e.data?.features) ? (e.data.features as unknown[]).filter((x): x is string => typeof x === 'string') : [];
    r.features = [...new Set([...r.features, ...items])];
    if (e.type === 'release.shipped') Object.assign(r, { status: 'shipped', shipped_at: e.at });
    out.set(version, r);
  }
  return [...out.values()];
}

/**
 * The sessions board of a synced project, in the shape the laptop's board has: the cards from the synced
 * sessions with their cost from the synced spend, and each laptop's heavy lock (`locks`; no command, and no
 * releasing it from here). What only the laptop knows is left out: folders, branches, pull requests and the
 * machine's memory.
 */
export function syncedBoard(home: string, org: string | null, project: string, serverCopy: boolean, now = Date.now()) {
  const key = syncKey(org, project);
  const features = new Map(syncedFeatures(home, key).map((f) => [f.slug, f]));
  const pending = syncedApprovals(home, key, 'pending');
  const events = syncedEvents(home, key);
  const running = runningSubagents(events, now);
  const spend = readLedger(home).filter((l) => l.company === (org ?? '') && l.project === project && l.session);
  const locks = syncedLocks(home, key, now);
  // The floor lights one lock: the first one held now.
  const held = locks.find((l) => l.holder && !l.last_known)?.holder ?? null;
  const holding = new Set(locks.filter((l) => !l.last_known).map((l) => l.holder?.session));
  const cards = [];
  for (const s of syncedSessions(home, key)) {
    const age = now - (Date.parse(s.last_at) || 0);
    const ended = !!s.ended_at;
    if (age > (ended ? DONE_WINDOW_MS : OPEN_WINDOW_MS)) continue;
    const f = s.feature ? features.get(s.feature) : undefined;
    const live = !ended && age < LIVE_MS;
    const needs = pending.filter((a) => (s.feature ? a.feature === s.feature : !a.feature)).length;
    const status = ended ? 'ended' : needs ? 'waiting' : f?.stage === 'merge' ? 'review' : live ? 'working' : 'idle';
    const members = new Set<string>([s.role]);
    for (const e of events) if (e.session === s.id && e.actor && e.actor !== 'deir' && !e.actor.startsWith('human')) members.add(e.actor);
    if (f) for (const [role, p] of Object.entries(f.agents)) if (p.at >= s.started_at) members.add(role);
    const mine = spend.filter((l) => l.session === s.id);
    cards.push({
      id: s.id,
      kind: s.kind,
      role: s.role,
      ...(s.feature ? { feature: s.feature } : {}),
      title: f?.title ?? (s.kind === 'horus' ? 'Horus' : s.feature ?? s.role),
      ...((s.lane ?? f?.lane) ? { lane: s.lane ?? f?.lane } : {}),
      ...(f ? { stage: f.stage } : {}),
      cwd: '',
      started_at: s.started_at,
      last_at: s.last_at,
      ...(s.ended_at ? { ended_at: s.ended_at } : {}),
      status,
      live,
      cost: {
        usd: Number(mine.reduce((n, l) => n + l.usd, 0).toFixed(4)),
        input_tokens: mine.reduce((n, l) => n + l.input_tokens, 0),
        output_tokens: mine.reduce((n, l) => n + l.output_tokens, 0),
      },
      minutes: Math.max(0, Math.round(((Date.parse(s.last_at) || 0) - (Date.parse(s.started_at) || 0)) / 60_000)),
      members: [...members],
      running: ended ? [] : [...new Set(running.filter((r) => r.session === s.id).map((r) => r.role))],
      needs,
      cleanup: 'none' as const,
      ...(!ended && holding.has(s.id) ? { heavy: 'holds' as const } : {}),
    });
  }
  const order: Record<string, number> = { waiting: 0, review: 1, working: 2, idle: 3, ended: 4 };
  cards.sort((a, b) => order[a.status]! - order[b.status]! || b.last_at.localeCompare(a.last_at));
  return {
    cards: cards.filter((c) => c.status !== 'ended'),
    finished: cards.filter((c) => c.status === 'ended'),
    heavy: { holder: held && { label: held.label, ...(held.session ? { session: held.session } : {}), since: held.since }, waiting: [] },
    locks,
    machine: null,
    settings: null,
    cleaned: [],
    canManage: false,
    canChangeSettings: false,
    synced: true,
    server_copy: serverCopy,
  };
}

/**
 * A synced feature's flow graph: its lane's agents and gates, with their states from the synced feature and
 * approvals, and the handoffs seen in the synced events. No file nodes: which files exist stays on the laptop.
 */
export function syncedGraph(home: string, company: Company, org: string | null, project: string, f: FeatureStatus): FeatureGraph {
  const key = syncKey(org, project);
  const lane = loadLane(f.lane);
  const approvals = syncedApprovals(home, key).filter((a) => a.feature === f.slug);
  const gateStatus = (gate: string) => (gate === 'DoD' ? f.gates.DoD ?? 'waiting' : approvals.filter((a) => a.kind === gate).pop()?.status ?? 'waiting');
  const enabled = enabledAgents(company);
  const nodes = new Map<string, GraphNode>();
  const edges: GraphEdge[] = [];
  const seen = new Set<string>();
  const addEdge = (from: string, to: string, kind: GraphEdge['kind'], observed: boolean) => {
    const k = `${from}>${to}>${kind}`;
    if (seen.has(k)) return;
    seen.add(k);
    edges.push({ from, to, kind, observed });
  };
  const touched = new Set(Object.keys(f.agents));
  // A step for projects with a UI counts when it has started: the project's own setting stays on the laptop.
  const steps = applicableSteps(lane, { has_ui: true } as Project).filter((st) => st.when !== 'has_ui' || st.id === f.stage || (st.role && touched.has(st.role)));
  let previousGate: string | null = null;
  for (const step of steps) {
    let targets: string[] = [];
    if (step.check || step.role === 'human') {
      const id = step.role === 'human' ? 'human' : `gate:${step.id}`;
      nodes.set(id, {
        id,
        type: step.role === 'human' ? 'human' : 'gate',
        label: step.role === 'human' ? 'Human merge' : `${step.gate ?? step.id} (Definition of Done)`,
        status: step.role === 'human' ? (f.stage === 'merge' ? 'ready' : 'waiting') : gateStatus(step.gate ?? 'DoD'),
        step: step.id,
      });
      targets = [id];
    } else if (step.role) {
      const builders = enabled.filter((a) => a.role.endsWith('-builder'));
      const roles = step.role === 'builders' ? (builders.some((a) => touched.has(a.role)) ? builders.filter((a) => touched.has(a.role)) : builders) : enabled.filter((a) => a.role === step.role);
      for (const agent of roles) {
        const id = `agent:${agent.role}`;
        nodes.set(id, { id, type: 'agent', role: agent.role, label: `${agent.name} (${agent.role})`, status: f.agents[agent.role]?.status ?? 'waiting', step: step.id });
        targets.push(id);
      }
    }
    if (previousGate) for (const t of targets) addEdge(previousGate, t, 'gate', false);
    previousGate = null;
    if (step.gate && !step.check) {
      const id = `gate:${step.gate}`;
      nodes.set(id, { id, type: 'gate', label: step.gate, status: gateStatus(step.gate), step: step.id });
      for (const t of targets) addEdge(t, id, 'gate', false);
      previousGate = id;
    }
  }
  for (const e of syncedEvents(home, key, f.slug)) {
    if (e.type !== 'handoff') continue;
    const from = asString(e.data?.from);
    const to = asString(e.data?.to);
    if (!from || !to) continue;
    for (const role of [from, to]) {
      const id = role === 'human' ? 'human' : `agent:${role}`;
      if (!nodes.has(id)) nodes.set(id, { id, type: role === 'human' ? 'human' : 'agent', role, label: role, status: f.agents[role]?.status ?? 'waiting' });
    }
    addEdge(`agent:${from}`, to === 'human' ? 'human' : `agent:${to}`, 'handoff', true);
  }
  return { company: org, project, feature: f.slug, lane: lane.name, stage: f.stage, nodes: [...nodes.values()], edges };
}
