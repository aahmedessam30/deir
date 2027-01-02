// What an agent starts with (Claude Code's `skills:` field in its agent file, at most MAX_PRELOADED_SKILLS) and
// what it has on call. The order: the skills a person chose, the project's conventions, the project's own skills
// for the agent's areas, then the role's list in skill-order.yaml. The role's essential skill keeps a place
// whatever the project has; only a person's choice leaves it out. Skills that are equally important for the last
// place are never picked by their name: they stay on call and are reported.
import fs from 'node:fs';
import path from 'node:path';
import { memberId, readLock, resolveAll, type ResolvedCapability } from './capabilities.js';
import { orgOf, templateDir } from './company.js';
import type { ProjectContext } from './project.js';
import { conventionsFor, firstSentence, frontMatter, readRepoSkills, repoSkillsFor, unplacedSkills, type RepoScan, type RepoSkill } from './repo-skills.js';
import { chosenSkills, skillSource } from './skill-choices.js';
import { heldSkills, readInstallProblems, type InstallProblem } from './skill-problems.js';
import { loadSkillOrder, rankInArea, type SkillOrder } from './skill-order.js';
import { askedFor, readInstalled, wantedNames, type InstallRecord } from './skills-install.js';
import { readText } from './util/fs.js';
import type { AgentDef, CapabilityLock, Company, Project } from './types.js';

/** Most skills preloaded into one agent: each one's full text is loaded every time the agent starts. */
export const MAX_PRELOADED_SKILLS = 3;

/** What the choice reads: the project's resolved capabilities, the lock, the repo's skills and the installed ones. */
export interface PreloadSource {
  company: Company;
  project: Project;
  capabilities: ResolvedCapability[];
  lock: CapabilityLock;
  repo?: RepoScan;
  /** Installed records, with only the skill folders still on disk that an agent may use (installedForAgents). */
  installed?: InstallRecord[];
  /** What the last installs left out: never named as something that will load. */
  problems?: Record<string, InstallProblem>;
}

/** One skill an agent loads from the start or has on call. */
export interface PreloadEntry {
  name: string;
  capability: string;
  /** The catalog source, "Deir" for a skill that ships with it, or undefined for the repo's own skill. */
  source?: string;
  /** The pinned commit (the installed one when installed). */
  ref?: string;
  /** In .claude/skills and allowed now; otherwise it loads once installed. */
  ready: boolean;
  /** Bound by hand from a folder of the repo. */
  bound?: true;
}

/** A skill on call, with when to read it. */
export interface OnCallEntry extends PreloadEntry {
  when: string;
}

export interface AgentSkills {
  start: PreloadEntry[];
  on_call: OnCallEntry[];
  /** The project's skills that are equally important for a place that is left: a person orders them. */
  undecided: string[];
}

/** True when a skill's file closes it to agents (only a person can run it). */
export function closedToAgents(file: string): boolean {
  return frontMatter(readText(file))['disable-model-invocation'] === 'true';
}

/** What is installed in a repo, with only the skills still on disk that an agent may use. */
export function installedForAgents(root: string): InstallRecord[] {
  const usable = (p: string) => {
    const file = path.join(root, ...p.split('/'), 'SKILL.md');
    return fs.existsSync(file) && !closedToAgents(file);
  };
  return Object.values(readInstalled(root)).map((r) => ({ ...r, skills: r.skills.filter((s) => usable(s.path)) }));
}

/** A project's preload source, read from its files. */
export function preloadSource(ctx: ProjectContext, repo: RepoScan = readRepoSkills(ctx.project.root)): PreloadSource {
  const root = ctx.project.root;
  return {
    company: ctx.company,
    project: ctx.project,
    capabilities: resolveAll(ctx.project, ctx.company, ctx.home),
    lock: readLock(root),
    repo,
    installed: installedForAgents(root),
    problems: readInstallProblems(ctx.home, orgOf(ctx.company), ctx.project.id),
  };
}

const RTL_LANGUAGES = new Set(['ar', 'arc', 'ckb', 'dv', 'fa', 'he', 'ps', 'sd', 'ug', 'ur', 'yi']);

/** Whether a language of the project's screens (its own list, else the organization's) is written right to left. */
export function hasRtlUi(project: Pick<Project, 'languages'>, company: Pick<Company, 'languages'>): boolean {
  return (project.languages?.ui ?? company.languages.ui).some((l) => RTL_LANGUAGES.has(l.toLowerCase().split(/[-_]/)[0] ?? ''));
}

/** Skills that ship with Deir (the template's skills/ folder), by the agents that start with them or have them on call. */
export function shippedSkills(agents: Pick<AgentDef, 'role'>[], company: Pick<Company, 'template'>): { name: string; dir: string }[] {
  const { roles } = loadSkillOrder(company.template);
  const names = new Set(agents.flatMap((a) => [...(roles[a.role]?.start ?? []).flatMap((p) => p.skill ?? []), ...(roles[a.role]?.on_call ?? [])]));
  return [...names].map((name) => ({ name, dir: path.join(templateDir(company.template), 'skills', name) })).filter((s) => fs.existsSync(path.join(s.dir, 'SKILL.md')));
}

/** The catalog's skills of one area for this project, in its order: the usable ones, and with `pending` the others too. */
function catalogEntries(cap: string, src: PreloadSource, pending: boolean): { all: PreloadEntry[]; chosen: PreloadEntry[] } {
  const wanted = (e: PreloadEntry) => !src.project.skills_declined?.includes(e.name);
  const all: PreloadEntry[] = [];
  const chosen: PreloadEntry[] = [];
  const r = src.capabilities.find((c) => c.id === cap);
  if (!r) return { all, chosen };
  const locked = src.lock.capabilities[cap]?.skills ?? [];
  for (const m of r.binding.skills) {
    const from = all.length;
    const l = locked.find((x) => memberId(x) === memberId(m) && (x.ref ?? '') === (m.ref ?? '') && (x.path ?? '') === (m.path ?? ''));
    if (l && (l.review === 'rejected' || l.scan.status === 'flagged')) continue;
    const rec = src.installed?.find((i) => i.id === memberId(m));
    const base = { capability: cap, ...(m.source ? { source: m.source } : {}) };
    if (m.path) {
      const file = path.join(src.project.root, ...m.path.split(/[\\/]/), 'SKILL.md');
      if (l?.review === 'approved' && fs.existsSync(file) && !closedToAgents(file)) {
        all.push({ capability: cap, name: frontMatter(readText(file)).name || path.basename(m.path), ready: m.path.replace(/\\/g, '/').startsWith('.claude/skills/'), bound: true });
      }
    } else if (l?.review === 'approved') {
      // A skill the scan flagged is installed only when a person allowed it, so it loads like the others.
      for (const s of askedFor(m.skill, rec?.skills ?? [], r.chosen?.includes(memberId(m)))) all.push({ ...base, name: s.name, ref: s.commit ?? (rec?.commit || m.ref), ready: true });
    }
    if (pending && !m.path) {
      const held = heldSkills({ id: memberId(m), ...(m.ref && m.ref !== 'to-pin' ? { ref: m.ref } : {}) }, src.problems ?? {});
      for (const name of wantedNames(m.skill)) {
        if (held.some((h) => h.name === name)) continue;
        const folder = rec?.skills.find((s) => s.asked === name)?.name ?? name;
        if (!all.some((e) => e.name === folder)) all.push({ ...base, name, ...(m.ref && m.ref !== 'to-pin' ? { ref: m.ref } : {}), ready: false });
      }
    }
    // Bound by a person, or an optional area a person switched on here: their choice.
    if (r.chosen?.includes(memberId(m)) || src.project.optional_capabilities?.includes(cap)) chosen.push(...all.slice(from));
  }
  return { all: all.filter(wanted), chosen: chosen.filter(wanted) };
}

/**
 * The project's skills for the agent's areas, by importance: the agent's areas in their order, then the rank of
 * the skill's words there. A group that does not fit in the places left is not split by name: it is undecided.
 */
function projectPicks(byArea: { area: string; skills: PreloadEntry[] }[], places: number, order: SkillOrder): { picks: PreloadEntry[]; undecided: string[] } {
  const picks: PreloadEntry[] = [];
  for (const { area, skills } of byArea) {
    const left = skills.filter((s) => !picks.some((p) => p.name === s.name));
    for (const rank of [...new Set(left.map((s) => rankInArea(s.name, area, order)))].sort((a, b) => a - b)) {
      if (picks.length >= places) return { picks, undecided: [] };
      const group = left.filter((s) => rankInArea(s.name, area, order) === rank);
      if (picks.length + group.length > places) return { picks, undecided: group.map((s) => s.name) };
      picks.push(...group);
    }
  }
  return { picks, undecided: [] };
}

/**
 * What an agent starts with and has on call. Only usable skills: the repo's own, and catalog skills Deir installed
 * whose review is approved. With `pending`, skills that would load once installed are kept too (ready: false);
 * rejected skills, ones closed to agents, and ones the scan stopped that no person allowed in, never are.
 */
export function agentSkills(agent: Pick<AgentDef, 'role' | 'department' | 'capabilities' | 'startSkills'>, src: PreloadSource, opts: { pending?: boolean } = {}): AgentSkills {
  const order = loadSkillOrder(src.company.template);
  const pending = opts.pending === true;
  const repoSkills = (src.repo?.skills ?? []).filter((s) => s.kind === 'skill' && !s.closed);
  const ownNames = new Set((src.repo?.skills ?? []).filter((s) => s.kind === 'skill').map((s) => s.name));
  const ownEntry = (s: RepoSkill, capability = s.areas[0] ?? ''): PreloadEntry => ({ name: s.name, capability, ready: s.path.startsWith('.claude/skills/') });
  const ownNamed = (names: string[], capability?: string) => names.flatMap((n) => repoSkills.filter((s) => s.name === n).map((s) => ownEntry(s, capability)));

  const areas = agent.capabilities.map((area) => {
    const own = src.repo ? ownNamed(repoSkillsFor(src.project, src.repo, area, src.company), area) : [];
    const ownOnly = own.length > 0 && skillSource(src.project, src.company, area) === 'repo';
    const { all, chosen } = ownOnly ? { all: [], chosen: [] } : catalogEntries(area, src, pending);
    // Same name: only the project's own.
    const notOwn = (e: PreloadEntry) => e.bound || !ownNames.has(e.name);
    return { area, own, catalog: all.filter(notOwn), chosen: chosen.filter(notOwn) };
  });
  const shipped = shippedSkills([agent], src.company)
    .filter((s) => !ownNames.has(s.name) && !src.project.skills_declined?.includes(s.name))
    .map((s): PreloadEntry => ({ name: s.name, capability: agent.capabilities[0] ?? '', source: 'Deir', ready: true }));
  const catalog = areas.flatMap((a) => a.catalog);
  const find = (name: string): PreloadEntry | undefined => ownNamed([name])[0] ?? catalog.find((e) => e.name === name) ?? shipped.find((e) => e.name === name);
  /** A person may choose any skill that is there, of any area. */
  const anywhere = (name: string): PreloadEntry[] => {
    const e = find(name);
    if (e) return [e];
    for (const c of src.capabilities) {
      const other = catalogEntries(c.id, src, pending).all.find((x) => x.name === name);
      if (other) return [other];
    }
    return pending ? [{ name, capability: '', ready: false }] : [];
  };

  const start: PreloadEntry[] = [];
  const role = order.roles[agent.role];
  const chosen = chosenSkills(agent, src.project, src.company).flatMap(anywhere);
  const essential = chosen.length || !role?.essential ? undefined : find(role.essential);
  const usable = (e: PreloadEntry) => pending || e.ready;
  /** Places left for skills other than the essential one. */
  const places = () => MAX_PRELOADED_SKILLS - start.length - (essential && usable(essential) && !start.some((s) => s.name === essential.name) ? 1 : 0);
  const add = (e: PreloadEntry | undefined): void => {
    if (!e || !usable(e) || start.some((s) => s.name === e.name)) return;
    if (places() > 0 || (e.name === essential?.name && start.length < MAX_PRELOADED_SKILLS)) start.push(e);
  };

  chosen.forEach(add);
  // Areas take turns, so a pack of five skills does not push out the other choices; the ones switched on here go first.
  const on = (a: { area: string }) => (src.project.optional_capabilities?.includes(a.area) ? 0 : 1);
  inTurn([...areas].sort((a, b) => on(a) - on(b)).map((a) => a.chosen)).forEach(add);

  const undecided: string[] = [];
  const conventions = src.repo ? ownNamed(conventionsFor(agent, src.repo)) : [];
  // One conventions skill starts: the one of the agent's own area, else the general one. All are named in its file.
  const nearest = conventions.filter((e) => e.capability);
  const rules = (nearest.length ? nearest : conventions).filter(usable);
  if (rules.length === 1) add(rules[0]);
  else if (rules.length && places() > 0) undecided.push(...rules.map((e) => e.name));
  const free = (skills: PreloadEntry[]) => skills.filter((e) => usable(e) && !start.some((s) => s.name === e.name));
  const own = projectPicks(areas.map((a) => ({ area: a.area, skills: free(a.own) })), places(), order);
  own.picks.forEach(add);
  undecided.push(...own.undecided);

  if (role) {
    const taken = new Set<string>();
    for (const s of role.start) {
      if (s.when === 'rtl_ui' && !hasRtlUi(src.project, src.company)) continue;
      const e = s.skill ? find(s.skill) : areas.find((a) => a.area === s.area)?.catalog.find((x) => usable(x) && !taken.has(x.name) && !start.some((y) => y.name === x.name));
      if (e) taken.add(e.name);
      add(e);
    }
  } else {
    inTurn(areas.map((a) => a.catalog.filter(usable))).forEach(add);
  }

  const unplaced = src.repo && order.unplaced.includes(agent.role) ? ownNamed(unplacedSkills(src.repo)) : [];
  const rest = [...conventions, ...areas.flatMap((a) => a.own), ...unplaced, ...catalog, ...shipped];
  const on_call: OnCallEntry[] = [];
  for (const e of rest) {
    if ([...start, ...on_call].some((s) => s.name === e.name) || (!pending && !e.ready && e.source)) continue;
    on_call.push({ ...e, when: whenToRead(e, src, order) });
  }
  return { start, on_call, undecided };
}

/** The first of each list, then the second of each, and so on. */
function inTurn(lists: PreloadEntry[][]): PreloadEntry[] {
  return Array.from({ length: Math.max(0, ...lists.map((l) => l.length)) }, (_, i) => lists.flatMap((l) => l[i] ?? [])).flat();
}

/** When to read a skill: the order file's words for a catalog skill, else the first sentence of its description. */
function whenToRead(e: PreloadEntry, src: PreloadSource, order: SkillOrder): string {
  if (!e.source) return src.repo?.skills.find((s) => s.name === e.name && s.kind === 'skill')?.description ?? '';
  const known = order.when[e.name];
  if (known) return known;
  const file = src.installed?.flatMap((r) => r.skills).find((s) => s.name === e.name)?.path;
  return file ? firstSentence(frontMatter(readText(path.resolve(src.project.root, file, 'SKILL.md'))).description ?? '') : '';
}

/** The skills an agent starts with (see agentSkills). */
export function preloadPlan(agent: Parameters<typeof agentSkills>[0], src: PreloadSource, opts: { pending?: boolean } = {}): PreloadEntry[] {
  return agentSkills(agent, src, opts).start;
}
