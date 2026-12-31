// Whether a work item changes money, sign-in or permissions: read from what changed (paths, and lines added or
// removed), never from the words of the request. Such a change needs a full security review before the merge
// (dod.ts), or a person's recorded reason. The words are data: data/dod.yaml, `sensitive`.
import fs from 'node:fs';
import path from 'node:path';
import { eventStore } from './events.js';
import { updateFeature } from './features.js';
import { gitOutput as anyGitOutput, plainGitEnv } from './git.js';
import { hasHistory, ItemBaseError, itemWork } from './item-base.js';
import { dataDir, projectPaths } from './paths.js';
import { asRecord, asStringList } from './util/coerce.js';
import { nowIso, parseYaml, readText, readYaml } from './util/fs.js';
import { sha256 } from './util/hash.js';
import type { FeatureStatus, GateLine, Project } from './types.js';

interface SensitiveRules {
  areas: { area: string; paths: RegExp; not: RegExp[]; lines: RegExp[]; request: RegExp }[];
  /** Files that are never a sensitive change by themselves. */
  except: RegExp[];
  /** Files `except` names by their type that are not documents. */
  code: RegExp[];
  /** Where translations are kept: one of these files is a translation when it holds only texts. */
  translations: RegExp[];
  /** Files whose language Deir knows: in any other it cannot tell whether a protection went away. */
  known: RegExp[];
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
      return { area, paths: new RegExp(words(r.paths)), not: res(r.not), lines: res(r.lines), request: new RegExp(words([...asStringList(r.paths), ...asStringList(r.request)])) };
    }),
    except: res(d.except),
    code: res(d.code),
    translations: res(d.translations),
    known: res(d.known),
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
  /** Git could not say what changed, or where the work started: it counts as sensitive. */
  unread: boolean;
  /** Why it could not. */
  why?: string;
  /** Which code this is: another value once a changed code file is not the same any more. A full review names it. */
  version: string;
}

/** Files Deir writes itself: not part of the change. */
const DEIR_MADE = /^(?:\.deir|\.claude|\.agents|\.codex)\/|^(?:AGENTS|CLAUDE(?:\.local)?)\.md$/;

/** What Deir says instead of an area when it cannot tell: such a file counts as sensitive. */
const NOT_READABLE = 'code Deir could not read';
const NOT_KNOWN = 'a language Deir does not know';

const NEW_FILE_MAX = 2 * 1024 * 1024;

const gitOutput = (cwd: string, args: string[]) => anyGitOutput(cwd, args, plainGitEnv());
const names = (list: string) => list.split('\0').filter(Boolean);

interface ChangedFiles {
  /** Per changed file, from the top of the repository, its added and removed lines; null when they cannot be read. */
  lines: Map<string, string[] | null>;
  /** A file's content before the change and as it is now, without a side it is not on. */
  contents(file: string): string[];
  /** One value for these files as they are now, the same before and after a commit; null when git cannot say. */
  version(files: string[]): string | null;
}

/** The files the item changed since its start; null when git cannot say. */
function changedFiles(project: Project, feature: FeatureStatus): ChangedFiles | null {
  const { cwd, tip, commit } = itemWork(project, feature.slug);
  const range = tip ? [commit, tip] : [commit];
  const opts = ['-c', 'core.quotepath=false', '-c', 'diff.noprefix=false', '-c', 'diff.mnemonicPrefix=false'];
  const top = gitOutput(cwd, ['rev-parse', '--show-toplevel'])?.replace(/\r?\n$/, '');
  const changed = gitOutput(cwd, [...opts, 'diff', '--name-only', '--no-renames', '--no-ext-diff', '-z', ...range]);
  // --text and --no-textconv: a file marked "-diff" or "binary", or with a NUL byte in it, still shows its lines.
  const text = gitOutput(cwd, [...opts, 'diff', '-U0', '--text', '--no-textconv', '--submodule=short', '--no-renames', '--no-ext-diff', '--no-color', ...range]);
  const fresh = tip ? '' : gitOutput(cwd, ['ls-files', '--others', '--exclude-standard', '--full-name', '-z']);
  if (!top || changed === null || text === null || fresh === null) return null;
  const lines = new Map<string, string[] | null>(names(changed).map((f) => [f, []]));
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
      at = lines.get(file) ?? [];
      lines.set(file, at);
    } else if (line.startsWith('@@')) hunk = true;
    else if (hunk && /^[-+]/.test(line)) at?.push(line.slice(1));
  }
  const now = (file: string) => path.join(top, file);
  for (const f of names(fresh)) {
    const small = (fs.statSync(now(f), { throwIfNoEntry: false })?.size ?? 0) <= NEW_FILE_MAX;
    lines.set(f, small ? readText(now(f)).split('\n') : null);
  }
  // The lines of a file that is not text, or the commit of another repository, do not say what the code does.
  for (const [f, l] of lines) if (l?.some((x) => x.includes('\0') || /^Subproject commit [0-9a-f]{40}/.test(x))) lines.set(f, null);
  const blob = (ref: string, file: string) => gitOutput(top, ['cat-file', 'blob', `${ref}:${file}`]);
  return {
    lines,
    contents: (file) => [blob(commit, file), tip ? blob(tip, file) : fs.existsSync(now(file)) ? readText(now(file)) : null].filter((c) => c !== null),
    version: (files) => {
      const ids = new Map<string, string>();
      if (tip) {
        const tree = gitOutput(top, ['ls-tree', '-r', '-z', '--full-tree', tip]);
        if (tree === null) return null;
        for (const e of names(tree)) ids.set(e.slice(e.indexOf('\t') + 1), e.slice(0, e.indexOf('\t')).split(' ')[2] ?? '');
      } else {
        const there = files.filter((f) => fs.statSync(now(f), { throwIfNoEntry: false })?.isFile());
        // In parts: a command line has a limit.
        for (let i = 0; i < there.length; i += 100) {
          const part = there.slice(i, i + 100);
          const out = gitOutput(top, ['hash-object', '--', ...part]);
          if (out === null) return null;
          out.trim().split(/\s+/).forEach((id, n) => ids.set(part[n] ?? '', id));
        }
      }
      return sha256([...files].sort().map((f) => `${f}\0${ids.get(f) ?? 'gone'}`).join('\n')).slice(0, 12);
    },
  };
}

/** Whether a value read from JSON or YAML is texts all the way down. */
const isTexts = (v: unknown): boolean => v === null || typeof v === 'string' || (typeof v === 'object' && Object.values(v).every(isTexts));

const COMMENT_OR_TEXT = /\/\*[\s\S]*?\*\/|\/\/[^\n]*|'(?:[^'\\]|\\[\s\S])*'|"(?:[^"\\]|\\[\s\S])*"|`(?:[^`\\$]|\\[\s\S]|\$(?!\{))*`/g;
const PHP_TEXTS = /^\s*<\?php\s*(?:declare\s*\(\s*strict_types\s*=\s*1\s*\)\s*;\s*)?return\s*(?:\[|array\s*\()(?:[\s"=>[\],.)]|array\s*\(|null\b)*;?\s*(?:\?>\s*)?$/i;
const JS_TEXTS = /^\s*(?:export\s+default|(?:export\s+)?const\s+[\w$]+\s*=|module\.exports\s*=)\s*\{(?:[\s",:+[\]{}]|[A-Za-z_$][\w$]*(?=\s*:))*\}\s*(?:as\s+const\s*)?;?\s*(?:export\s+default\s+[\w$]+\s*;?\s*)?$/;

/** Whether a file holds only texts: one list of strings, with no code in it. A folder's name says nothing about that. */
function holdsOnlyTexts(file: string, content: string): boolean {
  if (/\.(json|ya?ml)$/i.test(file)) {
    try {
      return isTexts(parseYaml(content));
    } catch {
      return false; // not readable as data: checked like code
    }
  }
  const php = /\.php$/i.test(file);
  // PHP goes back to plain output after "?>", also from inside a comment, and runs what is in "{$...}".
  if (php && (/\?>[\s\S]*\S/.test(content) || /"[^"\n]*\$[^"\n]*"/.test(content))) return false;
  const shape = content.replace(COMMENT_OR_TEXT, (m) => (m.startsWith('/') ? ' ' : '"'));
  return !/["\])]\s*\(/.test(shape) && (php ? PHP_TEXTS : JS_TEXTS).test(shape);
}

/** What an item changed in the sensitive areas, and what Deir cannot judge. */
export function sensitiveChange(project: Project, feature: FeatureStatus): SensitiveChange {
  const { areas, except, code, translations, pathOnly, known } = loadRules();
  const any = (list: RegExp[], file: string) => list.some((r) => r.test(file));
  let changed: ChangedFiles | null;
  try {
    changed = changedFiles(project, feature);
  } catch (e) {
    if (!(e instanceof ItemBaseError)) throw e;
    return { found: [], unread: true, why: e.message, version: '' };
  }
  if (!changed) return { found: [], unread: true, version: '' };
  const { lines, contents } = changed;
  const files = [...lines.keys()].filter((f) => {
    if (DEIR_MADE.test(f) || (any(except, f) && !any(code, f))) return false;
    const texts = any(translations, f) ? contents(f) : [];
    return !texts.length || !texts.every((c) => holdsOnlyTexts(f, c));
  });
  const version = changed.version(files);
  if (version === null) return { found: [], unread: true, version: '' };
  const found = files.flatMap((file): SensitiveFile[] => {
    const read = any(pathOnly, file) ? [] : lines.get(file);
    const touched = areas.filter((a) => a.paths.test(dashed(a.not.reduce((f, r) => f.replace(r, ''), file))) || read?.some((l) => a.lines.some((r) => r.test(l))));
    if (touched.length) return touched.map((a) => ({ area: a.area, file }));
    if (!read) return [{ area: NOT_READABLE, file }];
    return any(known, file) || any(pathOnly, file) ? [] : [{ area: NOT_KNOWN, file }];
  });
  return { found, unread: false, version };
}

/** The areas the request names, by its title and brief. */
function requestAreas(root: string, feature: FeatureStatus): string[] {
  const text = dashed(`${feature.title} ${readText(path.join(projectPaths(root).feature(feature.slug), 'brief.md'))}`);
  return loadRules().areas.filter((a) => a.request.test(text)).map((a) => a.area);
}

/** Words that stand where a review should be. Arabic is compared without its vowel marks. */
const NO_REVIEW = /^(?:$|<|no$|nope$|(?:none|nothing|n\/?a|nil|null|later|todo|tbd|pending|skip(?:ped)?|empty|not (?:needed|required|necessary|applicable|done|yet|now)|no (?:need|(?:full |security )*review)|مفيش|لا$|لا (?:يوجد|حاجه|داعي|يلزم)|لاحقا|بعدين|غير (?:مطلوب|لازم|ضروري)|مش (?:محتاج|مطلوب|لازم))(?![\p{L}\p{N}]))/iu;

/** Why security.md does not hold a full review of this change, or null: what was read, every file Deir found, this version of the code. */
export function fullReviewProblem(securityMd: string, change: Pick<SensitiveChange, 'found' | 'version'>): string | null {
  const said = [...securityMd.matchAll(/^[\s>*_-]*Full review:(.*)$/gim)].map((m) => m[1] ?? '');
  const real = said.filter((line) => {
    const text = line.replace(/\(?\bcode\s+\S+/gi, '').normalize('NFKD').replace(/\p{M}/gu, '').replace(/ة/g, 'ه');
    return !NO_REVIEW.test(text.replace(/^[^\p{L}\p{N}<]+|[^\p{L}\p{N}>]+$/gu, ''));
  });
  if (!real.length) return said.length ? 'the "Full review:" line does not say what was read' : 'there is none in security.md';
  const named = (file: string) => new RegExp(`(?<![\\p{L}\\p{N}_./-])${file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}_-]|\\.[\\p{L}\\p{N}])`, 'u').test(securityMd);
  const left = [...new Set(change.found.map((f) => f.file))].filter((f) => !named(f));
  if (left.length) return `the review does not name ${left.join(', ')}`;
  if (change.version && !real.some((l) => l.includes(`code ${change.version}`))) return 'the code changed after the review, or the review does not say which code it read: review it as it is now';
  return null;
}

const what = ({ found, unread, why }: SensitiveChange): string => {
  if (unread) return `Deir could not read what changed, so it counts as sensitive${why ? ` (${why})` : ''}`;
  const shown = (area: string) => `${area}: ${found.filter((f) => f.area === area).map((f) => f.file).join(', ')}`;
  return `the change touches ${[...new Set(found.map((f) => f.area))].map(shown).join('; ')}`;
};
const reviewLine = (version: string) => `"Full review: <what you read, with the path of each of these files> (code ${version})"`;

/** What a reviewer is told about the full review before the review; nothing when none is asked for. */
export function fullReviewLines(project: Project, feature: FeatureStatus): string[] {
  const change = feature.full_review ? sensitiveChange(project, feature) : null;
  return change?.found.length ? [`A full security review is needed: ${what(change)}.`, `When it is done, security.md has the line ${reviewLine(change.version)}. After a change of the code, review again.`] : [];
}

/**
 * The Definition of Done's line about the full security review; null when nothing is asked and nothing is said.
 * `missing` names the areas only: it may be sent to a linked server, which never gets file names.
 */
export function fullReviewCheck(project: Project, feature: FeatureStatus): (GateLine & { missing?: string }) | null {
  if (!feature.full_review) return null;
  const change = sensitiveChange(project, feature);
  const { found, unread, version } = change;
  if (!found.length && !unread) {
    const named = requestAreas(project.root, feature);
    return named.length ? { ok: true, text: `the request mentions ${named.join(' and ')}, but no changed file touches it: no full security review is asked for` } : null;
  }
  const skipped = feature.review_skipped;
  if (skipped && (unread ? skipped.unread : found.every((f) => skipped.files.includes(f.file)))) return { ok: true, text: `no full security review: ${skipped.by} let it through (${skipped.reason})` };
  const problem = fullReviewProblem(readText(path.join(projectPaths(project.root).feature(feature.slug), 'security.md')), change);
  // With a git history the start can be named, so a review of code nobody can point at is not enough.
  const unknown = unread && hasHistory(project);
  if (!problem && !unknown) return { ok: true, text: `full security review done (${what(change)}${version ? `; code ${version}` : ''})` };
  const areas = [...new Set(found.map((f) => f.area))].join(' and ');
  return {
    ok: false,
    text: `full security review missing: ${what(change)}. ${unknown ? 'Name the start first; then review the change.' : `Why: ${problem}. Review it, then write in security.md ${reviewLine(version || 'unknown')}`}`,
    missing: `security.md with a full review of the change and a line "Full review: <what was read>" (${unread ? 'the change could not be read' : `it touches ${areas}`})`,
  };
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
