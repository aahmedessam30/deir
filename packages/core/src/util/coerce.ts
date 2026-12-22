// Narrowing helpers for YAML and JSON values, so the rest of the code never needs `any`.

/** A plain object value, or an empty object. */
export function asRecord(v: unknown): Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

/** True for a plain object. */
export function isRecord(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** A string value, or `fallback`. Numbers are converted. */
export function asString(v: unknown, fallback = ''): string {
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return fallback;
}

/** An optional string: undefined when missing or empty. */
export function optString(v: unknown): string | undefined {
  const s = asString(v);
  return s === '' ? undefined : s;
}

/** A number value, or `fallback`. Numeric strings are parsed. */
export function asNumber(v: unknown, fallback = 0): number {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v);
  return fallback;
}

/** A boolean value, or `fallback`. */
export function asBool(v: unknown, fallback = false): boolean {
  return typeof v === 'boolean' ? v : fallback;
}

/** A list of strings. A single string becomes a one-item list; a comma list is split. */
export function asStringList(v: unknown): string[] {
  if (Array.isArray(v)) return v.map((x) => asString(x)).filter((x) => x !== '');
  if (typeof v === 'string') return v.split(',').map((x) => x.trim()).filter((x) => x !== '');
  return [];
}

/** A list of unknown items (empty when not an array). */
export function asArray(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}
