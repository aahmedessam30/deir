// What the UI designer and the design critic wrote about an item: the kind of work, how far a change reaches, and
// the critic's verdict. The lanes (whether the human approves the design) and the design gate read them here.
import path from 'node:path';
import { projectPaths } from './paths.js';
import { readText } from './util/fs.js';

export const DESIGN_KINDS = ['change', 'new page', 'new product'] as const;
export type DesignKind = (typeof DESIGN_KINDS)[number];

/** How far a change goes: one place; the look of a whole page; or something many pages share. */
export type DesignReach = 'local' | 'page' | 'shared';

/** The value of a "Name: value" line that is one of `values`, in any case and with Markdown marks around it. */
export function lineValue<T extends string>(text: string, name: string, values: readonly T[]): T | undefined {
  const m = new RegExp(`^[\\s>#*_-]*${name}[*_]*[ \\t]*:[ \\t*_]*(${values.join('|')})\\b`, 'im').exec(text);
  return values.find((v) => v === m?.[1]?.toLowerCase());
}

export const designKind = (text: string): DesignKind | undefined => lineValue(text, 'Kind', DESIGN_KINDS);
export const designReach = (text: string): DesignReach | undefined => lineValue(text, 'Reach', ['local', 'page', 'shared']);

/** What a design is for: a website has its own way of working (its skill), an app's screens do not. */
export const designSurface = (text: string): 'website' | 'app' | undefined => lineValue(text, 'Surface', ['website', 'app']);

/** What a page is for decides how large its headings may be (data/dod.yaml "design.type"). An app is a dashboard or a web app. */
export const PAGE_KINDS = ['marketing', 'content', 'app', 'mobile app'] as const;
export type PageKind = (typeof PAGE_KINDS)[number];
export const PAGE_LINE = `line "Page: ${PAGE_KINDS.join(' | ')}"`;
export const pageKind = (text: string): PageKind | undefined => lineValue(text, 'Page', PAGE_KINDS);

/** A new website: a new product, or a full redesign, that is a site. Only here does the designer choose the look. */
export const isNewWebsite = (design: string): boolean => designKind(design) === 'new product' && designSurface(design) === 'website';

const answered = (text: string, name: string): boolean => new RegExp(`^[\\s>*_-]*${name}[*_]*[ \\t]*:[ \\t*_]*[^\\s*_]`, 'im').test(text);
/** Whether design.md says what it took, and from whom: the designer picks the references, nobody is asked. */
export const hasReferences = (design: string): boolean => answered(design, 'References?');
export const REFERENCES_LINE = 'line "References: <what you took> from <whom>"';
/** Whether the brief says where the human's photos are, or to go on without. */
export const hasPhotos = (brief: string): boolean => answered(brief, 'Photos?');

/** What the critic writes about the first screen of a new website, each with the answer that lets it pass. */
const FIRST_SCREEN = [
  { line: 'A competitor could use it', good: 'no', problem: 'a first screen that only this product could have (the critic says a competitor could use it)' },
  { line: 'Best moment here, desktop', good: 'yes', problem: "the page's best moment on the first screen of a desktop (the critic says it is not there)" },
  { line: 'Best moment here, phone', good: 'yes', problem: "the page's best moment on the first screen of a phone (the critic says it is not there)" },
] as const;

/** Why the critic's answers about the first screen are no yes, or null. The last round's answers count. */
export function firstScreenProblem(review: string): string | null {
  const last = review.slice(Math.max(0, review.search(/^#+\s*First screen\b(?![\s\S]*^#+\s*First screen\b)/im)));
  const answers = FIRST_SCREEN.map((q) => ({ ...q, answer: lineValue(last, q.line, ['yes', 'no']) }));
  const open = answers.filter((a) => !a.answer);
  if (open.length) return `the critic's answers about the first screen in design-review.md: ${open.map((a) => `"${a.line}: yes | no"`).join(', ')}`;
  return answers.filter((a) => a.answer !== a.good).map((a) => a.problem).join('; ') || null;
}

/**
 * The versions among a design's files, by their names: option-a and option-b, home-v1 and home-v2, a-home and b-home.
 * Empty when there is one version. Pages of other names are one design.
 */
export function versionsIn(files: string[]): string[] {
  const groups = new Map<string, Set<string>>();
  for (const f of files) {
    const name = f.toLowerCase().replace(/\.[a-z0-9]+$/, '').replace(/[-_ ](desktop|phone|mobile)([-_ ]\d+)?$/, '');
    const m = /(?:^|[-_ /])((?:v|version|option|concept|variant|variation|direction|alternative|alt)[-_ ]?(?:\d+|[a-e]))(?=$|[-_ /])/.exec(name) ?? /(?:^|\/)([a-e])(?=[-_ ])/.exec(name);
    const rest = m ? name.replace(m[1]!, '').replace(/[-_ /]+/g, ' ').trim() : name.replace(/[-_ /]+/g, ' ').trim();
    groups.set(rest, (groups.get(rest) ?? new Set()).add(m?.[1] ?? 'the one without a number'));
  }
  return [...new Set([...groups.values()].filter((g) => g.size > 1).flatMap((g) => [...g]))].sort();
}

/** How many versions the brief says the human asked for. */
export const versionsAsked = (brief: string): number => Number(/^[\s>*_-]*Versions?[*_]*[ \t]*:[ \t*_]*(\d+)/im.exec(brief)?.[1] ?? 1);

/** The critic's review of the design, and what they added about the built pages (its own verdict, checked at the end). */
export function reviewParts(text: string): { design: string; built?: string } {
  const at = text.search(/^#+\s*Built pages\b/im);
  return at < 0 ? { design: text } : { design: text.slice(0, at), built: text.slice(at) };
}

/** The last line with text, without Markdown marks. */
export function lastTextLine(text: string): string {
  return (text.split('\n').filter((l) => l.trim() !== '').pop() ?? '').replace(/[*_]/g, '').trim();
}

/**
 * Whether the human approves this design before the UI is built: always for a new page or product; for a change,
 * unless the designer and the critic both call it local. Undefined while design.md does not name its kind.
 */
export function designNeedsApproval(root: string, slug: string): boolean | undefined {
  const dir = projectPaths(root).feature(slug);
  const design = readText(path.join(dir, 'design.md'));
  const kind = designKind(design);
  if (!kind) return undefined;
  if (kind !== 'change' || designReach(design) !== 'local') return true;
  const review = reviewParts(readText(path.join(dir, 'design-review.md'))).design;
  return review.trim() !== '' && designReach(review) !== 'local';
}
