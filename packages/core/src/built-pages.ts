// The built page against the accepted design, after the build and before the code review: QA takes pictures of each
// changed page (evidence/built/), and for a new page or a change that reaches further than one place the design critic
// compares them with the design. A difference goes back to the builders; two looks at most, then the human decides.
// The pictures never go in git: pictures.json names them for other computers, and what they show (as hashes) stays in
// this machine's state. Nothing here is a step of the lanes: the handoffs, "deir run next" and the gate read it.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { listApprovals } from './approvals.js';
import { designNeedsApproval, lastTextLine, reviewParts } from './design-files.js';
import { designRequired, isUiFile, loadDesignRules } from './design-gate.js';
import { hasFeature, loadFeature, updateFeature } from './features.js';
import { itemChange } from './item-base.js';
import { projectPaths } from './paths.js';
import { listedPictures, listPictures } from './pictures.js';
import { builderRoles, isUiBuilder } from './pipelines.js';
import { reviewBegun, reviewLeft, runStatus, type RunView } from './runner.js';
import type { Approval, FeatureStatus, Project } from './types.js';
import { nowIso, readText } from './util/fs.js';
import { sha256 } from './util/hash.js';

/** How often the critic looks at the built pages of an item before the human decides. */
export const BUILT_LOOKS = 2;
/** What the human's decision about built pages is recorded as: an approval of kind "other" with this ref. */
export const BUILT_REF = 'built-pages';

/** Where the check of the built pages is: done, or who does what next. */
export interface BuiltPages {
  ok: boolean;
  /** What to do, or what to tell the human. */
  text: string;
  who: string[];
}

interface Shot {
  /** The path inside the folder, with "/". */
  name: string;
  file: string;
}

function shotsIn(dir: string): Shot[] {
  if (!fs.existsSync(dir)) return [];
  const { types } = loadDesignRules();
  return fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && types.includes(path.extname(e.name).slice(1).toLowerCase()))
    .map((e) => path.join(e.parentPath, e.name))
    .filter((file) => fs.statSync(file).size > 0)
    .map((file) => ({ name: path.relative(dir, file).split(path.sep).join('/'), file }))
    .sort((a, b) => (a.name < b.name ? -1 : 1));
}

const itemDir = (project: Project, slug: string) => projectPaths(project.root).feature(slug);
const builtShots = (project: Project, slug: string) => shotsIn(path.join(itemDir(project, slug), 'evidence', 'built'));
const designShots = (project: Project, slug: string) => shotsIn(path.join(itemDir(project, slug), loadDesignRules().folder));
const digest = (shots: Shot[]) => (shots.length ? sha256(shots.map((s) => `${s.name} ${crypto.createHash('sha256').update(fs.readFileSync(s.file)).digest('hex')}`).join('\n')) : 'none');

/** The critic's part about the built pages: its text, its last verdict, and how many looks it holds. */
function builtReview(project: Project, slug: string): { text: string; verdict?: string; looks: number } {
  const text = reviewParts(readText(path.join(itemDir(project, slug), 'design-review.md'))).built ?? '';
  const verdictOf = (line: string) => /^Verdict:\s*(ACCEPTED WITH CHANGES|ACCEPTED|REJECTED)\.?$/i.exec(lastTextLine(line))?.[1]?.toUpperCase();
  const verdict = verdictOf(text);
  return { text, looks: text.split('\n').filter(verdictOf).length, ...(verdict ? { verdict } : {}) };
}

/** The UI files of the item's change, as one hash; undefined when git cannot say what the change is. */
function uiState(project: Project, slug: string): string | undefined {
  try {
    const c = itemChange(project, slug);
    const files = [...c.changed, ...c.untracked].filter((f) => isUiFile(f)).sort();
    return files.length ? sha256(files.map((f) => `${f} ${sha256(readText(path.join(c.cwd, f)).replace(/\r\n/g, '\n'))}`).join('\n')) : undefined;
  } catch {
    return undefined;
  }
}

/** Why QA took no pictures of the built pages: the line "Built pages: not pictured: <reason>" in qa.md. */
const notPictured = (project: Project, slug: string) =>
  /^[\s>*_-]*Built pages[*_]*[ \t]*:[ \t*_]*not pictured[ \t]*:[ \t]*(\S.*?)\s*$/im.exec(readText(path.join(itemDir(project, slug), 'qa.md')))?.[1];

const applies = (project: Project, feature: FeatureStatus) => Boolean(feature.rules) && designRequired(project, feature);

/** The UI is not as it was when QA took the pictures. */
function changedSince(project: Project, feature: FeatureStatus): boolean {
  const then = feature.pictures?.built?.ui;
  const now = then && uiState(project, feature.slug);
  return !!now && now !== then;
}

/** The human's last decision about these pages. It covers the pictures it was asked about, and no later look. */
function decision(root: string, feature: FeatureStatus, shown: string): Approval['status'] | undefined {
  const last = listApprovals(root, { feature: feature.slug }).filter((a) => a.kind === 'other' && a.ref === BUILT_REF && a.requested_at >= (feature.restarted_at ?? '')).at(-1);
  return last?.data?.shown === shown ? last.status : undefined;
}

/** What the pictures on this computer show now, to record with a request about them. */
export const builtShown = (project: Project, slug: string): string => digest(builtShots(project, slug));

/**
 * Where the check of the built pages is, or null when the item has none (no UI, or an item from before this check).
 * `from`: the agent that hands on now, so a builder's work counts before its handoff is recorded.
 */
export function builtPages(project: Project, feature: FeatureStatus, from?: string): BuiltPages | null {
  if (!applies(project, feature)) return null;
  const { slug } = feature;
  const { root } = project;
  const done = (text: string): BuiltPages => ({ ok: true, text: `built pages: ${text}`, who: [] });
  const next = (who: string[], text: string): BuiltPages => ({ ok: false, text, who });
  const builders = builderRoles(project);

  const shots = builtShots(project, slug);
  const { built: taken, seen } = feature.pictures ?? {};
  const review = builtReview(project, slug);
  const looks = Math.max(seen?.looks ?? 0, review.looks);
  const open = !!review.verdict && review.verdict !== 'ACCEPTED';
  const shown = digest(shots);
  const decided = decision(root, feature, shown);

  const take = (why: string) =>
    next(['qa-tester'], `${why}: QA takes a desktop and a phone picture of each changed page (evidence/built/<page>-desktop.png and -phone.png), or writes "Built pages: not pictured: <reason>" in qa.md. Pictures only; the full QA comes after`);
  const fix = (who: string) => next(builders.filter((r) => isUiBuilder(project, r)), `${who}: the builders fix the built pages, then QA takes new pictures`);
  const critic = (why: string) => next(['design-critic'], `${why}: the design critic compares the pictures in evidence/built/ with the accepted design, before the code review`);
  const askHuman = (why: string) =>
    next(['human'], `${why}, and the critic looks ${BUILT_LOOKS} times at most: send the human the pictures and the critic's notes, and ask them (deir approval request --kind other --ref ${BUILT_REF} --feature ${slug} --title "Built pages of ${feature.title}")`);
  const found = 'the critic found differences from the design (design-review.md, "Built pages")';

  const stale = changedSince(project, feature);
  if (decided === 'approved' && !stale) return done('the human accepted them');
  if (!shots.length) {
    // The pictures are elsewhere when nobody built here and the item came with git, or when they were taken before.
    const listed = listedPictures(root, slug).built;
    const built = builders.some((r) => r === from || feature.agents[r]);
    const wanted = built || (!feature.found && !listed.length) ? !taken || stale : false;
    const reason = notPictured(project, slug);
    if (reason && !open) return done(`NOT REVIEWED, no pictures: ${reason}. Tell the human so`);
    if (wanted && !reason) return take(taken ? 'the UI changed after the pictures were taken' : 'no pictures of the built pages yet');
    if (open) return looks >= BUILT_LOOKS || reason ? askHuman(found) : fix(found);
    const where = listed.length ? `the pictures (${listed.join(', ')}) are not on this computer` : 'whether there are pictures is not known here';
    return done(review.verdict ? `${where}; the critic accepted them in writing` : where);
  }

  // An app for phones only has no desktop page to picture.
  const views = Object.entries(loadDesignRules().views).filter(([v]) => v === 'phone' || builders.includes('frontend-builder'));
  const missing = views.filter(([, words]) => !shots.some((s) => words.some((w) => path.posix.basename(s.name).toLowerCase().includes(w)))).map(([v]) => v);
  if (missing.length) return take(`no ${missing.join(' and no ')} picture of the built pages`);
  if (stale) return take('the UI changed after the pictures were taken');
  const blind = taken && !taken.ui ? '. Deir cannot see which UI files this item changed, so it will not notice a later change' : '';
  if (designNeedsApproval(root, slug) === false) {
    const folder = `.deir/features/${slug}`;
    const before = designShots(project, slug).filter((s) => path.posix.basename(s.name).toLowerCase().startsWith(loadDesignRules().not.current)).map((s) => `${folder}/${loadDesignRules().folder}/${s.name}`);
    return done(`a local change, no critic: send the human the pictures before (${before.join(', ') || 'none here'}) and after (${shots.map((s) => `${folder}/evidence/built/${s.name}`).join(', ')})${blind}`);
  }
  if (decided === 'rejected') return fix('the human did not accept them');
  if (!review.verdict) return critic('not compared yet');
  // The look the critic judged is not this one: a fix, a later change, or pictures from another computer.
  if (seen?.shown !== shown) return looks >= BUILT_LOOKS ? askHuman("the look changed since the critic's last look") : critic('the look changed since the critic compared it, so only that part');
  if (open) return looks >= BUILT_LOOKS ? askHuman(found) : fix(found);
  return done(`the critic accepted them${blind}`);
}

/**
 * Write down what an agent that ends its turn left: the names of the pictures (pictures.json), what QA's pictures of
 * the built pages show and the UI they were taken of, and the critic's look at them.
 */
export function notePictures(project: Project, slug: string, role: string): void {
  const { root } = project;
  if (!['ui-designer', 'design-critic', 'qa-tester'].includes(role) || !hasFeature(root, slug)) return;
  const names = (shots: Shot[]) => shots.map((s) => ({ name: s.name, at: fs.statSync(s.file).mtime.toISOString() }));
  if (role !== 'qa-tester') listPictures(root, slug, 'design', names(designShots(project, slug)));
  const feature = loadFeature(root, slug);
  if (!applies(project, feature)) return;
  const had = feature.pictures ?? {};
  const save = (p: NonNullable<FeatureStatus['pictures']>) => void updateFeature(root, slug, (s) => void (s.pictures = { ...s.pictures, ...p }));
  const shots = builtShots(project, slug);
  const shown = digest(shots);
  if (role === 'design-critic') {
    const review = builtReview(project, slug);
    const text = sha256(review.text);
    if (!review.verdict || had.seen?.text === text) return;
    // A look is a verdict on pictures not judged before, also when the critic wrote over its last one.
    const again = had.seen && had.seen.shown !== shown ? had.seen.looks + 1 : (had.seen?.looks ?? 1);
    save({ seen: { shown, looks: Math.max(again, review.looks), text } });
  } else if (role === 'qa-tester') {
    listPictures(root, slug, 'built', names(shots));
    if (!shots.length && !notPictured(project, slug)) return;
    const retaken = shots.some((s) => fs.statSync(s.file).mtimeMs > Date.parse(had.built?.at ?? ''));
    if (had.built?.shown === shown && !retaken && shots.length) return;
    const ui = uiState(project, slug);
    save({ built: { at: nowIso(), shown, ...(ui ? { ui } : {}) } });
  }
}

/** Whether pictures of the built pages are QA's work now: none were taken of the UI as it is. Ask before notePictures. */
export const picturesDue = (project: Project, feature: FeatureStatus): boolean =>
  applies(project, feature) && (!feature.pictures?.built || changedSince(project, feature));

/**
 * Whether the QA turn that ends now was only for the pictures, and so is no review of the criteria. `due`: picturesDue
 * before they were noted. The turn may be recorded twice (its own handoff, then its end): qa.md is as it was then. When
 * the pages wait for nobody, a review under way, or written in the same turn, is one.
 */
export function pictureTurn(project: Project, slug: string, due: boolean, pages: BuiltPages | null): boolean {
  if (!pages) return false;
  const at = loadFeature(project.root, slug).pictures?.built?.at;
  const qa = path.join(itemDir(project, slug), 'qa.md');
  const same = !!at && !(fs.existsSync(qa) && fs.statSync(qa).mtimeMs > Date.parse(at));
  return (due || same) && !(pages.ok && reviewBegun(project, slug, 'qa-tester'));
}

/** Where the runner is, with the built pages before the reviews: who goes next. */
export function runNext(project: Project, slug: string): RunView {
  const view = runStatus(project, slug);
  if (view.held) return view;
  const feature = loadFeature(project.root, slug);
  // An item the runner does not drive asks once its UI is built.
  const uiBuilt = Object.entries(feature.agents).some(([r, a]) => isUiBuilder(project, r) && a.status === 'done');
  if (!(view.active ? reviewLeft(view) : uiBuilt)) return view;
  const pages = builtPages(project, feature);
  if (pages) view.pages = pages.text;
  if (pages && !pages.ok) {
    view.pages_wait = true;
    view.next = { who: pages.who, why: pages.text };
  }
  return view;
}
