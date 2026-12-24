// Labels for ids that reach the screen ("backend-builder"). Pure (no DOM), so the office feed and its node
// tests share it with the dashboard.
import { t } from './i18n.js';

const UPPER = new Set(['ui', 'qa', 'seo', 'pr']);

/** "backend-builder" -> "Backend builder", "ui-designer" -> "UI designer", in the dashboard's language. */
export function roleLabel(role: string): string {
  const words = role
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((w) => (UPPER.has(w) ? w.toUpperCase() : w === 'devops' ? 'DevOps' : w));
  const s = words.join(' ');
  return s ? t(s.charAt(0).toUpperCase() + s.slice(1)) : s;
}

/** A field of loose event or approval data as text ('' for anything else). */
export function asText(v: unknown): string {
  return typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '';
}

/** An id from a name or folder: "Northwind Web" -> "northwind-web", at most `max` characters. */
export function slugify(text: string, max = 63): string {
  return text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max);
}

/** The AI tool an agent runs on, by its product name. */
/** A model id made short for a badge: "claude-opus-5-6" is "opus 5.6"; an alias ("opus") or another tool's id stays. */
export function modelLabel(id: string): string {
  const m = /^claude-([a-z]+)-(\d+)-(\d+)$/.exec(id);
  return m ? `${m[1]} ${m[2]}.${m[3]}` : id;
}

export function toolName(runtime: string): string {
  return runtime === 'claude-code' ? 'Claude Code' : runtime === 'codex' ? 'Codex' : 'AGENTS.md';
}
