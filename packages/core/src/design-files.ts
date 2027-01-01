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

/** Whether the brief names the sites the human likes, or says to go on without. */
export const hasExamples = (brief: string): boolean => /^[\s>*_-]*Examples?[*_]*[ \t]*:[ \t*_]*[^\s*_]/im.test(brief);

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
