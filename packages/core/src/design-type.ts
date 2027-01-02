// The sizes of a design's text, measured from the rendered page: "deir shot" reads them, and the rest of design-page.ts,
// when it pictures a page of an item's design. It says at once what breaks a limit, and the design goes to the critic
// only when nothing does. The limits (data/dod.yaml "design.type") depend on the kind of page. A project's own type rules
// win over the sizes, a page of an existing product is held against its current pages, and the owner may allow one limit
// for a project.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { designKind, PAGE_LINE, pageKind, type PageKind } from './design-files.js';
import { loadDesignRules } from './design-gate.js';
import { designFilesIn, isJudged, shownAnyway } from './design-look.js';
import { PAGE_LIMITS, SEEN, type PageFault } from './design-page.js';
import { hasFeature, loadFeature, updateFeature } from './features.js';
import { gitOutput } from './git.js';
import { projectPaths } from './paths.js';
import { saveProject } from './project.js';
import { findBrowser, type ShotView } from './shot.js';
import { RunRefusedError } from './runner.js';
import type { FeatureStatus, Project } from './types.js';
import { nowIso, readText } from './util/fs.js';

export const TYPE_LIMITS = ['heading', 'section', 'body', 'line', 'space', ...PAGE_LIMITS] as const;
export type TypeLimit = (typeof TYPE_LIMITS)[number];
type Script = 'latin' | 'arabic';

/** What one place of a page holds, in page pixels: a text, a picture, a field, or a card with an edge or a ground of its own. */
export interface PageBox {
  kind: 'text' | 'media' | 'control' | 'panel';
  text: string;
  /** Which element it is, and how far down the page. */
  at?: string;
  /** A heading tag, or a role that says so. */
  heading?: boolean;
  /** The page's own title (h1). */
  title?: boolean;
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
  heading: Partial<Record<Script, { size: number; looks: number; text: string; at?: string }>>;
  /** The largest later heading as a part of the main one. */
  section?: { part: number; text: string; at?: string; size?: number; main?: number };
  body?: { size: number; text: string; at?: string; texts?: number };
  /** The smallest field people type in. */
  field?: { size: number; text: string; at?: string };
  /** The lines of running text per script that are furthest under their limit. */
  line: Partial<Record<Script, { height: number; size?: number; text: string; at?: string }>>;
  /** The heading that stands furthest from its own text, compared with the text before it. */
  space?: { above: number; below: number; text: string; at?: string };
  /** How much of the page's height its large headings fill. */
  share: number;
  /** What else breaks a limit on the page (design-page.ts). */
  faults?: PageFault[];
  /** Texts whose contrast cannot be measured: over a picture or a gradient. */
  unsure?: string[];
}

/** What is measured: the kind of page, and the product's current pages when it exists. */
export interface TypeSubject {
  page: PageKind;
  existing?: boolean;
  current?: TypeFacts | null;
}

export interface TypeProblem {
  limit: TypeLimit | 'share';
  text: string;
  /** Said, never refused. */
  warning?: true;
}

/** Runs in the page, after it settled: every text, picture and field on it. */
export const READ_BOXES = `(() => {
  ${SEEN}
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
    const b = seen.get(block) ?? { kind: 'text', text: '', at: where(block), ...(heading ? { heading } : {}), ...(block.tagName === 'H1' ? { title: true } : {}), ...(block.closest('nav,footer,button,label,figcaption,small,[role=button]') ? { aside: true } : {}), size: 0, rects: [] };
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
/** The least line height of a text: small print and large text may be tighter in Latin. */
function leastLine(script: Script, size = 16): number {
  const { line } = loadDesignRules().type;
  return script === 'latin' && (size <= line.small || size >= line.large) ? line.tight : line[script];
}
const round = (n: number, by = 100) => Math.round(n * by) / by;
/** A text and its place, as the facts keep them. */
const named = (b: PageBox) => ({ text: short(b.text), ...(b.at ? { at: b.at } : {}) });
/** A text as a message names it. */
const called = (p: { text: string; at?: string }, ...more: string[]) => `"${p.text}"${p.at || more.length ? ` (${[...(p.at ? [p.at] : []), ...more].join(', ')})` : ''}`;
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
  // A short label right above is part of the heading, unless it stands closer to what comes before it: the end of a list.
  if (last?.kind === 'text' && !last.heading && last.lines === 1 && last.text.length <= 40 && last.size < h.size && top - last.y2 <= Math.max(below, 24)) {
    const [label, gap] = [last, top - last.y2];
    top = label.y1;
    last = before();
    if (last && top - last.y2 < gap) [top, last] = [h.y1, label];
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
  // The page's title leads even when a cookie notice or a long menu pushes it below the first screen.
  const opening = Math.max(page.screen, (headings.find((b) => b.title)?.y1 ?? 0) + 1);
  const main = headings.filter((b) => b.y1 < opening).sort((a, b) => b.size - a.size)[0] ?? headings[0];
  const facts: TypeFacts = { heading: {}, line: {}, share: 0 };
  for (const h of headings) {
    const script = scriptOf(h.text);
    if (looksLike(h) > (facts.heading[script]?.looks ?? 0)) facts.heading[script] = { size: round(h.size, 10), looks: looksLike(h), ...named(h) };
  }
  if (main) {
    const later = headings.filter((h) => h !== main && h.size > QUIET).sort((a, b) => b.size - a.size)[0];
    if (later) facts.section = { part: round(later.size / main.size), size: round(later.size, 10), main: round(main.size, 10), ...named(later) };
    facts.share = round(headings.filter((h) => h.size >= main.size * 0.6).reduce((sum, h) => sum + h.y2 - h.y1, 0) / Math.max(page.height, 1), 1000);
    // One screen is mostly its heading: that says nothing.
    if (page.height < page.screen * 2) facts.share = 0;
    for (const h of headings) {
      const s = h === main || !h.heading ? null : spaceAround(h, page.boxes);
      if (s && s.below > 0 && (!facts.space || s.above / s.below < facts.space.above / facts.space.below)) facts.space = { ...s, ...named(h) };
    }
  }
  const running = texts.filter((b) => !headings.includes(b) && !b.aside && b.text.length >= RUNNING);
  const bySize = new Map<number, number>();
  for (const b of running) bySize.set(b.size, (bySize.get(b.size) ?? 0) + b.text.length);
  const usual = [...bySize].sort((a, b) => b[1] - a[1])[0]?.[0];
  const usually = running.filter((b) => b.size === usual);
  if (usual) facts.body = { size: round(usual, 10), texts: usually.length, ...named(usually[0]!) };
  for (const b of running.filter((r) => r.lines > 1)) {
    const script = scriptOf(b.text);
    const so = facts.line[script];
    if (!so || b.line - leastLine(script, b.size) < so.height - leastLine(script, so.size)) facts.line[script] = { height: round(b.line), size: round(b.size, 10), ...named(b) };
  }
  return facts;
}

/** Where body text is: the first place, and how many there are. */
const places = (b: NonNullable<TypeFacts['body']>) => ((b.texts ?? 1) > 1 ? `${b.texts} texts, the first ${called(b)}` : called(b));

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
  const kind = subject.page === 'content' ? 'content page' : subject.page === 'marketing' ? 'marketing page' : subject.page === 'app' ? 'web app' : 'mobile app';
  const { usual, most } = rules.heading[subject.page][view];
  for (const s of scripts) {
    const h = facts.heading[s];
    if (!h || h.looks <= Math.max(most, largest)) continue;
    const wide = h.looks > h.size ? ` in a wide typeface, as large as ${Math.round(h.looks)} px` : '';
    out.push({ limit: 'heading', text: `the heading ${called(h)} is ${h.size} px${wide}; at most ${most} px for a ${kind} on a ${view} screen${than}` });
  }
  const top = Math.max(0, ...scripts.map((s) => facts.heading[s]?.looks ?? 0));
  if (top && top < usual && !current) out.push({ limit: 'heading', warning: true, text: `the largest heading is ${top} px; a ${kind} mostly has ${usual} to ${most} px on a ${view} screen, and smaller is fine when it is meant` });
  const part = rules.section[subject.page];
  if (facts.section && facts.section.part > Math.max(part, current?.section?.part ?? 0)) {
    const { size, main } = facts.section;
    out.push({ limit: 'section', text: `the later heading ${called(facts.section)} is ${size ? `${size} px, ` : ''}${Math.round(facts.section.part * 100)}% of the main heading's ${main ? `${main} px` : 'size'}; at most ${Math.round(part * 100)}%${main ? `, ${Math.floor(main * part)} px` : ''}${than}` });
  }
  const body = rules.body[subject.page][view];
  const phoneApp = subject.page === 'app' && view === 'phone';
  if (facts.body && facts.body.size < Math.min(body, current?.body?.size ?? Infinity)) {
    out.push({ limit: 'body', text: `body text is ${facts.body.size} px in ${places(facts.body)}; at least ${body} px${than}` });
  } else if (facts.body && phoneApp && scriptOf(facts.body.text) === 'arabic' && facts.body.size < rules.arabicNote) {
    out.push({ limit: 'body', warning: true, text: `Arabic body text is ${facts.body.size} px in ${places(facts.body)}; Arabic looks smaller than Latin of the same size, so ${rules.arabicNote} px reads better` });
  }
  if (facts.field && view === 'phone' && facts.field.size < Math.min(rules.field, current?.field?.size ?? Infinity)) {
    out.push({ limit: 'body', text: `the field ${called(facts.field)} is ${facts.field.size} px; at least ${rules.field} px on a phone, or an iPhone zooms in when people type${than}` });
  }
  for (const s of scripts) {
    const l = facts.line[s];
    const limit = leastLine(s, l?.size);
    // A hair under the limit is rounding.
    if (l && l.height < Math.min(limit, tightest) - 0.02) {
      out.push({ limit: 'line', text: `the line height of ${called(l, ...(l.size ? [`${l.size} px`] : []))} is ${l.height}; at least ${limit} for ${s === 'arabic' ? 'Arabic' : 'Latin'} text${than}` });
    }
  }
  for (const f of facts.faults ?? []) {
    // What the product has today on its own pages is not this design's to put right.
    const today = current?.faults?.some((c) => c.limit === f.limit && !c.note && c.worse >= f.worse);
    out.push({ limit: f.limit, text: today ? `${f.text}; its current pages have this too` : f.text, ...(f.note || today ? { warning: true } : {}) });
  }
  if (subject.page === 'app' || subject.page === 'mobile app') return out;
  const near = (s: TypeFacts['space']) => (s ? s.above / Math.max(s.below, 1) : Infinity);
  if (facts.space && near(facts.space) < Math.min(rules.space, near(current?.space)) * 0.95) {
    out.push({ limit: 'space', ...(subject.page === 'content' ? { warning: true } : {}), text: `the heading ${called(facts.space)} has ${facts.space.above} px above and ${facts.space.below} px below; above is ${subject.page === 'content' ? 'mostly' : 'at least'} ${rules.space * facts.space.below} px, ${rules.space} times the space below${than}` });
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
  const [section, body, field, space] = [most(all.map((f) => f.section), (v) => v.part), most(all.map((f) => f.body), (v) => -v.size), most(all.map((f) => f.field), (v) => -v.size), most(all.map((f) => f.space), (v) => -v.above / Math.max(v.below, 1))];
  return {
    heading: both((f, s) => f.heading[s], (v) => v.looks),
    line: both((f, s) => f.line[s], (v) => -v.height),
    share: Math.max(...all.map((f) => f.share)),
    faults: all.flatMap((f) => f.faults ?? []),
    ...(section ? { section } : {}), ...(body ? { body } : {}), ...(field ? { field } : {}), ...(space ? { space } : {}),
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

/** What the design of an item still needs because of what was measured, and what there is to say about them. */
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
  const design = readText(path.join(projectPaths(root).feature(slug), file));
  const kind = designKind(design);
  const page = pageKind(design);
  if (!page && kind && kind !== 'change') missing.push(`${file} ${PAGE_LINE}`);
  if (!pages.length && !drawn.length) return { missing, notes: ['not measured: these pictures come from a design tool, so the critic checks sizes, contrast and targets by eye'] };
  if (pages.length && findBrowser()) {
    for (const p of pages) if (!drawn.some(([, m]) => m.page?.file === p)) missing.push(`new pictures of ${folder}/${p} as it is now (deir shot <file>: deir measures the page then)`);
    for (const v of Object.keys(views)) if (!missing.some((m) => m.startsWith('new pictures')) && !drawn.some(([, m]) => m.view === v)) missing.push(`a ${v} picture taken with deir shot, which measures the page`);
  }

  const existing = kind !== 'new product';
  const rules = writtenRules(root, slug, design);
  for (const [name, m] of drawn) {
    const current = existing ? loosest(all.filter(([n, c]) => isCurrent(n) && c.view === m.view).map(([, c]) => c.facts)) : null;
    if (existing && !current) notes.push(`${name}: it is not held against the limits, as the current page was not measured on a ${m.view} screen`);
    for (const p of typeProblems(m.facts, m.view, { page: page ?? 'marketing', existing, current })) {
      const allowed = p.limit === 'share' ? undefined : project.type_limits_allowed?.[p.limit];
      const text = `${name}: ${p.text}`;
      const sized = !(PAGE_LIMITS as readonly string[]).includes(p.limit);
      if (p.warning) notes.push(`${text} (a note only)`);
      else if (rules && sized) notes.push(`${text} (${rules} has the project's own type rules, and they decide)`);
      else if (allowed) notes.push(`${text} (allowed for this project: ${allowed.reason})`);
      else missing.push(text);
    }
    const { unsure } = m.facts;
    if (unsure?.length) notes.push(`${name}: the contrast of ${unsure.slice(0, 6).map((t) => `"${t}"`).join(', ')}${unsure.length > 6 ? ` and ${unsure.length - 6} more` : ''} cannot be measured (a picture, a gradient or a veil behind it): the critic looks at it`);
  }
  return { missing, notes: [...new Set(notes)] };
}

/** Why the critic does not get the design yet, or null. */
export function typeWaits(project: Project, slug: string): string | null {
  // The human chose to see it as it is.
  if (shownAnyway(project.root, loadFeature(project.root, slug))) return null;
  const { missing } = designTypeCheck(project, slug);
  return missing.length ? `the design of ${slug} does not go to the critic before what Deir measures is right: ${missing.join('; ')}. The UI designer corrects the page and takes new pictures (deir shot). Only the owner may allow an exception for this project, in their own terminal: deir design allow <${TYPE_LIMITS.join('|')}> --reason "<why>"` : null;
}

/** Throws when a design would go to the critic while something measured breaks a limit. */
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
