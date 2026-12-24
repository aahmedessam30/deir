// How many sessions of a project may still be open: an agent file that changes reaches them only when they are reopened.
import { listSessions } from '@deir/core';

/** A session with no end and a sign of life this recent may still be open. */
const SESSION_MS = 12 * 3_600_000;

export function openSessions(root: string): number {
  return listSessions(root).filter((s) => !s.ended_at && Date.now() - Date.parse(s.last_at) < SESSION_MS).length;
}
