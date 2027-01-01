// Adding a project from the dashboard: check a folder path given in any OS form, detect the stack of the
// code in it with the files that show each stack, and suggest which agents should work on it. Read-only:
// nothing here writes to the folder or to DEIR_HOME.
import fs from 'node:fs';
import path from 'node:path';
import { allAgents } from './company.js';
import { hostKind, parseProjectPath, resolveProjectPath, type HostKind, type PathStyle } from './ospath.js';
import { projectPaths } from './paths.js';
import { detectStack, loadStacks, type StackDef } from './stacks.js';
import { readText } from './util/fs.js';
import { asRecord } from './util/coerce.js';
import { LAYERS, type Company, type Layer, type Stack } from './types.js';

/** What the office can tell about a folder path. */
export interface PathCheck {
  /** The text as given (trimmed, quotes removed). */
  given: string;
  style: PathStyle | 'wsl-unc';
  /** Normalized form (forward slashes, dots resolved). */
  normalized: string;
  /** Where the office looks on this machine. */
  local: string;
  /** What to register (the given path, or a form this machine can open, for \\wsl$ paths on Linux). */
  register_as: string;
  host: HostKind;
  absolute: boolean;
  exists: boolean;
  is_directory: boolean;
  /** A .git folder or file at the top. */
  is_git_repo: boolean;
  /** No files other than .git (and hidden OS files): a new or empty repo. */
  is_empty: boolean;
  /** Already set up by Deir (.deir/project.yaml). */
  has_deir: boolean;
  /** Entries at the top (not counting .git). */
  entries: number;
  /** Plain-language problems that stop the path from being used here. */
  problems: string[];
  /** Plain-language notes (what the path means on this machine). */
  notes: string[];
}

/** \\wsl$\Ubuntu\home\me or \\wsl.localhost\Ubuntu\home\me: a Linux path of WSL seen from Windows. */
const WSL_UNC = /^(?:\\\\|\/\/)wsl(?:\$|\.localhost)[\\/]([^\\/]+)((?:[\\/].*)?)$/i;

const IGNORED = new Set(['.git', '.DS_Store', 'Thumbs.db', 'desktop.ini']);

/**
 * Check a project path: its form, what it means on this machine, and what is there. `host` defaults to
 * where this process runs (Windows, WSL or another POSIX system).
 */
export function checkProjectPath(input: string, opts: { host?: HostKind } = {}): PathCheck {
  const host = opts.host ?? hostKind();
  const parsed = parseProjectPath(input);
  const problems: string[] = [];
  const notes: string[] = [];
  let style: PathCheck['style'] = parsed.style;
  let local = '';
  let registerAs = parsed.given;
  const wsl = parsed.given.match(WSL_UNC);
  if (!parsed.given) problems.push('Enter the folder path.');
  else if (wsl && host !== 'windows') {
    // On Linux (WSL itself, or the same distro) the WSL share is the plain Linux path.
    style = 'wsl-unc';
    local = path.posix.normalize((wsl[2] ?? '/').replace(/\\/g, '/') || '/');
    registerAs = local;
    notes.push(`A WSL path seen from Windows. On this machine it is ${local}.`);
  } else if (parsed.style === 'relative') {
    problems.push('Use the full path, starting from the drive or from /.');
  } else {
    local = resolveProjectPath(parsed.given, { host });
    if (parsed.style === 'windows' && host === 'wsl') notes.push(`A Windows path. Deir runs in WSL here, so it opens ${local}.`);
    if (parsed.style === 'wsl' && host === 'windows') notes.push(`A WSL drive path. Deir runs on Windows here, so it opens ${local}.`);
    if ((parsed.style === 'windows' || parsed.style === 'unc') && host === 'posix') {
      notes.push('A Windows path, and Deir runs on macOS or Linux here: it cannot open it. Register it anyway if the code lives on that Windows machine; run "deir init" there.');
    }
  }
  let exists = false;
  let isDir = false;
  let isGit = false;
  let entries = 0;
  let hasDeir = false;
  if (local && !problems.length) {
    try {
      const st = fs.statSync(local);
      exists = true;
      isDir = st.isDirectory();
    } catch {
      exists = false;
    }
    if (exists && isDir) {
      let names: string[] = [];
      try {
        names = fs.readdirSync(local);
      } catch {
        problems.push('Deir cannot read this folder (permission denied).');
      }
      isGit = names.includes('.git');
      entries = names.filter((n) => !IGNORED.has(n)).length;
      hasDeir = fs.existsSync(projectPaths(local).config);
    } else if (exists) problems.push('This is a file, not a folder.');
  }
  return {
    given: parsed.given,
    style,
    normalized: style === 'wsl-unc' ? local : parsed.normalized,
    local,
    register_as: registerAs,
    host,
    absolute: style !== 'relative' && !!parsed.given,
    exists,
    is_directory: isDir,
    is_git_repo: isGit,
    is_empty: exists && isDir && entries === 0,
    has_deir: hasDeir,
    entries,
    problems,
    notes,
  };
}

/** One detected stack with the files that show it. */
export interface DetectedStack {
  id: string;
  label: string;
  layer: Layer;
  icon: string;
  evidence: string[];
}

const SKIP_DIRS = new Set(['node_modules', 'vendor', '.git', 'dist', 'build', '.next', '.nuxt', 'storage', 'bin', 'obj', '.venv', 'venv', '.deir']);

function listFiles(root: string, depth = 3): string[] {
  const out: string[] = [];
  const walk = (dir: string, d: number): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (SKIP_DIRS.has(e.name)) continue;
      const p = path.join(dir, e.name);
      const rel = path.relative(root, p).split(path.sep).join('/');
      if (e.isDirectory()) {
        out.push(rel + '/');
        if (d < depth) walk(p, d + 1);
      } else out.push(rel);
    }
  };
  walk(root, 0);
  return out;
}

function globToRe(pattern: string): RegExp {
  const esc = pattern.replace(/\/$/, '').replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*/g, '\u0000').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]').replace(/\u0000/g, '.*');
  return new RegExp(`^${esc}$`);
}

function jsonKeys(file: string, fields: string[]): Set<string> {
  try {
    const j = asRecord(JSON.parse(readText(file)));
    return new Set(fields.flatMap((f) => Object.keys(asRecord(j[f]))));
  } catch {
    return new Set();
  }
}

/** The files that show one stack (best effort; the detection itself is core's detectStack). */
function evidenceFor(st: StackDef, root: string, files: string[]): string[] {
  const rule = st.detect;
  const found: string[] = [];
  if (!rule) return found;
  const byBase = (base: string) => files.filter((f) => (f.split('/').pop() ?? '') === base);
  for (const [base, names, fields] of [
    ['package.json', rule.npm, ['dependencies', 'devDependencies', 'peerDependencies']],
    ['composer.json', rule.composer, ['require', 'require-dev']],
  ] as const) {
    if (!names.length) continue;
    for (const f of byBase(base)) {
      const keys = jsonKeys(path.join(root, f), [...fields]);
      const hit = names.find((n) => keys.has(n));
      if (hit) found.push(`${f} (${hit})`);
    }
  }
  if (rule.python.length) {
    for (const f of files.filter((x) => /(^|\/)(requirements\.txt|pyproject\.toml|Pipfile)$/.test(x))) {
      const text = readText(path.join(root, f)).toLowerCase();
      const hit = rule.python.find((n) => new RegExp(`^\\s*["']?${n.toLowerCase().replace(/[.+^${}()|[\]\\]/g, '\\$&')}\\b`, 'm').test(text));
      if (hit) found.push(`${f} (${hit})`);
    }
  }
  if (rule.gem.length) {
    for (const f of byBase('Gemfile')) {
      const text = readText(path.join(root, f));
      const hit = rule.gem.find((n) => text.includes(`'${n}'`) || text.includes(`"${n}"`));
      if (hit) found.push(`${f} (${hit})`);
    }
  }
  if (rule.env.length) {
    for (const f of files.filter((x) => /(^|\/)(\.env\.example|docker-compose\.ya?ml|compose\.ya?ml)$/.test(x))) {
      const text = readText(path.join(root, f)).toLowerCase();
      const hit = rule.env.find((n) => text.includes(n === 'redis' ? 'redis' : n));
      if (hit) found.push(f.endsWith('.env.example') && hit === 'redis' ? `${f} (REDIS_HOST)` : f);
    }
  }
  for (const pattern of rule.files) {
    const re = globToRe(pattern);
    const hit = files.find((f) => re.test(f.replace(/\/$/, '')));
    if (hit) found.push(hit.replace(/\/$/, ''));
  }
  for (const t of rule.text) {
    const re = globToRe(t.file);
    const hit = files.find((f) => re.test(f) && readText(path.join(root, f)).includes(t.contains));
    if (hit) found.push(hit);
  }
  return [...new Set(found)].slice(0, 3);
}

/** Detect the stack of the code in `root` (core's detectStack) and the files that show each stack. */
export function detectStackWithEvidence(root: string): { stack: Stack; detected: DetectedStack[] } {
  const stack = detectStack(root);
  const files = listFiles(root);
  const catalog = loadStacks();
  const detected: DetectedStack[] = [];
  for (const layer of LAYERS) {
    for (const id of stack[layer] ?? []) {
      const st = catalog.get(id);
      if (!st) continue;
      const evidence = evidenceFor(st, root, files);
      detected.push({ id, label: st.label, layer, icon: st.icon, evidence: evidence.length ? evidence : st.alwaysWith ? [`comes with every ${st.alwaysWith} stack`] : [] });
    }
  }
  return { stack, detected };
}

/** An agent of the roster with Deir's suggestion for a project with this stack. */
export interface StaffSuggestion {
  role: string;
  name: string;
  department: string;
  description: string;
  runtime: string;
  /** Switched on in the organization's roster. */
  enabled: boolean;
  suggested: boolean;
  reason: string;
}

const ALWAYS = new Set(['chief-of-staff', 'researcher', 'product-manager', 'qa-tester', 'tech-writer']);
const ALWAYS_REASON: Record<string, string> = {
  'chief-of-staff': 'Runs every project',
  researcher: 'Researches each request before the spec',
  'product-manager': 'Writes the spec for each request',
  'qa-tester': 'Tests every change (build and lint, with tests to add, where there are none yet)',
  'tech-writer': 'Writes the docs the Definition of Done asks for',
};
const SIDE_LAYERS = new Set<string>(['qa', 'database']);

/**
 * Who should work on a project with this stack: every enabled agent whose stack layers meet the stack's
 * (or all layers), plus the chief of staff, the researcher, the product manager, the QA tester and the tech writer (whatever the stack). A new project with no stack yet gets
 * the architect for the proposal. Per-release agents (marketing) are listed but not suggested.
 */
export function suggestStaff(company: Company, stack: Partial<Stack>, opts: { isNew?: boolean } = {}): StaffSuggestion[] {
  const layers = new Set(LAYERS.filter((l) => (stack[l] ?? []).length));
  const catalog = loadStacks();
  const labels = (layer: string) => (stack[layer as Layer] ?? []).map((id) => catalog.get(id)?.label ?? id);
  return allAgents(company).map((a) => {
    let suggested = false;
    let reason = '';
    if (!a.enabled) reason = 'Switched off in the roster';
    else if (a.perRelease) reason = 'Works once per release, on request';
    else if (ALWAYS.has(a.role)) {
      suggested = true;
      reason = ALWAYS_REASON[a.role] ?? '';
    } else if (a.role === 'architect' && opts.isNew) {
      suggested = true;
      reason = layers.size ? 'Scaffolds the empty repo from the stack' : 'Proposes the stack for you to approve';
    } else if (opts.isNew && !layers.size && (a.role === 'ui-designer' || a.role === 'design-critic')) {
      suggested = true;
      reason = 'A design can come before the stack';
    } else if (a.stackLayers.includes('all')) {
      suggested = layers.size > 0 || !!opts.isNew;
      reason = a.role === 'code-reviewer' ? 'Reviews every change' : a.role === 'security-reviewer' ? 'Reviews every change for security' : 'Works on every stack';
    } else {
      // QA and database are side layers of builders and DevOps: they count for an agent whose main layer
      // they are (QA for the tester), or when the stack has nothing else.
      const onlySide = [...layers].every((l) => SIDE_LAYERS.has(l));
      const hit = a.stackLayers.filter((l, i) => layers.has(l as Layer) && (!SIDE_LAYERS.has(l) || i === 0 || onlySide));
      if (hit.length) {
        suggested = true;
        reason = `${hit.flatMap(labels).slice(0, 3).join(', ')} in the stack`;
      } else reason = a.stackLayers.length ? `No ${a.stackLayers.join(' or ')} in the stack` : 'On request';
    }
    return { role: a.role, name: a.name, department: a.department, description: a.description, runtime: a.runtime, enabled: a.enabled, suggested, reason };
  });
}

/**
 * The roles to staff on a project with this stack: the agents suggestStaff picks (the same rules as "Add
 * project" in the dashboard). Stored as `agents:` in .deir/project.yaml by "deir init".
 */
export function staffRoles(company: Company, stack: Partial<Stack>, opts: { isNew?: boolean } = {}): string[] {
  return suggestStaff(company, stack, opts)
    .filter((s) => s.suggested)
    .map((s) => s.role);
}
