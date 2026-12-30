// Writing adapter output into a repo: whole files, marker sections in shared files (AGENTS.md), an
// idempotent merge of hook settings into .claude/settings.local.json, and removal of stale generated files.
import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { asArray, asRecord, asString, isRecord, readJson, readText, writeJson, writeText } from '@deir/core';
import { GENERATED_MARK, type FileWrite, type HookSettings } from './types.js';

/** Replace the block between `<!-- deir:<id>:start -->` and `<!-- deir:<id>:end -->`, or append it. */
export function mergeSection(existing: string, id: string, content: string): string {
  const start = `<!-- deir:${id}:start -->`;
  const end = `<!-- deir:${id}:end -->`;
  const block = `${start}\n${content.trim()}\n${end}`;
  const i = existing.indexOf(start);
  const j = existing.indexOf(end);
  if (i >= 0 && j > i) return existing.slice(0, i) + block + existing.slice(j + end.length);
  const base = existing.trimEnd();
  return (base ? `${base}\n\n` : '') + block + '\n';
}

/** A file Deir wanted to write where the repo already has its own file: Deir wrote its copy elsewhere. */
export interface WriteClash {
  path: string;
  /** Where Deir's file went instead, or null when that name was taken too (nothing written). */
  renamedTo: string | null;
}

/** "<dir>/deir-<name>" for a clashing path (".claude/commands/feature.md" -> ".claude/commands/deir-feature.md"). */
function deirName(rel: string): string {
  const i = rel.lastIndexOf('/');
  const base = rel.slice(i + 1);
  return `${rel.slice(0, i + 1)}deir-${base.startsWith('deir-') ? `own-${base.slice(5)}` : base}`;
}

/** Content for a renamed file: the front-matter name follows the new file name, so the two do not collide. */
function renamedContent(content: string, from: string, to: string): string {
  const oldName = from.slice(from.lastIndexOf('/') + 1).replace(/\.md$/, '');
  const newName = to.slice(to.lastIndexOf('/') + 1).replace(/\.md$/, '');
  return content.replace(new RegExp(`^(---\\n(?:[^\\n]*\\n)*?name: )${oldName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'm'), `$1${newName}`);
}

/**
 * True when a whole file at `abs` belongs to the repo, not to Deir: it exists and has no generated mark.
 * Deir never writes over such a file.
 */
export function isForeignFile(abs: string): boolean {
  return fs.existsSync(abs) && !readText(abs).includes(GENERATED_MARK);
}

/** One file a render changes. */
export interface FileChange {
  /** Repo-relative, with forward slashes. */
  path: string;
  kind: 'add' | 'update' | 'remove';
}

const NO_FILE = '\0';

/** How a file with this text now would change, or null when only its line endings differ (a git checkout's). */
export function changeOf(rel: string, before: string, after: string): FileChange | null {
  if (before === NO_FILE) return { path: rel, kind: 'add' };
  return before.replace(/\r\n/g, '\n') === after.replace(/\r\n/g, '\n') ? null : { path: rel, kind: 'update' };
}

/**
 * Write adapter output. Later writes to the same path win; sections are merged into the existing file. A
 * whole file never replaces one the repo owns (no generated mark): Deir writes "deir-<name>" next to it
 * and reports the clash in `clashes`. With `plan`, nothing is written: the changes are listed there.
 */
export function applyWrites(root: string, writes: FileWrite[], clashes: WriteClash[] = [], plan?: FileChange[]): string[] {
  const written = new Set<string>();
  const put = (rel: string, before: string, after: string): void => {
    written.add(rel);
    if (!plan) {
      if (before !== after) writeText(path.join(root, ...rel.split('/')), after);
      return;
    }
    const change = changeOf(rel, before, after);
    if (change) plan.push(change);
  };
  const sections = new Map<string, { id: string; content: string }[]>();
  const whole = new Map<string, string>();
  for (const w of writes) {
    if (w.mode === 'section') {
      const list = sections.get(w.path) ?? [];
      const id = w.sectionId ?? 'deir';
      const at = list.findIndex((s) => s.id === id);
      if (at >= 0) list[at] = { id, content: w.content };
      else list.push({ id, content: w.content });
      sections.set(w.path, list);
    } else whole.set(w.path, w.content);
  }
  for (const [rel0, content0] of whole) {
    let rel = rel0;
    let content = content0;
    if (isForeignFile(path.join(root, ...rel.split('/')))) {
      const alt = deirName(rel);
      if (isForeignFile(path.join(root, ...alt.split('/')))) {
        clashes.push({ path: rel0, renamedTo: null });
        continue;
      }
      clashes.push({ path: rel0, renamedTo: alt });
      content = renamedContent(content, rel, alt);
      rel = alt;
    }
    put(rel, readText(path.join(root, ...rel.split('/')), NO_FILE), content);
  }
  for (const [rel, list] of sections) {
    const abs = path.join(root, ...rel.split('/'));
    const before = readText(abs, NO_FILE);
    let text = before === NO_FILE ? '' : before;
    for (const s of list) text = mergeSection(text, s.id, s.content);
    put(rel, before, text);
  }
  return [...written].sort();
}

/** Folders whose generated files are owned by deir. */
const GENERATED_DIRS = ['.claude/agents', '.claude/skills', '.claude/commands', '.agents/skills'];

/** Remove generated files (marked with GENERATED_MARK) that the latest render did not produce; `dry` only lists them. */
export function removeStale(root: string, keep: string[], dry = false): string[] {
  const keepSet = new Set(keep);
  const removed: string[] = [];
  const visit = (dir: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) {
        const before = removed.length;
        visit(abs);
        if (!dry && fs.existsSync(abs) && fs.readdirSync(abs).length === 0 && (/deir-/.test(e.name) || removed.length > before)) fs.rmdirSync(abs);
        continue;
      }
      const rel = path.relative(root, abs).split(path.sep).join('/');
      if (keepSet.has(rel) || !e.name.endsWith('.md')) continue;
      if (readText(abs).includes(GENERATED_MARK)) {
        if (!dry) fs.unlinkSync(abs);
        removed.push(rel);
      }
    }
  };
  for (const d of GENERATED_DIRS) visit(path.join(root, ...d.split('/')));
  return removed.sort();
}

/** True for a hook entry that runs `deir hook ...` (exec form or shell form). */
function isDeirHook(h: unknown): boolean {
  const r = asRecord(h);
  const args = asArray(r.args).map((a) => asString(a));
  const at = args.indexOf('hook');
  if (at >= 1 && /(?:^|[\\/])(?:cli[\\/]dist[\\/]main\.js|deir(?:\.cmd|\.mjs|\.js)?)$/.test(args[at - 1] ?? '')) return true;
  if (at === 0 && /(?:^|[\\/])deir(?:\.cmd|\.exe)?$/.test(asString(r.command))) return true;
  return /\bdeir(?:\.cmd|\.mjs)?["']?\s+hook\s/.test(asString(r.command));
}

/**
 * Merge hook settings into an existing settings object: previous deir hooks are removed, ours are
 * appended, and every other key and hook is kept as it was. Running it twice gives the same result.
 */
export function mergeHookSettings(existing: unknown, ours: HookSettings): Record<string, unknown> {
  const out: Record<string, unknown> = { ...asRecord(existing) };
  const hooks: Record<string, unknown> = { ...asRecord(out.hooks) };
  for (const [event, value] of Object.entries(hooks)) {
    const groups = asArray(value)
      .map((g) => {
        const group = asRecord(g);
        return { ...group, hooks: asArray(group.hooks).filter((h) => !isDeirHook(h)) };
      })
      .filter((g) => g.hooks.length > 0);
    if (groups.length) hooks[event] = groups;
    else delete hooks[event];
  }
  for (const [event, groups] of Object.entries(ours.hooks)) {
    hooks[event] = [...asArray(hooks[event]), ...groups];
  }
  out.hooks = hooks;
  return out;
}

/**
 * Merge hook settings into a JSON settings file (created when missing). Throws if it is not valid JSON.
 * Returns whether that changes the settings; `dry` writes nothing.
 */
export function mergeHookSettingsFile(file: string, ours: HookSettings, dry = false): boolean {
  let current: unknown = {};
  if (fs.existsSync(file)) {
    current = readJson(file, undefined);
    if (current === undefined || !isRecord(current)) throw new Error(`${file} is not a JSON object; fix it and run "deir sync" again`);
  }
  const next = mergeHookSettings(current, ours);
  if (!dry) writeJson(file, next);
  return !isDeepStrictEqual(current, next);
}
