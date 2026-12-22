// Stacks: detect a project's stack from its files, and normalize a declared stack.
import fs from 'node:fs';
import path from 'node:path';
import { dataDir } from './paths.js';
import { readText, readYaml } from './util/fs.js';
import { asArray, asRecord, asString, asStringList, isRecord } from './util/coerce.js';
import type { Layer, Stack } from './types.js';
import { LAYERS } from './types.js';

/** Detection rule of one stack (all optional; any match counts). */
interface DetectRule {
  npm: string[];
  composer: string[];
  python: string[];
  gem: string[];
  env: string[];
  files: string[];
  text: { file: string; contains: string }[];
}

/** A tool a stack expects in the project, whose skills come with it (Laravel Boost for Laravel). */
export interface StackToolDef {
  name: string;
  /** The GitHub owner/repo its skills come from, to count them. */
  source: string;
  /** What shows the tool is there. */
  detect: DetectRule;
  /** What a person runs in the project to add it, in order. */
  commands: string[];
}

function detectRule(d: Record<string, unknown>): DetectRule {
  return {
    npm: asStringList(d.npm),
    composer: asStringList(d.composer),
    python: asStringList(d.python),
    gem: asStringList(d.gem),
    env: asStringList(d.env),
    files: asStringList(d.files),
    text: asArray(d.text).map((t) => ({ file: asString(asRecord(t).file), contains: asString(asRecord(t).contains) })),
  };
}

/** One stack entry of data/stacks.yaml. */
export interface StackDef {
  id: string;
  layer: Layer;
  /** Display name, e.g. "Next.js". */
  label: string;
  /** Other names people use, for search and for ids typed by hand ("next.js", "nextjs"). */
  aliases: string[];
  /** A short icon slug for the UI to draw (a Simple Icons slug where one exists, e.g. "nextdotjs"). */
  icon: string;
  /** One of the most common stacks (shown first in pickers). */
  popular: boolean;
  /**
   * On the project's Stack card: the core stack (language, framework, database and cache, tests, CI and
   * infra). false: a UI kit, a library, an ORM or a practice, still in the stack for its skills.
   */
  core: boolean;
  detect: DetectRule | null;
  /** Tools the stack expects in the project (data/stacks.yaml `tooling`). */
  tools: StackToolDef[];
  alwaysWith?: Layer;
  /** Raw entry, for display (skills, risks). */
  raw: Record<string, unknown>;
}

/** Skills for a stack: its own packs, or the generic skills of its layer when it has none. */
export interface StackSkills {
  from: 'stack' | 'layer' | 'always';
  primary: unknown[];
  fallback?: unknown;
}

let cache: Map<string, StackDef> | null = null;
let layerDefaults: Map<Layer, unknown[]> | null = null;
let alwaysSkills: unknown[] = [];

function isLayer(v: string): v is Layer {
  return (LAYERS as readonly string[]).includes(v);
}

/** All stacks from data/stacks.yaml, by id. */
export function loadStacks(): Map<string, StackDef> {
  if (cache) return cache;
  const doc = asRecord(readYaml(path.join(dataDir(), 'stacks.yaml')));
  const out = new Map<string, StackDef>();
  layerDefaults = new Map();
  for (const [layer, v] of Object.entries(asRecord(doc.layer_defaults))) if (isLayer(layer)) layerDefaults.set(layer, asArray(v));
  alwaysSkills = asArray(doc.always);
  for (const [id, v] of Object.entries(asRecord(doc.stacks))) {
    const st = asRecord(v);
    const layer = asString(st.layer);
    if (!isLayer(layer)) continue;
    const d = isRecord(st.detect) ? st.detect : null;
    const always = asString(st.always_with);
    out.set(id, {
      id,
      layer,
      label: asString(st.label, id),
      aliases: asStringList(st.aliases),
      icon: asString(st.icon, id),
      popular: st.popular === true,
      core: st.core !== false,
      raw: st,
      ...(isLayer(always) ? { alwaysWith: always } : {}),
      detect: d && detectRule(d),
      tools: asArray(st.tooling).flatMap((t) => {
        const r = asRecord(t);
        const name = asString(r.name);
        const commands = asStringList(r.commands);
        if (!name || !commands.length || !isRecord(r.detect)) return [];
        return [{ name, source: asString(r.source), detect: detectRule(r.detect), commands }];
      }),
    });
  }
  cache = out;
  return out;
}

/** An empty stack (every layer with no ids). */
export function emptyStack(): Stack {
  return Object.fromEntries(LAYERS.map((l) => [l, []])) as unknown as Stack;
}

/** Lowercase letters and digits only: "Next.js" -> "nextjs", "ASP.NET Core" -> "aspnetcore". */
function squash(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9+#]/g, '');
}

/**
 * The stack id for a name typed by a person: an id as is, or a label or alias ("Next.js", "next",
 * "postgresql") when exactly one stack has it. Undefined when nothing or several stacks match.
 */
export function resolveStackId(text: string): string | undefined {
  const stacks = loadStacks();
  if (stacks.has(text)) return text;
  const key = squash(text);
  if (!key) return undefined;
  const hits = [...stacks.values()].filter((st) => squash(st.id) === key || squash(st.label) === key || st.aliases.some((a) => squash(a) === key));
  return hits.length === 1 ? hits[0]?.id : undefined;
}

/**
 * Search the catalog by id, label and aliases (case and punctuation ignored): exact matches first, then
 * prefixes, then any match inside a name. Popular stacks first within each rank. An empty query
 * returns every stack in catalog order.
 */
export function searchStacks(q: string, opts: { layer?: Layer; popular?: boolean } = {}): StackDef[] {
  const all = [...loadStacks().values()].filter((st) => (!opts.layer || st.layer === opts.layer) && (!opts.popular || st.popular));
  const key = squash(q);
  if (!key) return all;
  const rank = (st: StackDef): number => {
    const names = [st.id, st.label, ...st.aliases].map(squash).filter(Boolean);
    if (names.some((n) => n === key)) return 0;
    if (names.some((n) => n.startsWith(key))) return 1;
    // Words of the label ("Rust Axum" -> "axum"), then anywhere.
    if ([st.label, ...st.aliases].some((n) => n.toLowerCase().split(/[\s/(),.-]+/).some((w) => squash(w).startsWith(key)))) return 2;
    if (names.some((n) => n.includes(key))) return 3;
    return -1;
  };
  return all
    .map((st, i) => ({ st, i, r: rank(st) }))
    .filter((x) => x.r >= 0)
    .sort((a, b) => a.r - b.r || Number(b.st.popular) - Number(a.st.popular) || a.i - b.i)
    .map((x) => x.st);
}

/**
 * The skills for a stack: its own primary and fallback packs from data/stacks.yaml, else the generic
 * skills of its layer (layer_defaults), else the skills every engineering agent uses (always).
 * Capability resolution does the same through capabilities.yaml: a stack without a by_stack entry
 * gets the capability's default.
 */
export function stackSkills(id: string): StackSkills {
  const st = loadStacks().get(id);
  const primary = st ? asArray(st.raw.primary) : [];
  if (st && primary.length) return { from: 'stack', primary, ...(st.raw.fallback !== undefined ? { fallback: st.raw.fallback } : {}) };
  const layer = st ? layerDefaults?.get(st.layer) ?? [] : [];
  if (layer.length) return { from: 'layer', primary: layer };
  return { from: 'always', primary: alwaysSkills };
}

/** Normalize a declared stack: a map by layer, or a string like "laravel-inertia-react". */
export function normalizeStack(v: unknown): Stack {
  const out = emptyStack();
  const stacks = loadStacks();
  if (typeof v === 'string') {
    for (const part of v.split(/[\s,]+/)) {
      const id = resolveStackId(part);
      const st = id ? stacks.get(id) : undefined;
      if (st && id && !out[st.layer].includes(id)) out[st.layer].push(id);
    }
    return out;
  }
  for (const [layer, list] of Object.entries(asRecord(v))) {
    // Labels and aliases typed by hand ("Next.js", "postgresql") become ids; unknown names stay, so
    // stackProblems can name them.
    if (isLayer(layer)) out[layer] = [...new Set(asStringList(list).map((x) => (stacks.has(x) ? x : resolveStackId(x) ?? x)))];
  }
  return out;
}

/** Problems with a declared stack: unknown ids, or ids under the wrong layer. */
export function stackProblems(stack: Stack): string[] {
  const stacks = loadStacks();
  const bad: string[] = [];
  for (const layer of LAYERS) {
    for (const id of stack[layer] ?? []) {
      const st = stacks.get(id);
      if (!st) bad.push(`${layer}: ${id} is not in data/stacks.yaml`);
      else if (st.layer !== layer) bad.push(`${layer}: ${id} belongs to ${st.layer}`);
    }
  }
  return bad;
}

/** Every stack id of a stack, flattened in layer order. */
export function stackIds(stack: Stack): string[] {
  return LAYERS.flatMap((l) => stack[l] ?? []);
}

/** One line like "frontend=react,inertia; backend=laravel". */
export function stackLine(stack: Stack): string {
  return LAYERS.filter((l) => (stack[l] ?? []).length).map((l) => `${l}=${stack[l].join(',')}`).join('; ') || '(none detected)';
}

/** Merge two stacks; `over` wins for every layer it names. */
export function mergeStack(base: Stack, over: Partial<Stack>): Stack {
  const out = { ...emptyStack(), ...base };
  for (const l of LAYERS) {
    const v = over[l];
    if (v && v.length) out[l] = [...v];
  }
  return out;
}

const SKIP_DIRS = new Set(['node_modules', 'vendor', '.git', 'dist', 'build', '.next', '.nuxt', 'storage', 'bin', 'obj', '.venv', 'venv', '.deir']);

/** Files up to `depth` folders down, as forward-slash relative paths (folders end with "/"). */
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

interface Signals {
  files: string[];
  npm: Set<string>;
  composer: Set<string>;
  python: Set<string>;
  gem: Set<string>;
  env: Set<string>;
}

function jsonKeys(file: string, fields: string[]): string[] {
  try {
    const j = asRecord(JSON.parse(readText(file)));
    return fields.flatMap((f) => Object.keys(asRecord(j[f])));
  } catch {
    return [];
  }
}

function signals(root: string): Signals {
  const files = listFiles(root);
  const s: Signals = { files, npm: new Set(), composer: new Set(), python: new Set(), gem: new Set(), env: new Set() };
  for (const f of files) {
    const base = f.split('/').pop() ?? '';
    const abs = path.join(root, f);
    if (base === 'package.json') {
      for (const k of jsonKeys(abs, ['dependencies', 'devDependencies', 'peerDependencies'])) s.npm.add(k);
    } else if (base === 'composer.json') {
      for (const k of jsonKeys(abs, ['require', 'require-dev'])) s.composer.add(k);
    } else if (base === 'requirements.txt' || base === 'pyproject.toml' || base === 'Pipfile') {
      for (const m of readText(abs).toLowerCase().matchAll(/^\s*["']?([a-z0-9_.-]+)/gm)) if (m[1]) s.python.add(m[1]);
    } else if (base === 'Gemfile') {
      for (const m of readText(abs).matchAll(/gem\s+["']([\w-]+)["']/g)) if (m[1]) s.gem.add(m[1]);
    } else if (base === '.env.example') {
      const text = readText(abs);
      const m = text.match(/^DB_CONNECTION=(\w+)/m);
      if (m?.[1]) s.env.add(m[1].toLowerCase());
      if (/^REDIS_HOST=/m.test(text)) s.env.add('redis');
      // The services Laravel (and similar) apps name in their env: broadcast:reverb, queue:sqs, disk:s3, mail:ses.
      for (const [key, name] of [['BROADCAST_CONNECTION', 'broadcast'], ['BROADCAST_DRIVER', 'broadcast'], ['QUEUE_CONNECTION', 'queue'], ['FILESYSTEM_DISK', 'disk'], ['MAIL_MAILER', 'mail']] as const) {
        const v = text.match(new RegExp(`^${key}=["']?([\\w-]+)`, 'm'))?.[1]?.toLowerCase();
        if (v) s.env.add(`${name}:${v}`);
      }
    } else if (/^(docker-compose|compose)\.ya?ml$/.test(base)) {
      // The image's own name: "getmeili/meilisearch:v1.12" -> meilisearch, "postgres:17" -> postgres.
      for (const m of readText(abs).matchAll(/image:\s*["']?([\w./-]+)/g)) {
        const img = (m[1] ?? '').split('/').pop()?.replace(/[^a-z]+$/, '') ?? '';
        s.env.add(img === 'postgres' ? 'pgsql' : img === 'mongo' ? 'mongodb' : img);
      }
    }
  }
  return s;
}

function globMatch(pattern: string, file: string): boolean {
  const f = file.replace(/\/$/, '');
  if (!pattern.includes('*')) return f === pattern || f.endsWith('/' + pattern);
  const re = new RegExp(
    '(^|/)' + pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*\//g, '(.*/)?').replace(/\*/g, '[^/]*') + '$',
  );
  return re.test(f);
}

function matches(rule: DetectRule, sig: Signals, root: string): boolean {
  if (rule.npm.some((n) => sig.npm.has(n))) return true;
  if (rule.composer.some((n) => sig.composer.has(n))) return true;
  if (rule.python.some((n) => sig.python.has(n.toLowerCase()))) return true;
  if (rule.gem.some((n) => sig.gem.has(n))) return true;
  if (rule.env.some((n) => sig.env.has(n))) return true;
  if (rule.files.some((p) => sig.files.some((f) => globMatch(p, f)))) return true;
  for (const t of rule.text) {
    for (const f of sig.files.filter((x) => globMatch(t.file, x))) {
      if (readText(path.join(root, f)).includes(t.contains)) return true;
    }
  }
  return false;
}

/** Frontend entries that style, type or build the code: they are not its framework. */
const NOT_A_FRAMEWORK = new Set(['html-css-js', 'tailwind', 'bootstrap', 'shadcn', 'mui', 'threejs', 'a11y', 'typescript', 'vite']);

/**
 * Drops what a stack no longer needs: "html-css-js" (a vague entry for plain pages) once a real frontend
 * framework is in it.
 */
export function pruneStack(stack: Stack): Stack {
  const out = { ...stack };
  if (out.frontend.includes('html-css-js') && out.frontend.some((id) => !NOT_A_FRAMEWORK.has(id))) out.frontend = out.frontend.filter((id) => id !== 'html-css-js');
  return out;
}

const SOURCE = /\.(ts|tsx|js|jsx|mjs|cjs|vue|svelte|php|py)$/;
/** Firestore or the Realtime Database in code (the web SDK, the Admin SDK, or kreait in PHP). */
const FIREBASE_DATABASE = /firebase(-admin)?\/(firestore|database)\b|getFirestore\(|createFirestore\(|createDatabase\(/;
/** Firebase Cloud Messaging in code. */
const FIREBASE_MESSAGING = /firebase(-admin)?\/messaging\b|getMessaging\(|createMessaging\(/;

/** Does the app's own code (not built or public files) match? */
function codeMatches(root: string, re: RegExp): boolean {
  const walk = (dir: string, d: number): boolean => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return false;
    }
    for (const e of entries) {
      if (SKIP_DIRS.has(e.name) || (d === 0 && e.name === 'public')) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (d < 6 && walk(p, d + 1)) return true;
      } else if (SOURCE.test(e.name) && re.test(readText(p))) return true;
    }
    return false;
  };
  return walk(root, 0);
}

/**
 * Detect the stack of the code in `root`, layer by layer. `ruledOut`: ids whose package is there but that
 * the code shows are not what the entry means (Firebase used only for push messages is not a database), so
 * a merge with an older stack drops them.
 */
export function detectStackReport(root: string): { stack: Stack; ruledOut: string[] } {
  let out = emptyStack();
  const ruledOut: string[] = [];
  const sig = signals(root);
  const stacks = loadStacks();
  for (const st of stacks.values()) {
    if (st.detect && matches(st.detect, sig, root)) out[st.layer].push(st.id);
  }
  // Blade only counts when there are Blade views, not just because Laravel is there.
  if (out.frontend.includes('blade') && !sig.files.some((f) => f.endsWith('.blade.php'))) {
    out.frontend = out.frontend.filter((x) => x !== 'blade');
  }
  // Firebase is a database here only when the code reads Firestore or the Realtime Database.
  const firebaseSdk = out.database.includes('firebase');
  if (firebaseSdk && !codeMatches(root, FIREBASE_DATABASE)) {
    out.database = out.database.filter((x) => x !== 'firebase');
    ruledOut.push('firebase');
  }
  // Push messages through Firebase: a service of its own.
  if (firebaseSdk && !out.services.includes('fcm') && codeMatches(root, FIREBASE_MESSAGING)) out.services.push('fcm');
  // Entries like a11y come with every project that has their layer.
  for (const st of stacks.values()) {
    if (st.alwaysWith && out[st.alwaysWith].length && !out[st.layer].includes(st.id)) out[st.layer].push(st.id);
  }
  const pruned = pruneStack(out);
  if (pruned.frontend.length < out.frontend.length) ruledOut.push('html-css-js');
  out = pruned;
  return { stack: out, ruledOut };
}

/** A tool the project's stack expects that its code does not have yet. */
export interface MissingStackTool {
  stack: string;
  stack_label: string;
  name: string;
  source: string;
  commands: string[];
  /** The stack's own files are in the repo, so the commands can run now (an empty repo has nothing to add it to). */
  ready: boolean;
}

/**
 * The tools the declared stack expects that the code in `root` does not have: Laravel without Laravel Boost.
 * Deir only names them and their commands; a person runs them, since they change the project's files.
 */
export function missingStackTools(root: string, stack: Stack): MissingStackTool[] {
  const stacks = loadStacks();
  const ids = stackIds(stack).filter((id) => stacks.get(id)?.tools.length);
  if (!ids.length) return [];
  const sig = signals(root);
  const out: MissingStackTool[] = [];
  for (const id of ids) {
    const st = stacks.get(id)!;
    const ready = !!st.detect && matches(st.detect, sig, root);
    for (const tool of st.tools) {
      if (matches(tool.detect, sig, root)) continue;
      out.push({ stack: id, stack_label: st.label, name: tool.name, source: tool.source, commands: tool.commands, ready });
    }
  }
  return out;
}

/** Detect the stack of the code in `root`, layer by layer. */
export function detectStack(root: string): Stack {
  return detectStackReport(root).stack;
}

/** The core stack of a project, for its Stack card: the entries marked core (and any id not in the catalog). */
export function coreStack(stack: Partial<Stack>): Stack {
  const stacks = loadStacks();
  const out = emptyStack();
  for (const layer of LAYERS) out[layer] = (stack[layer] ?? []).filter((id) => stacks.get(id)?.core !== false);
  return out;
}
