// What must stay on this machine: files with its settings (.claude/settings.local.json, .deir/local.yaml, the hook
// scripts) and paths of this laptop (the home folder, this clone, the Deir install, DEIR_HOME). "deir privacy check"
// and the pre-commit hook refuse a commit that would put either in git.
import os from 'node:os';
import path from 'node:path';
import { git } from './git.js';
import { deirHome } from './paths.js';
import { loadProject } from './project.js';

/** One thing that would leave this machine with a commit. */
export interface PrivacyFinding {
  file: string;
  line?: number;
  why: string;
}

/** Files that hold this machine's settings or state: never committed. */
const LOCAL_FILES: [RegExp, string][] = [
  [/(?:^|\/)settings\.local\.json$/, 'local Claude Code settings (hooks with paths of this machine)'],
  [/(?:^|\/)CLAUDE\.local\.md$/, 'personal notes for Claude on this machine'],
  [/(?:^|\/)\.deir\/local\.yaml$/, "Deir's settings of this machine"],
  [/(?:^|\/)\.deir\/local\//, "Deir's session state on this machine"],
  [/(?:^|\/)\.deir\/githooks\//, 'hook scripts with paths of this machine'],
  [/(?:^|\/)\.deir\/heavy\.lock$/, 'the heavy lock of this machine'],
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
function pathPattern(dir: string): RegExp | null {
  const parts = path.resolve(dir).split(/[\\/]+/).filter(Boolean);
  // A drive or a one-folder path ("C:", "/home") would match far too much.
  if (parts.length < 2) return null;
  return new RegExp(parts.map(escapeRe).join(String.raw`(?:\\\\|\\|/)+`).replace(/^/, parts[0]?.endsWith(':') ? '' : String.raw`(?:^|[\\/])`), 'i');
}

/** The folders of this machine that a committed file must not name, with what each one is. */
export function machinePaths(root: string, extra: { label: string; dir: string }[] = []): { label: string; re: RegExp }[] {
  const list = [
    { label: 'your home folder', dir: os.homedir() },
    { label: 'this clone on your machine', dir: root },
    { label: "Deir's folder (DEIR_HOME)", dir: deirHome() },
    ...extra,
  ];
  const out: { label: string; re: RegExp }[] = [];
  for (const { label, dir } of list) {
    if (!dir) continue;
    const re = pathPattern(dir);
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
    const hit = paths.find((p) => p.re.test(line));
    if (hit) found.push({ file, line: i + 1, why: `names ${hit.label}` });
  });
  return found;
}

/** Paths of this machine named in Deir's local settings (.deir/local.yaml), for example a shared heavy lock. */
function localSettingPaths(root: string): { label: string; dir: string }[] {
  try {
    const lock = loadProject(root).heavy_lock;
    return lock ? [{ label: 'the heavy lock file on this machine', dir: path.dirname(lock) }] : [];
  } catch {
    return [];
  }
}

/**
 * Check what a commit would add: the staged files (default) or every tracked file. A file of this machine's
 * settings is refused whole; any other text file is refused at each line that names a path of this machine.
 */
export function privacyCheck(root: string, opts: { all?: boolean; extraPaths?: { label: string; dir: string }[] } = {}): PrivacyFinding[] {
  const list = opts.all
    ? git(root, ['ls-files', '-z'])
    : git(root, ['diff', '--cached', '--name-only', '-z', '--diff-filter=ACMR']);
  if (list.status !== 0) return [];
  const files = list.stdout.split('\0').filter(Boolean);
  const paths = machinePaths(root, [...localSettingPaths(root), ...(opts.extraPaths ?? [])]);
  const found: PrivacyFinding[] = [];
  for (const file of files) {
    const why = localFileReason(file);
    if (why) {
      found.push({ file, why: `is ${why}: keep it out of git` });
      continue;
    }
    const blob = git(root, ['show', `${opts.all ? 'HEAD' : ''}:${file}`]);
    if (blob.status !== 0 || blob.stdout.length > 2_000_000 || blob.stdout.includes('\0')) continue;
    found.push(...scanText(file, blob.stdout, paths));
  }
  return found;
}

/** The lines a hook or the CLI prints for the findings. */
export function privacyLines(found: PrivacyFinding[]): string[] {
  return found.map((f) => `deir: ${f.file}${f.line ? `:${f.line}` : ''} ${f.why}`);
}
