// Where Deir keeps things: DEIR_HOME for companies, registry and ledger; .deir/ inside each repo for
// features, releases, events and approvals; the package itself for templates and shared data.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mainCloneOf } from './git-worktree.js';
import { fileURLToPath } from 'node:url';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Folder of the shared data files (stacks, Definition of Done, pipelines). */
export function dataDir(): string {
  return path.join(packageRoot, 'data');
}

/** Folder of the company templates. */
export function templatesDir(): string {
  return path.join(packageRoot, 'templates');
}

/** DEIR_HOME: the env var, or ~/.deir. Read on every call so tests can switch it. */
export function deirHome(env: NodeJS.ProcessEnv = process.env): string {
  return path.resolve(env.DEIR_HOME || path.join(os.homedir(), '.deir'));
}

/** Paths inside DEIR_HOME. */
export function homePaths(home: string) {
  return {
    companies: path.join(home, 'companies'),
    company: (org: string) => path.join(home, 'companies', org),
    /** The workspace scope: standalone projects' registry, roster and capabilities (no organization). */
    workspace: path.join(home, 'workspace'),
    ledger: path.join(home, 'ledger.jsonl'),
    sessions: path.join(home, 'state', 'sessions'),
  };
}

/** Paths inside a repo's .deir folder. */
export function projectPaths(root: string) {
  const dir = path.join(root, '.deir');
  return {
    dir,
    config: path.join(dir, 'project.yaml'),
    features: path.join(dir, 'features'),
    feature: (slug: string) => path.join(dir, 'features', slug),
    releases: path.join(dir, 'releases'),
    release: (version: string) => path.join(dir, 'releases', `${version}.yaml`),
    events: path.join(dir, 'events.jsonl'),
    approvals: path.join(dir, 'approvals.jsonl'),
    capabilities: path.join(dir, 'capabilities.yaml'),
    lock: path.join(dir, 'capabilities.lock.json'),
    githooks: path.join(dir, 'githooks'),
    local: path.join(dir, 'local'),
    /** Settings of this machine only (paths on this laptop): never committed. */
    localConfig: path.join(dir, 'local.yaml'),
    active: path.join(dir, 'local', 'active.json'),
  };
}

/**
 * Walk up from `start` to the folder that has .deir/project.yaml. Inside a linked git worktree with no
 * .deir of its own (.deir is untracked), the main clone's: every worktree shares one Deir state.
 */
export function findProjectRoot(start: string = process.cwd()): string | null {
  let dir = path.resolve(start);
  for (;;) {
    if (fs.existsSync(path.join(dir, '.deir', 'project.yaml'))) return dir;
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  const main = mainCloneOf(start);
  return main && fs.existsSync(path.join(main, '.deir', 'project.yaml')) ? main : null;
}

/** Base names of files only deir itself (not an agent's file tools) may write. */
export const PROTECTED_BASENAMES = ['deir.db', 'deir.db-wal', 'deir.db-shm', 'deir-database.json', 'approvals.jsonl', 'ledger.jsonl', 'capabilities.lock.json', 'skills.lock.json', 'repo-skills.json'] as const;
