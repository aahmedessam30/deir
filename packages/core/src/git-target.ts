// The branch a git command writes to. The guard refuses a merge, commit or push only when its target is
// a protected branch (develop, main, master), so feature branches and worktrees can merge and commit.
// The target is the branch checked out in the directory the command acts on: the session's directory,
// then each `cd <dir> &&` and `git -C <dir>`. What cannot be read from the text fails closed.
// Each git command is judged by its own directory, never by the session's alone.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { DEFAULT_POLICY, protectedRuleText, type GuardPolicy } from './guard-config.js';


/** The branch checked out in a directory ('HEAD' when detached), or null when it is not a repository. */
export type BranchResolver = (directory: string) => string | null;

function gitOut(directory: string, args: string[]): string | null {
  const r = spawnSync('git', ['-C', directory, ...args], { encoding: 'utf8', windowsHide: true });
  return r.status === 0 ? r.stdout.trim() : null;
}

export const gitBranchAt: BranchResolver = (directory) =>
  // symbolic-ref names the branch in every case (no commit yet, or read inside a .git directory);
  // rev-parse answers 'HEAD' for a detached checkout.
  gitOut(directory, ['symbolic-ref', '--short', '-q', 'HEAD']) ?? gitOut(directory, ['rev-parse', '--abbrev-ref', 'HEAD']);

/** The branch a `git push` with no refspec updates (from `@{push}`, without the remote), or null when git has none. */
export const gitPushBranchAt: BranchResolver = (directory) => {
  const ref = gitOut(directory, ['rev-parse', '--abbrev-ref', '@{push}']);
  return ref ? ref.slice(ref.indexOf('/') + 1) : null;
};


/** Verbs that write to the checked-out branch. `pull` counts unless it is --ff-only. */
const BRANCH_WRITES = new Set(['commit', 'merge', 'cherry-pick', 'revert', 'rebase', 'am', 'pull']);
const VERBS = String.raw`(?<![\w-])(?:commit|merge|cherry-pick|revert|rebase|am|pull|push)(?![\w-])`;
/** A git write anywhere in a text: the net for what the lexer cannot read. */
/** git, its global options (quoted values too: -c 'credential.helper=!gh auth git-credential'), then a verb. */
const GIT_THEN = String.raw`\bgit(?:\.exe)?["']?(?:\s+(?:-[Cc]\s*(?:'[^']*'|"[^"]*"|\S+)|--[\w-]+(?:=(?:'[^']*'|"[^"]*"|\S+))?))*\s+`;
const WRITES = new RegExp(GIT_THEN + VERBS, 'i');
/** A git write inside a substitution; `$(cat <<EOF` message bodies are not one. */
const SUBSTITUTED_WRITE = new RegExp(String.raw`(?:\$\(|\`)(?!\s*cat\b)[^)]*?` + GIT_THEN + VERBS, 'i');
export const ENV_ASSIGNMENT = /^\w+=/;
export const PREFIX_WORDS = /^(?:\(|\{|!|if|then|else|elif|do|while|until|time)$/i;
const DIRECTORY_COMMANDS = new Set(['cd', 'chdir', 'pushd', 'popd', 'set-location', 'sl', 'push-location', 'pop-location']);
const RETURNS_TO_PREVIOUS = new Set(['popd', 'pop-location']);
const GLUED_CD = /^cd[.\\/~]/i;
const DIRECTORY_FLAG = /^(?:\/d|--?[a-z]*)$/i;
/** Programs whose arguments are only text: a git verb in them is not run. */
const TEXT_ONLY = new Set(['echo', 'printf', 'write-host', 'write-output', 'gh', 'grep', 'egrep', 'rg', 'select-string', 'findstr']);
/** A `cd` in the background or a pipeline runs in a subshell and changes nothing here. */
const RUNS_AFTER = new Set([';', '&&', '']);
/** Programs that run text they read as commands (`cat <<EOF | bash`): a git write anywhere on the line is unreadable. */
export const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh', 'fish', 'pwsh', 'powershell', 'cmd', 'iex', 'invoke-expression']);
/** Programs that run the command after them: `timeout 120 git push`, `env A=1 git commit`. Each takes these options with a value. */
const WRAPPERS = new Map<string, { withValue: Set<string>; positional: number }>([
  ['timeout', { withValue: new Set(['-s', '--signal', '-k', '--kill-after']), positional: 1 }],
  ['env', { withValue: new Set(['-u', '--unset', '-C', '--chdir', '-S', '--split-string']), positional: 0 }],
  ['nice', { withValue: new Set(['-n', '--adjustment']), positional: 0 }],
  ['nohup', { withValue: new Set(), positional: 0 }],
  ['command', { withValue: new Set(), positional: 0 }],
  ['exec', { withValue: new Set(['-a']), positional: 0 }],
  ['stdbuf', { withValue: new Set(['-i', '-o', '-e']), positional: 0 }],
  ['sudo', { withValue: new Set(['-u', '-g', '-C', '-D']), positional: 0 }],
]);
const HEREDOC_SINKS = new Set(['cat', 'tee', 'git', 'gh', 'read', 'grep', 'sort', 'wc']);
const GLOBAL_OPTIONS_WITH_VALUE = new Set(['-c', '--namespace', '--config-env', '--attr-source', '--super-prefix']);
/** An environment variable that points git elsewhere: the hook cannot follow it. */
const REDIRECTS_GIT = /^(?:export\s+)?(?:\$?env:)?GIT_(?:DIR|WORK_TREE)(?:=|$)|SetEnvironmentVariable/i;
const NEEDS_A_SHELL = /[$`*?]|^~/;
const HEREDOC = /^<<(-?)\s*(?:(['"])([^'"\n]+)\2|([\w.-]+))/;
const PUSH_OPTIONS_WITH_VALUE = new Set(['-o', '--push-option', '--repo', '--receive-pack', '--exec']);

export interface Segment {
  words: string[];
  dynamic: boolean;
  unreadable: boolean;
  separator: string;
  raw: string;
}

const UNRESOLVED = Symbol('unresolved');
type Dir = string | typeof UNRESOLVED;

export const programName = (word = ''): string => (word.split(/[\\/]/).pop() ?? '').toLowerCase().replace(/\.exe$/, '');
/** A word with the opener of a substitution or group stripped: `$(cd` is `cd`. */
const bareWord = (word: string): string => programName(word.replace(/^.*[$(`=<>]/s, ''));

/** Splits a command line into segments of unquoted words, the way the shell reads it. */
export function splitCommand(source: string, backslashEscapes: boolean): Segment[] {
  const text = source.replace(backslashEscapes ? /(?:\\|`)\r?\n/g : /`\r?\n/g, ' ');
  const segments: Segment[] = [];
  const heredocs: { owner: string[]; indented: boolean; quoted: boolean; delimiter: string }[] = [];
  let words: string[] = [];
  let word: string | null = null;
  let dynamic = false;
  let unreadable = false;
  let start = 0;
  const endWord = () => {
    if (word !== null) words.push(word);
    word = null;
  };
  const endSegment = (end: number, separator: string) => {
    endWord();
    if (words.length > 0 || dynamic) segments.push({ words, dynamic, unreadable, separator, raw: text.slice(start, end) });
    words = [];
    dynamic = false;
    unreadable = false;
  };
  const skipHeredocBodies = (from: number): number => {
    let position = from;
    for (const h of heredocs) {
      let body = '';
      while (position < text.length) {
        let end = text.indexOf('\n', position);
        if (end < 0) end = text.length;
        const line = text.slice(position, end).replace(/\r$/, '');
        position = end + 1;
        if ((h.indented ? line.trim() : line) === h.delimiter) break;
        body += `${line}\n`;
      }
      const owner = segments.find((s) => s.words === h.owner) ?? segments.at(-1);
      const reads = HEREDOC_SINKS.has(programName(owner?.words[0]));
      if (owner && (!reads || (!h.quoted && /\$\(|`/.test(body)))) {
        owner.dynamic = true;
        owner.raw += `\n${body}`;
      }
    }
    heredocs.length = 0;
    return position;
  };

  for (let i = 0; i < text.length; i++) {
    const char = text[i] as string;
    const heredoc = word === null && text.startsWith('<<', i) && text[i + 2] !== '<' && text[i - 1] !== '<' ? HEREDOC.exec(text.slice(i)) : null;
    if (char === "'" || char === '"') {
      word ??= '';
      let j = i + 1;
      for (; j < text.length && text[j] !== char; j++) {
        if (char === '"' && backslashEscapes && text[j] === '\\') {
          if ('"\\$`'.includes(text[j + 1] ?? '')) j++;
        } else if (char === '"' && !backslashEscapes && text[j] === '`') {
          dynamic = true;
          j++;
        }
        if (char === '"' && (text[j] === '`' || text.startsWith('$(', j))) dynamic = true;
        word += text[j] ?? '';
      }
      if (j >= text.length) unreadable = true;
      i = j;
    } else if (text.startsWith("$'", i) || text.startsWith('<#', i) || text.startsWith("@'", i) || text.startsWith('@"', i)) {
      unreadable = true;
      word = (word ?? '') + char;
    } else if (char === '#' && word === null) {
      while (i + 1 < text.length && text[i + 1] !== '\n') i++;
    } else if (char === '\\' && backslashEscapes) {
      word = (word ?? '') + (text[++i] ?? '');
    } else if (heredoc) {
      endWord();
      heredocs.push({ owner: words, indented: heredoc[1] === '-', quoted: Boolean(heredoc[2]), delimiter: (heredoc[3] ?? heredoc[4]) as string });
      i += heredoc[0].length - 1;
    } else if (/\s/.test(char) && char !== '\n') {
      endWord();
    } else if (char === ';' || char === '\n') {
      endSegment(i, ';');
      if (char === '\n' && heredocs.length > 0) i = skipHeredocBodies(i + 1) - 1;
      start = i + 1;
    } else if (char === '&' && (text[i - 1] === '>' || text[i + 1] === '>')) {
      word = (word ?? '') + char;
    } else if (char === '&' || char === '|') {
      const doubled = text[i + 1] === char;
      endSegment(i, doubled ? char + char : char);
      if (doubled) i++;
      start = i + 1;
    } else if ('(){}'.includes(char) && (word === null || ')}'.includes(char))) {
      endWord();
      words.push(char);
    } else {
      if (char === '`' || text.startsWith('$(', i) || text.startsWith('<(', i) || text.startsWith('>(', i)) dynamic = true;
      word = (word ?? '') + char;
    }
  }
  endSegment(text.length, '');
  return segments;
}

/** Resolves `target` against `from`; a Git Bash path (`/d/x`) is the drive path on Windows. */
function resolveDirectory(from: Dir, target: string, backslashEscapes: boolean, platform: string): Dir {
  // A backslash left in a Bash word was quoted. Git Bash on Windows reads it as a separator, as Node does.
  if (from === UNRESOLVED || target === '-' || NEEDS_A_SHELL.test(target) || (backslashEscapes && platform !== 'win32' && target.includes('\\'))) return UNRESOLVED;
  const drive = platform === 'win32' ? /^\/([a-z])(?:\/(.*))?$/i.exec(target) : null;
  return path.resolve(from, drive ? `${drive[1]}:/${drive[2] ?? ''}` : target);
}

/** The branch names a push writes: each refspec's destination, or the current branch when none is given. */
function pushTargets(args: string[], current: string, defaultTarget: () => string): string[] | 'all' {
  const positional: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (a === '--all' || a === '--mirror' || a === '--branches') return 'all';
    if (PUSH_OPTIONS_WITH_VALUE.has(a)) i++;
    else if (!a.startsWith('-')) positional.push(a);
  }
  const refspecs = positional.slice(1);
  if (refspecs.length === 0) return [defaultTarget()];
  return refspecs.map((spec) => {
    const s = spec.replace(/^\+/, '');
    const dst = s.includes(':') ? s.slice(s.indexOf(':') + 1) : s;
    const name = dst === 'HEAD' || dst === '' ? current : dst;
    return name.replace(/^refs\/heads\//, '');
  });
}

/** The branch a `git switch`/`git checkout` leaves checked out, when the text says so. */
function switchedTo(subcommand: string, args: string[], protectedBranches: readonly string[]): string | undefined {
  const create = args.findIndex((a) => (subcommand === 'switch' ? /^-[cC]$|^--create$|^--force-create$/ : /^-[bB]$/).test(a));
  if (create >= 0) return args[create + 1];
  const name = args.find((a) => !a.startsWith('-'));
  if (!name || args.includes('--')) return undefined;
  if (subcommand === 'switch' || protectedBranches.includes(name.replace(/^refs\/heads\//, ''))) return name.replace(/^refs\/heads\//, '');
  return undefined;
}

/** The variables a segment sets when it holds only assignments, or null. */
function assignmentIn(words: string[], powershell: boolean): [string, string][] | null {
  if (words.length === 0) return null;
  if (powershell) {
    const glued = /^\$(\w+)=(.*)$/s.exec(words[0] as string);
    if (glued && words.length === 1) return [[glued[1] as string, glued[2] as string]];
    const named = /^\$(\w+)$/.exec(words[0] as string);
    if (named && words[1] === '=' && words.length === 3) return [[named[1] as string, words[2] as string]];
    return null;
  }
  const pairs: [string, string][] = [];
  for (const w of words) {
    const m = /^(\w+)=(.*)$/s.exec(w);
    if (!m) return null;
    pairs.push([m[1] as string, m[2] as string]);
  }
  return pairs;
}

export interface TargetOptions {
  /** The session's directory (the hook input's cwd). */
  cwd: string;
  /** 'PowerShell' reads `\` as a path separator, not an escape. */
  tool?: string;
  branchAt?: BranchResolver;
  /** The project's guard policy (protected branches); Deir's default when absent. */
  policy?: GuardPolicy;
  /** The branch a push with no refspec updates; defaults to `@{push}`. */
  pushBranchAt?: BranchResolver;
  platform?: string;
}

/**
 * Why a command is refused because it merges, commits or pushes into a protected branch, or null.
 * Allowed anywhere else: a feature branch or worktree may merge origin/develop and commit.
 */
export function checkGitTarget(command: string, opts: TargetOptions): string | null {
  const policy = opts.policy ?? DEFAULT_POLICY;
  // Nothing protected: no merge, commit or push needs its target.
  if (policy.protectedBranches.length === 0) return null;
  const RULE = protectedRuleText(policy);
  const unresolvedWhy = `a merge, commit or push whose target branch could not be resolved from the command line (rule: ${RULE})`;
  const backslashEscapes = opts.tool !== 'PowerShell';
  const platform = opts.platform ?? process.platform;
  const resolver = opts.branchAt ?? gitBranchAt;
  const pushResolver = opts.pushBranchAt ?? gitPushBranchAt;
  const cache = new Map<string, string | null>();
  const assumed = new Map<string, string>();
  const branchAt = (dir: Dir): string | typeof UNRESOLVED => {
    if (dir === UNRESOLVED) return UNRESOLVED;
    const a = assumed.get(dir);
    if (a !== undefined) return a;
    if (!cache.has(dir)) cache.set(dir, resolver(dir));
    return cache.get(dir) ?? UNRESOLVED;
  };
  const isProtected = (b: string) => policy.protectedBranches.includes(b);
  const sessionDirectory = path.resolve(opts.cwd || process.cwd());
  const segments = splitCommand(command, backslashEscapes);
  const redirected = segments.some((s) => s.words.some((w) => REDIRECTS_GIT.test(w)));
  let directory: Dir = sessionDirectory;
  let runs = true;
  let previousSeparator = '';
  // Variables the line sets to plain text (W=D:/repo-x; git -C $W ...), so a later $W can be read.
  const variables = new Map<string, string>();
  const expand = (word: string): string =>
    word.replace(/\$\{(\w+)\}|\$(\w+)/g, (all, braced: string | undefined, bare: string | undefined) => variables.get((braced ?? bare) as string) ?? all);
  const resolveIn = (from: Dir, word: string): Dir => resolveDirectory(from, expand(word), backslashEscapes, platform);

  for (const segment of segments) {
    const pipedInto = previousSeparator === '|';
    previousSeparator = segment.separator;
    // NAME=value (Bash) or $NAME = value (PowerShell) and nothing else: it cannot fail, so what follows still runs.
    const assignment = assignmentIn(segment.words, opts.tool === 'PowerShell');
    if (assignment) {
      for (const [name, value] of assignment) {
        const text = expand(value);
        if (!segment.dynamic && !NEEDS_A_SHELL.test(text)) variables.set(name, text);
        else variables.delete(name);
      }
      if (segment.dynamic) runs = segment.separator === ';';
      if (segment.words.some((w) => DIRECTORY_COMMANDS.has(bareWord(w)))) directory = UNRESOLVED;
      continue;
    }
    let skip = 0;
    for (;;) {
      while (skip < segment.words.length && (ENV_ASSIGNMENT.test(segment.words[skip] as string) || PREFIX_WORDS.test(segment.words[skip] as string))) skip++;
      const wrapper = WRAPPERS.get(programName(segment.words[skip]));
      if (!wrapper) break;
      // Skip the wrapper, its options (and their values), then its own positional words (timeout's duration).
      skip++;
      while (skip < segment.words.length && (segment.words[skip] as string).startsWith('-')) {
        if (wrapper.withValue.has(segment.words[skip] as string)) skip++;
        skip++;
      }
      skip += wrapper.positional;
    }
    const [first, ...args] = segment.words.slice(skip);
    const program = programName(first);
    const isDirectoryCommand = DIRECTORY_COMMANDS.has(program);

    if (isDirectoryCommand || GLUED_CD.test(first ?? '')) {
      const trusted: boolean = runs && RUNS_AFTER.has(segment.separator) && skip === 0 && !segment.dynamic && isDirectoryCommand && !RETURNS_TO_PREVIOUS.has(program);
      const argument = args.find((w) => !DIRECTORY_FLAG.test(w));
      directory = trusted ? resolveIn(directory, argument ?? '-') : UNRESOLVED;
      runs = segment.separator === ';' || (segment.separator === '&&' && trusted);
      continue;
    }
    runs = segment.separator === ';';
    if (segment.words.some((w) => DIRECTORY_COMMANDS.has(bareWord(w)))) directory = UNRESOLVED;
    if (segment.unreadable && WRITES.test(segment.raw)) return unresolvedWhy;

    // A shell fed from a pipe (`cat <<EOF | bash`) runs text the hook cannot place; one running a script file
    // is like any other program. Inline code (`bash -c "..."`) is checked as text just below.
    if (SHELLS.has(program) && pipedInto && WRITES.test(command)) return unresolvedWhy;
    if (program !== 'git') {
      // Text that only names a git verb (a commit message) is fine where the branch it would write is not protected.
      const here = branchAt(directory);
      const printsOnly = TEXT_ONLY.has(program) && !SUBSTITUTED_WRITE.test(segment.raw) && here !== UNRESOLVED && !isProtected(here);
      if (!printsOnly && WRITES.test(segment.raw)) return unresolvedWhy;
      continue;
    }

    // git [global options] <subcommand> [args]
    let target: Dir = directory;
    let i = 0;
    for (; i < args.length && (args[i] as string).startsWith('-'); i++) {
      const option = args[i] as string;
      const dirOption = /^--(?:git-dir|work-tree)(?:=(.*))?$/.exec(option);
      if (option === '-C') target = resolveIn(target, args[++i] ?? '-');
      else if (dirOption) {
        // --work-tree names the checkout; --git-dir alone is read in place (rev-parse works inside a .git directory).
        const value = dirOption[1] ?? args[++i] ?? '-';
        if (option.startsWith('--work-tree') || !args.some((a) => a.startsWith('--work-tree'))) target = resolveIn(directory, value);
      } else if (GLOBAL_OPTIONS_WITH_VALUE.has(option)) {
        const value = args[i + 1] ?? '';
        if (/^alias\./i.test(value) && new RegExp(VERBS).test(value)) return unresolvedWhy; // -c alias.x=commit
        i++;
      }
    }
    const subcommand = (args[i] ?? '').toLowerCase();
    const rest = args.slice(i + 1);
    const hidden = SUBSTITUTED_WRITE.test(segment.raw) || (subcommand !== '' && !/^[a-z][a-z0-9-]*$/.test(subcommand));

    if (subcommand === 'switch' || subcommand === 'checkout') {
      const next = switchedTo(subcommand, rest, policy.protectedBranches);
      if (next !== undefined && target !== UNRESOLVED) assumed.set(target, next);
      continue;
    }
    const writes = BRANCH_WRITES.has(subcommand) && !(subcommand === 'pull' && rest.includes('--ff-only'));
    const pushes = subcommand === 'push';
    if (!writes && !pushes && !hidden) continue;
    if (redirected || hidden) return unresolvedWhy;
    const branch = branchAt(target);
    if (branch === UNRESOLVED) return unresolvedWhy;
    const where = `${String(target)}, on ${branch === 'HEAD' || !branch ? 'a detached HEAD' : branch}`;
    if (pushes) {
      const dst = pushTargets(rest, branch, () => (target === UNRESOLVED ? branch : (pushResolver(target) ?? branch)));
      if (dst === 'all') return `pushing every branch, protected ones included (${where}; rule: ${RULE})`;
      const hit = dst.find(isProtected);
      if (hit) return `pushing to ${hit} (${where}; rule: ${protectedRuleText(policy, hit)})`;
      continue;
    }
    if (isProtected(branch)) {
      const verb = subcommand === 'merge' || subcommand === 'pull' ? 'merging into' : subcommand === 'commit' ? 'committing on' : `${subcommand} on`;
      return `${verb} ${branch} (${where}; rule: ${protectedRuleText(policy, branch)})`;
    }
  }
  // Every git write was judged by its own directory above: wrappers, substitutions and unreadable text that
  // hold one were refused there. A `$(...)` elsewhere on the line (files=$(git diff --name-only)) is no reason.
  return null;
}
