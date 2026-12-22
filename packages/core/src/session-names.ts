// What the office shows for a Claude Code session and its sub-agents.
//   Session names: the title Claude Code keeps for a session (a /rename, or the title the app gives it).
//   Claude Code writes it as a "custom-title" or "agent-name" line in the transcript, and the desktop app
//   also as <session>/custom-title.json beside it. Only that title is read; nothing else of the transcript
//   is kept. A name is recorded as a "session.named" event when it changes.
//   Sub-agent roles: the Deir role a sub-agent type stands for ("maat", "code-reviewer", "test-writer").
import fs from 'node:fs';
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

function titleOfLine(line: string, sessionId: string): string | null {
  if (!line.includes('"custom-title"') && !line.includes('"agent-name"')) return null;
  try {
    const o = JSON.parse(line) as Record<string, unknown>;
    if (sessionId && typeof o.sessionId === 'string' && o.sessionId !== sessionId) return null;
    if (o.type === 'custom-title') return cleanSessionName(o.customTitle);
    if (o.type === 'agent-name') return cleanSessionName(o.agentName);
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
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      const name = titleOfLine(lines[i] ?? '', sessionId);
      if (name) return name;
    }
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

/** Claude Code's own sub-agent types: they stand for no Deir role. */
const BUILT_IN = new Set(['general-purpose', 'explore', 'plan', 'statusline-setup', 'claude-code-guide', 'output-style-setup', 'web-fetch', 'fork', 'claude']);

/** Common sub-agent names for Deir roles. */
const ALIASES: Record<string, string> = {
  'test-writer': 'qa-tester', tester: 'qa-tester', qa: 'qa-tester', 'qa-engineer': 'qa-tester', 'e2e-tester': 'qa-tester',
  reviewer: 'code-reviewer', 'code-review': 'code-reviewer', 'pr-reviewer': 'code-reviewer',
  security: 'security-reviewer', 'security-review': 'security-reviewer', 'security-auditor': 'security-reviewer',
  designer: 'ui-designer', 'ux-designer': 'ui-designer', 'design-reviewer': 'design-critic',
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
