// Installing skills on a branch instead of in the working copy: the dashboard's "branch and pull request"
// choice. A linked worktree of the current branch is made under DEIR_HOME, the skills are installed there,
// committed on a new branch, pushed, and a pull request is opened with the GitHub CLI when it is there. The
// person's own checkout is never touched: the skills arrive in it when they merge and pull. A repo that keeps
// Deir's files out of git (git_exclude) has nothing to commit, so it installs in place only.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { remoteWebUrl } from './git.js';
import { installSkills, type InstallOptions, type InstallResult } from './skills-install.js';
import { readJson, writeJson } from './util/fs.js';
import type { Company, Project } from './types.js';

/** Opens a pull request of `branch` into `base` from the worktree; returns its URL, or null when it cannot. */
export type PullRequestOpener = (cwd: string, branch: string, base: string, title: string, body: string) => string | null;

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

/** Default opener: "gh pr create"; null when gh is missing or refuses (not signed in, no GitHub remote). */
export const ghOpenPullRequest: PullRequestOpener = (cwd, branch, base, title, body) => {
  try {
    const out = execFileSync('gh', ['pr', 'create', '--base', base, '--head', branch, '--title', title, '--body', body], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    return /https?:\/\/\S+/.exec(out)?.[0] ?? null;
  } catch {
    return null;
  }
};

/** What a branch install left: the branch, whether it was pushed, and the pull request (or a link to open one). */
export interface BranchInstall {
  branch: string;
  base: string;
  /** False when nothing changed: no branch is kept. */
  committed: boolean;
  pushed: boolean;
  pr_url: string | null;
  /** Where to open the pull request by hand when it could not be opened (GitHub's compare page), else null. */
  compare_url: string | null;
  message?: string;
}

/** A worktree being filled: made by startBranchInstall, finished by finishBranchInstall. */
export interface BranchWork {
  root: string;
  worktree: string;
  branch: string;
  base: string;
}

function stamp(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/** Why a project cannot install on a branch, or null when it can. */
export type BranchBlock = 'git_exclude' | 'no_commit' | 'detached' | 'no_remote';

const BLOCK_MESSAGE: Record<BranchBlock, string> = {
  git_exclude: 'this repo keeps Deir’s files out of git: install in place',
  no_commit: 'the repo has no commit yet: install in place, or commit and push first',
  detached: 'the repo is not on a branch: install in place',
  no_remote: 'the repo has no "origin" remote to push to: install in place',
};

export function branchBlockMessage(block: BranchBlock): string {
  return BLOCK_MESSAGE[block];
}

/** A branch install needs a commit to start from, a branch, and an origin to push to. */
export function branchInstallBlock(project: Project): BranchBlock | null {
  if (project.git_exclude) return 'git_exclude';
  let base: string;
  try {
    git(project.root, ['rev-parse', '--verify', '--quiet', 'HEAD']);
    base = git(project.root, ['rev-parse', '--abbrev-ref', 'HEAD']);
  } catch {
    return 'no_commit';
  }
  if (!base || base === 'HEAD') return 'detached';
  try {
    git(project.root, ['remote', 'get-url', 'origin']);
  } catch {
    return 'no_remote';
  }
  return null;
}

/** Make a worktree of the project's current branch on a new branch, under DEIR_HOME. */
export function startBranchInstall(project: Project, home: string): BranchWork {
  const block = branchInstallBlock(project);
  if (block) throw new Error(BLOCK_MESSAGE[block]);
  const root = project.root;
  const base = git(root, ['rev-parse', '--abbrev-ref', 'HEAD']);
  const branch = `deir/skills-${stamp()}`;
  // Absolute: git makes the worktree from the repo's folder, so a relative home would land inside it.
  const worktree = path.resolve(home, 'cache', 'skills-branches', `${project.id}-${Date.now()}`);
  fs.mkdirSync(path.dirname(worktree), { recursive: true });
  git(root, ['worktree', 'add', '--quiet', '-b', branch, worktree, base]);
  return { root, worktree, branch, base };
}

/** Install items of the plan into the branch's worktree (the project as it is on that branch). */
export function installOnBranch(work: BranchWork, project: Project, company: Company, home: string, opts: InstallOptions = {}): InstallResult[] {
  return installSkills({ ...project, root: work.worktree }, company, home, opts);
}

/** Commit what was installed, push the branch, open the pull request, and remove the worktree. */
export function finishBranchInstall(work: BranchWork, opts: { open?: PullRequestOpener; skills?: string[] } = {}): BranchInstall {
  const out: BranchInstall = { branch: work.branch, base: work.base, committed: false, pushed: false, pr_url: null, compare_url: null };
  try {
    const paths = ['.claude/skills', '.deir'].filter((p) => fs.existsSync(path.join(work.worktree, p)));
    if (paths.length) git(work.worktree, ['add', '-A', '--', ...paths]);
    const staged = git(work.worktree, ['diff', '--cached', '--name-only']);
    if (!staged) {
      out.message = 'nothing changed: the skills were already there';
      return out;
    }
    const names = opts.skills?.length ? opts.skills.join(', ') : 'agent skills';
    const title = `Install agent skills: ${names}`.slice(0, 120);
    git(work.worktree, ['commit', '--quiet', '-m', title, '-m', 'Installed from the Deir dashboard. Each source is pinned to one commit in .deir/skills.lock.json.']);
    out.committed = true;
    let remote = '';
    try {
      remote = git(work.root, ['remote', 'get-url', 'origin']);
      git(work.worktree, ['push', '--quiet', '-u', 'origin', work.branch]);
      out.pushed = true;
    } catch (e) {
      out.message = remote ? `could not push the branch: ${(e as Error).message.split('\n')[0]}` : 'the repo has no remote named origin: the branch is kept here';
      return out;
    }
    const body = ['Skills installed from the Deir dashboard:', '', ...(opts.skills ?? []).map((s) => `- ${s}`), '', 'Each source is pinned to one commit, with a content hash per skill, in .deir/skills.lock.json.'].join('\n');
    out.pr_url = (opts.open ?? ghOpenPullRequest)(work.worktree, work.branch, work.base, title, body);
    if (!out.pr_url) {
      const web = remoteWebUrl(remote);
      out.compare_url = web ? `${web}/compare/${encodeURIComponent(work.base)}...${encodeURIComponent(work.branch)}?expand=1` : null;
      out.message = 'the branch is pushed; open its pull request on GitHub';
    }
    return out;
  } finally {
    try {
      git(work.root, ['worktree', 'remove', '--force', work.worktree]);
    } catch {
      fs.rmSync(work.worktree, { recursive: true, force: true });
      try {
        git(work.root, ['worktree', 'prune']);
      } catch {
        // the folder is gone; git forgets it on its next prune
      }
    }
    if (!out.committed) {
      try {
        git(work.root, ['branch', '-D', work.branch]);
      } catch {
        // already gone
      }
    }
  }
}

/** The pull request a branch install opened, remembered per project until its skills are installed. */
export interface OpenSkillsPr {
  ids: string[];
  url: string;
  branch: string;
  at: string;
}

function prFile(home: string, org: string | null, project: string): string {
  return path.join(home, 'cache', 'skills-pr', `${org ?? '_'}__${project}.json`);
}

export function readSkillsPr(home: string, org: string | null, project: string): OpenSkillsPr | null {
  const v = readJson(prFile(home, org, project), null) as Partial<OpenSkillsPr> | null;
  return v && Array.isArray(v.ids) && typeof v.url === 'string' ? (v as OpenSkillsPr) : null;
}

export function writeSkillsPr(home: string, org: string | null, project: string, pr: OpenSkillsPr | null): void {
  const f = prFile(home, org, project);
  if (!pr) fs.rmSync(f, { force: true });
  else writeJson(f, pr);
}

/** Drop a branch install that failed: the worktree and its branch go, nothing is committed or pushed. */
export function abandonBranchInstall(work: BranchWork): void {
  try {
    git(work.root, ['worktree', 'remove', '--force', work.worktree]);
  } catch {
    fs.rmSync(work.worktree, { recursive: true, force: true });
  }
  try {
    git(work.root, ['branch', '-D', work.branch]);
  } catch {
    // never made, or already gone
  }
}

/** Why a skill of the plan did not install the last time, kept until it installs. */
export interface InstallProblem {
  /** flagged: the scan found risky text (installs only once a human allows it); template: its package renders
   * it in the project (Laravel Boost's SKILL.blade.php); other: not found, failed to fetch, ... */
  kind: 'flagged' | 'template' | 'other';
  message: string;
  /** For flagged: each skill the scan stopped, with what it found. */
  flagged?: { name: string; findings: string[] }[];
}

/** What a result says about why it did not install, or null when it installed or was already there. */
export function installProblem(r: InstallResult): InstallProblem | null {
  if (r.status === 'installed' || r.status === 'up-to-date') return null;
  if (r.status === 'flagged') return { kind: 'flagged', message: `the scan stopped ${r.flagged.map((f) => f.name).join(', ')}: read it, then allow it`, flagged: r.flagged };
  if (r.message && /SKILL\.blade\.php/.test(r.message)) return { kind: 'template', message: r.message };
  return { kind: 'other', message: r.message ?? (r.missing.length ? `not in the source: ${r.missing.join(', ')}` : r.status) };
}

function problemsFile(home: string, org: string | null, project: string): string {
  return path.join(home, 'cache', 'skills-problems', `${org ?? '_'}__${project}.json`);
}

export function readInstallProblems(home: string, org: string | null, project: string): Record<string, InstallProblem> {
  const v = readJson(problemsFile(home, org, project), {}) as Record<string, InstallProblem>;
  return v && typeof v === 'object' ? v : {};
}

/** Keep the problems of these items (null: it installed, so forget it). */
export function updateInstallProblems(home: string, org: string | null, project: string, changes: Record<string, InstallProblem | null>): void {
  const all = readInstallProblems(home, org, project);
  for (const [id, p] of Object.entries(changes)) {
    if (p) all[id] = p;
    else delete all[id];
  }
  const f = problemsFile(home, org, project);
  if (!Object.keys(all).length) fs.rmSync(f, { force: true });
  else writeJson(f, all);
}
