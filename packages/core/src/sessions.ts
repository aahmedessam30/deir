// Sessions: who is talking to the human, and for which feature.
//   horus   a plain `claude` in the project: the chief of staff (Horus). He classifies, writes the brief into
//           .deir and runs the flow; for parallel work he proposes work sessions.
//   work    `deir session start <feature>`: a git worktree on the feature's branch, with the agents rendered
//           there; the session works on that one feature. The worktree finds the main clone's .deir, so the
//           state (features, approvals, events) stays in one place and the office sees every session.
//   direct  `deir chat <agent>`: one agent as the main session (claude --agent), for talking to it directly.
// Each session is recorded (DEIR_HOME/deir.db, work_sessions) by the SessionStart hook and touched by later
// hooks. The old .deir/sessions/<id>.json files and .deir/worktrees.json are imported once.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { allAgents } from './company.js';
import { homeDb, projectKey, type Database } from './db/database.js';
import { importOnce } from './db/legacy-import.js';
import { deirHome, projectPaths } from './paths.js';
export { mainCloneOf } from './git-worktree.js';
import { readJson as readJsonRaw } from './util/fs.js';
import type { AgentDef, Company } from './types.js';
import { realPath } from './ospath.js';

const readJson = <T>(file: string, fallback: T): T => readJsonRaw(file, fallback) as T;
const nowIso = (): string => new Date().toISOString();

export type SessionKind = 'horus' | 'work' | 'direct';

export interface SessionRecord {
  id: string;
  kind: SessionKind;
  /** The agent role the main thread runs as. */
  role: string;
  feature?: string;
  lane?: string;
  /** The folder the session runs in (the worktree for a work session). */
  cwd: string;
  started_at: string;
  last_at: string;
  /** Set when the session's PR was merged or its worktree cleaned up (the sessions board). */
  ended_at?: string;
  ended_reason?: string;
}

export interface WorktreeEntry {
  path: string;
  feature: string;
  lane?: string;
  branch: string;
  created_at: string;
}

function sessionsDir(root: string): string {
  return path.join(projectPaths(root).dir, 'sessions');
}

function worktreesFile(root: string): string {
  return path.join(projectPaths(root).dir, 'worktrees.json');
}

const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;

type SessionRow = {
  id: string; kind: string; role: string; feature: string | null; lane: string | null; cwd: string;
  started_at: string; last_at: string; ended_at: string | null; ended_reason: string | null;
};

function fromRow(r: SessionRow): SessionRecord {
  const s: SessionRecord = { id: r.id, kind: r.kind as SessionKind, role: r.role, cwd: r.cwd, started_at: r.started_at, last_at: r.last_at };
  if (r.feature) s.feature = r.feature;
  if (r.lane) s.lane = r.lane;
  if (r.ended_at) s.ended_at = r.ended_at;
  if (r.ended_reason) s.ended_reason = r.ended_reason;
  return s;
}

function upsert(db: Database, project: string, s: SessionRecord): void {
  db.run(
    `INSERT INTO work_sessions (project, id, kind, role, feature, lane, cwd, started_at, last_at, ended_at, ended_reason)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (project, id) DO UPDATE SET kind = excluded.kind, role = excluded.role, feature = excluded.feature,
       lane = excluded.lane, cwd = excluded.cwd, last_at = excluded.last_at, ended_at = excluded.ended_at, ended_reason = excluded.ended_reason`,
    project, s.id, s.kind, s.role, s.feature ?? null, s.lane ?? null, s.cwd, s.started_at, s.last_at, s.ended_at ?? null, s.ended_reason ?? null,
  );
}

/** The database and key of a project's sessions and worktrees, with the old files imported once. */
function scope(root: string, home: string = deirHome()): { db: Database; project: string } {
  const db = homeDb(home);
  const project = projectKey(root);
  importOnce(db, 'sessions', project, sessionsDir(root), (dir) => {
    let n = 0;
    for (const name of fs.readdirSync(dir).filter((f) => f.endsWith('.json'))) {
      const s = readJson<SessionRecord | null>(path.join(dir, name), null);
      if (!s || !s.id || !SAFE_ID.test(s.id) || !s.cwd) continue;
      upsert(db, project, { ...s, kind: s.kind ?? 'horus', role: s.role ?? 'chief-of-staff', started_at: s.started_at ?? s.last_at ?? nowIso(), last_at: s.last_at ?? s.started_at ?? nowIso() });
      n++;
    }
    return n;
  });
  importOnce(db, 'worktrees', project, worktreesFile(root), (file) => {
    const all = readJson<WorktreeEntry[]>(file, []);
    let n = 0;
    for (const w of Array.isArray(all) ? all : []) {
      if (!w?.path || !w.feature || !w.branch) continue;
      insertWorktree(db, project, { ...w, created_at: w.created_at ?? nowIso() });
      n++;
    }
    return n;
  });
  return { db, project };
}

/** Record (or refresh) a session. Ids that are not plain tokens are ignored. */
export function recordSession(root: string, rec: Omit<SessionRecord, 'started_at' | 'last_at'>): SessionRecord | null {
  if (!SAFE_ID.test(rec.id)) return null;
  const { db, project } = scope(root);
  return db.transaction(() => {
    const prev = loadSession(root, rec.id);
    const at = nowIso();
    const next: SessionRecord = { ...rec, started_at: prev?.started_at ?? at, last_at: at };
    upsert(db, project, next);
    return next;
  });
}

/** Mark a session as seen now (later hooks). */
export function touchSession(root: string, id: string): void {
  if (!SAFE_ID.test(id)) return;
  const { db, project } = scope(root);
  db.run('UPDATE work_sessions SET last_at = ? WHERE project = ? AND id = ?', nowIso(), project, id);
}

/** Mark a session as ended (its PR merged, its worktree cleaned up). */
export function endSession(root: string, id: string, reason: string): void {
  const { db, project } = scope(root);
  db.run('UPDATE work_sessions SET ended_at = ?, ended_reason = ? WHERE project = ? AND id = ? AND ended_at IS NULL', nowIso(), reason, project, id);
}

export function loadSession(root: string, id: string): SessionRecord | null {
  if (!SAFE_ID.test(id)) return null;
  const { db, project } = scope(root);
  const r = db.get('SELECT * FROM work_sessions WHERE project = ? AND id = ?', project, id) as unknown as SessionRow | undefined;
  return r ? fromRow(r) : null;
}

/** Every recorded session, the most recent first. */
export function listSessions(root: string): SessionRecord[] {
  const { db, project } = scope(root);
  return (db.all('SELECT * FROM work_sessions WHERE project = ? ORDER BY last_at DESC, id', project) as unknown as SessionRow[]).map(fromRow);
}

function insertWorktree(db: Database, project: string, w: WorktreeEntry): void {
  db.run('DELETE FROM worktrees WHERE project = ? AND path = ?', project, w.path);
  db.run('INSERT INTO worktrees (project, path, feature, lane, branch, created_at) VALUES (?, ?, ?, ?, ?, ?)', project, w.path, w.feature, w.lane ?? null, w.branch, w.created_at);
}

export function listWorktrees(root: string): WorktreeEntry[] {
  const { db, project } = scope(root);
  return (db.all('SELECT path, feature, lane, branch, created_at FROM worktrees WHERE project = ? ORDER BY seq', project) as unknown as (WorktreeEntry & { lane: string | null })[]).map(
    ({ lane, ...w }) => ({ ...w, ...(lane ? { lane } : {}) }),
  );
}

export function registerWorktree(root: string, entry: Omit<WorktreeEntry, 'created_at'>): WorktreeEntry {
  const { db, project } = scope(root);
  const at = realPath(entry.path);
  return db.transaction(() => {
    for (const w of listWorktrees(root)) if (realPath(w.path) === at) db.run('DELETE FROM worktrees WHERE project = ? AND path = ?', project, w.path);
    const next = { ...entry, path: at, created_at: nowIso() };
    insertWorktree(db, project, next);
    return next;
  });
}

export function unregisterWorktree(root: string, wtPath: string): boolean {
  const { db, project } = scope(root);
  const at = realPath(wtPath);
  let n = 0;
  for (const w of listWorktrees(root)) if (realPath(w.path) === at) n += db.run('DELETE FROM worktrees WHERE project = ? AND path = ?', project, w.path);
  return n > 0;
}

/** The registered worktree that holds `dir`, if any. */
// Both sides as real paths: a hook's cwd comes from Claude Code or process.cwd() (real), a worktree was
// registered from a path as typed (on macOS /var/... is /private/var/...; on Windows C:\Users\RUNNER~1 is
// the long name).
export function worktreeFor(root: string, dir: string): WorktreeEntry | undefined {
  const d = realPath(dir);
  return listWorktrees(root).find((w) => {
    const p = realPath(w.path);
    return d === p || d.startsWith(p.endsWith(path.sep) ? p : p + path.sep);
  });
}

/** Find an agent by name, role, slug, or a role's first word ("backend" -> backend-builder). */
export function resolveAgent(company: Company, key: string): AgentDef | undefined {
  const k = key.trim().replace(/^@/, '').toLowerCase();
  if (!k) return undefined;
  const all = allAgents(company);
  return (
    all.find((a) => a.role === k || a.slug === k || a.name.toLowerCase() === k) ??
    all.find((a) => a.role.startsWith(`${k}-`) || a.role.split('-').includes(k))
  );
}

/** "@Ptah ..." or "@backend ..." at the start of a message: the agent the human addressed, and the rest. */
export function parseMention(company: Company, text: string): { agent: AgentDef; message: string } | null {
  const m = /^\s*@([A-Za-z][\w-]{1,40})[\s,:،]+([\s\S]+)$/.exec(text);
  if (!m) return null;
  const agent = resolveAgent(company, m[1]!);
  return agent ? { agent, message: m[2]!.trim() } : null;
}

/** Create a git worktree for a feature's branch (new branch from `base` when it does not exist yet: true then). */
export function addWorktree(root: string, wtPath: string, branch: string, base?: string): boolean {
  const git = (args: string[]) => execFileSync('git', args, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' });
  let exists = true;
  try {
    git(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]);
  } catch {
    exists = false;
  }
  git(exists ? ['worktree', 'add', wtPath, branch] : ['worktree', 'add', '-b', branch, wtPath, ...(base ? [base] : [])]);
  return !exists;
}

/** What SessionStart tells the main thread about its role in this session. */
export function sessionRoleLines(
  rec: Pick<SessionRecord, 'kind' | 'feature' | 'lane' | 'cwd'>,
  who: { name: string; role: string },
): string[] {
  if (rec.kind === 'work') {
    return [
      `Session role: you are the work session for feature "${rec.feature}"${rec.lane ? `, lane ${rec.lane}` : ''}, in the worktree ${rec.cwd} (its own branch). Work on this feature only, with its staff, and keep its state in .deir (stage, handoffs, evidence) as usual: the main clone's .deir is shared, so Horus and the office see your progress. Ask the human for gates here; do not start other features.`,
    ];
  }
  if (rec.kind === 'direct') {
    return [
      `Session role: the human opened a direct session with you, ${who.name} (${who.role}), not through Horus. Answer as ${who.name} and stay inside your role and its files. You cannot record approvals, and work that needs other roles goes back to Horus (tell the human to ask him in a normal session). Sign what you say with "${who.name} · ${roleTitle(who.role)}:" only when the persona is on.`,
    ];
  }
  return [
    'Session role: this is the main session; you are Horus. You classify each request, write the brief into .deir and run the flow with the subagents. For features that should run in parallel, suggest a work session to the human: "deir session start <feature>" makes a worktree on the feature\'s branch where a second session works on it alone. When the human writes "@Name ..." (for example "@Ptah ..."), pass that message to that agent as a subagent and relay its answer. When the human says "continue" or "كمّل", pick up the active feature from its stage and its files in .deir; do not ask what was going on.',
  ];
}

/** "backend-builder" -> "Backend builder". */
export function roleTitle(role: string): string {
  const s = role.split('-').map((w) => (w === 'ui' || w === 'qa' || w === 'seo' || w === 'pr' ? w.toUpperCase() : w === 'devops' ? 'DevOps' : w)).join(' ');
  return s.charAt(0).toUpperCase() + s.slice(1);
}
