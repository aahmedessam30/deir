// What a message costs. Anthropic's list price of each Claude model (USD per million tokens), from
// https://platform.claude.com/docs/en/about-claude/pricing, unless the organization set its own price for the
// model's family in company.yaml. Pure functions with no file access.
import { asNumber, asRecord } from './util/coerce.js';
import type { PriceFamily, PriceTable } from './types.js';

interface ListPrice {
  /** The first version this price is for; it holds until the next row of the family. */
  from: [number, number];
  input: number;
  output: number;
  /** A cache read, as a share of the input price. */
  cacheRead: number;
  /** Requests whose whole prompt is over `over` tokens pay these prices. */
  long?: { over: number; input: number; output: number };
}

/** Per family, oldest first. A model newer than the last row has the last row's price. */
const LIST: Record<PriceFamily, readonly [ListPrice, ...ListPrice[]]> = {
  fable: [
    { from: [5, 0], input: 10, output: 50, cacheRead: 0.1 },
    { from: [5, 1], input: 10, output: 50, cacheRead: 0.025 },
    { from: [5, 2], input: 8, output: 40, cacheRead: 0.025 },
  ],
  opus: [
    { from: [4, 0], input: 15, output: 75, cacheRead: 0.1 },
    { from: [4, 5], input: 5, output: 25, cacheRead: 0.1 },
    { from: [5, 5], input: 4, output: 20, cacheRead: 0.05 },
  ],
  sonnet: [
    { from: [4, 0], input: 3, output: 15, cacheRead: 0.1 },
    { from: [5, 0], input: 2, output: 10, cacheRead: 0.1 },
    { from: [5, 5], input: 2, output: 10, cacheRead: 0.05 },
  ],
  haiku: [
    { from: [4, 5], input: 1, output: 5, cacheRead: 0.1 },
    { from: [5, 5], input: 0.1, output: 0.5, cacheRead: 0.1, long: { over: 100_000, input: 0.5, output: 2.5 } },
  ],
};

export const PRICE_FAMILIES = Object.keys(LIST) as PriceFamily[];

/** The prices Deir used to copy into every company.yaml. A family that still has them was never edited. */
const OLD_DEFAULTS: PriceTable = { opus: { input: 5, output: 25 }, sonnet: { input: 3, output: 15 }, haiku: { input: 1, output: 5 } };

/** The organization's own prices from the `prices` of its company.yaml: complete ones that somebody edited. */
export function ownPrices(v: unknown): PriceTable {
  const own: PriceTable = {};
  for (const family of PRICE_FAMILIES) {
    const old = OLD_DEFAULTS[family];
    const r = asRecord(asRecord(v)[family]);
    const input = asNumber(r.input, old?.input ?? NaN);
    const output = asNumber(r.output, old?.output ?? NaN);
    if (!(input >= 0) || !(output >= 0) || (input === old?.input && output === old.output)) continue;
    own[family] = { input, output };
  }
  return own;
}

function familyOf(model: string): PriceFamily {
  if (/fable|mythos/i.test(model)) return 'fable';
  if (/opus/i.test(model)) return 'opus';
  if (/haiku/i.test(model)) return 'haiku';
  return 'sonnet';
}

function listPrice(family: PriceFamily, model: string): ListPrice {
  const rows = LIST[family];
  // "claude-opus-4-1-20250805", "claude-opus-4-20250514", "claude-sonnet-5": a long number is a date, not a version.
  const m = /(?:fable|mythos|opus|sonnet|haiku)-(\d{1,2})(?:[-.](\d{1,2}))?(?!\d)/i.exec(model);
  if (!m) return rows[rows.length - 1] ?? rows[0];
  const [major, minor] = [Number(m[1]), Number(m[2] ?? 0)];
  return rows.filter((r) => r.from[0] < major || (r.from[0] === major && r.from[1] <= minor)).pop() ?? rows[0];
}

/** The cost in USD of one message, from its model and the `usage` the API answered with. */
export function messageUsd(model: string, usage: unknown, own: PriceTable = {}): number {
  const u = asRecord(usage);
  const input = asNumber(u.input_tokens);
  const read = asNumber(u.cache_read_input_tokens);
  const write = asNumber(u.cache_creation_input_tokens);
  // A write kept for an hour costs 2x input, one kept for 5 minutes 1.25x; without the split, 5 minutes.
  const hour = Math.min(write, asNumber(asRecord(u.cache_creation).ephemeral_1h_input_tokens));
  const family = familyOf(model);
  const list = listPrice(family, model);
  const price = own[family] ?? (list.long && input + read + write > list.long.over ? list.long : list);
  const tokens = (input + (write - hour) * 1.25 + hour * 2 + read * list.cacheRead) * price.input + asNumber(u.output_tokens) * price.output;
  const rate = (u.speed === 'fast' ? 2 : 1) * (u.inference_geo === 'us' ? 1.1 : 1);
  return (tokens * rate) / 1_000_000 + asNumber(asRecord(u.server_tool_use).web_search_requests) * 0.01;
}
