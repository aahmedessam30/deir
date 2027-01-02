// What only the owner can say about Deir's size limits (design-type.ts): that the project's site or app exists already, so
// its own pages are the measure, and that the type rules in a file win. Who wrote a file, and whether a site exists, cannot
// be told, so neither counts by being written down. Each is a question of its own, asked once per project. The answers are
// kept with the other approvals in Deir's database, which agents cannot write; the owner may change one later.
import crypto from 'node:crypto';
import path from 'node:path';
import { aboutLimits, EXISTING_REF, listApprovals, type ApprovalRequest } from './approvals.js';
import { designKind } from './design-files.js';
import { projectPaths } from './paths.js';
import type { Approval } from './types.js';
import { readText } from './util/fs.js';

/** The ref that asks for every open question of an item at once. */
export const LIMITS_REF = 'size-limits';
const RULE_FILES = ['.deir/design-notes.md', 'DESIGN.md', 'design-system.md', 'brand.md', 'docs/design-system.md', 'docs/design.md', 'docs/brand.md'];
const SIZES = /(heading|headline|title|display|\bh[1-3]\b|type scale|body text|عنوان|عناوين).*\d\s*(px|rem|em|pt|sp|بكسل)/i;

const sizeLines = (text: string): string[] => text.split('\n').map((l) => l.trim()).filter((l) => SIZES.test(l));
/** The lines with sizes of a rules file, as one short value; empty without any. Its other lines may change. */
const sizesOf = (text: string): string => {
  const lines = sizeLines(text);
  return lines.length ? crypto.createHash('sha256').update(lines.join('\n')).digest('hex') : '';
};
const clean = (file: string) => file.replace(/\\/g, '/').replace(/^\.\//, '');

/** The question about a file's sizes as they are now, or about the site (no sizes), when it waits or was answered. */
const asked = (root: string, ref: string, sizes?: string): Approval | undefined =>
  listApprovals(root).find((a) => aboutLimits(a) && a.ref === ref && a.data?.sizes === sizes && a.status !== 'withdrawn');
const itemDesign = (root: string, slug: string) => readText(path.join(projectPaths(root).feature(slug), 'design.md'));

/** What the owner said that decides for an item, and the questions about it that they have not answered. */
export function ownerSaid(root: string, slug: string, design: string): { existing: boolean; rules?: string; open: { ref: string; waiting?: string }[] } {
  const named = /^[\s>#*_-]*Type rules[*_]*[ \t]*:[ \t*_`]*([^\s*`]+)/im.exec(design)?.[1];
  const claimed = designKind(design) === 'change' || designKind(design) === 'new page';
  const site = claimed ? asked(root, EXISTING_REF) : undefined;
  const existing = site?.status === 'approved';
  const isOpen = (a?: Approval) => !a || a.status === 'pending';
  const openSite = claimed && isOpen(site) ? [{ ref: EXISTING_REF, waiting: site?.id }] : [];
  const openRules: { ref: string; waiting?: string }[] = [];
  for (const file of new Set([...RULE_FILES, `.deir/features/${slug}/brand.md`, ...(named ? [clean(named)] : [])])) {
    const sizes = sizesOf(readText(path.join(root, file)));
    if (!sizes) continue;
    const a = asked(root, file, sizes);
    if (a?.status === 'approved') return { existing, rules: file, open: openSite };
    if (isOpen(a)) openRules.push({ ref: file, waiting: a?.id });
  }
  return { existing, open: [...openSite, ...openRules] };
}

/** What to do about the open questions: nothing waits for them. Empty when there are none. */
export function askOwner(slug: string, open: { ref: string; waiting?: string }[]): string {
  const say = (o: { ref: string; waiting?: string }) => `${o.ref === EXISTING_REF ? 'that the site or app exists already' : `the type rules in ${o.ref}`}${o.waiting ? ` (${o.waiting})` : ''}`;
  const [waiting, fresh] = [open.filter((o) => o.waiting), open.filter((o) => !o.waiting)];
  return [
    waiting.length ? ` The owner was asked about ${waiting.map(say).join(' and ')}. Do not ask again or wait: the limits hold until they say yes.` : '',
    fresh.length ? ` Only the owner can confirm ${fresh.map(say).join(' and ')}. Ask once, and do not wait for the answer, as the limits hold until then: deir approval request --kind other --ref ${LIMITS_REF} --feature ${slug} --title "<why>".` : '',
  ].join('');
}

/** The refs of an item's questions that the owner was not asked yet, for a request about all of them. */
export const questionsToAsk = (root: string, slug: string): string[] => ownerSaid(root, slug, itemDesign(root, slug)).open.filter((o) => !o.waiting).map((o) => o.ref);

const SITE_QUESTION = 'Does this site or app already have pages that people use? Approve if it does. Its new designs may then be like those pages, even where Deir\'s limits for text size, contrast and the rest are stricter. That starts on each screen size, desktop or phone, once Deir measured a page you have now on the same screen size.';
const rulesQuestion = (file: string, text: string) =>
  `Are the text sizes in ${file} the ones you want for this project? Approve if they are. They then win over Deir's size limits. The file says: "${sizeLines(text).map((l) => l.replace(/^[-*>\s]+|\.$/g, '')).join(' | ')}".`;

/**
 * The question to the owner for a request about the site or a file with type rules, in words for anyone, and the older ones
 * about other sizes of that file. Null for any other request. Throws when they answered it already.
 */
export function limitQuestion(root: string, req: ApprovalRequest): { req: ApprovalRequest; older: Approval[] } | null {
  if (req.kind !== 'other' || !req.ref) return null;
  const ref = req.ref === EXISTING_REF ? req.ref : clean(req.ref);
  const text = ref === EXISTING_REF ? '' : readText(path.join(root, ref));
  const sizes = sizesOf(text) || undefined;
  if (ref !== EXISTING_REF && !sizes) return null;
  const before = asked(root, ref, sizes);
  if (before && before.status !== 'pending') {
    throw new Error(before.status === 'approved' ? `the owner already approved this (${before.id})` : `the owner already said no (${before.id}); only they can change that, in their own terminal: deir approval decide ${before.id} approve`);
  }
  const { feature: _item, ...rest } = req;
  const title = `${sizes ? rulesQuestion(ref, text) : SITE_QUESTION} Until you answer, or if you reject, Deir's limits stay on and the work goes on. You can change your answer later. Why this is asked: ${req.title}`;
  return {
    req: { ...rest, ref, title, data: { ...req.data, ...(sizes ? { sizes } : {}) } },
    older: listApprovals(root, { status: 'pending' }).filter((a) => aboutLimits(a) && a.ref === ref && a.data?.sizes !== sizes),
  };
}

/** How the owner ends a yes about the limits; null for any other approval. */
export function takeBackLine(a: Approval): string | null {
  return aboutLimits(a) && a.status === 'approved' ? `To take this back later, the owner runs in their own terminal: deir approval decide ${a.id} reject` : null;
}
