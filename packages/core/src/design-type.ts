// The sizes of a design's text, measured from the rendered page: "deir shot" reads them when it pictures a page of an
// item's design, says at once what breaks a limit, and the design goes to the critic only when nothing does. The limits
// (data/dod.yaml "design.type") are for new websites and for projects with no type rules of their own: written rules win,
// a page of an existing product is held against its current pages, and the owner may allow one limit for a project.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { designKind, designSurface } from './design-files.js';
import { loadDesignRules } from './design-gate.js';
import { designFilesIn, isJudged, shownAnyway } from './design-look.js';
import { hasFeature, loadFeature, updateFeature } from './features.js';
import { gitOutput } from './git.js';
import { projectPaths } from './paths.js';
import { saveProject } from './project.js';
import { findBrowser, type ShotView } from './shot.js';
import { RunRefusedError } from './runner.js';
import type { FeatureStatus, Project } from './types.js';
import { nowIso, readText } from './util/fs.js';

export const TYPE_LIMITS = ['heading', 'section', 'body', 'line', 'space'] as const;
export type TypeLimit = (typeof TYPE_LIMITS)[number];
type Script = 'latin' | 'arabic';

/** What one place of a page holds, in page pixels: a text, a picture, a field, or a card with an edge or a ground of its own. */
export interface PageBox {
  kind: 'text' | 'media' | 'control' | 'panel';
  text: string;
  /** A heading tag, or a role that says so. */
  heading?: boolean;
  /** In a menu, a button, a footer or a caption: never the page's body text. */
  aside?: boolean;
  size: number;
  /** Width of an average letter of its typeface, as a part of the size. */
  width: number;
  /** Line height as a part of the size. */
  line: number;
  lines: number;
  x1: number;
  x2: number;
  y1: number;
  y2: number;
}

/** What the limits are about, as measured. */
export interface TypeFacts {
  /** The largest heading per script; `looks`: how large it looks, for a wide typeface. */
  heading: Partial<Record<Script, { size: number; looks: number; text: string }>>;
  /** The largest later heading as a part of the main one. */
  section?: { part: number; text: string };
  body?: { size: number; text: string };
  /** The tightest lines of running text per script. */
  line: Partial<Record<Script, { height: number; text: string }>>;
  /** The heading that stands furthest from its own text, compared with the text before it. */
  space?: { above: number; below: number; text: string };
  /** How much of the page's height its large headings fill. */
  share: number;
}

/** What is measured: a website or an app's screen, and the product's current pages when it exists. */
export interface TypeSubject {
  website: boolean;
  existing?: boolean;
  current?: TypeFacts | null;
}

export interface TypeProblem {
  limit: TypeLimit | 'share';
  text: string;
  warning?: true;
}

/** Runs in the page, after it settled: every text, picture and field on it. */
export const READ_BOXES = `(() => {
  const inline = (e) => /^(inline|contents)/.test(getComputedStyle(e).display) && !/^inline-(block|flex|grid)/.test(getComputedStyle(e).display);
  const seen = new Map();
  const widths = new Map();
  const letter = (e, cs) => {
    const key = [cs.fontFamily, cs.fontWeight, cs.fontStretch, cs.fontVariationSettings, cs.letterSpacing, cs.fontSize].join();
    if (!widths.has(key)) {
      const s = document.createElement('span');
      s.textContent = 'Hamburgefonstiv';
      s.style.cssText = 'position:absolute;visibility:hidden;white-space:nowrap;text-transform:none;padding:0;border:0;width:auto;max-width:none;transform:none';
      e.append(s);
      widths.set(key, s.offsetWidth / 15 / parseFloat(cs.fontSize));
      s.remove();
    }
    return widths.get(key);
  };
  const shown = (e) => {
    if (!e.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
    for (let p = e; p && p !== document.body; p = p.parentElement) {
      const r = p.getBoundingClientRect();
      if ((r.width < 2 || r.height < 2) && getComputedStyle(p).overflow !== 'visible') return false;
    }
    return true;
  };
  const nodes = [];
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walk.nextNode()) nodes.push(walk.currentNode);
  for (const n of nodes) {
    const e = n.parentElement;
    if (!n.textContent.trim() || e.closest('svg,script,style,noscript,template,select,textarea') || !shown(e)) continue;
    const range = document.createRange();
    range.selectNodeContents(n);
    const rects = [...range.getClientRects()].filter((r) => r.width > 1 && r.height > 1 && r.right > 0 && r.left < innerWidth);
    if (!rects.length) continue;
    let block = e.closest('h1,h2,h3,h4,h5,h6,[role=heading]');
    const heading = Boolean(block);
    if (!block) for (block = e; block !== document.body && inline(block); ) block = block.parentElement;
    const cs = getComputedStyle(e);
    const size = parseFloat(cs.fontSize);
    const b = seen.get(block) ?? { kind: 'text', text: '', ...(heading ? { heading } : {}), ...(block.closest('nav,footer,button,label,figcaption,small,[role=button]') ? { aside: true } : {}), size: 0, rects: [] };
    if (size > b.size) Object.assign(b, { size, width: letter(e, cs), line: parseFloat(cs.lineHeight) / size });
    b.text += (b.text && !/^\\s/.test(n.textContent) ? '' : ' ') + n.textContent.trim();
    b.rects.push(...rects);
    seen.set(block, b);
  }
  const place = (rs) => ({ x1: Math.min(...rs.map((r) => r.left)) + scrollX, x2: Math.max(...rs.map((r) => r.right)) + scrollX, y1: Math.min(...rs.map((r) => r.top)) + scrollY, y2: Math.max(...rs.map((r) => r.bottom)) + scrollY });
  const texts = [...seen.values()].map(({ rects, ...b }) => {
    const tops = [];
    for (const t of rects.map((r) => (r.top + r.bottom) / 2).sort((p, q) => p - q)) if (!tops.length || t - tops.at(-1) > b.size * 0.6) tops.push(t);
    // "normal" has no number: the distance between the lines is it.
    const line = b.line || (tops.length > 1 ? (tops.at(-1) - tops[0]) / (tops.length - 1) / b.size : 1.2);
    return { ...b, text: b.text.trim().replace(/\\s+/g, ' ').slice(0, 400), line, lines: tops.length, ...place(rects) };
  });
  const things = [...document.querySelectorAll('img,svg,video,canvas,picture,input,select,textarea')]
    .filter((e) => shown(e) && !e.parentElement.closest('svg,picture'))
    .map((e) => ({ kind: /^(input|select|textarea)$/i.test(e.tagName) ? 'control' : 'media', text: '', size: 0, width: 0, line: 0, lines: 0, ...place([e.getBoundingClientRect()]) }))
    .filter((b) => b.x2 - b.x1 > 30 && b.y2 - b.y1 > 20);
  const panels = [...document.body.querySelectorAll('*')]
    .filter((e) => {
      const cs = getComputedStyle(e);
      const ground = cs.backgroundColor !== 'rgba(0, 0, 0, 0)' && cs.backgroundColor !== getComputedStyle(e.parentElement).backgroundColor;
      return (ground || parseFloat(cs.borderTopWidth) > 0 || cs.boxShadow !== 'none') && !inline(e) && shown(e);
    })
    .map((e) => ({ kind: 'panel', text: '', size: 0, width: 0, line: 0, lines: 0, ...place([e.getBoundingClientRect()]) }))
    .filter((b) => b.x2 - b.x1 > 60 && b.y2 - b.y1 > 40);
  return [...texts, ...things, ...panels];
})()`;

const ARABIC = /[\u0600-\u06ff\u0750-\u077f\u08a0-\u08ff\ufb50-\ufdff\ufe70-\ufeff]/g;
const scriptOf = (text: string): Script => ((text.match(ARABIC) ?? []).length * 2 > (text.match(/\p{L}/gu) ?? []).length ? 'arabic' : 'latin');
/** Letters of an ordinary typeface are about this wide. A wider one looks larger at the same size. */
const LETTER = 0.6;
/** Text from this size on works as a heading, whatever its tag. */
const LARGE = 32;
/** A later heading up to this size is never too loud. */
const QUIET = 28;
/** Shorter texts are labels, not running text. */
const RUNNING = 60;
const short = (text: string) => (text.length > 40 ? `${text.slice(0, 40).trim()}...` : text);
const round = (n: number, by = 100) => Math.round(n * by) / by;
const looksLike = (b: PageBox) => round(scriptOf(b.text) === 'latin' ? b.size * Math.max(1, b.width / LETTER) : b.size, 10);

/** The space above and below a heading, or null where it cannot be told: other things beside it, or no text on a side. */
function spaceAround(h: PageBox, boxes: PageBox[]): { above: number; below: number } | null {
  const others = boxes.filter((b) => b !== h);
  const over = (b: PageBox) => b.x1 < h.x2 && b.x2 > h.x1;
  const next = others.filter((b) => over(b) && b.y1 >= h.y2 - h.size * 0.3).sort((a, b) => a.y1 - b.y1)[0];
  let top = h.y1;
  const before = () => others.filter((b) => b.kind !== 'panel' && over(b) && b.y2 <= top + h.size * 0.3).sort((a, b) => b.y2 - a.y2)[0];
  let last = before();
  const below = next ? Math.max(0, next.y1 - h.y2) : 0;
  // A short label right above is part of the heading.
  if (last?.kind === 'text' && !last.heading && last.lines === 1 && last.text.length <= 40 && last.size < h.size && top - last.y2 <= Math.max(below, 24)) {
    top = last.y1;
    last = before();
  }
  if (!next || next.heading || last?.kind !== 'text' || last.heading) return null;
  if (others.some((b) => !over(b) && b.y1 < next.y1 && b.y2 > top)) return null;
  return { above: Math.round(Math.max(0, top - last.y2)), below: Math.round(below) };
}

/** What the limits are about, from the texts and pictures of a page. */
export function measurePage(page: { screen: number; height: number; boxes: PageBox[] }): TypeFacts {
  const texts = page.boxes.filter((b) => b.kind === 'text' && /\p{L}/u.test(b.text));
  // A large amount with its unit is a figure, and works as a picture.
  const figure = (b: PageBox) => !b.heading && /\p{N}/u.test(b.text) && b.text.length <= 20;
  const headings = texts.filter((b) => b.heading || (b.size >= LARGE && !b.aside && !figure(b)));
  const main = headings.filter((b) => b.y1 < page.screen).sort((a, b) => b.size - a.size)[0] ?? headings[0];
  const facts: TypeFacts = { heading: {}, line: {}, share: 0 };
  for (const h of headings) {
    const script = scriptOf(h.text);
    if (looksLike(h) > (facts.heading[script]?.looks ?? 0)) facts.heading[script] = { size: round(h.size, 10), looks: looksLike(h), text: short(h.text) };
  }
  if (main) {
    const later = headings.filter((h) => h !== main && h.size > QUIET).sort((a, b) => b.size - a.size)[0];
    if (later) facts.section = { part: round(later.size / main.size), text: short(later.text) };
    facts.share = round(headings.filter((h) => h.size >= main.size * 0.6).reduce((sum, h) => sum + h.y2 - h.y1, 0) / Math.max(page.height, 1), 1000);
    // One screen is mostly its heading: that says nothing.
    if (page.height < page.screen * 2) facts.share = 0;
    for (const h of headings) {
      const s = h === main || !h.heading ? null : spaceAround(h, page.boxes);
      if (s && s.below > 0 && (!facts.space || s.above / s.below < facts.space.above / facts.space.below)) facts.space = { ...s, text: short(h.text) };
    }
  }
  const running = texts.filter((b) => !headings.includes(b) && !b.aside && b.text.length >= RUNNING);
  const bySize = new Map<number, number>();
  for (const b of running) bySize.set(b.size, (bySize.get(b.size) ?? 0) + b.text.length);
  const usual = [...bySize].sort((a, b) => b[1] - a[1])[0]?.[0];
  if (usual) facts.body = { size: round(usual, 10), text: short(running.find((b) => b.size === usual)!.text) };
  for (const b of running.filter((r) => r.lines > 1)) {
    const script = scriptOf(b.text);
    if (b.line < (facts.line[script]?.height ?? Infinity)) facts.line[script] = { height: round(b.line), text: short(b.text) };
  }
  return facts;
}

/** What breaks a limit. */
export function typeProblems(facts: TypeFacts, view: ShotView, subject: TypeSubject): TypeProblem[] {
  const { current } = subject;
  if (subject.existing && !current) return [];
  const rules = loadDesignRules().type;
  const out: TypeProblem[] = [];
  const scripts: Script[] = ['latin', 'arabic'];
  // What the product has in one language it may have in the other.
  const largest = Math.max(0, ...scripts.map((s) => current?.heading[s]?.looks ?? 0));
  const tightest = Math.min(Infinity, ...scripts.map((s) => current?.line[s]?.height ?? Infinity));
  const than = current ? ', and its current pages do better' : '';
  if (subject.website) {
    for (const s of scripts) {
      const [h, limit] = [facts.heading[s], rules.heading[view][s]];
      if (!h || h.looks <= Math.max(limit, largest)) continue;
      const wide = h.looks > h.size ? ` in a wide typeface, as large as ${Math.round(h.looks)} px` : '';
      out.push({ limit: 'heading', text: `the heading "${h.text}" is ${h.size} px${wide}; at most ${limit} px on a ${view} screen${than}` });
    }
    if (facts.section && facts.section.part > Math.max(rules.section, current?.section?.part ?? 0)) {
      out.push({ limit: 'section', text: `the later heading "${facts.section.text}" is ${Math.round(facts.section.part * 100)}% of the main heading's size; at most ${Math.round(rules.section * 100)}%${than}` });
    }
  }
  if (facts.body && facts.body.size < Math.min(rules.body, current?.body?.size ?? Infinity)) {
    out.push({ limit: 'body', text: `body text is ${facts.body.size} px ("${facts.body.text}"); at least ${rules.body} px${than}` });
  }
  for (const s of scripts) {
    const [l, limit] = [facts.line[s], rules.line[s]];
    // A hair under the limit is rounding.
    if (l && l.height < Math.min(limit, tightest) - 0.02) {
      out.push({ limit: 'line', text: `the line height of "${l.text}" is ${l.height}; at least ${limit} for ${s === 'arabic' ? 'Arabic' : 'Latin'} text${than}` });
    }
  }
  if (!subject.website) return out;
  const near = (s: TypeFacts['space']) => (s ? s.above / Math.max(s.below, 1) : Infinity);
  if (facts.space && near(facts.space) < Math.min(rules.space, near(current?.space)) * 0.95) {
    out.push({ limit: 'space', text: `the heading "${facts.space.text}" has ${facts.space.above} px above and ${facts.space.below} px below; above is at least ${rules.space} times below${than}` });
  }
  if (facts.share > Math.max(rules.share, current?.share ?? 0)) {
    out.push({ limit: 'share', warning: true, text: `large headings fill ${Math.round(facts.share * 100)}% of the page's height, where most good sites stay under ${Math.round(rules.share * 100)}%` });
  }
  return out;
}

/** The loosest of several measurements: what the product already has somewhere. */
function loosest(all: TypeFacts[]): TypeFacts | null {
  if (!all.length) return null;
  const most = <T>(values: (T | undefined)[], of: (v: T) => number) => values.filter((v) => v !== undefined).sort((a, b) => of(b) - of(a))[0];
  const both = <T>(get: (f: TypeFacts, s: Script) => T | undefined, of: (v: T) => number) =>
    Object.fromEntries((['latin', 'arabic'] as const).map((s) => [s, most(all.map((f) => get(f, s)), of)]).filter(([, v]) => v)) as Partial<Record<Script, T>>;
  const [section, body, space] = [most(all.map((f) => f.section), (v) => v.part), most(all.map((f) => f.body), (v) => -v.size), most(all.map((f) => f.space), (v) => -v.above / Math.max(v.below, 1))];
  return {
    heading: both((f, s) => f.heading[s], (v) => v.looks),
    line: both((f, s) => f.line[s], (v) => -v.height),
    share: Math.max(...all.map((f) => f.share)),
    ...(section ? { section } : {}), ...(body ? { body } : {}), ...(space ? { space } : {}),
  };
}

const hashOf = (file: string): string => (fs.existsSync(file) ? crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex') : '');

/** The item and the name in its design folder of a picture, by its path. */
function designPicture(picture: string): { root: string; slug: string; name: string } | null {
  const m = /^(.+)\/\.deir\/features\/([^/]+)\/([^/]+)\/(.+)$/.exec(path.resolve(picture).replace(/\\/g, '/'));
  return m && m[3] === loadDesignRules().folder && hasFeature(m[1]!, m[2]!) ? { root: m[1]!, slug: m[2]!, name: m[4]! } : null;
}

/** Keep what was measured for a picture of an item's design, with the page it shows. The item, or null for any other picture. */
export function recordType(picture: string, view: ShotView, facts: TypeFacts, page?: string): { root: string; slug: string; name: string } | null {
  const at = designPicture(picture);
  if (!at) return null;
  const own = page ? designPicture(page) : null;
  const entry = { view, picture: hashOf(picture), facts, ...(page && own ? { page: { file: own.name, hash: hashOf(page) } } : {}) };
  updateFeature(at.root, at.slug, (s) => void (s.design = { ...s.design, type: { ...s.design?.type, [at.name]: entry } }));
  return at;
}

const RULE_FILES = ['.deir/design-notes.md', 'DESIGN.md', 'design-system.md', 'brand.md', 'docs/design-system.md', 'docs/design.md', 'docs/brand.md'];
const SIZES = /(heading|headline|title|display|\bh[1-3]\b|type scale|body text|عنوان|عناوين).*\d\s*(px|rem|em|pt|sp|بكسل)/i;

/** The file with the project's own type rules: a known one, the item's brand.md, or the one design.md names. */
function writtenRules(root: string, slug: string, design: string): string | null {
  const item = `.deir/features/${slug}/`;
  const named = /^[\s>#*_-]*Type rules[*_]*[ \t]*:[ \t*_`]*([^\s*`]+)/im.exec(design)?.[1]?.replace(/\\/g, '/').replace(/^\.\//, '');
  // A file the designer wrote for this item is not the project's.
  const known = named && !named.startsWith(item) && (/^\.deir\/features\/[^/]+\/brand\.md$/.test(named) || gitOutput(root, ['ls-files', '--', named])?.trim());
  return [...RULE_FILES, `${item}brand.md`, ...(known ? [named] : [])].find((f) => readText(path.join(root, f)).split('\n').some((l) => SIZES.test(l))) ?? null;
}

/** What the design of an item still needs because of its text sizes, and what there is to say about them. */
export function designTypeCheck(project: Project, slug: string): { missing: string[]; notes: string[] } {
  const none = { missing: [], notes: [] };
  const { root } = project;
  const feature = hasFeature(root, slug) ? loadFeature(root, slug) : null;
  if (!feature || !isJudged(feature)) return none;
  const { folder, file, not, views } = loadDesignRules();
  const at = (name: string) => path.join(projectPaths(root).feature(slug), folder, name);
  const all = Object.entries(feature.design?.type ?? {}).filter(([name, m]) => m.picture === hashOf(at(name)) && (!m.page || m.page.hash === hashOf(at(m.page.file))));
  const isCurrent = (name: string) => path.posix.basename(name).toLowerCase().startsWith(not.current);
  const drawn = all.filter(([name]) => !isCurrent(name));
  const files = designFilesIn(root, slug);
  const pages = files.filter((f) => /\.html?$/i.test(f));
  const missing: string[] = [];
  const notes: string[] = [];
  if (!files.length) return none;
  if (!pages.length && !drawn.length) return { missing, notes: ['the text sizes are not measured: these pictures come from a design tool, so the critic checks them by eye'] };
  if (pages.length && findBrowser()) {
    for (const p of pages) if (!drawn.some(([, m]) => m.page?.file === p)) missing.push(`new pictures of ${folder}/${p} as it is now (deir shot <file>: deir measures its text then)`);
    for (const v of Object.keys(views)) if (!missing.length && !drawn.some(([, m]) => m.view === v)) missing.push(`a ${v} picture taken with deir shot, which measures the text`);
  }

  const design = readText(path.join(projectPaths(root).feature(slug), file));
  const existing = designKind(design) !== 'new product';
  const rules = writtenRules(root, slug, design);
  for (const [name, m] of drawn) {
    const current = existing ? loosest(all.filter(([n, c]) => isCurrent(n) && c.view === m.view).map(([, c]) => c.facts)) : null;
    if (existing && !current) notes.push(`${name}: the sizes are not held against the limits, as the current page was not measured on a ${m.view} screen`);
    for (const p of typeProblems(m.facts, m.view, { website: designSurface(design) !== 'app', existing, current })) {
      const allowed = p.limit === 'share' ? undefined : project.type_limits_allowed?.[p.limit];
      const text = `${name}: ${p.text}`;
      if (rules) notes.push(`${text} (${rules} has the project's own type rules, and they decide)`);
      else if (allowed) notes.push(`${text} (allowed for this project: ${allowed.reason})`);
      else if (p.warning) notes.push(`${text} (a warning only)`);
      else missing.push(text);
    }
  }
  return { missing, notes: [...new Set(notes)] };
}

/** Why the critic does not get the design yet, or null. */
export function typeWaits(project: Project, slug: string): string | null {
  // The human chose to see it as it is.
  if (shownAnyway(project.root, loadFeature(project.root, slug))) return null;
  const { missing } = designTypeCheck(project, slug);
  return missing.length ? `the design of ${slug} does not go to the critic before its text sizes fit: ${missing.join('; ')}. The UI designer corrects the page and takes new pictures (deir shot). Only the owner may allow an exception for this project, in their own terminal: deir design allow <${TYPE_LIMITS.join('|')}> --reason "<why>"` : null;
}

/** Throws when a design would go to the critic with text sizes that break a limit. */
export function assertTypeFits(project: Project, feature: Pick<FeatureStatus, 'slug'>): void {
  const why = typeWaits(project, feature.slug);
  if (why) throw new RunRefusedError(why);
}

/** The owner lets a project go over one limit, with the reason, or takes that back (no reason). */
export function allowTypeLimit(project: Project, limit: TypeLimit, reason: string | null, by: string): void {
  if (reason !== null && !reason.trim()) throw new Error('a written reason is needed');
  const { [limit]: _before, ...rest } = project.type_limits_allowed ?? {};
  saveProject({ ...project, type_limits_allowed: reason === null ? rest : { ...rest, [limit]: { reason: reason.trim(), by, at: nowIso() } } });
}
