// The files that hold a project's guard rules (.deir/project.yaml and .deir/local.yaml) in shell commands.
// Agents may read, diff and commit them, never write, move or delete them. A command that names one is refused
// unless its program only reads: a new way to write is then refused without a rule of its own.
import { ENV_ASSIGNMENT, PREFIX_WORDS, programName, SHELLS, splitCommand, type Segment } from './git-target.js';

const RULE_FILE = String.raw`(?:project|local)\.yaml`;
/** A rule file by its path, or a pattern at the top of .deir that may expand to one (.deir/*.yaml, .deir/$f). */
const NAMED = new RegExp(String.raw`\.deir/(?:[^\s/]+/\.\./)*(?:${RULE_FILE}|[^\s/]*[*?[{$][^\s/]*(?=$|[\s"')]))`, 'i');
/** Only its file name: a rule file when the command or the session is in .deir. */
const BARE = new RegExp(String.raw`(?:^|[\s/>=("':,])${RULE_FILE}`, 'i');
const DEIR_FOLDER = /(?:^|[\s/>=("':,])\.deir(?:\/\.|\/[^\s/]+\/\.\.)*\/?(?=$|[\s"');,])/i;
const ANY_DEIR = /(?:^|[\s/>=("':,])\.deir(?=$|[\s/"');,])/i;
/** Everything in the current folder (used when that is .deir), and everything above it (when it is a folder in .deir). */
const ALL_HERE = /(?:^|\s)(?:\.\/?|[^\s/]*[*?$][^\s/]*)(?=\s|$)/;
const ALL_ABOVE = /(?:^|\s)(?:\.\.\/)*\.\.(?:\/[^\s/]*[*?$][^\s/]*|\/?)(?=\s|$)/;

const READERS = new Set([
  'cat', 'head', 'tail', 'grep', 'egrep', 'fgrep', 'rg', 'ls', 'stat', 'wc', 'diff', 'cmp', 'file', 'realpath', 'basename', 'dirname', 'sha256sum', 'md5sum',
  'test', '[', '[[', 'cd', 'pushd', 'mkdir', 'echo', 'printf', 'true', 'deir',
  'type', 'dir', 'more', 'findstr', 'get-content', 'gc', 'select-string', 'sls', 'get-item', 'gi', 'get-childitem', 'gci', 'test-path', 'resolve-path', 'get-filehash',
  'compare-object', 'write-host', 'write-output', 'set-location', 'sl', 'push-location', 'chdir',
]);
const GIT_READERS = new Set(['add', 'stage', 'commit', 'diff', 'log', 'show', 'status', 'blame', 'ls-files', 'ls-tree', 'check-ignore', 'cat-file', 'rev-parse', 'rev-list']);
/** Programs that remove, move or fill a whole folder. */
const FOLDER_WRITERS = new Set([
  'rm', 'rmdir', 'mv', 'cp', 'ln', 'rsync', 'install', 'shred', 'unlink', 'del', 'erase', 'rd', 'move', 'copy', 'ren', 'xcopy', 'robocopy', 'mklink',
  'tar', 'unzip', '7z', 'expand-archive', 'remove-item', 'ri', 'move-item', 'mi', 'copy-item', 'cpi', 'ci', 'rename-item', 'rni', 'clear-content', 'clc', 'new-item', 'ni',
]);
/** Programs that act on the names they get from a pipe. */
const PIPE_ACTORS = new Set([...FOLDER_WRITERS, 'xargs', 'parallel', 'foreach-object', 'foreach', '%', 'set-content', 'sc', 'add-content', 'ac', 'out-file']);

/** One slash style, and a pattern that finds the .deir folder (`.d*`, `.dei?`) written as .deir. */
const slashes = (s: string): string =>
  s
    .replace(/`/g, '')
    .replace(/[\\/]+/g, '/')
    .replace(/\/(?:\.\/)+/g, '/')
    .replace(/(?<=^|[\s/>=(:,])\.[\w.-]*[*?[][^\s/]*/g, (glob) => (globFinds(glob, '.deir') ? '.deir' : glob));

/** Whether a shell pattern of one name matches `name`; one that cannot be read counts as a match. */
function globFinds(glob: string, name: string): boolean {
  try {
    return new RegExp(`^${glob.replace(/[.+^${}()|\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`, 'i').test(name);
  } catch {
    return true;
  }
}

/** `find ... -delete` or `-exec <a program that does not only read>`. */
function findChanges(args: string[]): boolean {
  return args.some((a, i) => a === '-delete' || /^-f(?:print|ls)/.test(a) || (/^-(?:exec|ok)(?:dir)?$/.test(a) && !READERS.has(programName(args[i + 1]))));
}

/** The program of a segment and its arguments, past `A=1`, `then`, `(` and PowerShell's `&`. */
function programOf(segment: Segment): { program: string; args: string[] } {
  const words = [...segment.words];
  while (words.length && (ENV_ASSIGNMENT.test(words[0]!) || PREFIX_WORDS.test(words[0]!) || words[0] === '&')) words.shift();
  return { program: programName(words[0]?.replace(/^[({]+/, '')).replace(/\.(?:cmd|bat)$/, ''), args: words.slice(1) };
}

/** True when a segment that names a rule file only reads it. */
function onlyReads(segment: Segment, names: (text: string) => boolean): boolean {
  const { program, args } = programOf(segment);
  const words = segment.words.map(slashes);
  // A redirection into the file: `> f`, `>f`, `x>>f`.
  if (words.some((w, i) => (/>$/.test(w) && names(words[i + 1] ?? '')) || [...w.matchAll(/>+\|?\s*(\S+)/g)].some((m) => names(m[1]!)))) return false;
  if (program === 'git') {
    let i = 0;
    for (; i < args.length && args[i]!.startsWith('-'); i++) {
      if (args[i] === '-C') i++;
      else if (args[i] === '-c') {
        if (names(slashes(args[++i] ?? ''))) return false;
      } else if (names(slashes(args[i]!))) return false;
    }
    return GIT_READERS.has((args[i] ?? '').toLowerCase()) && !args.slice(i + 1).some((a) => /^--output\b/.test(a));
  }
  if (program === 'gh') return /^(?:pr|issue)$/.test(args[0] ?? '');
  if (program === 'sed') return args[0] === '-n' && /^[\d,$]+p$/.test(args[1] ?? '') && !args.slice(2).some((a) => a.startsWith('-'));
  if (program === 'deir') return args[0] !== 'heavy';
  if (program === 'rg') return !args.some((a) => a.startsWith('--pre'));
  return READERS.has(program);
}

/**
 * True when a shell command would write, move or delete a file that holds guard rules, or when it names one
 * and the guard cannot tell that it only reads. `cwd` is the session's directory.
 */
export function writesRuleFile(command: string, opts: { cwd?: string; tool?: string } = {}): boolean {
  const text = slashes(command.replace(/["']/g, ''));
  const cwd = slashes(opts.cwd ?? '').toLowerCase();
  const inDeir = cwd.endsWith('/.deir');
  const belowDeir = cwd.includes('/.deir/');
  if (!inDeir && !belowDeir && !/\.deir|\bfind\b/i.test(text)) return false;
  const nearDeir = inDeir || belowDeir || ANY_DEIR.test(text);
  const entersDeir = inDeir || /(?:^|[\s;&|(])(?:cd|chdir|pushd|set-location|sl|push-location)\s[^;&|\n]*\.deir\/?(?=$|[\s;&|)])/i.test(text);
  const entersBelow = belowDeir || /(?:^|[\s;&|(])(?:cd|chdir|pushd|set-location|sl|push-location)\s[^;&|\n]*\.deir\/[^\s;&|)]/i.test(text);
  const names = (t: string): boolean => NAMED.test(t) || (nearDeir && BARE.test(t));
  const segments = splitCommand(command, opts.tool !== 'PowerShell');
  let piped = false;
  for (const segment of segments) {
    const said = slashes(segment.words.join(' '));
    const raw = slashes(segment.raw.replace(/["']/g, ''));
    const { program, args } = programOf(segment);
    if (program === 'find') {
      if (findChanges(args) && (DEIR_FOLDER.test(said) || names(said) || BARE.test(said))) return true;
      piped = segment.separator === '|';
      continue;
    }
    const named = names(said) || (segment.dynamic && names(raw));
    if (named && !onlyReads(segment, names)) return true;
    const writer = FOLDER_WRITERS.has(program) || (program === 'git' && args.some((a) => /^(?:rm|mv|clean)$/.test(a)) && !args.some((a) => /^(?:-n|--dry-run|commit)$/.test(a)));
    if (writer && (DEIR_FOLDER.test(said) || (entersDeir && ALL_HERE.test(said)) || (entersBelow && ALL_ABOVE.test(said)))) return true;
    // `echo .deir/local.yaml | xargs rm`, `cat <<EOF | bash`: the pipe carries the name or the command.
    if (piped && (PIPE_ACTORS.has(program) || SHELLS.has(program)) && (names(text) || DEIR_FOLDER.test(text))) return true;
    // Commands inside $(...), `...`, <(...) and >(...).
    if (segment.dynamic) {
      for (const m of segment.raw.matchAll(/(?:[$<>]\(|`)([^)`]*)/g)) if (m[1] && writesRuleFile(m[1], opts)) return true;
    }
    piped = segment.separator === '|';
  }
  return false;
}
