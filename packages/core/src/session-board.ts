// The sessions board: one card per Claude Code session of a project, with what it works on, its status,
// its PR, its preview link, what it cost and how long it ran, plus the heavy lock (who holds it, who waits)
// and this machine's memory.
//
// Rules (chosen by the human):
//   - a session ends when its feature's PR is merged (or when its worktree is cleaned up);
//   - coding sessions run in parallel without a limit; only the heavy step takes the heavy lock, one session
//     at a time (heavy-lock.ts);
//   - cleanup after the merge is a button on the board, or automatic when preferences say so;
//   - the Office's session tabs are a view filter: every session keeps running while another is followed.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import { listApprovals } from './approvals.js';
import { readLedger } from './budget.js';
import { checkDod } from './dod.js';
import { eventStore } from './events.js';
import { listFeatures, loadFeature } from './features.js';
import { heavyStatus, type HeavyStatus } from './heavy-lock.js';
import { readPreferences, type SessionPrefs } from './preferences.js';
import { cleanSessionName, runningSubagents } from './session-names.js';
import { endSession, listSessions, listWorktrees, unregisterWorktree, type SessionKind, type SessionRecord } from './sessions.js';
import type { FeatureStatus, Project } from './types.js';

const GB = 1024 ** 3;
const round1 = (n: number) => Math.round(n * 10) / 10;

/** A session counts as live when a hook saw it this recently. */
export const LIVE_MS = 15 * 60_000;
/** Sessions shown on the board: open ones seen in the last 3 days, finished ones of the last 7. */
export const OPEN_WINDOW_MS = 3 * 86_400_000;
const DONE_WINDOW_MS = 7 * 86_400_000;

// ---------- this machine ----------

/** This machine's memory, shown on the board for information; it does not limit sessions. */
export interface MachineRam {
  total_gb: number;
  free_gb: number;
}

/** `freeBytes` and `totalBytes` are for tests. */
export function machineRam(freeBytes = os.freemem(), totalBytes = os.totalmem()): MachineRam {
  return { total_gb: round1(totalBytes / GB), free_gb: round1(freeBytes / GB) };
}

// ---------- pull requests ----------

export interface PrInfo {
  number: number;
  state: 'OPEN' | 'MERGED' | 'CLOSED';
  url: string;
  draft: boolean;
}

/** Finds the PR of a branch: a PrInfo, null when there is none, undefined when it cannot tell (no gh, offline). */
export type PrLookup = (root: string, branch: string) => PrInfo | null | undefined;

const prCache = new Map<string, { at: number; value: PrInfo | null | undefined }>();
const PR_TTL_MS = 60_000;

/** The GitHub CLI's answer for a branch, cached for a minute. Needs `gh` signed in; otherwise undefined. */
export const ghPrLookup: PrLookup = (root, branch) => {
  const key = `${root}::${branch}`;
  const hit = prCache.get(key);
  if (hit && Date.now() - hit.at < PR_TTL_MS) return hit.value;
  let value: PrInfo | null | undefined;
  try {
    const out = execFileSync('gh', ['pr', 'list', '--head', branch, '--state', 'all', '--json', 'number,state,url,isDraft', '--limit', '1'], {
      cwd: root, encoding: 'utf8', timeout: 8000, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true,
    });
    const list = JSON.parse(out) as { number: number; state: string; url: string; isDraft: boolean }[];
    const p = list[0];
    value = p && (p.state === 'OPEN' || p.state === 'MERGED' || p.state === 'CLOSED') ? { number: p.number, state: p.state, url: p.url, draft: !!p.isDraft } : null;
  } catch {
    value = undefined;
  }
  prCache.set(key, { at: Date.now(), value });
  return value;
};

// ---------- preview links ----------

/** A feature's preview link: its own preview_url, else the project's template filled in. */
export function previewFor(project: Pick<Project, 'preview'>, feature: Pick<FeatureStatus, 'slug' | 'branch' | 'preview_url'>): string | undefined {
  if (feature.preview_url) return feature.preview_url;
  if (!project.preview) return undefined;
  const branchSlug = feature.branch.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  return project.preview.replaceAll('{slug}', feature.slug).replaceAll('{branch_slug}', branchSlug).replaceAll('{branch}', encodeURIComponent(feature.branch));
}

// ---------- the board ----------

export type CardStatus = 'working' | 'waiting' | 'review' | 'idle' | 'ended';
export type CleanupState = 'none' | 'ready' | 'dirty' | 'done';

export interface SessionCard {
  id: string;
  /** The session's name in Claude Code (its title), when it has one. */
  name?: string;
  kind: SessionKind;
  role: string;
  feature?: string;
  title: string;
  lane?: string;
  stage?: string;
  branch?: string;
  worktree?: string;
  cwd: string;
  started_at: string;
  last_at: string;
  ended_at?: string;
  status: CardStatus;
  live: boolean;
  pr?: PrInfo | null;
  preview?: string;
  cost: { usd: number; input_tokens: number; output_tokens: number };
  /** From the first to the last hook the session sent, in minutes. */
  minutes: number;
  /** The agents (roles) that did something in this session, for the Office's session filter. */
  members: string[];
  /** The sub-agent roles running in this session now (an "agent.started" with no stop yet). */
  running: string[];
  /** Pending approvals of its feature (Horus's session: those of no feature). */
  needs: number;
  cleanup: CleanupState;
  /** "holds" while its heavy step runs, "waits" while it waits for the lock. */
  heavy?: 'holds' | 'waits';
}

export interface SessionBoard {
  cards: SessionCard[];
  finished: SessionCard[];
  /** The heavy lock: who holds it and since when, and who waits. */
  heavy: HeavyStatus;
  machine: MachineRam;
  settings: SessionPrefs;
}

export interface BoardOptions {
  home: string;
  prLookup?: PrLookup;
  now?: number;
  freeBytes?: number;
  totalBytes?: number;
}

/** Files Deir itself puts in a worktree (the rendered agents, hooks and skills, its AGENTS.md section). */
export const isDeirMade = (p: string): boolean => /^(\.claude|\.agents|\.codex)\//.test(p) || p === 'AGENTS.md';

/**
 * What git would keep a worktree for: the human's own changes (anything but Deir's rendered files), or
 * null when git cannot tell (then it is never taken away automatically).
 */
export function worktreeChanges(dir: string): { yours: string[]; deirs: string[] } | null {
  let out: string;
  try {
    out = execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], { cwd: dir, encoding: 'utf8', timeout: 8000, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
  } catch {
    return null;
  }
  const yours: string[] = [];
  const deirs: string[] = [];
  for (const line of out.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const p = line.slice(3).replace(/^"|"$/g, '').split(' -> ').pop()!;
    (isDeirMade(p) ? deirs : yours).push(p);
  }
  return { yours, deirs };
}

function isDirty(dir: string): boolean {
  const c = worktreeChanges(dir);
  return !c || c.yours.length > 0;
}

export function buildSessionBoard(project: Project, opts: BoardOptions): SessionBoard {
  const root = project.root;
  const now = opts.now ?? Date.now();
  const prefs = readPreferences(opts.home).sessions;
  const lookup = opts.prLookup ?? ghPrLookup;
  const features = new Map<string, FeatureStatus>();
  for (const slug of listFeatures(root)) {
    try {
      features.set(slug, loadFeature(root, slug));
    } catch {
      // a broken status.json: leave the feature out
    }
  }
  const worktrees = listWorktrees(root);
  const pending = listApprovals(root, { status: 'pending' });
  const events = eventStore(root).list();
  const names = new Map<string, string>();
  for (const e of events) {
    const n = e.type === 'session.named' ? cleanSessionName(e.data?.name) : null;
    if (e.session && n) names.set(e.session, n);
  }
  const running = runningSubagents(events, now);
  const heavy = heavyStatus(root, now);
  // A lock or a place in line belongs to a session by its id, else to the feature's open work session.
  const heavyOf = (s: SessionRecord): 'holds' | 'waits' | undefined => {
    const mine = (r: { session?: string; feature?: string }) => (r.session ? r.session === s.id : !!r.feature && r.feature === s.feature && s.kind === 'work');
    if (heavy.holder && !heavy.holder.stale && mine(heavy.holder)) return 'holds';
    return heavy.waiting.some(mine) ? 'waits' : undefined;
  };
  const ledger = readLedger(opts.home).filter((l) => l.project === project.id && l.session);
  const prs = new Map<string, PrInfo | null | undefined>();
  const prOf = (branch: string) => {
    if (!prs.has(branch)) prs.set(branch, lookup(root, branch));
    return prs.get(branch);
  };
  const dod = new Map<string, boolean>();
  const dodOk = (slug: string) => {
    if (!dod.has(slug)) {
      try {
        dod.set(slug, checkDod(project, slug, { quick: true }).ok);
      } catch {
        dod.set(slug, false);
      }
    }
    return dod.get(slug)!;
  };

  const cards: SessionCard[] = [];
  for (const s of listSessions(root)) {
    const last = Date.parse(s.last_at) || 0;
    const age = now - last;
    const f = s.feature ? features.get(s.feature) : undefined;
    const wt = s.feature ? worktrees.find((w) => w.feature === s.feature) : undefined;
    const pr = f ? prOf(f.branch) : undefined;
    const merged = pr?.state === 'MERGED';
    const ended = !!s.ended_at || merged;
    if (age > (ended ? DONE_WINDOW_MS : OPEN_WINDOW_MS)) continue;
    const live = !ended && age < LIVE_MS;
    const needs = pending.filter((a) => (s.feature ? a.feature === s.feature : !a.feature)).length;
    const status: CardStatus = ended ? 'ended' : needs ? 'waiting' : pr?.state === 'OPEN' || (s.feature && dodOk(s.feature)) ? 'review' : live ? 'working' : 'idle';
    const mine = events.filter((e) => e.session === s.id);
    const members = new Set<string>([s.role]);
    for (const e of mine) if (e.actor && e.actor !== 'deir' && !e.actor.startsWith('human')) members.add(e.actor);
    if (f) for (const [role, p] of Object.entries(f.agents)) if (p.at >= s.started_at) members.add(role);
    const spent = ledger.filter((l) => l.session === s.id);
    const cost = {
      usd: Number(spent.reduce((n, l) => n + l.usd, 0).toFixed(4)),
      input_tokens: spent.reduce((n, l) => n + l.input_tokens, 0),
      output_tokens: spent.reduce((n, l) => n + l.output_tokens, 0),
    };
    const wtExists = !!wt && fs.existsSync(wt.path);
    const cleanup: CleanupState = !wt || !wtExists ? (ended && s.feature ? 'done' : 'none') : !ended ? 'none' : isDirty(wt.path) ? 'dirty' : 'ready';
    const preview = f ? previewFor(project, f) : undefined;
    cards.push({
      id: s.id,
      ...(names.has(s.id) ? { name: names.get(s.id) } : {}),
      kind: s.kind,
      role: s.role,
      ...(s.feature ? { feature: s.feature } : {}),
      title: f?.title ?? (s.kind === 'horus' ? 'Horus' : s.feature ?? s.role),
      ...((s.lane ?? f?.lane) ? { lane: s.lane ?? f?.lane } : {}),
      ...(f ? { stage: f.stage, branch: f.branch } : {}),
      ...(wt ? { worktree: wt.path } : {}),
      cwd: s.cwd,
      started_at: s.started_at,
      last_at: s.last_at,
      ...(s.ended_at ? { ended_at: s.ended_at } : merged ? { ended_at: s.last_at } : {}),
      status,
      live,
      ...(f ? { pr: pr ?? null } : {}),
      ...(preview ? { preview } : {}),
      cost,
      minutes: Math.max(0, Math.round(((Date.parse(s.last_at) || 0) - (Date.parse(s.started_at) || 0)) / 60_000)),
      members: [...members],
      running: ended ? [] : [...new Set(running.filter((r) => r.session === s.id).map((r) => r.role))],
      needs,
      cleanup,
      ...(heavyOf(s) && !ended ? { heavy: heavyOf(s) } : {}),
    });
  }
  const order: Record<CardStatus, number> = { waiting: 0, review: 1, working: 2, idle: 3, ended: 4 };
  cards.sort((a, b) => order[a.status] - order[b.status] || b.last_at.localeCompare(a.last_at));
  return {
    cards: cards.filter((c) => c.status !== 'ended'),
    finished: cards.filter((c) => c.status === 'ended'),
    heavy,
    machine: machineRam(opts.freeBytes, opts.totalBytes),
    settings: prefs,
  };
}

// ---------- ending and cleaning up ----------

/** Mark every session of a feature as ended (a merged PR, or a cleanup). */
export function endFeatureSessions(root: string, feature: string, reason: string): number {
  let n = 0;
  for (const s of listSessions(root)) {
    if (s.feature !== feature || s.ended_at) continue;
    endSession(root, s.id, reason);
    n += 1;
  }
  return n;
}

export interface CleanupResult {
  feature: string;
  removed: boolean;
  branch?: string;
  message: string;
}

/**
 * Remove a finished feature's worktree (git refuses one with uncommitted changes; the branch and its
 * commits stay), take it off the list, and mark its sessions ended. Throws when git keeps the worktree.
 */
export function cleanupFeatureSession(root: string, feature: string): CleanupResult {
  const wt = listWorktrees(root).find((w) => w.feature === feature);
  if (!wt) {
    endFeatureSessions(root, feature, 'cleanup');
    return { feature, removed: false, message: `no worktree for "${feature}"; its sessions are marked ended` };
  }
  if (fs.existsSync(wt.path)) {
    const changes = worktreeChanges(wt.path);
    if (!changes) throw new Error(`git cannot read the worktree ${wt.path}; it stays`);
    if (changes.yours.length) {
      const list = changes.yours.slice(0, 5).join(', ') + (changes.yours.length > 5 ? ` and ${changes.yours.length - 5} more` : '');
      throw new Error(`git kept the worktree ${wt.path}: it has changes that are not committed (${list}). Commit or drop them first`);
    }
    try {
      // Only Deir's own rendered files are left (git counts them as changes): --force covers exactly those.
      execFileSync('git', ['worktree', 'remove', ...(changes.deirs.length ? ['--force'] : []), wt.path], { cwd: root, encoding: 'utf8', timeout: 30_000, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    } catch (e) {
      const msg = (e as { stderr?: string }).stderr?.trim() || (e instanceof Error ? e.message : String(e));
      throw new Error(`git kept the worktree ${wt.path}: ${msg}`);
    }
  }
  unregisterWorktree(root, wt.path);
  endFeatureSessions(root, feature, 'cleanup');
  return { feature, removed: true, branch: wt.branch, message: `removed the worktree ${wt.path}; branch ${wt.branch} is kept` };
}

/**
 * After a board is built: record merged PRs as ended sessions and, when cleanup is automatic, remove
 * the clean worktrees of merged features. Returns what it cleaned.
 */
export function settleSessionBoard(root: string, board: SessionBoard): CleanupResult[] {
  const done: CleanupResult[] = [];
  const seen = new Set<string>();
  for (const c of board.finished) {
    if (!c.feature || seen.has(c.feature)) continue;
    seen.add(c.feature);
    if (c.pr?.state === 'MERGED') endFeatureSessions(root, c.feature, 'merged');
    if (board.settings.cleanup === 'auto' && c.cleanup === 'ready') {
      try {
        done.push(cleanupFeatureSession(root, c.feature));
      } catch {
        // git kept it: the board shows it as needing a look
      }
    }
  }
  return done;
}
