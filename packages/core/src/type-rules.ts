// What only the owner can say about Deir's size limits (design-type.ts): that the project's site or app exists already, so
// its own pages are the measure, and that the type rules in a file win. Who wrote a file, and whether a site exists, cannot
// be told, so neither counts by being written down. Both are asked in one question, once per project. The answer is kept
// with the other approvals in Deir's database, which agents cannot write; the owner may change it later.
import crypto from 'node:crypto';
import path from 'node:path';
import { listApprovals, SIZES_REF, type ApprovalRequest } from './approvals.js';
import { designKind } from './design-files.js';
import { projectPaths } from './paths.js';
import type { Approval, Decision } from './types.js';
import { readText } from './util/fs.js';

const RULE_FILES = ['.deir/design-notes.md', 'DESIGN.md', 'design-system.md', 'brand.md', 'docs/design-system.md', 'docs/design.md', 'docs/brand.md'];
const SIZES = /(heading|headline|title|display|\bh[1-3]\b|type scale|body text|عنوان|عناوين).*\d\s*(px|rem|em|pt|sp|بكسل)/i;

const sizeLines = (text: string): string[] => text.split('\n').map((l) => l.trim()).filter((l) => SIZES.test(l));
/** The lines with sizes of a rules file, as one short value; empty without any. Its other lines may change. */
const sizesOf = (text: string): string => {
  const lines = sizeLines(text);
  return lines.length ? crypto.createHash('sha256').update(lines.join('\n')).digest('hex') : '';
};
const clean = (file: string) => file.replace(/\\/g, '/').replace(/^\.\//, '');

/** What a question to the owner is about: the site exists, and the rules files with the hash of their sizes. */
interface Asked {
  existing?: boolean;
  rules: Record<string, string>;
}
const askedIn = (a: Approval): Asked => ({ existing: a.data?.existing === true, rules: (a.data?.rules ?? {}) as Asked['rules'] });
const EXISTS = 'existing';
const ruleKey = (file: string, sizes: string) => `${file} ${sizes}`;
const keysOf = (q: Asked): string[] => [...(q.existing ? [EXISTS] : []), ...Object.entries(q.rules).map(([f, s]) => ruleKey(f, s))].sort();

const questions = (root: string) => listApprovals(root).filter((a) => a.kind === 'other' && a.ref === SIZES_REF);

/** The owner's last answer to each part. */
function answers(root: string): Map<string, Decision> {
  const out = new Map<string, Decision>();
  const decided = questions(root).filter((a) => a.status === 'approved' || a.status === 'rejected');
  for (const a of decided.sort((x, y) => (x.decided_at ?? '').localeCompare(y.decided_at ?? ''))) for (const k of keysOf(askedIn(a))) out.set(k, a.status as Decision);
  return out;
}

/** What the owner said that decides for an item, and what design.md and the files claim that they have not answered. */
export function ownerSaid(root: string, slug: string, design: string): { existing: boolean; rules?: string; open: Asked } {
  const said = answers(root);
  const named = /^[\s>#*_-]*Type rules[*_]*[ \t]*:[ \t*_`]*([^\s*`]+)/im.exec(design)?.[1];
  const claimed = designKind(design) === 'change' || designKind(design) === 'new page';
  const open: Asked = { existing: claimed && !said.has(EXISTS), rules: {} };
  const existing = claimed && said.get(EXISTS) === 'approved';
  for (const file of new Set([...RULE_FILES, `.deir/features/${slug}/brand.md`, ...(named ? [clean(named)] : [])])) {
    const sizes = sizesOf(readText(path.join(root, file)));
    if (!sizes) continue;
    const answer = said.get(ruleKey(file, sizes));
    if (answer === 'approved') return { existing, rules: file, open: { ...open, rules: {} } };
    if (!answer) open.rules[file] = sizes;
  }
  return { existing, open };
}

/** What to do about the parts the owner has not answered: nothing waits for them. Empty when there are none. */
export function askOwner(root: string, slug: string, open: Asked): string {
  const keys = keysOf(open);
  if (!keys.length) return '';
  const what = [...(open.existing ? ['that the site or app exists already'] : []), ...Object.keys(open.rules).map((f) => `the type rules in ${f}`)].join(' and ');
  const waiting = questions(root).find((a) => a.status === 'pending' && keys.every((k) => keysOf(askedIn(a)).includes(k)));
  return waiting
    ? ` The owner was asked about ${what} (${waiting.id}). Do not ask again or wait: the limits hold until they say yes.`
    : ` Only the owner can confirm ${what}. Ask once, and do not wait for the answer, as the limits hold until then: deir approval request --kind other --ref ${SIZES_REF} --feature ${slug} --title "<why>".`;
}

/** The question in the owner's words: what they say yes to, and what changes. */
function question(root: string, q: Asked, why: string): string {
  const parts = [
    ...(q.existing ? ["Approve if this site or app already exists. Its designs are then compared with its own pages of today, not with Deir's limits for text size, contrast and the rest. Where today's pages were not measured, Deir applies no limit."] : []),
    ...Object.keys(q.rules).map((f) => `Approve if the text sizes in ${f} are really yours. They then win over Deir's size limits. The file says: "${sizeLines(readText(path.join(root, f))).map((l) => l.replace(/^[-*>\s]+|\.$/g, '')).join(' | ')}".`),
  ];
  const all = parts.length > 1 ? `${parts.map((p, i) => `${i + 1}) ${p}`).join(' ')} One answer covers ${parts.length === 2 ? 'both, so approve only if both are right' : 'them all, so approve only if all are right'}.` : parts[0]!;
  return `${all} Until you answer, or if you reject, Deir's limits apply and the work goes on. You can take a yes back later. Why this is asked: ${why}`;
}

/**
 * The one question about the limits, for a request that names it or a file with type rules: what waits already, what the
 * item claims, and that file. Null for any other request. Throws when the owner answered all of it.
 */
export function sizesQuestion(root: string, req: ApprovalRequest): { req: ApprovalRequest; older: Approval[] } | null {
  const file = req.ref && req.ref !== SIZES_REF ? clean(req.ref) : null;
  if (req.kind !== 'other' || !req.ref || (file && !sizesOf(readText(path.join(root, file))))) return null;
  const said = answers(root);
  const pending = questions(root).filter((a) => a.status === 'pending');
  const open = req.feature ? ownerSaid(root, req.feature, readText(path.join(projectPaths(root).feature(req.feature), 'design.md'))).open : { rules: {} };
  const q: Asked = { existing: (open.existing || pending.some((a) => askedIn(a).existing)) && !said.has(EXISTS), rules: {} };
  for (const f of new Set([...pending.flatMap((a) => Object.keys(askedIn(a).rules)), ...Object.keys(open.rules), ...(file ? [file] : [])])) {
    const sizes = sizesOf(readText(path.join(root, f)));
    if (sizes && !said.has(ruleKey(f, sizes))) q.rules[f] = sizes;
  }
  const keys = keysOf(q);
  if (!keys.length) {
    const no = [...said.values()].includes('rejected');
    throw new Error(`there is nothing to ask the owner about the size limits${no ? ': they already said no, and only they can change that, in their own terminal (deir approval list, deir approval decide <id> approve)' : ''}`);
  }
  const { feature: _item, ...rest } = req;
  return {
    req: { ...rest, ref: SIZES_REF, title: question(root, q, req.title), data: { ...req.data, existing: q.existing, rules: q.rules } },
    older: pending.filter((a) => keysOf(askedIn(a)).join() !== keys.join()),
  };
}

/** How the owner ends a yes about the limits; null for any other approval. */
export function takeBackLine(a: Approval): string | null {
  return a.kind === 'other' && a.ref === SIZES_REF && a.status === 'approved' ? `To take this back later, the owner runs in their own terminal: deir approval decide ${a.id} reject` : null;
}
