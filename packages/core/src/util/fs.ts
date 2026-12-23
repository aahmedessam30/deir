// File helpers shared by every package. Files are the source of truth in v0, so writes are atomic
// (write to a temp file, then rename) and logs are append-only JSONL.
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';

/** Create a directory (and parents) if it does not exist, and return it. */
export function ensureDir(dir: string): string {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** Read a UTF-8 text file, normalizing Windows line endings. Returns `fallback` when missing. */
export function readText(file: string, fallback = ''): string {
  try {
    return fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
  } catch {
    return fallback;
  }
}

/** Write a text file atomically, creating parent directories. */
export function writeText(file: string, content: string): void {
  ensureDir(path.dirname(file));
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, content);
  fs.renameSync(tmp, file);
}

/** YAML texts parsed before, oldest first: the same rosters, flows and catalogs are read for every project. */
const parsed = new Map<string, unknown>();
const PARSED_KEPT = 500;

/** Parse YAML text. A text seen before is not parsed again; every call returns its own copy. */
export function parseYaml(text: string): unknown {
  let value = parsed.get(text);
  if (value === undefined) {
    value = YAML.parse(text) ?? null;
    parsed.set(text, value);
    if (parsed.size > PARSED_KEPT) parsed.delete(parsed.keys().next().value!);
  }
  return structuredClone(value);
}

/** Parse a YAML file. Returns `fallback` when the file is missing. */
export function readYaml(file: string, fallback?: unknown): unknown {
  if (!fs.existsSync(file)) {
    if (fallback !== undefined) return fallback;
    throw new Error(`missing file: ${file}`);
  }
  return parseYaml(readText(file)) ?? {};
}

/** Write a value as YAML, with an optional comment header. */
export function writeYaml(file: string, data: unknown, header = ''): void {
  const head = header ? header.split('\n').map((l) => `# ${l}`.trimEnd()).join('\n') + '\n' : '';
  writeText(file, head + YAML.stringify(data, { lineWidth: 0 }));
}

/** Parse a JSON file. Returns `fallback` when missing or unreadable. */
export function readJson(file: string, fallback: unknown): unknown {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
  } catch {
    return fallback;
  }
}

/** Write pretty JSON atomically. */
export function writeJson(file: string, data: unknown): void {
  writeText(file, JSON.stringify(data, null, 2) + '\n');
}

/** Append one JSON record as a line. */
export function appendJsonl(file: string, record: unknown): void {
  ensureDir(path.dirname(file));
  fs.appendFileSync(file, JSON.stringify(record) + '\n');
}

/** Read every parseable line of a JSONL file. Broken lines are skipped. */
export function readJsonl(file: string): unknown[] {
  const out: unknown[] = [];
  for (const line of readText(file).split('\n')) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line) as unknown);
    } catch {
      // a torn or hand-edited line: skip it rather than lose the whole log
    }
  }
  return out;
}

/** Today's date in local time as YYYY-MM-DD. */
export function today(d = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Current time as an ISO string. */
export function nowIso(): string {
  return new Date().toISOString();
}

/** Turn a title into a lowercase dash-separated slug (Latin letters and digits only). */
export function slugify(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}
