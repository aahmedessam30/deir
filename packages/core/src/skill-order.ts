// The order of skills, read from the template's skill-order.yaml: what each role starts with, which area a
// project's own skill belongs to (whole words of its name), and which words make one more important. The code
// here names no skill.
import path from 'node:path';
import { templateDir } from './company.js';
import { asArray, asRecord, asString, asStringList, isRecord } from './util/coerce.js';
import { readYaml } from './util/fs.js';

/** The template used where no organization is at hand (a scan reads a folder only). */
const DEFAULT_TEMPLATE = 'software-company';

/** One place of a role's start list: a skill by name, or the next skill the catalog binds to an area. */
export interface StartEntry {
  skill?: string;
  area?: string;
  /** Only for a project with a right-to-left screen language. */
  when?: 'rtl_ui';
}

export interface RoleOrder {
  start: StartEntry[];
  /** Keeps a place whatever the project's own skills are. */
  essential?: string;
  /** Ships with Deir for this role, and is read when its work calls for it. */
  on_call?: string[];
}

export interface SkillOrder {
  roles: Record<string, RoleOrder>;
  areas: Record<string, { words: string[][]; first: string[] }>;
  conventions: { words: string[][]; not_departments: string[] };
  /** When to read a catalog skill that is on call. */
  when: Record<string, string>;
  /** Roles that have a project's skill on call when its name fits no area. */
  unplaced: string[];
}

/** The whole words of a skill's name, lower case; a version number is not part of a word (vue3 is vue). */
export function nameWords(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .map((w) => w.replace(/^([a-z]+)\d+$/, '$1'))
    .filter(Boolean);
}

function parseStart(v: unknown): StartEntry[] {
  return asArray(v)
    .map((e): StartEntry => {
      if (!isRecord(e)) return { skill: asString(e) };
      const skill = asString(e.skill);
      const area = asString(e.area);
      return { ...(skill ? { skill } : {}), ...(area ? { area } : {}), ...(e.when === 'rtl_ui' ? { when: 'rtl_ui' as const } : {}) };
    })
    .filter((e) => e.skill || e.area);
}

const cache = new Map<string, SkillOrder>();

/** A template's skill-order.yaml. */
export function loadSkillOrder(template: string = DEFAULT_TEMPLATE): SkillOrder {
  const have = cache.get(template);
  if (have) return have;
  const raw = asRecord(readYaml(path.join(templateDir(template), 'skill-order.yaml'), {}));
  const phrases = (v: unknown) => asStringList(v).map(nameWords).filter((w) => w.length);
  const conventions = asRecord(raw.conventions);
  const order: SkillOrder = {
    roles: Object.fromEntries(
      Object.entries(asRecord(raw.roles)).map(([role, v]) => {
        const r = asRecord(v);
        const essential = asString(r.essential);
        const onCall = asStringList(r.on_call);
        return [role, { start: parseStart(r.start), ...(essential ? { essential } : {}), ...(onCall.length ? { on_call: onCall } : {}) }];
      }),
    ),
    areas: Object.fromEntries(
      Object.entries(asRecord(raw.areas)).map(([id, v]) => [id, { words: phrases(asRecord(v).words), first: asStringList(asRecord(v).first) }]),
    ),
    conventions: { words: phrases(conventions.words), not_departments: asStringList(conventions.not_departments) },
    when: Object.fromEntries(Object.entries(asRecord(raw.when)).map(([name, v]) => [name, asString(v)])),
    unplaced: asStringList(asRecord(raw.unplaced).roles),
  };
  cache.set(template, order);
  return order;
}

/** Where a phrase starts in the words, or -1. `free` leaves out words another phrase took. */
function findPhrase(words: string[], phrase: string[], free: boolean[]): number {
  for (let i = 0; i + phrase.length <= words.length; i++) {
    if (phrase.every((p, k) => free[i + k] && words[i + k] === p)) return i;
  }
  return -1;
}

/** The areas a skill's name points at, in the order of the file. A longer phrase takes its words before a shorter one. */
export function areasOfName(name: string, order: SkillOrder = loadSkillOrder()): string[] {
  const words = nameWords(name);
  const free = words.map(() => true);
  const all = Object.entries(order.areas).flatMap(([area, a]) => a.words.map((phrase) => ({ area, phrase })));
  const found = new Set<string>();
  for (let length = Math.max(0, ...all.map((x) => x.phrase.length)); length > 0; length--) {
    const taken: number[] = [];
    for (const { area, phrase } of all) {
      if (phrase.length !== length) continue;
      const at = findPhrase(words, phrase, free);
      if (at < 0) continue;
      found.add(area);
      for (let k = 0; k < length; k++) taken.push(at + k);
    }
    // Two areas may share a phrase, so its words are taken only once every phrase of this length was tried.
    for (const i of taken) free[i] = false;
  }
  return Object.keys(order.areas).filter((a) => found.has(a));
}

/** Whether a skill's name says it holds the project's conventions. */
export function isConventionsName(name: string, order: SkillOrder = loadSkillOrder()): boolean {
  const words = nameWords(name);
  return order.conventions.words.some((p) => findPhrase(words, p, words.map(() => true)) >= 0);
}

/** How important a project's skill is in an area: the place of its first word of `first`; after them all when none. */
export function rankInArea(name: string, area: string, order: SkillOrder = loadSkillOrder()): number {
  const first = order.areas[area]?.first ?? [];
  const words = nameWords(name);
  const at = first.findIndex((f) => findPhrase(words, nameWords(f), words.map(() => true)) >= 0);
  return at < 0 ? first.length : at;
}

/** The essential skills of every role. */
export function essentialSkills(template: string = DEFAULT_TEMPLATE): Set<string> {
  return new Set(Object.values(loadSkillOrder(template).roles).flatMap((r) => r.essential ?? []));
}
