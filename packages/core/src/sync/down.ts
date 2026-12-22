// What a linked laptop receives from its server: approval decisions made on the server. Each one is applied
// through the same core function as a local decision (source "server"), so the hooks see it in deir.db like
// any other. Applying is idempotent: an approval already decided here is left as it is (the same answer is a
// no-op; a different answer made on this laptop wins, because its agents already acted on it).
import { readSetting, writeSetting } from '../db/settings.js';
import { decide } from '../decisions.js';
import { getApproval } from '../approvals.js';
import { findProjectEntry, loadContext } from '../project.js';
import { deirHome } from '../paths.js';
import { asRecord, asString } from '../util/coerce.js';

/** One item of the server's queue for this device. */
export interface DownItem {
  seq: number;
  kind: string;
  project: { org: string | null; id: string };
  payload: Record<string, unknown>;
}

/** What applying an item did. */
export type DownOutcome = 'applied' | 'same' | 'kept_local' | 'not_here' | 'unknown_kind';

const CURSOR = 'sync:down_cursor';

/** How far this laptop has applied the server's queue (0 before the first item). */
export function downCursor(home: string = deirHome()): number {
  const v = readSetting(home, CURSOR);
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

/** Moves the cursor forward (never back). */
export function setDownCursor(seq: number, home: string = deirHome()): void {
  if (seq > downCursor(home)) writeSetting(home, CURSOR, seq);
}

/** Forgets the cursor (a link to another server starts its queue from the beginning). */
export function resetDownCursor(home: string = deirHome()): void {
  writeSetting(home, CURSOR, 0);
}

/**
 * Applies one down item. The project is found by organization and id in this laptop's registry; an item for
 * a project or approval this laptop does not have is skipped ("not_here"), so it never blocks the queue.
 */
export function applyDownItem(item: DownItem, home: string = deirHome()): DownOutcome {
  if (item.kind !== 'approval.decided') return 'unknown_kind';
  const p = asRecord(item.payload);
  const id = asString(p.approval_id).toLowerCase();
  const decision = asString(p.decision);
  if (!/^ap-[0-9a-f]{6}$/.test(id) || (decision !== 'approved' && decision !== 'rejected')) return 'unknown_kind';
  const entry = findProjectEntry(item.project.org, item.project.id, home);
  if (!entry?.cloned || !entry.local_path) return 'not_here';
  const ctx = loadContext(entry.local_path, home);
  if (ctx.project.id !== item.project.id) return 'not_here';
  const a = getApproval(ctx.project.root, id);
  if (!a) return 'not_here';
  if (a.status !== 'pending') return a.status === decision ? 'same' : 'kept_local';
  const by = asString(p.decided_by).slice(0, 120) || 'server';
  decide(ctx, id, decision, 'server', '', by);
  return 'applied';
}

/** Applies items in order and moves the cursor after each one. Returns the outcomes. */
export function applyDownItems(items: readonly DownItem[], home: string = deirHome()): DownOutcome[] {
  const out: DownOutcome[] = [];
  for (const item of [...items].sort((a, b) => a.seq - b.seq)) {
    if (item.seq <= downCursor(home)) continue;
    out.push(applyDownItem(item, home));
    setDownCursor(item.seq, home);
  }
  return out;
}
