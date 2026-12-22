// deir skills find|proposals|accept|reject|sources: discovering skills in public registries. Finding and
// listing are open to agents (read-only); allowing a source and accepting or rejecting a proposal are the
// human's decisions (the CLI refuses agent sessions and the guard blocks those commands).
import path from 'node:path';
import {
  acceptProposal, addSource, deirHome, discoverSkills, listSources, loadContext, readProposals, rejectProposal, removeSource, usedByProject,
} from '@deir/core';
import { isAgentSession, out, outJson, parse, UsageError } from '../args.js';

function humanOnly(what: string): void {
  if (isAgentSession()) throw new UsageError(`${what} is the human's decision: run it in your own terminal or use the Skills page`);
}

export async function skillsDiscoveryCommand(sub: string | undefined, rest: string[]): Promise<number> {
  const home = deirHome();
  if (sub === 'find') {
    const a = parse(rest, { repo: { type: 'string' }, query: { type: 'string' }, json: { type: 'boolean' } });
    const ctx = loadContext(a.str('repo') ? path.resolve(a.str('repo') ?? '.') : process.cwd());
    const run = await discoverSkills(ctx.project, ctx.company, home, { ...usedByProject(ctx.project, ctx.company, ctx.home), ...(a.str('query') ? { queries: a.list('query') } : {}) });
    if (a.bool('json')) {
      outJson(run);
      return 0;
    }
    out(`Searched for ${run.project}: ${run.queries.join(', ')}`);
    for (const p of run.found.slice(0, 25)) {
      out(`  ${p.id}  ${p.name}${p.stars !== undefined ? `  ★${p.stars}` : ''}${p.installs !== undefined ? `  ${p.installs} installs` : ''}${p.license ? `  ${p.license}` : ''}  [${p.status}]`);
      if (p.description) out(`      ${p.description.slice(0, 140)}`);
    }
    if (!run.found.length) out('  nothing new');
    for (const e of run.errors) out(`  (search error: ${e})`);
    out('', 'Proposals are stored, not used. Read one, allow its source (deir skills sources add <url>), then accept it into a capability:', '  deir skills accept <id> --cap <capability> --skill <skill-folder>');
    return 0;
  }
  if (sub === 'proposals') {
    const a = parse(rest, { all: { type: 'boolean' }, json: { type: 'boolean' } });
    const list = readProposals(home).filter((p) => a.bool('all') || p.status === 'proposed');
    if (a.bool('json')) {
      outJson(list);
      return 0;
    }
    for (const p of list) out(`${p.id}  ${p.status.padEnd(9)} ${p.name}${p.stars !== undefined ? `  ★${p.stars}` : ''}  ${p.source}  for ${p.projects.join(', ')}`);
    if (!list.length) out('No proposals. Run "deir skills find" in a project.');
    return 0;
  }
  if (sub === 'accept') {
    humanOnly('accepting a skill');
    const a = parse(rest, { repo: { type: 'string' }, cap: { type: 'string' }, skill: { type: 'string' }, ref: { type: 'string' } });
    const id = a.positionals[0];
    if (!id) throw new UsageError('usage: deir skills accept <id> --cap <capability> --skill <skill-folder> [--ref <commit>]');
    const ctx = loadContext(a.str('repo') ? path.resolve(a.str('repo') ?? '.') : process.cwd());
    const { proposal, approval } = acceptProposal(ctx.project, ctx.company, home, id, a.need('cap'), a.need('skill'), { ...(a.str('ref') ? { ref: a.str('ref') } : {}), actor: 'human:cli' });
    out(`Added ${a.need('skill')} from ${proposal.source} to ${proposal.capability} as pending. Approval ${approval.id} decides it (chat, dashboard or "deir approval decide").`);
    return 0;
  }
  if (sub === 'reject') {
    humanOnly('rejecting a skill');
    const id = rest[0];
    if (!id) throw new UsageError('usage: deir skills reject <id>');
    const p = rejectProposal(home, id);
    out(`Rejected ${p.name}; discovery will not propose it again.`);
    return 0;
  }
  if (sub === 'sources') {
    const [op, ...args] = rest;
    if (!op || op === 'list') {
      const a = parse(args, { json: { type: 'boolean' } });
      const list = listSources(home);
      if (a.bool('json')) outJson(list);
      else for (const s of list) out(`${s.added_by.padEnd(8)} ${s.url}${s.note ? `  (${s.note})` : ''}`);
      return 0;
    }
    if (op === 'add') {
      humanOnly('allowing a skill source');
      const a = parse(args, { note: { type: 'string' } });
      const url = a.positionals[0];
      if (!url) throw new UsageError('usage: deir skills sources add <https-url> [--note <why>]');
      const s = addSource(home, url, a.str('note'));
      out(`Allowed ${s.url}.`);
      return 0;
    }
    if (op === 'remove' || op === 'rm') {
      humanOnly('removing a skill source');
      const url = args[0];
      if (!url) throw new UsageError('usage: deir skills sources remove <url>');
      out(removeSource(home, url) ? `Removed ${url}.` : `${url} is not a source you added (catalog sources change with the catalog).`);
      return 0;
    }
    throw new UsageError('usage: deir skills sources [list] | add <url> [--note <why>] | remove <url>');
  }
  throw new UsageError(
    'usage: deir skills install [--all] [--repo <path>] [--yes] [--allow-flagged a,b] | status [--all] | find [--query a,b] | proposals [--all] | accept <id> --cap <c> --skill <s> | reject <id> | sources [list|add|remove]',
  );
}
