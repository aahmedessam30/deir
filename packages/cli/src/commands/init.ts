// deir init / deir sync / deir stack: set up a project and render its runtimes.
import fs from 'node:fs';
import path from 'node:path';
import {
  allProjectRoots, allScopes, companyExists, createCompany, defaultLanes, deirHome, detectStack, emptyStack, ensureWorkspaceScope, eventStore, findProjectEntry,
  findProjectRoot, LAYER_LABELS, LAYERS, listCompanies, loadCompany, loadContext, loadLane, loadProject, lockCapabilities, mergeDetectedStack,
  mergeStack, orgOf, projectPaths, proposeStack, readLock, registerProject, resolveProjectPath, resolveStackId, RUNTIMES, saveProject,
  scopesOfProject, searchStacks, stackHasUi, stackIds, stackLine, stackPending, stackProblems, stackSkills, writeDeirGitignore,
  updateBackupsDir, writeProjectStack, clearGitExclude, loadScope, staffRoles, suggestStaff, trackedPicturesNote, type Layer, type Project, type RuntimeId, type Stack,
} from '@deir/core';
import { err, isAgentSession, out, outJson, parse, UsageError } from '../args.js';
import { planSync, syncProject, updateProject } from '../render.js';

/** Parse "frontend=react,inertia;backend=laravel". */
export function parseStackFlag(text: string): Partial<Stack> {
  const out: Partial<Stack> = {};
  for (const part of text.split(';').map((p) => p.trim()).filter(Boolean)) {
    const [layer, ids] = part.split('=');
    if (!layer || !(LAYERS as readonly string[]).includes(layer.trim())) throw new UsageError(`unknown layer in --stack: "${layer}"`);
    // Labels and aliases are accepted too ("Next.js", "postgresql"); unknown names are reported later.
    out[layer.trim() as keyof Stack] = (ids ?? '').split(',').map((s) => s.trim()).filter(Boolean).map((s) => resolveStackId(s) ?? s);
  }
  return out;
}

function parseRuntimes(list: string[]): RuntimeId[] {
  if (!list.length) return ['claude-code'];
  for (const r of list) if (!(RUNTIMES as readonly string[]).includes(r)) throw new UsageError(`unknown runtime "${r}" (runtimes: ${RUNTIMES.join(', ')})`);
  return list as RuntimeId[];
}

/** A full stack from a --stack flag (layers it leaves out are empty). */
export function stackFromFlag(text: string): Stack {
  return mergeStack(emptyStack(), parseStackFlag(text));
}

/**
 * deir init: create the company if needed, register the project, write .deir/, lock capabilities, render.
 * --new: a project with no code yet. No stack detection: the stack is declared (--stack) or left to the
 * architect, who proposes one for the human to approve in chat.
 * Without --company the project is standalone (no organization, the workspace roster and its own budget
 * only); re-running init keeps the project's organization. "deir project move" changes it.
 */
export function initCommand(argv: string[]): number {
  const a = parse(argv, {
    company: { type: 'string' },
    'company-name': { type: 'string' },
    template: { type: 'string' },
    project: { type: 'string' },
    name: { type: 'string' },
    repo: { type: 'string' },
    runtimes: { type: 'string' },
    stack: { type: 'string' },
    lane: { type: 'string' },
    new: { type: 'boolean' },
    'no-githooks': { type: 'boolean' },
    'force-githooks': { type: 'boolean' },
    'all-agents': { type: 'boolean' },
  });
  const home = deirHome();
  const root = a.str('repo') ? resolveProjectPath(a.str('repo') ?? '') : process.cwd();
  if (!fs.existsSync(root)) throw new UsageError(`--repo ${root} does not exist`);
  const existing = findProjectRoot(root) === root;
  const previous = existing ? loadProject(root) : null;
  const id = a.str('project') ?? previous?.id;
  if (!id) throw new UsageError('--project is required');
  // The organization: --company, else the one this project already has, else none (standalone).
  const given = a.str('company');
  if (previous && given && previous.company !== given) {
    throw new UsageError(`${id} belongs to ${previous.company ?? 'no organization (standalone)'}; move it with "deir project move ${id} --org ${given}" in your own terminal`);
  }
  const org: string | null = given ?? previous?.company ?? null;
  const featureLane = a.str('lane');
  if (featureLane) loadLane(featureLane);
  if (!previous) {
    const elsewhere = scopesOfProject(id, home).filter((s) => s !== org);
    if (elsewhere.length && !findProjectEntry(org, id, home)) {
      const where = elsewhere.map((s) => s ?? 'standalone').join(', ');
      throw new UsageError(`a project "${id}" is already registered (${where}); use that scope (--company), or "deir project move"`);
    }
  }

  if (org && !companyExists(org, home)) {
    createCompany(org, { ...(a.str('company-name') ? { name: a.str('company-name') } : {}), template: a.str('template') ?? 'software-company' }, home);
    out(`created company ${org} in ${path.join(home, 'companies', org)}`);
  } else if (org && a.str('template')) {
    const existing = loadCompany(org, home).template;
    if (existing !== a.str('template')) throw new UsageError(`company ${org} already uses template "${existing}"`);
  } else if (!org) {
    ensureWorkspaceScope(a.str('template') ? { template: a.str('template') ?? 'software-company' } : {}, home);
  }

  const isNew = a.bool('new') || previous?.status === 'new';
  const declared = a.str('stack') ? parseStackFlag(a.str('stack') ?? '') : {};
  // A new project has no code to detect: its stack is what was declared, or nothing yet.
  const stack = isNew ? mergeStack(previous?.stack ?? emptyStack(), declared) : mergeStack(detectStack(root), declared);
  const problems = stackProblems(stack);
  if (problems.length) throw new UsageError(`stack problems: ${problems.join('; ')}`);
  const pending = isNew && !stackIds(stack).length;

  const name = a.str('name') ?? previous?.name ?? id;
  // Staff: the agents the stack needs (same rules as "Add project"), unless --all-agents keeps the roster.
  const roster = loadScope(org, home, name);
  const staff = a.bool('all-agents') ? undefined : staffRoles(roster, stack, { isNew });
  const lanes = previous?.lanes ?? defaultLanes(featureLane ?? 'full');
  if (featureLane && previous) lanes.default_for.feature = featureLane;
  if (featureLane && !lanes.allowed.includes(featureLane)) lanes.allowed.push(featureLane);
  const config: Project = {
    ...(previous?.budget ? { budget: previous.budget } : {}),
    root,
    company: org,
    id,
    name,
    status: isNew ? 'new' : 'active',
    stack,
    ...(pending ? { stack_proposed_by: 'architect' as const } : {}),
    has_ui: stackHasUi(stack),
    lanes,
    runtimes: parseRuntimes(a.list('runtimes')),
    ...(staff ? { agents: staff } : {}),
  };
  saveProject(config);
  const p = projectPaths(root);
  for (const d of [p.features, p.releases]) fs.mkdirSync(d, { recursive: true });
  writeDeirGitignore(root);
  registerProject(org, { id, name, path: root, ...(isNew ? { status: 'new' as const } : {}) }, home);

  const ctx = loadContext(root, home);
  if (!Object.keys(readLock(root).capabilities).length) lockCapabilities(ctx.project, ctx.company, home);
  const { lines } = syncProject(ctx, { githooks: !a.bool('no-githooks'), forceGithooks: a.bool('force-githooks') });
  eventStore(root).append({ type: existing ? 'project.reinit' : 'project.init', actor: 'human:cli', data: { company: org, project: id } });
  out(
    `${existing ? 'updated' : 'initialized'} ${org ? `${org}/${id}` : `${id} (standalone: no organization)`} in ${root}${isNew ? ' (new project, no code yet)' : ''}`,
    `stack: ${pending ? 'not chosen yet: the architect proposes one, you approve it in chat' : stackLine(stack)}`,
    staffLine(roster, stack, isNew, staff),
    ...lines,
    'Next: open Claude Code in this folder and type /feature "<title>".',
  );
  return 0;
}

/** deir sync: re-render the runtimes (after a roster, template or capability change) and the git hooks. */
export async function syncCommand(argv: string[]): Promise<number> {
  const a = parse(argv, { repo: { type: 'string' }, 'no-githooks': { type: 'boolean' }, 'force-githooks': { type: 'boolean' }, 'git-exclude': { type: 'boolean' }, 'no-git-exclude': { type: 'boolean' }, all: { type: 'boolean' }, org: { type: 'string' }, 'dry-run': { type: 'boolean' } });
  if (a.bool('all') || a.str('org') || a.bool('dry-run')) return syncMany(a.str('org'), a.bool('all') || !!a.str('org') ? null : path.resolve(a.str('repo') ?? process.cwd()), a.bool('dry-run'));
  let ctx = loadContext(path.resolve(a.str('repo') ?? process.cwd()));
  // --git-exclude: a team repo; Deir's files are listed in .git/info/exclude from now on (--no-git-exclude stops it).
  if (a.bool('git-exclude') || a.bool('no-git-exclude')) {
    const on = a.bool('git-exclude');
    const next = { ...ctx.project };
    if (on) next.git_exclude = true;
    else delete next.git_exclude;
    saveProject(next);
    if (!on) clearGitExclude(ctx.project.root);
    ctx = loadContext(ctx.project.root, ctx.home);
  }
  const { lines } = syncProject(ctx, { githooks: !a.bool('no-githooks'), forceGithooks: a.bool('force-githooks') });
  out(...lines);
  return 0;
}

/**
 * deir sync --all | --org <id> [--dry-run]: bring every project on this machine (or one organization's) up to
 * date, copying the files that change aside first. --dry-run, also for one project, only says what would change.
 */
async function syncMany(org: string | undefined, one: string | null, dry: boolean): Promise<number> {
  if (!dry && isAgentSession()) {
    err('deir sync --all changes other projects: that is the human\'s to run, from their own terminal. Agents may use --dry-run.');
    return 3;
  }
  const home = deirHome();
  if (org && !companyExists(org, home)) {
    err(`no organization ${org}`);
    return 1;
  }
  const roots = one ? [one] : allProjectRoots(home, org ? [org] : allScopes(home, listCompanies(home))).map(({ entry }) => entry.local_path ?? entry.path);
  let changed = 0;
  let failed = 0;
  for (const root of roots) {
    try {
      const ctx = loadContext(root, home);
      const label = `${orgOf(ctx.company) ?? 'standalone'}/${ctx.project.id}`;
      const changes = dry ? planSync(ctx) : ((await updateProject(root, home))?.changes ?? []);
      if (changes.length) changed++;
      out(changes.length ? `${label}: ${changes.length} ${changes.length === 1 ? 'file' : 'files'} ${dry ? 'would change' : 'brought up to date'}` : `${label}: up to date`);
      if (dry) out(...changes.map((c) => `  ${c.kind.padEnd(6)} ${c.path}`));
      const pictures = trackedPicturesNote(root);
      if (pictures.length) out(...pictures);
    } catch (e) {
      failed++;
      err(`${root}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  out(`${roots.length} ${roots.length === 1 ? 'project' : 'projects'}: ${changed} ${dry ? 'to update' : 'updated'}${failed ? `, ${failed} failed` : ''}`);
  if (changed && !dry) out(`The files as they were are in ${updateBackupsDir(home)}.`, 'Close and reopen the Claude Code sessions of these projects, so they load the new agents.');
  return failed ? 1 : 0;
}

function refuseAgents(what: string): boolean {
  if (!isAgentSession()) return false;
  err(`deir ${what} is the human's decision; run it from your own terminal. Agents use "deir stack propose".`);
  return true;
}

/**
 * deir stack detect [--merge] | set --stack | propose --stack [--note] | catalog [--layer] [--json]
 * - detect: print the stack found in a folder; --merge adds it to the project's stack (after scaffolding).
 * - set: write a stack into project.yaml directly (a human at a terminal).
 * - propose: the architect's proposal for a new project; asks the human for a "stack" approval.
 * - catalog: every stack id of data/stacks.yaml, by layer.
 */
export function stackCommand(argv: string[]): number {
  const [sub, ...rest] = argv;
  const a = parse(rest, {
    repo: { type: 'string' }, json: { type: 'boolean' }, merge: { type: 'boolean' }, stack: { type: 'string' }, note: { type: 'string' }, by: { type: 'string' },
    layer: { type: 'string' }, q: { type: 'string' }, popular: { type: 'boolean' },
  });
  const repo = a.str('repo') ? resolveProjectPath(a.str('repo') ?? '') : process.cwd();
  if (sub === 'detect') {
    if (a.bool('merge')) {
      const ctx = loadContext(repo);
      const r = mergeDetectedStack(ctx.project.root);
      if (r.project.status === 'active' && ctx.project.status === 'new') registerProject(orgOf(ctx.company), { id: ctx.project.id, status: 'active' }, ctx.home);
      if (a.bool('json')) outJson(r);
      else out(`detected: ${stackLine(r.detected)}`, `project stack: ${stackLine(r.after)}${r.project.status === 'active' && ctx.project.status === 'new' ? ' (the project is now active)' : ''}`);
      syncProject(loadContext(ctx.project.root), { githooks: false });
      return 0;
    }
    const stack = detectStack(repo);
    if (a.bool('json')) out(JSON.stringify(stack, null, 2));
    else out(stackLine(stack));
    return 0;
  }
  if (sub === 'set') {
    if (refuseAgents('stack set')) return 3;
    const ctx = loadContext(repo);
    const project = writeProjectStack(ctx.project.root, stackFromFlag(a.need('stack')));
    eventStore(project.root).append({ type: 'stack.set', actor: 'human:cli', data: { stack: project.stack } });
    syncProject(loadContext(project.root), { githooks: false });
    out(`stack of ${project.id}: ${stackLine(project.stack)}`);
    return 0;
  }
  if (sub === 'propose') {
    const ctx = loadContext(repo);
    if (!stackPending(ctx.project) && ctx.project.status !== 'new') err(`note: ${ctx.project.id} already has a stack (${stackLine(ctx.project.stack)}); the approval would replace it.`);
    const ap = proposeStack(ctx, stackFromFlag(a.need('stack')), a.str('by') ?? 'architect', a.str('note') ?? '');
    if (a.bool('json')) outJson(ap);
    else out(`approval ${ap.id} requested: ${ap.title}`, 'Now ask the human in the conversation; on approval deir writes the stack into the project config.');
    return 0;
  }
  if (sub === 'catalog') {
    const layer = a.str('layer');
    if (layer && !(LAYERS as readonly string[]).includes(layer)) throw new UsageError(`--layer must be one of ${LAYERS.join(', ')}`);
    const q = a.str('q') ?? a.positionals[0] ?? '';
    const found = searchStacks(q, { ...(layer ? { layer: layer as Layer } : {}), popular: a.bool('popular') });
    const grouped = LAYERS.filter((l) => !layer || l === layer)
      .map((l) => ({
        layer: l,
        label: LAYER_LABELS[l],
        stacks: found.filter((st) => st.layer === l).map((st) => ({ id: st.id, label: st.label, icon: st.icon, popular: st.popular, skills_from: stackSkills(st.id).from })),
      }))
      .filter((g) => !(q || a.bool('popular')) || g.stacks.length);
    if (a.bool('json')) outJson(grouped);
    else if (!grouped.some((g) => g.stacks.length)) out(`no stack matches "${q}"`);
    else out(...grouped.map((g) => `${g.layer}: ${g.stacks.map((st) => (q ? `${st.id} (${st.label})` : st.id)).join(', ')}`));
    return 0;
  }
  throw new UsageError('usage: deir stack detect [--merge] [--repo <path>] [--json] | set --stack "<layer=ids;...>" | propose --stack "<layer=ids;...>" [--note <text>] | catalog [<search>] [--layer <layer>] [--popular] [--json]');
}

/** One line on who works on the project: staffed agents, and the ones left out with the reason. */
function staffLine(roster: ReturnType<typeof loadScope>, stack: Stack, isNew: boolean, staff: string[] | undefined): string {
  const all = suggestStaff(roster, stack, { isNew });
  if (!staff) return `staff: the whole roster (${all.filter((s) => s.enabled).length} agents, --all-agents)`;
  const on = all.filter((s) => staff.includes(s.role));
  const off = all.filter((s) => s.enabled && !s.suggested && !staff.includes(s.role));
  return `staff: ${on.map((s) => s.name).join(', ')}${off.length ? `; not needed here: ${off.map((s) => `${s.name} (${s.reason})`).join(', ')}` : ''}`;
}
