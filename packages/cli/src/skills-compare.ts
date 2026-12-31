// "deir skills compare": per project and agent, the skills it starts with now, after an update of its files and
// after an install of the missing skills, with about how many tokens each start costs. It only reads.
import fs from 'node:fs';
import path from 'node:path';
import { agentFile, GENERATED_MARK, type RenderContext } from '@deir/adapters';
import {
  aboutTokens, afterInstall, agentSkills, agentTool, closedToAgents, listedTokens, readText, scanRepo, shippedSkills, skillTokens, type AgentDef, type AgentSkills, type ProjectContext,
} from '@deir/core';
import { renderContext } from './render.js';

interface SizedSkill {
  name: string;
  /** null: its file is not on this computer. */
  tokens: number | null;
}

interface StartState {
  skills: SizedSkill[];
  /** The agent's own file; null when there is none yet. */
  file_tokens: number | null;
}

export interface ProjectCompare {
  org: string | null;
  project: string;
  root: string;
  agents: { role: string; name: string; now: StartState & { not_loaded: { name: string; why: string }[] }; update: StartState; install: StartState; undecided: string[] }[];
  /** The names and descriptions of the project's skills, which every session lists. unknown: skills whose text is not here. */
  skill_list: { now: number; update: number; install: number; unknown: number };
}

/** The agent's file in the project, written by Deir (it gives way to a file of the project with the same name). */
function currentFile(root: string, slug: string): string | null {
  for (const name of [slug, `deir-${slug}`]) {
    const text = readText(path.join(root, '.claude', 'agents', `${name}.md`));
    if (text.includes(GENERATED_MARK)) return text;
  }
  return null;
}

/** The names under `skills:` in an agent file. */
function namedSkills(text: string): string[] {
  const front = /^---\n([\s\S]*?)\n---/.exec(text)?.[1] ?? '';
  return [...(/^skills:\n((?: {2}- .*(?:\n|$))+)/m.exec(front)?.[1] ?? '').matchAll(/^ {2}- (.+)$/gm)].map((m) => (m[1] ?? '').trim());
}

function nowState(root: string, agent: AgentDef): ProjectCompare['agents'][number]['now'] {
  const text = currentFile(root, agent.slug);
  const now: ProjectCompare['agents'][number]['now'] = { skills: [], file_tokens: text === null ? null : aboutTokens(text), not_loaded: [] };
  for (const name of namedSkills(text ?? '')) {
    const dir = path.join(root, '.claude', 'skills', name);
    const file = path.join(dir, 'SKILL.md');
    if (!fs.existsSync(file)) now.not_loaded.push({ name, why: 'its file is not there' });
    else if (closedToAgents(file)) now.not_loaded.push({ name, why: 'closed to agents' });
    else now.skills.push({ name, tokens: skillTokens(dir) });
  }
  return now;
}

/** What an agent starts with; `dirs` has the folders of the skills that are not in the project yet. */
function state(ctx: RenderContext, agent: AgentDef, skills: AgentSkills, dirs: Map<string, string | null>): StartState {
  const here = (name: string) => path.join(ctx.project.root, '.claude', 'skills', name);
  return {
    skills: skills.start.map((s) => ({ name: s.name, tokens: skillTokens(dirs.has(s.name) ? dirs.get(s.name) : here(s.name)) })),
    file_tokens: aboutTokens(agentFile(ctx, agent).content),
  };
}

/** Compare one project; nothing is written, fetched or stored. */
export function compareProject(ctx: ProjectContext): ProjectCompare {
  const root = ctx.project.root;
  const update = renderContext(ctx, scanRepo(root));
  const after = afterInstall(ctx);
  const install: RenderContext = { ...update, installed: after.installed, lock: after.lock };
  const agents = update.agents.filter((a) => !agentTool(a.runtime));
  const folder = path.join(root, '.claude', 'skills');
  // Skills that ship with Deir are written by the update itself.
  const ships = shippedSkills(agents, ctx.company).filter((s) => !fs.existsSync(path.join(folder, s.name)));
  const shipped = new Map<string, string | null>(ships.map((s) => [s.name, s.dir]));
  const here = fs.existsSync(folder) ? fs.readdirSync(folder) : [];
  const now = here.reduce((n, name) => n + listedTokens(path.join(folder, name)), 0);
  const updated = now + ships.reduce((n, s) => n + listedTokens(s.dir), 0);
  const added = [...after.dirs].filter(([name]) => !here.includes(name));
  return {
    org: ctx.project.company,
    project: ctx.project.id,
    root,
    agents: agents.map((a) => {
      const next = agentSkills(a, update);
      return { role: a.role, name: a.name, now: nowState(root, a), update: state(update, a, next, shipped), install: state(install, a, agentSkills(a, install), new Map([...shipped, ...after.dirs])), undecided: next.undecided };
    }),
    skill_list: { now, update: updated, install: updated + added.reduce((n, [, dir]) => n + (dir ? listedTokens(dir) : 0), 0), unknown: added.filter(([, dir]) => !dir).length },
  };
}

const n = (x: number): string => x.toLocaleString('en-US');

function line(label: string, s: StartState): string {
  if (s.file_tokens === null) return `    ${label}  no agent file yet`;
  const total = s.file_tokens + s.skills.reduce((sum, k) => sum + (k.tokens ?? 0), 0);
  const unknown = s.skills.some((k) => k.tokens === null);
  const names = s.skills.map((k) => (k.tokens === null ? `${k.name} (not measured)` : `${k.name} ${n(k.tokens)}`)).join(', ') || 'no skill';
  return `    ${label}  about ${n(total)} tokens${unknown ? ' and what is not measured' : ''}: agent file ${n(s.file_tokens)}, ${names}`;
}

const same = (a: StartState, b: StartState): boolean => a.file_tokens === b.file_tokens && a.skills.map((s) => s.name).join() === b.skills.map((s) => s.name).join();

/** A project whose files could not be read: named, so that the others are still compared. */
export interface CompareProblem {
  org: string | null;
  project: string;
  root: string;
  error: string;
}

/** The comparison as text, one block per project. */
export function compareLines(all: (ProjectCompare | CompareProblem)[]): string[] {
  const lines: string[] = [];
  for (const p of all) {
    lines.push(`${p.org ? `${p.org}/` : ''}${p.project}`);
    if ('error' in p) {
      lines.push(`  could not be compared: ${p.error}`, `  in ${p.root}`, '');
      continue;
    }
    for (const a of p.agents) {
      lines.push(`  ${a.name} (${a.role})`);
      lines.push(line('now          ', a.now));
      for (const s of a.now.not_loaded) lines.push(`                   named but never loaded: ${s.name} (${s.why})`);
      lines.push(line('after update ', a.update));
      if (!same(a.update, a.install)) lines.push(line('after install', a.install));
      if (a.undecided.length) lines.push(`                   equally important, so none starts until you name them: ${a.undecided.join(', ')}`);
    }
    const l = p.skill_list;
    lines.push(`  The list of skills every session gets: about ${n(l.now)} tokens now, ${n(l.install)} after install${l.unknown ? ` (${l.unknown} more not measured)` : ''}.`, '');
  }
  lines.push(
    'Nothing was changed. "about": worked out from file sizes on this computer (bytes / 4), so real counts differ.',
    'Claude Code keeps about 1% of the context window for the list of skills (2,000 of 200,000 tokens) and shortens it beyond that. Your personal skills and plugins are not counted.',
    'After update: "deir sync" or Update on the Updates page. After install: with the missing skills installed too. "not measured": the skill was never downloaded here.',
  );
  return lines;
}
