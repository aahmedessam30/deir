// Whether a work item changes money, sign-in or permissions: read from what changed (paths, and lines added or
// removed), never from the words of the request. Such a change needs a full security review before the merge
// (dod.ts), or a person's recorded reason. The words are data: data/dod.yaml, `sensitive`.
import fs from 'node:fs';
import path from 'node:path';
import { eventStore } from './events.js';
import { updateFeature } from './features.js';
import { git, gitOutput } from './git.js';
import { dataDir, projectPaths } from './paths.js';
import { listWorktrees } from './sessions.js';
import { asRecord, asStringList } from './util/coerce.js';
import { nowIso, readText, readYaml } from './util/fs.js';
import type { FeatureStatus, GateLine, Project } from './types.js';

interface SensitiveRules {
  areas: { area: string; paths: RegExp; lines: RegExp[]; request: RegExp }[];
  /** Files that are never a sensitive change by themselves. */
  except: RegExp[];
  /** Files whose lines are not read (their path still counts). */
  pathOnly: RegExp[];
}

let rules: SensitiveRules | undefined;

function loadRules(): SensitiveRules {
  if (rules) return rules;
  const d = asRecord(asRecord(readYaml(path.join(dataDir(), 'dod.yaml'))).sensitive);
  const res = (v: unknown) => asStringList(v).map((p) => new RegExp(p, 'i'));
  const words = (v: unknown) => `(?:^|-)(?:${asStringList(v).join('|')})(?:-|$)`;
  rules = {
    areas: Object.entries(asRecord(d.areas)).map(([area, a]) => {
      const r = asRecord(a);
      return { area, paths: new RegExp(words(r.paths)), lines: res(r.lines), request: new RegExp(words([...asStringList(r.paths), ...asStringList(r.request)])) };
    }),
    except: res(d.except),
    pathOnly: res(d.path_only),
  };
  return rules;
}

/** "app/Http/PaymentController.php" as whole words: "app-http-payment-controller-php". */
function dashed(text: string): string {
  return text.replace(/([a-z0-9])([A-Z])/g, '$1-$2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1-$2').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-');
}

export interface SensitiveFile {
  area: string;
  file: string;
}

export interface SensitiveChange {
  /** The changed files that touch an area, one entry per area and file. */
  found: SensitiveFile[];
  /** Git could not say what changed: it counts as sensitive. */
  unread: boolean;
}

/** Files Deir writes itself: not part of the change. */
const DEIR_MADE = /^(?:\.deir|\.claude|\.agents|\.codex)\/|^(?:AGENTS|CLAUDE(?:\.local)?)\.md$/;

/** Where the item's work is: its worktree, the project when it is on the item's branch or has no such branch, else the branch itself. */
function workOf(project: Project, feature: FeatureStatus): { cwd: string; tip: string | null } {
  const wt = listWorktrees(project.root).find((w) => w.feature === feature.slug);
  if (wt && git(wt.path, ['rev-parse', 'HEAD']).status === 0) return { cwd: wt.path, tip: null };
  const on = git(project.root, ['symbolic-ref', '--short', '--quiet', 'HEAD']).stdout;
  const ref = `refs/heads/${feature.branch}`;
  if (on !== feature.branch && git(project.root, ['rev-parse', '--verify', '--quiet', ref]).status === 0) return { cwd: project.root, tip: ref };
  return { cwd: project.root, tip: null };
}

/**
 * The commit the work started from: the newest one it shares with a main branch. The remote's branches are used
 * when there are any, so a merge on this computer does not hide the change.
 */
function baseOf(cwd: string, tip: string): string | null {
  const names = ['main', 'master', 'develop', 'dev'];
  const refs = (prefix: string) => git(cwd, ['for-each-ref', '--format=%(refname)', ...names.map((n) => `${prefix}/${n}`)]).stdout.split('\n').filter(Boolean);
  const remote = refs('refs/remotes/origin');
  const bases = (remote.length ? remote : refs('refs/heads')).map((r) => git(cwd, ['merge-base', r, tip])).filter((r) => r.status === 0 && r.stdout).map((r) => r.stdout);
  if (!bases.length) return null;
  return [...new Set(bases)].reduce((a, b) => (git(cwd, ['merge-base', '--is-ancestor', a, b]).status === 0 ? b : a));
}

const NEW_FILE_MAX = 2 * 1024 * 1024;

/** The files the item changed, each with its added and removed lines; null when git cannot say. */
function changedLines(project: Project, feature: FeatureStatus): Map<string, string[]> | null {
  const { cwd, tip } = workOf(project, feature);
  const base = baseOf(cwd, tip ?? 'HEAD');
  if (!base) return null;
  const range = tip ? [base, tip] : [base];
  const opts = ['-c', 'core.quotepath=false', '-c', 'diff.noprefix=false', '-c', 'diff.mnemonicPrefix=false'];
  const names = gitOutput(cwd, [...opts, 'diff', '--name-only', '--no-renames', '--no-ext-diff', '-z', ...range]);
  const text = gitOutput(cwd, [...opts, 'diff', '-U0', '--no-renames', '--no-ext-diff', '--no-color', ...range]);
  const fresh = tip ? '' : gitOutput(cwd, ['ls-files', '--others', '--exclude-standard', '-z']);
  if (names === null || text === null || fresh === null) return null;
  const out = new Map<string, string[]>(names.split('\0').filter(Boolean).map((f) => [f, []]));
  let at: string[] | undefined;
  let hunk = false;
  for (const line of text.split('\n')) {
    if (line.startsWith('diff --git ')) {
      hunk = false;
      at = undefined;
    } else if (!hunk && /^(?:---|\+\+\+) /.test(line)) {
      const name = line.slice(4).replace(/[\t\r]+$/, '');
      if (name === '/dev/null') continue;
      // A name git writes in quotes is read as it stands: its lines still count.
      const file = name.startsWith('"') ? name : name.slice(2);
      at = out.get(file) ?? [];
      out.set(file, at);
    } else if (line.startsWith('@@')) hunk = true;
    else if (hunk && /^[-+]/.test(line)) at?.push(line.slice(1));
  }
  // git lists paths from the top of the repository, ls-files from the folder it runs in.
  for (const f of fresh.split('\0').filter(Boolean)) {
    const file = path.join(cwd, f);
    // A new file this large is data, not code: its path still counts.
    const small = (fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0) <= NEW_FILE_MAX;
    out.set(f, small ? readText(file).split('\n') : []);
  }
  return out;
}

/** What an item changed in the sensitive areas. */
export function sensitiveChange(project: Project, feature: FeatureStatus): SensitiveChange {
  const { areas, except, pathOnly } = loadRules();
  const changed = changedLines(project, feature);
  if (!changed) return { found: [], unread: true };
  const found: SensitiveFile[] = [];
  for (const [file, lines] of changed) {
    if (DEIR_MADE.test(file) || except.some((r) => r.test(file))) continue;
    const name = dashed(file);
    for (const a of areas) {
      if (a.paths.test(name) || (!pathOnly.some((r) => r.test(file)) && lines.some((l) => a.lines.some((r) => r.test(l))))) found.push({ area: a.area, file });
    }
  }
  return { found, unread: false };
}

/** The areas the request names, by its title and brief. */
function requestAreas(root: string, feature: FeatureStatus): string[] {
  const text = dashed(`${feature.title} ${readText(path.join(projectPaths(root).feature(feature.slug), 'brief.md'))}`);
  return loadRules().areas.filter((a) => a.request.test(text)).map((a) => a.area);
}

/** "Full review: <what was read>" in security.md. */
export function hasFullReview(securityMd: string): boolean {
  return /^[\s>*_-]*Full review:[*_]*[^\S\n]*\S/im.test(securityMd);
}

/**
 * The Definition of Done's line about the full security review; null when nothing is asked and nothing is said.
 * `missing` names the areas only: it may be sent to a linked server, which never gets file names.
 */
export function fullReviewCheck(project: Project, feature: FeatureStatus): (GateLine & { missing?: string }) | null {
  if (!feature.full_review) return null;
  const { found, unread } = sensitiveChange(project, feature);
  if (!found.length && !unread) {
    const named = requestAreas(project.root, feature);
    return named.length ? { ok: true, text: `the request mentions ${named.join(' and ')}, but no changed file touches it: no full security review is asked for` } : null;
  }
  const names = [...new Set(found.map((f) => f.area))];
  const shown = (area: string) => {
    const files = found.filter((f) => f.area === area).map((f) => f.file);
    return `${area}: ${files.slice(0, 3).join(', ')}${files.length > 3 ? ` and ${files.length - 3} more` : ''}`;
  };
  const what = unread ? 'Deir could not read what changed, so it counts as sensitive' : `the change touches ${names.map(shown).join('; ')}`;
  if (hasFullReview(readText(path.join(projectPaths(project.root).feature(feature.slug), 'security.md')))) return { ok: true, text: `full security review done (${what})` };
  const skipped = feature.review_skipped;
  if (skipped && (unread ? skipped.unread : found.every((f) => skipped.files.includes(f.file)))) return { ok: true, text: `no full security review: ${skipped.by} let it through (${skipped.reason})` };
  return { ok: false, text: `full security review missing: ${what}`, missing: `security.md with a full review of the change and a line "Full review: <what was read>" (${unread ? 'the change could not be read' : `it touches ${names.join(' and ')}`})` };
}

/** A person lets a sensitive change through without the full review. The reason is kept with the item and its events. */
export function skipFullReview(project: Project, feature: FeatureStatus, reason: string, by: string): SensitiveChange {
  const why = reason.replace(/\s+/g, ' ').trim();
  if (!why) throw new Error('a reason is required');
  const change = sensitiveChange(project, feature);
  const files = [...new Set(change.found.map((f) => f.file))];
  updateFeature(project.root, feature.slug, (f) => {
    f.review_skipped = { by, at: nowIso(), reason: why, files, ...(change.unread ? { unread: true } : {}) };
  });
  eventStore(project.root).append({ type: 'security.skipped', feature: feature.slug, actor: by, data: { reason: why, files } });
  return change;
}
