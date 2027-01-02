// Reads the human's own chat message (from the UserPromptSubmit hook, which the model cannot forge)
// and decides whether it approves or rejects a pending approval. Conservative on purpose: when the
// message is a question, names nothing and several items are pending, or is long and vague, it
// records nothing. English and Egyptian Arabic.
import type { Approval, ApprovalKind, Decision } from './types.js';
import { APPROVAL_ID_RE } from './approvals.js';

/** What a message means for the pending approvals. */
export type PromptVerdict =
  | { kind: 'decision'; approval: Approval; decision: Decision; note: string }
  | { kind: 'ambiguous'; decision: Decision; pending: Approval[]; reason: string }
  | { kind: 'none' };

/** Normalize Arabic spelling variants and digits, and lowercase Latin letters. */
export function normalizeText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\u064B-\u0652\u0670]/g, '') // diacritics
    .replace(/\u0640/g, '') // tatweel
    .replace(/[إأآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/\s+/g, ' ')
    .trim();
}

const L = '[\\p{L}\\p{N}]';
/** A whole-word pattern that also works for Arabic, with optional Arabic prefixes و ف ب. */
function word(alternatives: string[], arabicPrefixes = false): RegExp {
  const prefix = arabicPrefixes ? '(?:[وفب])?' : '';
  return new RegExp(`(?<!${L})${prefix}(?:${alternatives.join('|')})(?!${L})`, 'u');
}

// Checked first: a negated approval is a rejection ("مش موافق", "don't approve").
const NEGATED_APPROVE = word([
  "don'?t approve", 'do not approve', 'not approved?', "won'?t approve", "can'?t approve", 'cannot approve',
  'مش موافق', 'مش هوافق', 'مش موافقين', 'غير موافق', 'لا اوافق', 'ما وافقش', 'مش معتمد',
]);
const REJECT = word([
  'reject(?:ed)?', 'declined?', 'deny', 'denied', 'send it back',
  'رافض', 'ارفض', 'رفضت', 'مرفوض', 'نرفض', 'ارفضه', 'مرفوضه',
], true);
const APPROVE = word([
  'approved?', 'i approve', 'lgtm', 'go ahead', 'ship it', 'accepted?', 'signed off',
  'موافق', 'موافقه', 'موافقين', 'وافق', 'وافقت', 'اوافق', 'نوافق', 'اعتمد', 'اعتمدت', 'معتمد', 'اعتمده',
], true);

const KIND_WORDS: [ApprovalKind, RegExp][] = [
  ['G1', /(?<![\p{L}\p{N}])g ?1(?![\p{L}\p{N}])/u],
  ['G2', /(?<![\p{L}\p{N}])g ?2(?![\p{L}\p{N}])/u],
  ['GD', word(['g ?d', 'design', 'ديزاين', 'الديزاين', 'تصميم', 'التصميم'])],
  ['skill', word(['skills?', 'capabilit(?:y|ies)', 'سكيل', 'مهاره', 'المهاره'])],
  ['budget', word(['budget', 'ميزانيه', 'الميزانيه'])],
  ['stack', word(['stack', 'tech stack', 'ستاك', 'الستاك'])],
  ['release', word(['release', 'ريليس', 'الريليس', 'اصدار', 'الاصدار'])],
  ['other', word(['built pages?', 'size limits?', 'المقاسات', 'الموقع موجود', 'الصفحه المبنيه', 'الصفحات المبنيه'])],
  ['marketing', word(['marketing', 'ماركتنج', 'تسويق', 'التسويق'])],
];

const NOTE_SEPARATOR = /(?:[:：]|\s[-–—]\s|(?<![\p{L}\p{N}])(?:because|since|عشان|علشان|لان|بسبب)(?![\p{L}\p{N}]))/u;

/** The decision a message states, if any. */
export function detectDecision(normalized: string): Decision | null {
  if (NEGATED_APPROVE.test(normalized) || REJECT.test(normalized)) return 'rejected';
  if (APPROVE.test(normalized)) return 'approved';
  return null;
}

function extractNote(original: string): string {
  const m = NOTE_SEPARATOR.exec(original);
  if (!m) return '';
  return original.slice(m.index + m[0].length).trim().replace(/^[\s:,.-]+/, '');
}

function startsWithDecision(normalized: string): boolean {
  const first = normalized.split(' ').slice(0, 2).join(' ');
  return detectDecision(first) !== null;
}

/**
 * Decide what a human message means for the pending approvals.
 * - Names an id ("ap-3f9c1a"), a gate ("G2"), a kind ("skill") or a feature slug: decides the one match.
 * - Names nothing and exactly one approval is pending: decides it only when the message is short or
 *   starts with the decision ("موافق", "تمام وافق", "reject: needs X").
 * - Several pending and none named, or several match: ambiguous, nothing is recorded.
 */
export function parseApprovalPrompt(text: string, pending: Approval[]): PromptVerdict {
  const open = pending.filter((a) => a.status === 'pending');
  if (!open.length) return { kind: 'none' };
  const norm = normalizeText(text);
  if (!norm || /[?؟]/.test(norm)) return { kind: 'none' };
  const decision = detectDecision(norm);
  if (!decision) return { kind: 'none' };

  const ids = [...norm.matchAll(APPROVAL_ID_RE)].map((m) => m[0]);
  const features = [...new Set(open.map((a) => a.feature).filter((f): f is string => !!f && norm.includes(f)))];
  // A slug such as "checkout-design" names a feature, not the design gate.
  const words = features.reduce((t, f) => t.split(f).join(' '), norm);
  const kinds = KIND_WORDS.filter(([, re]) => re.test(words)).map(([k]) => k);
  const named = ids.length > 0 || kinds.length > 0 || features.length > 0;

  let candidates = open;
  if (ids.length) candidates = candidates.filter((a) => ids.includes(a.id));
  if (kinds.length) candidates = candidates.filter((a) => kinds.includes(a.kind));
  if (features.length) candidates = candidates.filter((a) => a.feature !== undefined && features.includes(a.feature));

  if (!named) {
    const short = norm.split(' ').length <= 6;
    if (!short && !startsWithDecision(norm)) return { kind: 'none' };
    if (open.length !== 1) return { kind: 'ambiguous', decision, pending: open, reason: 'several approvals are pending and the message names none' };
  }
  if (candidates.length === 1) {
    const approval = candidates[0];
    if (approval) return { kind: 'decision', approval, decision, note: extractNote(text) };
  }
  return {
    kind: 'ambiguous',
    decision,
    pending: open,
    reason: candidates.length ? 'the message matches several pending approvals' : 'no pending approval matches what the message names',
  };
}
