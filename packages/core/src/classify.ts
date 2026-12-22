// Work item classifier. Horus decides what a request is (feature, fix, docs or design) from its text,
// in English or Egyptian Arabic, tells the human the lane in one line, and the human can override it
// ("make it a fix", "خليها fix", or `deir feature new --kind fix`). Keywords only: no model call.
import { normalizeText } from './prompt-parser.js';
import { WORK_KINDS, type WorkKind } from './types.js';

/** How a kind was decided. */
export interface Classification {
  kind: WorkKind;
  /** override: the human named the kind; keyword: a keyword matched; default: nothing matched (feature). */
  source: 'override' | 'keyword' | 'default';
  /** The word or phrase that decided it, if any. */
  matched?: string;
}

const L = '[\\p{L}\\p{N}]';
const words = (list: string[]): RegExp => new RegExp(`(?<!${L})(?:[وفب])?(${list.join('|')})(?!${L})`, 'u');

// Patterns run on normalizeText() output: lower case, no Arabic diacritics (so صلّح is صلح), ة -> ه,
// أ/إ/آ -> ا, ى -> ي.
const KEYWORDS: [WorkKind, RegExp][] = [
  ['fix', words([
    'fix(?:es|ed|ing)?', 'bugs?', 'bugfix', 'hotfix', 'broken', 'breaks', 'crash(?:es|ed|ing)?', 'regression',
    'errors?', 'failing', 'not working', "doesn'?t work", "isn'?t working",
    'مشكله', 'مشاكل', 'صلح', 'اصلح', 'نصلح', 'تصليح', 'اصلاح', 'باظ', 'باظت', 'بايظ', 'بايظه', 'عطل', 'عطلان', 'خربان',
    'غلط', 'خطا', 'فيكس', 'باج', 'ايرور', 'مش شغال', 'مش شغاله', 'مش بيشتغل', 'مش بتشتغل',
  ])],
  ['docs', words([
    'docs?', 'documentation', 'document', 'readme', 'changelog', 'api reference', 'user guide',
    'توثيق', 'وثق', 'دوكس', 'الدوكس', 'دوكيومنتيشن', 'ريدمي', 'الريدمي',
  ])],
  ['design', words([
    'design', 'redesign', 'mockups?', 'mock-?ups?', 'wireframes?', 'prototype', 'figma', 'ui/ux', 'ux',
    'تصميم', 'التصميم', 'صمم', 'ديزاين', 'الديزاين', 'موك اب', 'موكاب', 'واير فريم',
  ])],
];

// Words that name a kind in an override phrase.
const KIND_NAMES: [WorkKind, string[]][] = [
  ['feature', ['feature', 'فيتشر', 'ميزه']],
  ['fix', ['fix', 'bug ?fix', 'bug', 'فيكس', 'اصلاح', 'تصليح']],
  ['docs', ['docs?', 'documentation', 'دوكس', 'توثيق']],
  ['design', ['design', 'ديزاين', 'تصميم']],
];
const KIND_ALT = KIND_NAMES.flatMap(([, n]) => n).join('|');
// "make it a fix", "treat it as a fix", "it's a fix", "kind: fix", "--kind fix", "this is a docs task",
// "خليها fix", "خليه فيكس", "اعتبرها fix", "اعملها تصميم", "دي fix".
const OVERRIDE = new RegExp(
  `(?<!${L})(?:make (?:it|this) (?:a |an )?|treat (?:it|this) as (?:a |an )?|(?:it'?s|this is|as) (?:a |an )?|--kind[ =]|kind ?[:=] ?|lane ?[:=] ?|` +
    `خليها |خليه |خلي ده |خلي دي |اعتبرها |اعتبره |اعملها |اعمله |دي |ده )(?:lane |لين )?(${KIND_ALT})(?!${L})`,
  'u',
);

function kindFromName(name: string): WorkKind | null {
  for (const [kind, names] of KIND_NAMES) if (names.some((n) => new RegExp(`^(?:${n})$`, 'u').test(name))) return kind;
  return null;
}

/** The kind a message explicitly asks for ("make it a fix", "خليها fix"), or null. */
export function parseKindOverride(text: string): WorkKind | null {
  const m = OVERRIDE.exec(normalizeText(text));
  return m?.[1] ? kindFromName(m[1]) : null;
}

/** True for a known work kind. */
export function isWorkKind(v: string): v is WorkKind {
  return (WORK_KINDS as readonly string[]).includes(v);
}

/**
 * Classify a request: an explicit override wins; then fix, docs and design keywords, in that order
 * ("fix the docs link" is a fix); anything else is a feature.
 */
export function classifyRequest(text: string): Classification {
  const override = parseKindOverride(text);
  if (override) return { kind: override, source: 'override' };
  const norm = normalizeText(text);
  for (const [kind, re] of KEYWORDS) {
    const m = re.exec(norm);
    if (m?.[1]) return { kind, source: 'keyword', matched: m[1] };
  }
  return { kind: 'feature', source: 'default' };
}

/** One line for the human: the kind and lane chosen, and how to change it. */
export function describeClassification(c: Classification, lane: string): string {
  const why = c.source === 'override' ? 'as you asked' : c.source === 'keyword' ? `because of "${c.matched}"` : 'no fix, docs or design words';
  return `Treating this as a ${c.kind} (${why}): lane ${lane}. Say "make it a fix" (or "خليها fix") to change it.`;
}
