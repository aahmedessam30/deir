// The design gate: no builder of the UI starts on a work item that touches UI until the designer's work is in the
// feature folder (design.md with its kind of work and that kind's sections, and a picture per required view in
// design/) and the design critic accepted it in design-review.md. The human's design approval (GD) is a lane gate.
// Planning and backend work go on meanwhile; the guard keeps the backend builder off UI files until then.
// The rules live in data/dod.yaml ("design"); handoff() and the Definition of Done use them.
import fs from 'node:fs';
import path from 'node:path';
import { dataDir, projectPaths } from './paths.js';
import { hasFeature, loadFeature } from './features.js';
import { DESIGN_KINDS, designKind, designReach, designSurface, hasPhotos, hasReferences, lastTextLine, PAGE_KINDS, REFERENCES_LINE, reviewParts, versionsAsked, versionsIn, type DesignKind, type PageKind } from './design-files.js';
import { designFilesIn, isJudged, lookProblem, NOT_ACCEPTED, shownAnyway } from './design-look.js';
import { designTypeCheck } from './design-type.js';
import { listedPictures } from './pictures.js';
import { laneApprovalGates, loadLane, stepApplies, touchesUi } from './pipelines.js';
import { loadProject } from './project.js';
import { gateApproved } from './reproduce.js';
import { readText, readYaml } from './util/fs.js';
import { asNumber, asRecord, asString, asStringList } from './util/coerce.js';
import type { ShotView } from './shot.js';
import type { FeatureStatus, GateLine, Project } from './types.js';

/** What design.md and the mockups must hold (data/dod.yaml "design"). */
export interface DesignRules {
  file: string;
  /** Headings design.md must have, by kind of work; each entry lists the words that may name it ("Colour|Color"). */
  sections: Record<DesignKind, string[][]>;
  /** The headings and picture types of designs from before the kind of work was asked for. */
  before: { sections: string[][]; types: string[] };
  folder: string;
  types: string[];
  /** Pictures that are not the design: the page as it is now, and comparisons, by the start of their name. */
  not: { current: string; side: string };
  /** View -> words one of its mockup file names must contain (phone -> phone, mobile). */
  views: Record<string, string[]>;
  review: string;
  /** The skill a new website is designed and judged with. */
  website: string;
  /** The limits for what is measured on a page: its text sizes by kind of page (design-type.ts), and the rest (design-page.ts). */
  type: {
    /** The largest heading: what such pages use, and the most. */
    heading: Record<PageKind, Record<ShotView, { usual: number; most: number }>>;
    section: Record<PageKind, number>;
    body: Record<PageKind, Record<ShotView, number>>;
    /** On a phone in a web app: fields to type in, and Arabic text below which is a note. */
    appPhone: { field: number; arabic: number };
    /** `tight`: Latin text up to `small` px and from `large` px on. */
    line: { latin: number; arabic: number; tight: number; small: number; large: number };
    space: number;
    share: number;
    contrast: { text: number; large: number };
    target: { least: number; phone: number };
  };
  /** Files that hold UI, by the end of their name, and the folders where such files are not UI (emails, docs). */
  uiFiles: { types: string[]; except: string[] };
}

export function loadDesignRules(): DesignRules {
  const d = asRecord(asRecord(readYaml(path.join(dataDir(), 'dod.yaml'))).design);
  const m = asRecord(d.mockups);
  const by = asRecord(d.sections);
  const before = asRecord(d.before);
  const words = (v: unknown) => asStringList(v).map((s) => s.split('|').map((w) => w.trim().toLowerCase()).filter(Boolean));
  const ui = asRecord(d.ui_files);
  const type = asRecord(d.type);
  const views = <T>(v: unknown, of: (x: unknown) => T) => ({ desktop: of(asRecord(v).desktop), phone: of(asRecord(v).phone) });
  const byPage = <T>(v: unknown, of: (x: unknown) => T) => Object.fromEntries(PAGE_KINDS.map((k) => [k, of(asRecord(v)[k])])) as Record<PageKind, T>;
  const [contrast, target, line, appPhone] = [asRecord(type.contrast), asRecord(type.target), asRecord(type.line), asRecord(type.app_phone)];
  return {
    file: asString(d.file, 'design.md'),
    sections: Object.fromEntries(DESIGN_KINDS.map((k) => [k, words(by[k])])) as Record<DesignKind, string[][]>,
    before: { sections: words(before.sections), types: asStringList(before.types) },
    folder: asString(m.folder, 'design'),
    types: asStringList(m.types).map((t) => t.toLowerCase()),
    not: { current: asString(m.current, 'current-'), side: asString(m.side, 'side-') },
    views: Object.fromEntries(Object.entries(asRecord(m.views)).map(([v, words]) => [v, asStringList(words).map((w) => w.toLowerCase())])),
    review: asString(d.review, 'design-review.md'),
    website: asString(asRecord(d.website).skill),
    type: {
      heading: byPage(type.heading, (v) => views(v, (x) => { const [usual, most] = x as [number, number]; return { usual: asNumber(usual), most: asNumber(most) }; })),
      section: byPage(type.section, (v) => asNumber(v)),
      body: byPage(type.body, (v) => views(v, (x) => asNumber(x))),
      appPhone: { field: asNumber(appPhone.field), arabic: asNumber(appPhone.arabic) },
      line: { latin: asNumber(line.latin), arabic: asNumber(line.arabic), tight: asNumber(line.tight), small: asNumber(line.small), large: asNumber(line.large) },
      space: asNumber(type.space),
      share: asNumber(type.share),
      contrast: { text: asNumber(contrast.text), large: asNumber(contrast.large) },
      target: { least: asNumber(target.least), phone: asNumber(target.phone) },
    },
    uiFiles: { types: asStringList(ui.types).map((t) => t.toLowerCase()), except: asStringList(ui.except).map((t) => t.toLowerCase()) },
  };
}

/** Headings of a Markdown text with whether any text follows each before the next heading. */
function headings(text: string): { title: string; filled: boolean }[] {
  const out: { title: string; filled: boolean }[] = [];
  for (const line of text.split(/\r?\n/)) {
    const h = /^#{1,6}\s+(.+?)\s*#*\s*$/.exec(line.trim());
    if (h?.[1]) out.push({ title: h[1].toLowerCase(), filled: false });
    else if (line.trim() && out.length) out[out.length - 1]!.filled = true;
  }
  return out;
}

/**
 * What the critic's review still asks for before the build, or null when the design is accepted. Changes listed in the
 * first round are looked at again; the ones of the second, last round are the designer's to make and record.
 */
function reviewWaits(review: string, design: string): string | null {
  const verdict = lastTextLine(review);
  if (/^Verdict:\s*ACCEPTED\.?$/i.test(verdict)) return null;
  if (/^Verdict:\s*ACCEPTED WITH CHANGES\.?$/i.test(verdict)) {
    if (!/^#+.*\bround 2\b/im.test(review)) return "the critic's listed changes, then the critic's second look";
    return /^[\s>#*_-]*Last changes[*_]*[ \t]*:[ \t*_]*made\b/im.test(design) ? null : 'the critic\'s last changes, recorded in design.md ("Last changes: made")';
  }
  if (/^Verdict:\s*REJECTED\.?$/i.test(verdict)) return 'a design the critic accepts (the last one was rejected)';
  return 'design-review.md ending with "Verdict: ACCEPTED", "ACCEPTED WITH CHANGES" or "REJECTED"';
}

/**
 * Check the designer's and the design critic's files for one item, before the build. Reads files only. The GD approval
 * is checked by the callers (the lane's gates), not here.
 */
export function checkDesign(root: string, slug: string, rules: DesignRules = loadDesignRules()): { lines: GateLine[]; missing: string[] } {
  const dir = projectPaths(root).feature(slug);
  const lines: GateLine[] = [];
  const missing: string[] = [];
  const pass = (text: string) => lines.push({ ok: true, text });
  const fail = (text: string, what: string) => (lines.push({ ok: false, text }), missing.push(what));

  const file = path.join(dir, rules.file);
  const design = readText(file);
  const review = path.join(dir, rules.review);
  const { design: reviewed } = reviewParts(readText(review));
  const kind = designKind(design);
  // A design the critic passed before the kind of work was asked for stays passed, by the rules of its time.
  const item = hasFeature(root, slug) ? loadFeature(root, slug) : null;
  const judged = item && isJudged(item) ? item : null;
  const old = !judged && !kind && /^Verdict:\s*PASS$/i.test(lastTextLine(reviewed));
  const types = old ? rules.before.types : rules.types;
  if (!fs.existsSync(file)) fail(`${rules.file} missing`, `${rules.file} from the UI designer`);
  else if (!kind && !old) fail(`${rules.file} does not name the kind of work`, `${rules.file} line "Kind: ${DESIGN_KINDS.join(' | ')}"`);
  else {
    if (kind) pass(`kind of work: ${kind}`);
    if (kind === 'change') {
      const reach = designReach(design);
      if (reach) pass(`reach: ${reach}`);
      else fail(`${rules.file} does not say how far the change reaches`, `${rules.file} line "Reach: local | page | shared"`);
    }
    const found = headings(design);
    const absent = (kind ? rules.sections[kind] : rules.before.sections).filter((words) => !found.some((h) => h.filled && words.some((w) => h.title.includes(w))));
    if (absent.length) {
      const names = absent.map((w) => w.join('/')).join(', ');
      fail(`${rules.file} has no filled section for: ${names}`, `${rules.file} sections: ${names}`);
    } else pass(`${rules.file}: every required section`);
  }

  const folder = path.join(dir, rules.folder);
  const mockups = fs.existsSync(folder)
    ? fs.readdirSync(folder, { recursive: true, withFileTypes: true })
        .filter((e) => e.isFile() && types.includes(path.extname(e.name).slice(1).toLowerCase()))
        .filter((e) => fs.statSync(path.join(e.parentPath, e.name)).size > 0)
        .map((e) => e.name.toLowerCase())
    : [];
  // For an item with the newer checks the look itself is asked about below: here only whether the review says yes.
  const waits = old ? null : judged ? (lastTextLine(reviewed).match(/^Verdict:\s*ACCEPTED\.?$/i) ? null : 'no yes') : reviewWaits(reviewed, design);
  // The pictures never go in git. On another computer the critic's written verdict stands; where the designer worked
  // and no picture was ever listed, they are missing.
  const taken = mockups.length || waits || !fs.existsSync(review) ? [] : listedPictures(root, slug).design;
  const elsewhere = taken.length > 0 || (!mockups.length && !waits && fs.existsSync(review) && !!item?.found && !item.agents['ui-designer']);
  if (elsewhere) pass(`${taken.length ? `the pictures (${taken.join(', ')}) are not on this computer` : 'whether there are pictures is not known here'}; the critic's written verdict stands`);
  const { current, side } = rules.not;
  const now = mockups.filter((n) => n.startsWith(current));
  const drawn = old ? mockups : mockups.filter((n) => !n.startsWith(current) && !n.startsWith(side));
  for (const [view, words] of elsewhere ? [] : Object.entries(rules.views)) {
    // What exists already is pictured first, so the design is made from it and can be compared with it.
    if (kind && kind !== 'new product' && !now.some((n) => words.some((w) => n.includes(w)))) {
      fail(`no ${view} picture of the page as it is now in ${rules.folder}/ (${current}<page>-${view}.png)`, `a ${view} picture of the current page (${rules.folder}/${current}<page>-${view}.png)`);
    }
    const hit = drawn.find((n) => words.some((w) => n.includes(w)));
    if (hit) pass(`mockup for ${view}: ${rules.folder}/${hit}`);
    else fail(`no ${view} mockup in ${rules.folder}/ (a ${types.join('/')} file named with ${words.join(' or ')})`, `a ${view} mockup in ${rules.folder}/`);
  }

  if (!fs.existsSync(review)) fail(`${rules.review} missing`, `${rules.review} from the design critic`);
  else {
    const open = judged && !elsewhere ? lookProblem(root, judged) : waits;
    if (open) fail(`${rules.review} (${lastTextLine(reviewed) || 'empty'}): ${open}`, open);
    else pass(judged && !elsewhere && shownAnyway(root, judged) ? `${NOT_ACCEPTED}; the human said to show it as it is` : `${rules.review} ${lastTextLine(reviewed)}`);
  }
  if (!judged) return { lines, missing };

  if (!elsewhere && !shownAnyway(root, judged)) {
    const type = designTypeCheck(loadProject(root), slug);
    for (const m of type.missing) fail(`measured: ${m}`, m);
    for (const n of type.notes) pass(`measured: ${n}`);
  }

  const brief = readText(path.join(dir, 'brief.md'));
  // A page of a product that exists follows its look, so only a new one starts from references.
  if (kind === 'new product') {
    if (hasReferences(design)) pass(`${rules.file} names the references`);
    else fail(`${rules.file} does not say what it took from whom`, `${rules.file} ${REFERENCES_LINE}`);
    if (designSurface(design) === 'website') {
      if (hasPhotos(brief)) pass('brief.md says which photos there are');
      else fail('brief.md does not say which photos there are', 'brief.md line "Photos: <folder>", or "Photos: none, go on without"');
    }
  }
  if (kind && kind !== 'change') {
    const surface = designSurface(design);
    if (!surface) fail(`${rules.file} does not say whether this is a website`, `${rules.file} line "Surface: website | app"`);
    else if (surface === 'website' && rules.website && !elsewhere && !loadProject(root).skills_declined?.includes(rules.website)) {
      for (const [role, name] of [['ui-designer', 'the UI designer'], ['design-critic', 'the design critic']] as const) {
        if (judged.design?.opened?.[role]?.includes(rules.website)) pass(`${rules.website} opened by ${name}`);
        else fail(`${name} did not open the ${rules.website} skill`, `the ${rules.website} skill, opened by ${name} (.claude/skills/${rules.website}/SKILL.md)`);
      }
    }
  }
  const versions = versionsIn(designFilesIn(root, slug));
  if (versions.length > versionsAsked(brief)) {
    fail(`${rules.folder}/ holds more than one version (${versions.join(', ')})`, `one version in ${rules.folder}/ (earlier rounds go to evidence/rounds/<n>/; more only when the human asked: "Versions: <n>" in brief.md)`);
  }
  return { lines, missing };
}

/** The critic's verdict on the built pages, when they looked at them: the Definition of Done asks that it is not open. */
export function builtPagesCheck(root: string, slug: string, rules: DesignRules = loadDesignRules()): GateLine | null {
  const { built } = reviewParts(readText(path.join(projectPaths(root).feature(slug), rules.review)));
  if (!built) return null;
  const verdict = lastTextLine(built);
  return { ok: /^Verdict:\s*ACCEPTED\.?$/i.test(verdict), text: `${rules.review}, built pages: ${verdict}` };
}

/** Whether the item builds something people see: its lane builds code and it touches UI. */
export function buildsUi(project: Pick<Project, 'has_ui'>, feature: Pick<FeatureStatus, 'lane' | 'affects'>): boolean {
  return loadLane(feature.lane).steps.some((s) => s.role === 'builders') && touchesUi(project, feature);
}

/** Whether the item needs the design work: before a UI builder starts, and on a lane that is only for a design. */
export function designRequired(project: Pick<Project, 'has_ui'>, feature: Pick<FeatureStatus, 'lane' | 'affects'> & Partial<Pick<FeatureStatus, 'rules'>>): boolean {
  return buildsUi(project, feature) || (isJudged(feature) && loadLane(feature.lane).steps.some((s) => s.role === 'ui-designer' && stepApplies(s, project, feature)));
}

/** What the UI of an item still waits for: the design work, then the human's GD where it applies. Empty when it may be built. */
export function designPending(project: Project, feature: FeatureStatus): string[] {
  if (!designRequired(project, feature)) return [];
  const { missing } = checkDesign(project.root, feature.slug);
  const gd = laneApprovalGates(loadLane(feature.lane), feature, project).includes('GD') && !gateApproved(project.root, 'GD', feature);
  return gd ? [...missing, "the human's approval of the design (GD)"] : missing;
}

/** Whether a file, given by its path inside the repo, holds UI: a page, a component, a template or a style. */
export function isUiFile(rel: string, rules: DesignRules = loadDesignRules()): boolean {
  const parts = rel.replace(/\\/g, '/').toLowerCase().split('/');
  const name = parts.pop() ?? '';
  return rules.uiFiles.types.some((t) => name.endsWith(`.${t}`)) && !parts.some((p) => rules.uiFiles.except.includes(p));
}

/** Thrown when a UI builder would start on a UI item before the design is done. */
export class DesignNotReadyError extends Error {
  constructor(readonly feature: string, readonly missing: string[]) {
    super(
      `${feature} changes what people see: no UI builder starts before the design is done, however small the change. ` +
        `Missing: ${missing.join('; ')}. Hand it to the UI designer first (deir handoff --to ui-designer), then to the design critic. ` +
        'The architect can plan and the backend builder can build the API meanwhile. ' +
        'A change with no UI: create the item with --affects naming its layers (for example --affects backend).',
    );
  }
}

/**
 * Throws DesignNotReadyError when a UI builder may not start on this item yet. handoff() names an unapproved
 * GD first, as one of the lane's gates.
 */
export function assertDesignReady(project: Project, feature: FeatureStatus): void {
  const missing = designPending(project, feature);
  if (missing.length) throw new DesignNotReadyError(feature.slug, missing);
}
