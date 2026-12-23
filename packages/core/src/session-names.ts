// What the office shows for a Claude Code session and its sub-agents.
//   Session names: the title Claude Code keeps for a session (a /rename, or the title the app gives it).
//   Claude Code writes it as a "custom-title" or "agent-name" line in the transcript, and the desktop app
//   also as <session>/custom-title.json beside it; a session nobody named has only the title Claude Code
//   makes up for it ("ai-title" lines), used when there is nothing better. Only that title is read; nothing
//   else of the transcript is kept. A name is recorded as a "session.named" event when it changes: by the
//   session's hooks, and by the sessions board for a session whose hooks never recorded one (started before
//   Deir read names, or quiet since), from the transcript where Claude Code keeps it.
//   Sub-agent roles: the Deir role a sub-agent type stands for ("maat", "code-reviewer", "test-writer"),
//   and the sub-agents running now in each session.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { allAgents, findAgent } from './company.js';
import { eventStore } from './events.js';
import { resolveAgent } from './sessions.js';
import type { Company } from './types.js';

/** How much of a transcript's end is searched for its title line. */
const TAIL_BYTES = 256 * 1024;
const MAX_NAME = 80;

/** A name as shown: one line, no control characters, at most 80 characters. */
export function cleanSessionName(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const s = v.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!s) return null;
  return s.length > MAX_NAME ? `${s.slice(0, MAX_NAME - 1).trimEnd()}…` : s;
}

/** A title line of the transcript: a given name ("custom-title", "agent-name") or a made-up one ("ai-title"). */
function titleOfLine(line: string, sessionId: string): { name: string; given: boolean } | null {
  if (!line.includes('"custom-title"') && !line.includes('"agent-name"') && !line.includes('"ai-title"')) return null;
  try {
    const o = JSON.parse(line) as Record<string, unknown>;
    if (sessionId && typeof o.sessionId === 'string' && o.sessionId !== sessionId) return null;
    const name = o.type === 'custom-title' ? cleanSessionName(o.customTitle) : o.type === 'agent-name' ? cleanSessionName(o.agentName) : o.type === 'ai-title' ? cleanSessionName(o.aiTitle) : null;
    return name ? { name, given: o.type !== 'ai-title' } : null;
  } catch {
    // a line cut by the tail read, or not JSON
  }
  return null;
}

/** The title Claude Code gives a session, from its transcript path; null when it has none (or on any error). */
export function readSessionTitle(transcriptPath: string, sessionId = ''): string | null {
  if (!transcriptPath) return null;
  try {
    const side = path.join(path.dirname(transcriptPath), path.basename(transcriptPath, '.jsonl'), 'custom-title.json');
    if (fs.existsSync(side)) {
      const name = cleanSessionName((JSON.parse(fs.readFileSync(side, 'utf8')) as Record<string, unknown>).customTitle);
      if (name) return name;
    }
  } catch {
    // fall back to the transcript
  }
  let fd: number | null = null;
  try {
    fd = fs.openSync(transcriptPath, 'r');
    const size = fs.fstatSync(fd).size;
    const len = Math.min(size, TAIL_BYTES);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    const lines = buf.toString('utf8').split('\n');
    let made: string | null = null;
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      const title = titleOfLine(lines[i] ?? '', sessionId);
      if (title?.given) return title.name;
      if (title && !made) made = title.name;
    }
    return made;
  } catch {
    // no transcript (yet)
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
  return null;
}

/** Each session's latest name (session id -> name), from the "session.named" events. */
export function sessionNames(root: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const e of eventStore(root).list({ type: 'session.named' })) {
    const name = cleanSessionName(e.data?.name);
    if (e.session && name) out.set(e.session, name);
  }
  return out;
}

/** Record a session's name when Claude Code has one and it changed. Returns the name, or null. */
export function noteSessionName(root: string, sessionId: string, transcriptPath: string): string | null {
  if (!sessionId || !/^[A-Za-z0-9_-]{1,128}$/.test(sessionId)) return null;
  const name = readSessionTitle(transcriptPath, sessionId);
  if (!name) return null;
  if (sessionNames(root).get(sessionId) !== name) eventStore(root).append({ type: 'session.named', session: sessionId, data: { name } });
  return name;
}

/** Claude Code's settings folder: CLAUDE_CONFIG_DIR, else ~/.claude. */
export function claudeConfigDir(): string {
  return process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
}

/**
 * Where Claude Code keeps a session's transcript: <config>/projects/<the session's folder, each character
 * that is not a letter or digit made a dash>/<session id>.jsonl. Empty for an id that is not a plain one.
 */
export function claudeTranscriptPath(configDir: string, cwd: string, sessionId: string): string {
  if (!configDir || !cwd || !/^[A-Za-z0-9_-]{1,128}$/.test(sessionId)) return '';
  return path.join(configDir, 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'), `${sessionId}.jsonl`);
}

/**
 * Give the sessions with no recorded name the title Claude Code keeps for them, when there is one; with
 * `record` it is also recorded (a "session.named" event), so it is read once. Returns the sessions with the
 * names found filled in.
 */
export function nameUnnamedSessions<C extends { id: string; cwd: string; name?: string }>(
  root: string,
  cards: C[],
  opts: { configDir?: string; record?: boolean } = {},
): C[] {
  const dir = opts.configDir ?? claudeConfigDir();
  return cards.map((c) => {
    if (c.name) return c;
    const file = claudeTranscriptPath(dir, c.cwd, c.id);
    const name = opts.record === false ? (file ? readSessionTitle(file, c.id) : null) : noteSessionName(root, c.id, file);
    return name ? { ...c, name } : c;
  });
}

/** A sub-agent with no stop recorded counts as running for at most this long (a crashed session sends none). */
export const SUBAGENT_MAX_MS = 2 * 60 * 60_000;

type SubagentEvent = { type: string; actor?: string; session?: string; at: string; data?: Record<string, unknown> };

/**
 * The sub-agents running now: an "agent.started" with no "agent.stopped" for the same sub-agent (its id,
 * else the same role in the same session) since, started less than two hours ago. Role and session each.
 */
export function runningSubagents(events: readonly SubagentEvent[], now: number = Date.now()): { role: string; session: string }[] {
  const open = new Map<string, { role: string; session: string; at: number }>();
  const keyOf = (e: SubagentEvent) => {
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
  return [...open.values()].filter(({ at }) => now - at >= 0 && now - at < SUBAGENT_MAX_MS).map(({ role, session }) => ({ role, session }));
}

/** Claude Code's own sub-agent types: they stand for no Deir role. */
const BUILT_IN = new Set(['general-purpose', 'explore', 'plan', 'statusline-setup', 'claude-code-guide', 'output-style-setup', 'web-fetch', 'fork', 'claude']);

/** Common sub-agent names for Deir roles. */
const ALIASES: Record<string, string> = {
  'test-writer': 'qa-tester', tester: 'qa-tester', qa: 'qa-tester', 'qa-engineer': 'qa-tester', 'e2e-tester': 'qa-tester',
  reviewer: 'code-reviewer', 'code-review': 'code-reviewer', 'pr-reviewer': 'code-reviewer',
  security: 'security-reviewer', 'security-review': 'security-reviewer', 'security-auditor': 'security-reviewer',
  designer: 'ui-designer', 'ux-designer': 'ui-designer', 'ui-ux-designer': 'ui-designer', 'design-reviewer': 'design-critic', 'brand-designer': 'visual-identity',
  builder: 'backend-builder', 'backend-developer': 'backend-builder', 'frontend-developer': 'frontend-builder', 'mobile-developer': 'mobile-builder',
  docs: 'tech-writer', 'docs-writer': 'tech-writer', 'technical-writer': 'tech-writer', writer: 'tech-writer',
  research: 'researcher', pm: 'product-manager', 'devops-engineer': 'devops', 'release-engineer': 'devops',
};

/**
 * The Deir role a sub-agent type stands for: an agent's role, slug or name ("code-reviewer", "maat"),
 * a common name ("test-writer" -> qa-tester), or a role's first word ("frontend"). Null for Claude Code's
 * own types (general-purpose, Explore, Plan, ...) and for anything not on the company's roster.
 */
export function roleForAgentType(company: Company, type: unknown): string | null {
  if (typeof type !== 'string') return null;
  const k = (type.split(':').pop() ?? '').trim().toLowerCase().replace(/[\s_]+/g, '-').replace(/-agent$/, '');
  if (!k || k.length > 64 || BUILT_IN.has(k)) return null;
  const roles = new Set(allAgents(company).map((a) => a.role));
  const direct = findAgent(company, k)?.role;
  if (direct) return direct;
  const alias = ALIASES[k];
  if (alias && roles.has(alias)) return alias;
  return resolveAgent(company, k)?.role ?? null;
}
