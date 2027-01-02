// Running an agent on a tool Deir starts itself (agent-tools.ts): the checks before it, the run in the right folder
// with a time limit, and the same records as for any other agent: started and stopped events, spend, handoff.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { StringDecoder } from 'node:string_decoder';
import { agentTool, toolEnv, toolLimits, toolRefuses, type AgentTool, type ToolUsage } from './agent-tools.js';
import { aiToolFile, checkAiChoice } from './ai-tools.js';
import { checkBudget, recordSpend, requestBudgetRaise } from './budget.js';
import { beginLook, endLook } from './design-look.js';
import { eventStore } from './events.js';
import { workingFeature } from './feature-spend.js';
import { hasFeature, loadFeature, updateFeature } from './features.js';
import { isGitRepo } from './git.js';
import { noChange, refusePass, startsReview } from './review-change.js';
import { assertMayStart, handoffLine, recordAgentEnd } from './handoff.js';
import { projectPaths } from './paths.js';
import type { ProjectContext } from './project.js';
import { listWorktrees, loadSession, touchSession, worktreeFor } from './sessions.js';
import type { AgentDef } from './types.js';
import { startCommand, stopTree } from './util/command.js';
import { nowIso, readText } from './util/fs.js';
import { sha256 } from './util/hash.js';

export const AGENT_RUN_MINUTES = { default: 30, max: 120 };

/** Why a run did not start, or did not finish. */
export type AgentRunProblem = 'not_possible' | 'budget' | 'not_installed' | 'signed_out' | 'timeout' | 'stopped' | 'failed';

/** Thrown when a run does not start. */
export class AgentRunError extends Error {
  constructor(readonly problem: AgentRunProblem, message: string) {
    super(message);
    this.name = 'AgentRunError';
  }
}

/** Where an agent works: its item, and the folder (the item's worktree when it has one, else the project). */
export interface AgentPlace {
  feature?: string;
  cwd: string;
  /** The item's folder in the shared .deir. */
  featureDir?: string;
}

/** The place of a run asked for from `from`: for the item named, else the one worked on there. */
export function agentPlace(root: string, from: string, feature?: string, session?: string): AgentPlace {
  if (feature && !hasFeature(root, feature)) throw new Error(`no feature "${feature}" in this project`);
  const slug = feature ?? workingFeature(root, from, session);
  if (!slug) return { cwd: root };
  const here = worktreeFor(root, from);
  const wt = here?.feature === slug ? here : listWorktrees(root).find((w) => w.feature === slug && fs.existsSync(w.path));
  return { feature: slug, cwd: wt?.path ?? root, featureDir: projectPaths(root).feature(slug) };
}

export interface AgentRun extends AgentPlace {
  /** Everything the agent is told; it goes in on stdin. */
  prompt: string;
  /** The Claude Code session that asked for it. */
  session?: string;
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
  /** Stops the run. */
  signal?: AbortSignal;
  /** An ordinary question: the agent writes nothing, and its answer is no step, no handoff and no review. */
  question?: boolean;
}

export interface AgentRunResult {
  /** The agent's last message. */
  text: string;
  problem?: AgentRunProblem;
  /** What went wrong, and what the person can do. */
  message?: string;
  usage: ToolUsage | null;
  /** Null when the tool reported no tokens, or Deir knows no price for the model. */
  usd: number | null;
  ms: number;
  /** The handoff, or why it was refused. */
  notes: string[];
  /** Protected files that are not as they were before the run. */
  changed: string[];
}

/** The files whose content decides what an agent may do, or what runs outside its sandbox. */
function protectedFiles(dirs: string[]): Map<string, string> {
  const files = ['.claude/settings.json', '.claude/settings.local.json', '.mcp.json', '.git/config', '.deir/project.yaml', '.deir/local.yaml', '.deir/capabilities.yaml', '.deir/capabilities.lock.json', '.deir/skills.lock.json'];
  const out = new Map<string, string>();
  for (const dir of new Set(dirs)) {
    const hooks = projectPaths(dir).githooks;
    const all = [...files.map((f) => path.join(dir, f)), ...(fs.existsSync(hooks) ? fs.readdirSync(hooks).map((f) => path.join(hooks, f)) : [])];
    for (const f of all) out.set(f, fs.statSync(f, { throwIfNoEntry: false })?.isFile() ? sha256(readText(f)) : '');
  }
  return out;
}

/** What no agent may read: Deir's own data, and the project's .env files when it works in a worktree beside it. */
function secrets(ctx: ProjectContext, cwd: string): string[] {
  const root = ctx.project.root;
  const env = cwd === root ? [] : fs.readdirSync(root).filter((f) => /^\.env(?:\.|$)/.test(f) && f !== '.env.example').map((f) => path.join(root, f));
  return [ctx.home, ...env];
}

/** Run the program; its output goes to `line`, whole lines only. */
function execute(file: string, args: string[], run: AgentRun, env: NodeJS.ProcessEnv, signal: AbortSignal, line: (l: string) => void): Promise<{ code: number | null; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = startCommand(file, args, { cwd: run.cwd, env, group: true });
    let rest = '';
    let stderr = '';
    const utf8 = new StringDecoder('utf8');
    const finish = (code: number | null) => {
      signal.removeEventListener('abort', stop);
      if (rest) line(rest);
      rest = '';
      resolve({ code, stderr });
    };
    const stop = () => {
      stopTree(child, true);
      // Something that got away may keep the pipes open: the run is over all the same.
      setTimeout(() => {
        child.stdout.destroy();
        child.stderr.destroy();
        finish(null);
      }, 5000).unref();
    };
    child.stdout.on('data', (d: Buffer) => {
      const parts = (rest + utf8.write(d)).split('\n');
      rest = parts.pop() ?? '';
      for (const l of parts) if (l.trim()) line(l);
    });
    child.stderr.setEncoding('utf8').on('data', (d: string) => {
      stderr = (stderr + d).slice(-8192);
    });
    child.on('error', (e) => {
      signal.removeEventListener('abort', stop);
      reject(e);
    });
    child.on('close', finish);
    child.stdin.on('error', () => undefined); // it ended before reading everything: its exit says why
    child.stdin.end(run.prompt);
    signal.addEventListener('abort', stop, { once: true });
    if (signal.aborted) stop();
  });
}

const signedOutText = (tool: AgentTool) => `${tool.name} is not signed in on this computer. Run "${tool.signIn}" in your own terminal, then try again.`;

/**
 * Run one task of an agent whose tool Deir starts itself. Throws AgentRunError, with nothing recorded, when it may
 * not start: the agent cannot run there, a gate waits, a budget is used up, or the tool is not installed. The work
 * is never given to another tool instead. A run that started always ends in an "agent.stopped" event, and the
 * tokens it reported are recorded whether it finished or not.
 */
export async function runAgent(ctx: ProjectContext, agent: AgentDef, run: AgentRun): Promise<AgentRunResult> {
  const root = ctx.project.root;
  const tool = agentTool(agent.runtime);
  if (!tool) throw new AgentRunError('not_possible', `${agent.name} (${agent.role}) runs on Claude Code: give it the work as a subagent there`);
  if (!agent.enabled) throw new AgentRunError('not_possible', `${agent.name} (${agent.role}) is not staffed on this project`);
  const no = toolRefuses(tool, agent);
  if (no) throw new AgentRunError('not_possible', no);
  checkAiChoice({ tool: agent.runtime, model: agent.tier, ...(agent.effort ? { effort: agent.effort } : {}) });
  if (run.feature && !run.question) {
    const feature = loadFeature(root, run.feature);
    assertMayStart(ctx, feature, agent.role);
    // A run costs money: none is spent on a review with nothing to review.
    const no = startsReview(ctx.project, feature, agent.role) ? noChange(ctx.project, run.feature, run.cwd) : null;
    if (no) throw new AgentRunError('not_possible', `${agent.name} did not start: ${refusePass(ctx.project, run.feature, agent.role, no, nowIso())} For an ordinary question, use --question.`);
  }
  const check = checkBudget(ctx.home, ctx.company, ctx.project, agent.role, run.feature);
  if (!check.ok) {
    const a = requestBudgetRaise(ctx.company, ctx.project, check);
    throw new AgentRunError('budget', `Deir budget hard stop: ${check.reason}. Approval ${a.id} asks the human to raise the budget; ${agent.name} did not start.`);
  }
  const env = run.env ?? process.env;
  const file = aiToolFile(tool.id, env);
  if (!file) throw new AgentRunError('not_installed', `${tool.name} is not installed on this computer, so ${agent.name} did not start. Install it and run "${tool.signIn}", or choose another AI tool for ${agent.name} on the Team page.`);

  const limits = { ...toolLimits(agent), ...(run.question ? { write: false } : {}) };
  const writable = run.question ? [] : [...(run.featureDir ? [run.featureDir] : []), ...(agent.department === 'marketing' ? [projectPaths(root).releases] : [])];
  for (const dir of writable) fs.mkdirSync(dir, { recursive: true });
  const args = tool.args({ model: agent.tier, ...(agent.effort ? { effort: agent.effort } : {}), ...limits, commands: true, git: isGitRepo(run.cwd), writable, secret: secrets(ctx, run.cwd) });
  const before = protectedFiles([run.cwd, root]);
  const looks = run.feature && !run.question && agent.role === 'design-critic' ? run.feature : null;
  if (looks) beginLook(root, looks, 'run', true);

  const events = eventStore(root, ctx.home);
  const session = run.session && loadSession(root, run.session) ? run.session : undefined;
  const event = { actor: agent.role, ...(run.feature ? { feature: run.feature } : {}), ...(session ? { session } : {}) };
  const id = { agent_id: randomUUID(), tool: tool.id, model: agent.tier };
  events.append({ type: 'agent.started', ...event, data: id });
  const started = Date.now();

  const timeout = AbortSignal.timeout(run.timeoutMs ?? AGENT_RUN_MINUTES.default * 60_000);
  const signal = run.signal ? AbortSignal.any([run.signal, timeout]) : timeout;
  const reader = tool.reader();
  let code: number | null = null;
  let error = '';
  try {
    const out = await execute(file, args, run, toolEnv(tool, agent.role, env), signal, (l) => reader.line(l));
    code = out.code;
    error = out.stderr.trim().split('\n').at(-1) ?? '';
  } catch (e) {
    error = `it could not be started: ${e instanceof Error ? e.message : String(e)}`;
  }
  const { text, usage, failed } = reader.answer();
  const usd = usage ? tool.usd(agent.tier, usage) : null;
  const result: AgentRunResult = { text, usage, usd, ms: Date.now() - started, notes: [], changed: [] };

  if (run.signal?.aborted) Object.assign(result, { problem: 'stopped', message: `${agent.name} was stopped before it finished.` });
  else if (timeout.aborted) Object.assign(result, { problem: 'timeout', message: `${agent.name} was stopped: it ran longer than its time limit. Give it a smaller task, or more time with --timeout <minutes>.` });
  else if (code !== 0 || failed !== undefined || !text) {
    const why = (failed || error || (text ? `it ended with code ${code}` : 'it gave no answer')).slice(0, 500);
    if (tool.signedOut(why)) Object.assign(result, { problem: 'signed_out', message: signedOutText(tool) });
    else Object.assign(result, { problem: 'failed', message: `${agent.name} did not finish on ${tool.name}: ${why}` });
  }

  if (usage && (usage.input_tokens || usage.output_tokens)) {
    recordSpend(ctx.home, {
      company: ctx.company.id,
      project: ctx.project.id,
      agent: agent.role,
      usd: Number((usd ?? 0).toFixed(6)),
      input_tokens: usage.input_tokens - usage.cached_tokens, // as for Claude Code: cache reads are in the cost only
      output_tokens: usage.output_tokens,
      source: tool.source,
      ...(session ? { session } : {}),
      ...(run.feature ? { feature: run.feature } : {}),
    });
  }
  const now = protectedFiles([run.cwd, root]);
  result.changed = [...new Set([...before.keys(), ...now.keys()])].filter((f) => (before.get(f) ?? '') !== (now.get(f) ?? '')).map((f) => path.relative(root, f).split(path.sep).join('/'));
  events.append({
    type: 'agent.stopped',
    ...event,
    data: { ...id, status: result.problem ? 'failed' : 'done', ...(result.problem ? { reason: result.problem } : {}), ...(usage ? {} : { cost: 'unknown' }), ...(result.changed.length ? { changed: result.changed } : {}) },
  });
  if (session) touchSession(root, session);

  if (looks) endLook(root, looks);
  if (run.feature && !run.question) {
    if (result.problem) updateFeature(root, run.feature, (s) => void (s.agents[agent.role] = { status: 'failed', at: nowIso(), note: result.problem! }));
    else result.notes = recordAgentEnd(ctx, run.feature, agent.role, handoffLine(text));
  }
  return result;
}
