import type { AiRunner, Fetcher, InstallProblem, Mailer, ProjectContext, PullRequestOpener } from '@deir/core';
import type { PushFetch } from './modules/push/web-push.js';
import type { OfficeMode } from './start-options.js';

/** What the Nest app needs to know about this run (the office's options, read by the shell and the routes). */
export interface ServerOptions {
  home: string;
  mode: OfficeMode;
  /** Local mode: the per-run token. */
  token: string;
  /** Server mode: trust X-Forwarded-Proto, -Host and -For from a reverse proxy. */
  trustProxy: boolean;
  /** Server mode: more origins accepted on writes (the request's own origin always is). */
  allowedOrigins: string[];
  /** Local mode: more host names this office answers to (names under .localhost always are). */
  localHosts: string[];
  /** How often the event stream looks for new events, in ms. */
  pollMs: number;
  mailer?: Mailer;
  /** Server mode: the one-time token for making the first account, while none exists. */
  setupToken?: string;
  /** Server mode: failed logins allowed per address+email in the window (default 5 in 15 minutes). */
  loginLimit?: { max: number; windowMs: number };
  /** Server mode: how push notifications are posted (tests pass their own). */
  pushFetch?: PushFetch;
  /** How the dashboard's skill install fetches a source (tests pass their own). */
  skillsFetch?: Fetcher;
  /** How a skill install on a branch opens its pull request (tests pass their own; default "gh pr create"). */
  openPullRequest?: PullRequestOpener;
  /** The AI tools of this computer: where they are looked for, and how one is run (tests pass their own). */
  ai?: { env?: NodeJS.ProcessEnv; run?: AiRunner };
  /** Called after the dashboard changed a project's staff or flows. */
  onProjectChanged?: (root: string) => void;
  /** How a project's files are compared with this version of Deir, and brought up to date (the CLI renders them). */
  projectUpdates?: ProjectUpdates;
  /** Set on the share listener ("deir share") only: the addresses it answers to; paired phones only. */
  share?: ShareListenerOptions;
}

/** One file of a project that an update adds, changes or removes. */
export interface ProjectFileChange {
  path: string;
  kind: 'add' | 'update' | 'remove';
}

export interface ProjectUpdateDone {
  changes: ProjectFileChange[];
  backup: string;
  installed: string[];
  removed: string[];
  problems: ({ id: string } & InstallProblem)[];
}

export interface ProjectUpdates {
  /** What would change now, or once the missing skills are installed; writes nothing. */
  plan(ctx: ProjectContext, opts?: { installed?: boolean }): ProjectFileChange[];
  /** Copies what changes aside, installs and removes the skills asked for, then writes the agents; null when there is nothing to do. */
  apply(root: string, opts?: { install?: string[]; remove?: string[]; fetch?: Fetcher }): Promise<ProjectUpdateDone | null>;
  /** Writes the agents into a worktree of the project (an install on a branch); returns the files that changed. */
  renderInto?(ctx: ProjectContext, worktree: string): string[];
}

/** The share listener's own options. */
export interface ShareListenerOptions {
  hosts: string[];
  /** Called when a phone pairs (the terminal says so). */
  onPair?: (phone: { id: string; name: string; ip: string }) => void;
}

/** Injection token of the ServerOptions. */
export const SERVER_OPTIONS = Symbol('SERVER_OPTIONS');
