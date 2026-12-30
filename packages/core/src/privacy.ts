// What must stay on this machine: files with its settings (.claude/settings.local.json, .deir/local.yaml, the hook
// scripts) and paths of this laptop (the home folder, this clone, the Deir install, DEIR_HOME). "deir privacy check"
// and the pre-commit hook refuse a commit that would put either in git. They read the lines the commit adds: a path
// that is in git already does not block later work on the same file ("deir privacy check --all" finds those).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git, gitOutput } from './git.js';
import { deirHome } from './paths.js';
import { loadProject, PICTURE_TYPES } from './project.js';

/** One thing that would leave this machine with a commit. */
export interface PrivacyFinding {
  file: string;
  line?: number;
  why: string;
  /** The path of this machine as the line writes it. */
  found?: string;
}

/** A folder of this machine, or one file, with what it is. */
export interface MachinePath {
  label: string;
  dir: string;
  /** `dir` is a file: only that path counts, not a longer name that starts the same. */
  file?: boolean;
}

/** A picture, a video or a trace of a work item. */
const ITEM_PICTURE = new RegExp(`(?:^|/)\\.deir/features/.+\\.(?:${PICTURE_TYPES.join('|')})$`, 'i');

/** Files that hold this machine's settings or state, or a work item's pictures: never committed. */
const LOCAL_FILES: [RegExp, string][] = [
  [/(?:^|\/)settings\.local\.json$/, 'local Claude Code settings (hooks with paths of this machine)'],
  [/(?:^|\/)CLAUDE\.local\.md$/, 'personal notes for Claude on this machine'],
  [/(?:^|\/)\.deir\/local\.yaml$/, "Deir's settings of this machine"],
  [/(?:^|\/)\.deir\/local\//, "Deir's session state on this machine"],
  [/(?:^|\/)\.deir\/githooks\//, 'hook scripts with paths of this machine'],
  [/(?:^|\/)\.deir\/heavy\.lock$/, 'the heavy lock of this machine'],
  [ITEM_PICTURE, 'a picture or a recording of a work item (it can show real pages and data)'],
  [/\.db(?:-wal|-shm|-journal)?$/, 'a database file'],
];

/** Why a file must not be committed at all, or null. */
export function localFileReason(file: string): string | null {
  const f = file.replace(/\\/g, '/');
  for (const [re, why] of LOCAL_FILES) if (re.test(f)) return why;
  return null;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** A pattern that finds `dir` written with either slash (and doubled backslashes, as in JSON), any letter case. */
function pathPattern(dir: string, file = false): RegExp | null {
  const parts = path.resolve(dir).split(/[\\/]+/).filter(Boolean);
  // A drive or a one-folder path ("C:", "/home") would match far too much.
  if (parts.length < 2) return null;
  return new RegExp(parts.map(escapeRe).join(String.raw`(?:\\\\|\\|/)+`).replace(/^/, parts[0]?.endsWith(':') ? '' : String.raw`(?:^|[\\/])`) + (file ? String.raw`(?![\w-]|\.\w)` : ''), 'i');
}

/** The folders of this machine that a committed file must not name, with what each one is. */
export function machinePaths(root: string, extra: MachinePath[] = []): { label: string; re: RegExp }[] {
  const list: MachinePath[] = [
    { label: 'your home folder', dir: os.homedir() },
    { label: 'this clone on your machine', dir: root },
    { label: "Deir's folder (DEIR_HOME)", dir: deirHome() },
    ...extra,
  ];
  const out: { label: string; re: RegExp }[] = [];
  for (const { label, dir, file } of list) {
    if (!dir) continue;
    const re = pathPattern(dir, file);
    if (re) out.push({ label, re });
  }
  return out;
}

/** The findings for one file's text. */
export function scanText(file: string, text: string, paths: { label: string; re: RegExp }[]): PrivacyFinding[] {
  const found: PrivacyFinding[] = [];
  const lines = text.split(/\r?\n/);
  lines.forEach((line, i) => {
    // Only the real folders of this machine count: made-up example paths in tests and docs are fine.
    for (const { label, re } of paths) {
      const m = re.exec(line);
      if (!m) continue;
      const rest = /^[^\s"'`<>|,;()]*/.exec(line.slice(m.index + m[0].length))?.[0] ?? '';
      found.push({ file, line: i + 1, why: `names ${label}`, found: m[0] + rest });
      return;
    }
  });
  return found;
}

/** Paths of this machine named in Deir's local settings (.deir/local.yaml): the shared heavy lock file. */
function localSettingPaths(root: string): MachinePath[] {
  try {
    const lock = loadProject(root).heavy_lock;
    // The file itself: the folder it sits in may be one that every project here shares.
    return lock ? [{ label: 'the heavy lock file on this machine', dir: lock, file: true }] : [];
  } catch {
    return [];
  }
}

/** A staged file that differs from a commit: its content there (null when it is new) and in the index. */
interface StagedChange {
  file: string;
  before: string | null;
  after: string;
}

/** The staged files that differ from `commit` (default HEAD). A renamed file keeps its old content as `before`. */
function stagedChanges(root: string, commit?: string): StagedChange[] | null {
  const raw = gitOutput(root, ['diff', '--cached', '--raw', '-z', '--no-abbrev', '--no-relative', '--find-renames', '--diff-filter=ACMRT', ...(commit ? [commit] : [])]);
  if (raw === null) return null;
  const words = raw.split('\0');
  const out: StagedChange[] = [];
  // ":<mode> <mode> <blob> <blob> <status>", then the path, or the old and the new path of a rename.
  for (let i = 0; words[i]?.startsWith(':'); i += 2) {
    const [, , before = '', after = '', status = ''] = words[i]!.split(' ');
    if (/^[RC]/.test(status)) i += 1;
    out.push({ file: words[i + 1] ?? '', before: /^0+$/.test(before) ? null : before, after });
  }
  return out;
}

/** The lines of `after` that `before` does not have, or undefined for all of them. */
function addedLines(root: string, { before, after }: StagedChange): Set<number> | undefined {
  if (before === null) return undefined;
  // A line whose CR alone changed is not new: converting the line endings of a file adds nothing to it.
  const diff = gitOutput(root, ['diff', '--unified=0', '--inter-hunk-context=0', '--ignore-cr-at-eol', '--text', '--no-color', '--no-ext-diff', '--no-textconv', before, after]);
  if (diff === null) return undefined;
  const lines = new Set<number>();
  for (const [, start, count] of diff.matchAll(/^@@ -\S+ \+(\d+)(?:,(\d+))? @@/gm)) {
    for (let n = 0; n < Number(count ?? 1); n += 1) lines.add(Number(start) + n);
  }
  return lines;
}

/** The commits being merged in, when this commit ends a merge. */
function mergeHeads(root: string): string[] {
  const file = git(root, ['rev-parse', '--git-path', 'MERGE_HEAD']).stdout;
  try {
    return fs.readFileSync(path.resolve(root, file), 'utf8').split(/\s+/).filter(Boolean);
  } catch {
    return []; // no merge is going on
  }
}

/** The files a check reads, each with the lines that count (undefined: all of them). */
function* checkedFiles(root: string, all: boolean): Generator<{ file: string; blob: string; lines?: () => Set<number> | undefined; merged?: boolean }> {
  if (all) {
    for (const file of (gitOutput(root, ['ls-files', '-z']) ?? '').split('\0').filter(Boolean)) yield { file, blob: `HEAD:${file}` };
    return;
  }
  // In a merge a line is new only when no side has it. A file missing from a side's list is the same there.
  const sides = mergeHeads(root).flatMap((head) => {
    const changes = stagedChanges(root, head);
    return changes ? [new Map(changes.map((c) => [c.file, c]))] : [];
  });
  for (const change of stagedChanges(root) ?? []) {
    const lines = () => {
      let added = addedLines(root, change);
      for (const side of sides) {
        const c = side.get(change.file);
        const theirs = c ? addedLines(root, c) : new Set<number>();
        if (theirs) added = added ? new Set([...added].filter((n) => theirs.has(n))) : theirs;
      }
      return added;
    };
    yield { file: change.file, blob: change.after, lines, merged: change.before === change.after || sides.some((side) => !side.has(change.file)) };
  }
}

/**
 * Check what a commit would add: the staged changes (default), or every tracked file as it is. A file of this
 * machine's settings is refused whole; any other text file is refused at each line that names a path of this
 * machine. Staged, only the lines the commit adds or edits count.
 */
export function privacyCheck(root: string, opts: { all?: boolean; extraPaths?: MachinePath[] } = {}): PrivacyFinding[] {
  const paths = machinePaths(root, [...localSettingPaths(root), ...(opts.extraPaths ?? [])]);
  const found: PrivacyFinding[] = [];
  for (const { file, blob, lines, merged } of checkedFiles(root, opts.all ?? false)) {
    const why = localFileReason(file);
    // An item's picture that a merge brings, or that only moved, is in git already: it is named (pictures.ts), no more.
    if (why && !(merged && ITEM_PICTURE.test(file))) {
      found.push({ file, why: `is ${why}: keep it out of git` });
      continue;
    }
    const text = gitOutput(root, ['cat-file', 'blob', blob]);
    if (text === null || text.length > 2_000_000 || text.includes('\0')) continue;
    const hits = scanText(file, text, paths);
    // Asked only for a file that names a path at all: most name none.
    const only = hits.length ? lines?.() : undefined;
    found.push(...(only ? hits.filter((h) => only.has(h.line!)) : hits));
  }
  return found;
}

/** The lines a hook or the CLI prints for the findings: each place, what was found there, then how to fix it. */
export function privacyLines(found: PrivacyFinding[]): string[] {
  const lines = found.map((f) => `deir: ${f.file}${f.line ? `:${f.line}` : ''} ${f.why}${f.found ? `: ${f.found}` : ''}`);
  if (found.some((f) => f.line)) lines.push('deir: to fix a path: write it relative to the project, or as a placeholder such as <home>/builds, then stage the file again.');
  if (found.some((f) => !f.line)) lines.push('deir: to fix a file: take it out of the commit with "git rm --cached <file>"; it stays on your disk.');
  return lines;
}
