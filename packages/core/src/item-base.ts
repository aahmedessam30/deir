// Where the change of a work item starts: the branch its branch was made from, and the commit. The reviewers
// read "git diff <commit>" of it, so they review this item's change and nothing else, whatever the project's
// main branch is. Deir writes it down as soon as the work has a branch ("deir session start", a handoff, a file
// written), because git's own record (the branch log) stays in one clone and is dropped after a while.
import fs from 'node:fs';
import path from 'node:path';
import { hasFeature, listFeatures, loadFeature, updateFeature } from './features.js';
import { git as anyGit, gitOutput as anyGitOutput, isGitRepo, plainGitEnv } from './git.js';
import { mainCloneOf } from './git-worktree.js';
import { realPath } from './ospath.js';
import { projectGuard } from './project.js';
import { prBases } from './repo-skills.js';
import { listWorktrees, worktreeFor } from './sessions.js';
import { isDeirMade } from './session-board.js';
import type { FeatureStatus, ItemBase, Project } from './types.js';
import { nowIso, readText } from './util/fs.js';

/** Thrown when the start of an item's change is not known, or nothing changed since: never review a guess. */
export class ItemBaseError extends Error {}

const MAIN_TYPE = ['main', 'master', 'develop', 'dev'];

/** What a reviewer reads: the commit to compare with, what changed since, and the files git does not know yet. */
export interface ItemChange {
  feature: string;
  base: ItemBase;
  /** The commit to compare with: the start, or a later point when the branch took its base in since. */
  commit: string;
  /** The folder the change is in. */
  cwd: string;
  changed: string[];
  untracked: string[];
  notes: string[];
}

const git = (cwd: string, args: string[]) => anyGit(cwd, args, plainGitEnv());
const gitOutput = (cwd: string, args: string[]) => anyGitOutput(cwd, args, plainGitEnv());
const run = (cwd: string, args: string[]): string => {
  const r = git(cwd, args);
  return r.status === 0 ? r.stdout : '';
};
const headOf = (cwd: string) => run(cwd, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
const commitOf = (cwd: string, ref: string) => run(cwd, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
const plainBranch = (name: string) => name.replace(/^refs\/(?:heads\/|remotes\/)/, '').replace(/^origin\//, '');
/** The refs a branch name stands for here: the local branch, and origin's. */
const refsOf = (cwd: string, ...branches: string[]) => {
  const names = branches.flatMap((b) => [`refs/heads/${b}`, `refs/remotes/origin/${b}`]);
  const there = names.length ? run(cwd, ['for-each-ref', '--format=%(refname)', ...names]).split('\n') : [];
  return names.filter((n) => there.includes(n));
};
const isAncestor = (cwd: string, a: string, b: string) => a === b || git(cwd, ['merge-base', '--is-ancestor', a, b]).status === 0;

/** The folder an item is worked on in: its worktree, else the folder asked from when it is of this repo, else the clone. */
function placeOf(root: string, slug: string, from: string): string {
  const here = worktreeFor(root, from);
  if (here?.feature === slug) return here.path;
  const wt = listWorktrees(root).find((w) => w.feature === slug && fs.existsSync(w.path));
  if (wt) return wt.path;
  const main = mainCloneOf(from);
  return main && realPath(main) === realPath(root) ? run(from, ['rev-parse', '--show-toplevel']) || from : root;
}

/** The branches work goes back to: a change made on one of them has no start of its own. */
function mainBranches(project: Project, cwd: string): string[] {
  const remote = plainBranch(run(cwd, ['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD']));
  return [...new Set([...MAIN_TYPE, ...projectGuard(project).protectedBranches, ...(remote ? [remote] : [])])];
}

/** The project's own base branch: the one its flow names for PRs, or the only main-type branch there is. */
function projectBases(project: Project, cwd: string, head: string): string[] {
  const there = (names: string[]) => {
    const refs = refsOf(cwd, ...names).map(plainBranch);
    return names.filter((b) => refs.includes(b));
  };
  const named = there(prBases(project.root));
  const all = named.length ? named : there(mainBranches(project, cwd));
  return all.filter((b) => b !== head);
}

/** The start of a branch from git's log of it, or null when git cannot say. `since` is when the branch was made. */
function fromLog(cwd: string, head: string): { branch?: string; commit: string; since: number } | null {
  const log = run(cwd, ['reflog', 'show', '--date=unix', '--format=%H%x1f%gd%x1f%gs', `refs/heads/${head}`, '--']);
  const [commit, at, what] = (log.split('\n').at(-1) ?? '').split('\x1f');
  const from = /^branch: Created from (.+)$/.exec(what ?? '')?.[1];
  // A branch fetched from the remote starts here where it was fetched, not where the work started.
  if (!commit || !from || (plainBranch(from) === head && from !== head)) return null;
  let branch = from;
  if (from === 'HEAD') {
    const moves = run(cwd, ['reflog', 'show', '--format=%gs', 'HEAD', '--']).split('\n');
    branch = moves.map((l) => /^checkout: moving from (\S+) to (\S+)$/.exec(l)).filter((m) => m?.[2] === head).at(-1)?.[1] ?? '';
  }
  branch = plainBranch(branch);
  const since = Number(/@\{(\d+)/.exec(at ?? '')?.[1] ?? 0);
  return { ...(branch && branch !== head && refsOf(cwd, branch).length ? { branch } : {}), commit, since };
}

/** Another item whose work is on this branch. */
function ownerOf(root: string, slug: string, head: string): string | undefined {
  return listFeatures(root).find((f) => {
    if (f === slug) return false;
    const s = loadFeature(root, f);
    return s.branch === head || s.base?.head === head;
  });
}

const store = (root: string, slug: string, base: ItemBase): ItemBase => updateFeature(root, slug, (s) => void (s.base = base)).base!;

/** Write down where a branch Deir just made starts ("deir session start"). */
export function recordNewBranch(root: string, slug: string, cwd: string, from: string | undefined): void {
  const commit = commitOf(cwd, 'HEAD');
  const head = headOf(cwd);
  const branch = from ? plainBranch(from) : '';
  if (commit && head) store(root, slug, { ...(branch && refsOf(cwd, branch).length ? { branch } : {}), commit, head, how: 'session', at: nowIso() });
}

/** The branch checked out in a folder, to pass to recordNewBranch. */
export const currentBranch = (cwd: string): string | undefined => headOf(cwd) || undefined;

/**
 * Write down where the item's branch starts, as soon as it has one. It says nothing when git cannot tell (the
 * review asks then), and never throws: a handoff or a file written does not wait for it.
 */
export function recordItemBase(project: Project, slug: string, from: string = process.cwd()): void {
  try {
    const root = project.root;
    if (!hasFeature(root, slug)) return;
    const cwd = placeOf(root, slug, from);
    const head = headOf(cwd);
    const had = loadFeature(root, slug).base;
    if (!head || had?.head === head || mainBranches(project, cwd).includes(head) || ownerOf(root, slug, head)) return;
    const log = fromLog(cwd, head);
    if (!log) return;
    // Another branch than the one written down: the item's work moved there only when that branch is newer, or it is the item's own.
    if (had && head !== loadFeature(root, slug).branch && log.since < Math.floor(Date.parse(had.at) / 1000)) return;
    store(root, slug, { ...(log.branch ? { branch: log.branch } : {}), commit: log.commit, head, how: 'log', at: nowIso() });
  } catch {
    // the review says what is missing
  }
}

/** Name the base by hand: a branch (or a commit). The change starts where the work left it. */
export function setItemBase(project: Project, slug: string, ref: string, from: string = process.cwd()): ItemBase {
  const cwd = placeOf(project.root, slug, from);
  const head = headOf(cwd);
  const branch = plainBranch(ref);
  if (branch === head) throw new ItemBaseError(`"${ref}" is the branch the work is on: name the one it was made from, or the commit before the work`);
  const refs = refsOf(cwd, branch);
  const points = (refs.length ? refs : [ref]).map((r) => run(cwd, ['merge-base', 'HEAD', r])).filter(Boolean);
  if (ref.startsWith('-') || !points.length) throw new ItemBaseError(`no branch or commit "${ref}" that this work was made from, in ${cwd}`);
  const base = store(project.root, slug, { ...(refs.length ? { branch } : {}), commit: latest(cwd, points), head, how: 'set', at: nowIso() });
  // The human's answer: the reviews that stopped for it go on (review-change.ts).
  updateFeature(project.root, slug, (s) => void delete s.refused);
  return base;
}

/** The last of some commits of one line of history. */
const latest = (cwd: string, commits: string[]) => commits.reduce((a, b) => (isAncestor(cwd, a, b) ? b : a));

function ask(slug: string, why: string): never {
  throw new ItemBaseError(`${why} Do not guess: ask the human which branch this work was made from, then run "deir feature base ${slug} --set <branch>" (or a commit).`);
}

/** The base of an item: what is written down, else what git's log says, else the project's own base branch. */
function baseOf(project: Project, status: FeatureStatus, cwd: string, head: string, tip = 'HEAD'): ItemBase {
  const { slug } = status;
  const base = status.base;
  if (base) {
    // The branch may have a new name; one that is still there under the old name is not what is checked out here.
    if (base.head === head || !base.head || !refsOf(cwd, base.head).length) return base;
    throw new ItemBaseError(`the work of ${slug} is on the branch ${base.head}, and ${cwd} is on ${head || 'no branch'}: run this where ${base.head} is checked out, or name the base of this branch with "deir feature base ${slug} --set <branch>".`);
  }
  const owner = head ? ownerOf(project.root, slug, head) : undefined;
  if (owner) ask(slug, `The branch ${head} holds the work of ${owner} too.`);
  if (mainBranches(project, cwd).includes(head)) {
    throw new ItemBaseError(`Deir does not know where the work of ${slug} started: it is on ${head} itself. Do not guess: ask the human which commit was the last one before this work, then run "deir feature base ${slug} --set <commit>" (or, when the work is on a branch, go there and use --set <branch>).`);
  }
  const bases = projectBases(project, cwd, head);
  if (bases.length !== 1) ask(slug, `Deir does not know where the work of ${slug} started${bases.length ? `: it could be ${bases.join(' or ')}` : ''}.`);
  const points = refsOf(cwd, bases[0]!).map((r) => run(cwd, ['merge-base', tip, r])).filter(Boolean);
  if (!points.length) ask(slug, `The work of ${slug} shares no commit with ${bases[0]}.`);
  return store(project.root, slug, { branch: bases[0]!, commit: latest(cwd, points), head, how: 'project', at: nowIso() });
}

const lines = (s: string | null) => (s ?? '').split('\0').filter(Boolean);

/** The start of the work at `tip`, when it is still in its history, and the points where it meets its base branches now. */
function pointsOf(project: Project, base: ItemBase, cwd: string, head: string, tip: string) {
  const own = projectBases(project, cwd, head);
  const met = [...new Set([...(base.branch ? [base.branch] : []), ...(own.length === 1 ? own : [])])]
    .flatMap((b) => refsOf(cwd, b).map((ref) => ({ branch: b, ref, at: run(cwd, ['merge-base', tip, ref]) })))
    .filter((m) => m.at);
  const start = commitOf(cwd, base.commit) && isAncestor(cwd, base.commit, tip) ? [base.commit] : [];
  return { start, met };
}

const START_GONE = (slug: string) => `The commit the work of ${slug} started from is not in this clone.`;

/** An item's own change: from its start, or from where it last took its base in, to the files as they are now. */
export function itemChange(project: Project, slug: string, from: string = process.cwd()): ItemChange {
  const cwd = placeOf(project.root, slug, from);
  recordItemBase(project, slug, from);
  const head = headOf(cwd);
  const base = baseOf(project, loadFeature(project.root, slug), cwd, head);
  // The branch updated from its base since: what came in from there is not this item's change.
  const { start, met } = pointsOf(project, base, cwd, head, 'HEAD');
  if (!start.length && !met.length) ask(slug, START_GONE(slug));
  const commit = latest(cwd, [...start, ...met.map((m) => m.at)]);
  const beside = [...new Set(met.filter((m) => !isAncestor(cwd, m.at, commit)).map((m) => m.branch))];
  // An agent's settings changed meanwhile: the files Deir made for it, where a project commits them, are nobody's work.
  const deirs = (f: string) => isDeirMade(f) && (fs.existsSync(path.join(cwd, f)) ? readText(path.join(cwd, f)) : run(cwd, ['show', `${commit}:${f}`])).includes('<!-- generated by deir');
  const changed = lines(gitOutput(cwd, ['diff', '--name-only', '-z', commit])).filter((f) => !f.startsWith('.deir/') && !deirs(f));
  const untracked = lines(gitOutput(cwd, ['ls-files', '--others', '--exclude-standard', '-z'])).filter((f) => !f.startsWith('.deir/') && !isDeirMade(f));
  return { feature: slug, base, commit, cwd, changed, untracked, notes: beside.map((b) => `the branch took ${b} in as well: what came from there is in this diff and is not this item's change`) };
}

/** All the work of an item, for a check that must miss none of it (sensitive.ts). */
export interface ItemWork {
  /** The folder to run git in. */
  cwd: string;
  /** The branch to read when it is not checked out there; null: the files as they are in `cwd`. */
  tip: string | null;
  /** The commit the work starts at. */
  commit: string;
}

/**
 * All the work of an item, from the start itemChange uses, wherever it is asked from. Work that already went into its
 * base branch is still the item's work: only what came in from the base moves the start. Throws ItemBaseError when
 * the start is not known, or is gone.
 */
export function itemWork(project: Project, slug: string, from: string = process.cwd()): ItemWork {
  const cwd = placeOf(project.root, slug, from);
  recordItemBase(project, slug, from);
  const status = loadFeature(project.root, slug);
  const here = headOf(cwd);
  const branch = status.base?.head || status.branch;
  const tip = branch === here ? null : (refsOf(cwd, branch)[0] ?? null);
  const head = tip ? branch : here;
  const log = tip && !status.base && !ownerOf(project.root, slug, branch) ? fromLog(cwd, branch) : null;
  const base: ItemBase = log ? { ...(log.branch ? { branch: log.branch } : {}), commit: log.commit, head: branch, how: 'log', at: nowIso() } : baseOf(project, status, cwd, head, tip ?? 'HEAD');
  if (!commitOf(cwd, base.commit)) ask(slug, START_GONE(slug));
  const { start, met } = pointsOf(project, base, cwd, head, tip ?? 'HEAD');
  const end = commitOf(cwd, tip ?? 'HEAD');
  const made = run(cwd, ['reflog', 'show', '--format=%H %gs', `refs/heads/${head}`, '--']).split('\n').filter((l) => /^\S+ commit\b/.test(l)).map((l) => l.split(' ')[0]);
  // A commit made on this branch, or one its base only has through a merge, went out from here: it did not come in.
  const cameIn = (m: { ref: string; at: string }) =>
    m.at === base.commit || (m.at !== end && !made.includes(m.at) && run(cwd, ['rev-list', '--first-parent', m.ref, '--not', `${m.at}^@`]).split('\n').includes(m.at));
  const points = [...start, ...met.filter(cameIn).map((m) => m.at)];
  if (!points.length) ask(slug, START_GONE(slug));
  return { cwd, tip, commit: latest(cwd, points) };
}

/** Whether the work, now without a change of its own, went into its base: its branch has commits, and the base has them all. */
export function mergedAlready(c: ItemChange): boolean {
  const head = commitOf(c.cwd, 'HEAD');
  return c.commit === head && head !== c.base.commit;
}

/**
 * An item whose branch is not checked out where Deir looks (asked from the main branch, or in a merge there): whether
 * the branch has a change of its own, by its commits. "gone": the branch is deleted. Null when Deir cannot tell.
 */
export function seenByBranch(project: Project, slug: string, from: string = process.cwd()): 'changed' | 'gone' | null {
  const status = loadFeature(project.root, slug);
  const cwd = placeOf(project.root, slug, from);
  const log = status.base ? null : fromLog(cwd, status.branch);
  const base = status.base ?? (log && { head: status.branch, commit: log.commit });
  if (!base?.head) return null;
  const ref = `refs/heads/${base.head}`;
  if (!commitOf(cwd, ref)) return 'gone';
  if (headOf(cwd) === base.head || !commitOf(cwd, base.commit)) return null;
  return lines(gitOutput(cwd, ['diff', '--name-only', '-z', base.commit, ref])).some((f) => !f.startsWith('.deir/')) ? 'changed' : null;
}

/** What a reviewer is told about the change to read. */
export function itemChangeLines(c: ItemChange): string[] {
  const how = { session: 'the branch Deir made for it', log: "git's log of its branch", project: "the project's own base branch", set: 'named by hand' }[c.base.how];
  return [
    `The change of ${c.feature} starts at ${c.commit}${c.base.branch ? ` (from ${c.base.branch})` : ''}, known from ${how}.`,
    `In ${c.cwd}: git diff ${c.commit}   (${c.changed.length} file${c.changed.length === 1 ? '' : 's'}, committed or not)`,
    ...(c.untracked.length ? ['Files git does not know yet, which that diff does not show; read them too:', ...c.untracked.map((f) => `  ${f}`)] : []),
    ...c.notes.map((n) => `Note: ${n}.`),
  ];
}

/** Whether git can say what changed at all: a folder with no repository, or no commit yet, has no start to name. */
export const hasHistory = (project: Project): boolean => isGitRepo(project.root) && Boolean(commitOf(project.root, 'HEAD'));

/** Why there is nothing to review, or null. */
export const nothingChanged = (c: ItemChange): string | null =>
  c.changed.length || c.untracked.length ? null : `nothing changed since then, so there is nothing to review: that is not a pass. Check that the work is in ${path.resolve(c.cwd)}, and that the base is right.`;
