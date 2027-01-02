// The design critic's look at a design, tied to the files it was given for. Deir writes down what the design folder
// holds when the critic's turn begins and when it ends, so a verdict counts only for the pictures the critic saw: a
// change during the look, or after it, needs another one, and so does a review somebody else wrote. After three looks
// without a yes the human decides. For items opened since this rule (ITEM_RULES 2); older ones keep theirs.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { listApprovals } from './approvals.js';
import { firstScreenProblem, isNewWebsite, lastTextLine, reviewParts } from './design-files.js';
import { loadDesignRules } from './design-gate.js';
import { loadFeature, updateFeature } from './features.js';
import { projectPaths } from './paths.js';
import type { Approval, FeatureStatus } from './types.js';
import { readText } from './util/fs.js';
import { listFilesRecursive, sha256 } from './util/hash.js';

/** How often the critic looks at a design without accepting it before the human decides. */
export const DESIGN_LOOKS = 3;
/** What the human's decision about such a design is recorded as: an approval of kind "other" with this ref. */
export const LOOKS_REF = 'design-looks';
export const NOT_ACCEPTED = 'Not accepted by the design critic';

/** Whether an item has the checks of who draws, who judges and when the human sees it. */
export const isJudged = (feature: Pick<FeatureStatus, 'rules'>): boolean => (feature.rules ?? 0) >= 2;

/** The files of a design: the pages and the pictures, without the page as it was and the comparisons. */
export function designFilesIn(root: string, slug: string): string[] {
  const { folder, not } = loadDesignRules();
  const dir = path.join(projectPaths(root).feature(slug), folder);
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && ![not.current, not.side].some((p) => e.name.toLowerCase().startsWith(p)))
    .map((e) => path.relative(dir, path.join(e.parentPath, e.name)).split(path.sep).join('/'))
    .sort();
}

/** The screens whose first-screen picture is there and was not opened in this look. The critic sees them before they read anything. */
export function firstScreensLeft(root: string, slug: string): string[] {
  const dir = projectPaths(root).feature(slug);
  const shots = [...designFilesIn(root, slug), ...listFilesRecursive(path.join(dir, 'evidence', 'screens'))].map((f) => firstScreen(f));
  const opened = loadFeature(root, slug).design?.look?.first ?? [];
  return [...new Set(shots)].filter((v) => v !== undefined).filter((v) => !opened.includes(v)).sort();
}

/** The screen a picture shows the first screen of: home-phone-first.png. */
export const firstScreen = (file: string): string | undefined => /-(desktop|phone)-first\.png$/i.exec(file)?.[1]?.toLowerCase();

/** The critic opened a picture of a first screen. */
export function noteFirstScreen(root: string, slug: string, view: string): void {
  if (loadFeature(root, slug).design?.look?.first?.includes(view)) return;
  updateFeature(root, slug, (s) => void (s.design?.look && (s.design.look.first = [...(s.design.look.first ?? []), view])));
}

/** What the design shows now, as one hash, or "none". */
export function designState(root: string, slug: string): string {
  const dir = path.join(projectPaths(root).feature(slug), loadDesignRules().folder);
  const files = designFilesIn(root, slug);
  return files.length ? sha256(files.map((f) => `${f} ${crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, f))).digest('hex')}`).join('\n')) : 'none';
}

const review = (root: string, slug: string) => reviewParts(readText(path.join(projectPaths(root).feature(slug), loadDesignRules().review))).design.replace(/\r\n/g, '\n').trim();
const accepted = (text: string) => /^Verdict:\s*ACCEPTED\.?$/i.test(lastTextLine(text));

/** The critic's turn begins: keep what the design shows. `fresh`: a new turn, also when the last one never ended. */
export function beginLook(root: string, slug: string, agent = '', fresh = false): void {
  const feature = loadFeature(root, slug);
  if (!isJudged(feature) || (!fresh && feature.design?.look?.agent === agent)) return;
  const state = designState(root, slug);
  updateFeature(root, slug, (s) => void (s.design = { ...s.design, look: { state, agent } }));
}

/**
 * The critic's turn ends: a review they wrote in it is for the design they saw. `over` is false at their handoff, which
 * is seen before its command runs: the same command may still write the review, so the look stays open until the turn ends.
 */
export function endLook(root: string, slug: string, over = true): void {
  const { look } = loadFeature(root, slug).design ?? {};
  if (!look) return;
  const state = designState(root, slug);
  const written = review(root, slug);
  const text = sha256(written);
  updateFeature(root, slug, (s) => {
    const { look: _ended, ...design } = s.design ?? {};
    s.design = over ? design : { ...design, look };
    const before = design.seen;
    if (!/^Verdict:\s*(ACCEPTED|REJECTED)/i.test(lastTextLine(written)) || before?.text === text) return;
    const moved = look.state !== state;
    // A look is a verdict on a design not judged before; a yes ends the count.
    const again = moved || before?.state !== state || !before.looks;
    s.design.seen = { state, text, looks: accepted(written) && !moved ? 0 : (before?.looks ?? 0) + (again ? 1 : 0), ...(moved ? { moved } : {}) };
  });
}

/** The human's last decision of one kind about the design. */
function lastApproval(root: string, feature: FeatureStatus, is: (a: Approval) => boolean): Approval | undefined {
  return listApprovals(root, { feature: feature.slug }).filter((a) => is(a) && a.requested_at >= (feature.restarted_at ?? '')).at(-1);
}
export const isLooksRequest = (a: { kind: string; ref?: string }): boolean => a.kind === 'other' && a.ref === LOOKS_REF;

/** The human said to show them this design although the critic did not accept it. */
export function shownAnyway(root: string, feature: FeatureStatus): boolean {
  const a = lastApproval(root, feature, isLooksRequest);
  return a?.status === 'approved' && a.data?.shown === designState(root, feature.slug);
}

/** Why the critic's review is no yes to the design as it is now, or null when it is one. */
export function lookProblem(root: string, feature: FeatureStatus): string | null {
  if (shownAnyway(root, feature)) return null;
  const { slug, design } = feature;
  const written = review(root, slug);
  const verdict = lastTextLine(written);
  if (/^Verdict:\s*ACCEPTED WITH CHANGES\.?$/i.test(verdict)) return "the critic's listed changes, then another look by the critic";
  if (/^Verdict:\s*REJECTED\.?$/i.test(verdict)) return 'a design the critic accepts (the last one was rejected)';
  if (!accepted(written)) return 'design-review.md ending with "Verdict: ACCEPTED", "ACCEPTED WITH CHANGES" or "REJECTED"';
  const seen = design?.seen;
  if (seen?.text !== sha256(written)) return 'a look by the design critic (this review was not written by the design critic in their own turn)';
  if (seen.moved) return 'another look by the design critic (the design changed while the critic looked)';
  if (seen.state !== designState(root, slug)) return "another look by the design critic (the design changed after the critic's look)";
  return isNewWebsite(readText(path.join(projectPaths(root).feature(slug), loadDesignRules().file))) ? firstScreenProblem(written) : null;
}

/** The critic looked three times without a yes, and the human has not decided yet. */
export const looksUsedUp = (feature: FeatureStatus): boolean => isJudged(feature) && (feature.design?.seen?.looks ?? 0) >= DESIGN_LOOKS;

export const askAboutLooks = (feature: FeatureStatus): string =>
  `the design critic looked at the design of ${feature.slug} ${DESIGN_LOOKS} times and did not accept it. Stop, tell the human why in the critic's words, and ask: see it as it is, or go on? ` +
  `(deir approval request --kind other --ref ${LOOKS_REF} --feature ${feature.slug} --title "The design of ${feature.title}")`;

/** The last design approval (GD) was asked for other pictures than the ones here now. Without pictures here, nobody can say. */
export function approvalIsOld(root: string, feature: FeatureStatus): boolean {
  if (!isJudged(feature)) return false;
  const shown = lastApproval(root, feature, (a) => a.kind === 'GD')?.data?.shown;
  const now = typeof shown === 'string' ? designState(root, feature.slug) : 'none';
  return now !== 'none' && now !== shown;
}

/** An agent opened a skill: some designs need one that was read. */
export function noteOpened(root: string, slug: string, role: string, skill: string): void {
  if (loadFeature(root, slug).design?.opened?.[role]?.includes(skill)) return;
  updateFeature(root, slug, (s) => void (s.design = { ...s.design, opened: { ...s.design?.opened, [role]: [...(s.design?.opened?.[role] ?? []), skill] } }));
}
