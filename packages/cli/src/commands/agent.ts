// deir agent list|show|format | add --file <f> | add --stdin | copy <existing> <role> --name <n>
// | edit <role> [--tool <id>] [--model <id>|latest] [--effort <level>|default] | edit <role> --default | remove <role> | run <agent> (agent-run.ts)
// Custom agents of an organization (--org <id>) or of the workspace of standalone projects (--none); with
// neither, the scope of the project in this folder; edit also takes a built-in agent. Only a human adds, copies, edits or removes one:
// agents are refused here and by the guard.
import path from 'node:path';
import { readFileSync } from 'node:fs';
import {
  AGENT_FILE_FORMAT, AgentFileError, addCustomAgent, agentFileOf, changedAiChoice, copyAgent, findAgent, listCustomAgents, loadContext, loadScope, removeCustomAgent, scopeProjectRoots, setAgentAi, tryLoadContext, deirHome,
} from '@deir/core';
import { isAgentSession, out, outJson, parse, readStdin, UsageError } from '../args.js';
import { syncProject } from '../render.js';
import { agentRunCommand } from './agent-run.js';

const USAGE = 'usage: deir agent list [--json] | show <role> | format | add --file <agent.md> | add --stdin | copy <existing> <new-role> --name <Name> | edit <role> [--tool <id>] [--model <id>|latest] [--effort <level>|default] | edit <role> --default | remove <role> | run <agent>   [--org <id> | --none] [--replace]';

function humanOnly(): void {
  if (isAgentSession()) throw new UsageError('only a human adds, copies, edits or removes agents: run it in your own terminal or use the Team page');
}

function scopeOf(a: ReturnType<typeof parse>, home: string): string | null {
  if (a.str('org') && a.bool('none')) throw new UsageError('use --org <id> or --none, not both');
  if (a.str('org')) return a.str('org') ?? null;
  if (a.bool('none')) return null;
  const ctx = tryLoadContext(process.cwd(), home);
  if (!ctx) throw new UsageError('no project here: say --org <id>, or --none for the standalone projects');
  return ctx.project.company;
}

function label(org: string | null): string {
  return org ? `organization ${org}` : 'the standalone projects';
}

/** Render every project of the scope on this machine again; printable lines. */
function renderScope(org: string | null, home: string): string[] {
  const lines: string[] = [];
  for (const root of scopeProjectRoots(org, home)) {
    try {
      const { lines: l } = syncProject(loadContext(root, home), { githooks: false });
      lines.push(`${path.basename(root)}: ${l[0] ?? 'rendered'}`);
    } catch (e) {
      lines.push(`${path.basename(root)}: not rendered (${e instanceof Error ? e.message : String(e)})`);
    }
  }
  return lines;
}

function problemLines(e: unknown): never {
  if (e instanceof AgentFileError) throw new UsageError(['the agent file has problems:', ...e.problems.map((p) => `  - ${p.field === 'file' ? '' : `${p.field}: `}${p.message}`)].join('\n'));
  throw e;
}

export async function agentCommand(argv: string[]): Promise<number> {
  const [sub, ...rest] = argv;
  if (sub === 'run') return agentRunCommand(rest);
  const a = parse(rest, { org: { type: 'string' }, none: { type: 'boolean' }, file: { type: 'string' }, stdin: { type: 'boolean' }, name: { type: 'string' }, tool: { type: 'string' }, model: { type: 'string' }, effort: { type: 'string' }, default: { type: 'boolean' }, replace: { type: 'boolean' }, json: { type: 'boolean' } });
  const home = deirHome();
  if (sub === 'format') {
    out(AGENT_FILE_FORMAT);
    return 0;
  }
  if (!sub || sub === 'list' || sub === 'ls') {
    const org = scopeOf(a, home);
    const { agents, problems } = listCustomAgents(org, home);
    if (a.bool('json')) {
      outJson({ agents: agents.map(({ text: _t, ...rest }) => rest), problems });
      return 0;
    }
    if (!agents.length && !problems.length) out(`No custom agents in ${label(org)}. Add one: deir agent add --file <agent.md> (see "deir agent format").`);
    for (const x of agents) out(`${x.enabled ? '✓' : '·'} ${x.name.padEnd(10)} ${x.role.padEnd(20)} ${x.department} · ${x.runtime === 'claude-code' ? '' : `${x.runtime} `}${x.tier}${x.effort ? ` ${x.effort}` : ''}${x.tools.length ? ` · tools ${x.tools.join(', ')}` : ''}`);
    for (const p of problems) out(`! ${p.file}: not used (${p.problems.map((x) => `${x.field}: ${x.message}`).join('; ')})`);
    return 0;
  }
  if (sub === 'show') {
    const key = a.positionals[0];
    if (!key) throw new UsageError(USAGE);
    process.stdout.write(agentFileOf(scopeOf(a, home), key, home));
    return 0;
  }
  if (sub === 'add' || sub === 'copy' || sub === 'edit' || sub === 'remove' || sub === 'rm') {
    humanOnly();
    const org = scopeOf(a, home);
    let done: string;
    if (sub === 'add') {
      const file = a.str('file');
      if (!file && !a.bool('stdin')) throw new UsageError(USAGE);
      const text = file && file !== '-' ? readFileSync(file, 'utf8') : await readStdin();
      if (!text.trim()) throw new UsageError('the agent file is empty');
      let agent;
      try {
        agent = addCustomAgent(org, text, home, { replace: a.bool('replace') });
      } catch (e) {
        problemLines(e);
      }
      done = `Added ${agent.name} (${agent.role}) to ${label(org)}.`;
    } else if (sub === 'copy') {
      const [from, role] = a.positionals;
      const name = a.str('name');
      if (!from || !role || !name) throw new UsageError(USAGE);
      let agent;
      try {
        agent = copyAgent(org, from, role, name, home);
      } catch (e) {
        problemLines(e);
      }
      done = `Copied ${from} into ${agent.name} (${agent.role}) in ${label(org)}. Change it: deir agent show ${agent.role} > ${agent.role}.md, edit, then deir agent add --file ${agent.role}.md --replace`;
    } else if (sub === 'edit') {
      const [key] = a.positionals;
      const ask = { tool: a.str('tool'), model: a.str('model'), effort: a.str('effort') };
      const asked = ask.tool || ask.model || ask.effort;
      if (!key || (a.bool('default') ? asked : !asked)) throw new UsageError(USAGE);
      const now = findAgent(loadScope(org, home), key);
      if (!now) throw new UsageError(`no agent "${key}" in ${label(org)}`);
      const choice = asked ? changedAiChoice({ tool: now.runtime, model: now.tier, ...(now.effort ? { effort: now.effort } : {}) }, ask) : null;
      const agent = setAgentAi(org, key, choice, home);
      done = `${agent.name} (${agent.role}) runs on ${agent.runtime} with ${agent.tier}${agent.effort ? ` at ${agent.effort} effort` : ''} in ${label(org)}. Close and reopen the open sessions of its projects.`;
    } else {
      const key = a.positionals[0];
      if (!key) throw new UsageError(USAGE);
      done = `Removed the custom agent ${removeCustomAgent(org, key, home)} from ${label(org)}.`;
    }
    out(done, ...renderScope(org, home));
    if (sub === 'add' || sub === 'copy') out('A project with its own staff list gets the new agent once you add it there: deir staff add <role>.');
    return 0;
  }
  throw new UsageError(USAGE);
}
