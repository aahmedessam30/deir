// What Deir needs of an AI tool, other than Claude Code, to run an agent on it: how to start one run, what its
// output says, and what the run cost. One file per tool; agent-run.ts does everything else the same for all.
import { codex } from './codex.js';
import type { AgentDef } from './types.js';

/** One run: the model, and what the agent may do. The prompt is not here: it goes in on stdin. */
export interface ToolJob {
  model: string;
  /** One of the model's effort levels (data/ai-tools.yaml); left out: the tool's own default. */
  effort?: string;
  /** Change files in the folder it runs in. */
  write: boolean;
  /** Search the web. */
  web: boolean;
  /** Run commands (always inside the tool's sandbox). */
  commands: boolean;
  /** The folder is in a git repository. */
  git: boolean;
  /** Folders it may write besides, when it may write. */
  writable: string[];
  /** Files and folders it may not even read. */
  secret: string[];
}

export interface ToolUsage {
  /** Every input token, the cached ones included. */
  input_tokens: number;
  cached_tokens: number;
  cache_write_tokens: number;
  output_tokens: number;
}

/** What a run's output says. */
export interface ToolAnswer {
  text: string;
  /** The tokens the tool reported; null when it reported none. */
  usage: ToolUsage | null;
  /** Set when the run did not finish: why, in the tool's words ('' when it gave no reason). */
  failed?: string;
}

/** Reads a run's output as it comes, one line at a time, and keeps only what the answer needs. */
export interface AnswerReader {
  line(line: string): void;
  answer(): ToolAnswer;
}

export interface AgentTool {
  id: string;
  name: string;
  /** The `source` of its spend in the ledger. */
  source: string;
  /** What a person types to sign in. */
  signIn: string;
  /** Environment variables of its own that it needs. */
  env: readonly string[];
  /** The arguments of one run that reads its prompt from stdin and never waits for a person. */
  args(job: ToolJob, platform?: NodeJS.Platform): string[];
  reader(): AnswerReader;
  /** The list price of a run in USD; null for a model whose price Deir does not know. */
  usd(model: string, usage: ToolUsage): number | null;
  /** True when this error means nobody is signed in. */
  signedOut(error: string): boolean;
}

const TOOLS: Record<string, AgentTool> = { codex };

/** The tool Deir starts itself for an agent; undefined for Claude Code, where agents are subagents of a session. */
export function agentTool(runtime: string): AgentTool | undefined {
  return Object.hasOwn(TOOLS, runtime) ? TOOLS[runtime] : undefined;
}

type Limits = Pick<AgentDef, 'role' | 'tools' | 'disallowedTools' | 'permissionMode'>;

/** Why this agent cannot run on a tool that Deir starts itself, or null. */
export function toolRefuses(tool: AgentTool, a: Limits): string | null {
  if (a.role === 'chief-of-staff') return `the chief of staff leads the other agents from Claude Code and cannot run on ${tool.name}`;
  // Its sandbox limits what a command can do, never which commands run, so these limits would be lost without a word.
  const lost = [...a.tools, ...(a.disallowedTools ?? [])].filter((t) => t.includes('(')).concat((a.disallowedTools ?? []).filter((t) => t === 'Bash' || t === 'Read'));
  return lost.length ? `${tool.name} cannot keep to these limits of the agent: ${lost.join(', ')}` : null;
}

/** What the agent's own tool list lets it do. An empty list means every tool. */
export function toolLimits(a: Limits): { write: boolean; web: boolean } {
  const has = (names: string[]) => names.some((n) => (!a.tools.length || a.tools.includes(n)) && !a.disallowedTools?.includes(n));
  return { write: a.permissionMode !== 'plan' && has(['Write', 'Edit', 'MultiEdit']), web: has(['WebSearch', 'WebFetch']) };
}

/** What a program needs of this computer's environment to start, find its sign-in and reach its server. */
const PLAIN_ENV = /^(?:path|pathext|home|user|username|logname|userprofile|homedrive|homepath|shell|systemroot|systemdrive|windir|comspec|os|te?mp|tmpdir|appdata|localappdata|programdata|programfiles.*|programw6432|commonprogram.*|processor_.*|number_of_processors|lang|language|lc_.*|tz|term|xdg_.*|dbus_session_bus_address|(?:https?|all|no)_proxy|ssl_cert_(?:file|dir)|node_extra_ca_certs)$/i;

/**
 * The environment of a tool Deir starts: an allowlist, so no token of Deir or of the calling session goes along.
 * DEIR_AGENT marks everything it starts as an agent: the human-only commands refuse it.
 */
export function toolEnv(tool: AgentTool, role: string, env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const kept = Object.entries(env).filter(([k]) => PLAIN_ENV.test(k) || tool.env.includes(k));
  return { ...Object.fromEntries(kept), DEIR_AGENT: role };
}
