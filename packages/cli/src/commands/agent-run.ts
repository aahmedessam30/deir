// deir agent run <agent> [--feature <slug>] [--timeout <min>] [--question] [--file <task.md>] ["<task>"]   (or the task on stdin)
//
// Gives one task to an agent whose AI tool Deir starts itself (Codex), waits for it, and prints its answer. The
// chief of staff runs it where he would start a subagent; a person can run it too. The tool and model are the ones
// chosen on the Team page: there is no option for them here.
import fs from 'node:fs';
import path from 'node:path';
import { AGENT_RUN_MINUTES, agentPlace, agentTool, isAuthPath, isSecretPath, isSharePath, itemChange, itemChangeLines, ItemBaseError, fullReviewLines, loadContext, loadFeature, nothingChanged, resolveAgent, runAgent, type ProjectContext } from '@deir/core';
import { runPrompt } from '@deir/adapters';
import { err, isAgentSession, out, outJson, parse, readStdin, UsageError } from '../args.js';
import { renderContext } from '../render.js';

const USAGE = 'usage: deir agent run <agent> [--feature <slug>] [--timeout <minutes>] [--question] [--json] ("<task>" | --file <task.md> | the task on stdin)';

function taskFile(file: string): string {
  const abs = path.resolve(file);
  if ([isSecretPath, isAuthPath, isSharePath].some((secret) => secret(abs))) throw new UsageError(`${file} holds secrets: it is not given to an agent`);
  return fs.readFileSync(abs, 'utf8');
}

/** What "deir feature base" says, for a reviewer that cannot run it: the change to read, or why there is none to review. */
function reviewBase(ctx: ProjectContext, role: string, slug: string, cwd: string): string[] | undefined {
  if (!['code-reviewer', 'security-reviewer', 'qa-tester'].includes(role)) return undefined;
  try {
    const c = itemChange(ctx.project, slug, cwd);
    const empty = nothingChanged(c);
    return [...itemChangeLines(c), ...(role === 'security-reviewer' ? fullReviewLines(ctx.project, loadFeature(ctx.project.root, slug)) : []), ...(empty ? [`It fails: ${empty}`] : [])];
  } catch (e) {
    if (!(e instanceof ItemBaseError)) throw e;
    return [`It fails: ${e.message}`];
  }
}

export async function agentRunCommand(argv: string[]): Promise<number> {
  const a = parse(argv, { feature: { type: 'string' }, timeout: { type: 'string' }, file: { type: 'string' }, question: { type: 'boolean' }, json: { type: 'boolean' } });
  const [key, ...words] = a.positionals;
  if (!key) throw new UsageError(USAGE);
  // An agent Deir started is marked (toolEnv): it never starts another one, itself included.
  if (process.env.DEIR_AGENT || process.env.CODEX_SANDBOX) throw new UsageError('an agent that Deir started cannot start another agent: say in your answer who should do what');
  const minutes = a.str('timeout') === undefined ? AGENT_RUN_MINUTES.default : Number(a.str('timeout'));
  if (!(minutes > 0 && minutes <= AGENT_RUN_MINUTES.max)) throw new UsageError(`--timeout is minutes, more than 0 and at most ${AGENT_RUN_MINUTES.max}`);

  const ctx = loadContext(process.cwd());
  const agent = resolveAgent(ctx.company, key);
  if (!agent) throw new UsageError(`no agent "${key}" in this company; "deir staff" lists them`);
  const tool = agentTool(agent.runtime);
  if (!tool) throw new UsageError(`${agent.name} (${agent.role}) runs on Claude Code: give it the work there, as the subagent ${agent.slug}`);
  const task = (words.length ? words.join(' ') : a.str('file') ? taskFile(a.str('file')!) : await readStdin()).trim();
  if (!task) throw new UsageError(`say what ${agent.name} should do. ${USAGE}`);

  const session = isAgentSession() ? process.env.CLAUDE_CODE_SESSION_ID : undefined;
  const place = agentPlace(ctx.project.root, process.cwd(), a.str('feature'), session);
  const question = a.bool('question');
  const base = place.feature && !question ? reviewBase(ctx, agent.role, place.feature, place.cwd) : undefined;
  const stop = new AbortController();
  const onSignal = () => stop.abort();
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
  for (const s of signals) process.on(s, onSignal);
  try {
    const r = await runAgent(ctx, agent, { ...place, prompt: runPrompt(agent, renderContext(ctx), { task, tool: tool.name, ...place, ...(base ? { base } : {}), ...(question ? { question } : {}) }), session, question, timeoutMs: minutes * 60_000, signal: stop.signal });
    if (a.bool('json')) {
      outJson({ agent: agent.role, tool: tool.id, model: agent.tier, feature: place.feature ?? null, ...r });
      return r.problem ? 1 : 0;
    }
    if (r.text) out(r.text, '');
    const cost = !r.usage ? `${tool.name} reported no tokens, so the cost of this run is not known` : r.usd === null ? `${r.usage.input_tokens} tokens in, ${r.usage.output_tokens} out; the price of ${agent.tier} is not known` : `$${r.usd.toFixed(4)}`;
    out(`Deir: ${agent.name} (${agent.role}) on ${tool.name}, ${agent.tier}${place.feature ? `, for ${place.feature}` : ''}: ${Math.round(r.ms / 1000)} s, ${cost}.`, ...r.notes.map((n) => `Deir: ${n}`));
    if (r.changed.length) err(`Deir: these protected files changed while ${agent.name} worked: ${r.changed.join(', ')}. If you did not change them yourself, look at them before you go on.`);
    if (r.message) err(`Deir: ${r.message}`);
    return r.problem ? 1 : 0;
  } finally {
    for (const s of signals) process.removeListener(s, onSignal);
  }
}
