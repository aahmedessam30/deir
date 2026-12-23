// The design gate: no builder starts on a work item that touches UI until the designer's work is in the
// feature folder (design.md with every required section, and a mockup per required view in design/) and the
// design critic ended design-review.md with "Verdict: PASS". The human's design approval (GD) is a lane gate.
// The rules live in data/dod.yaml ("design"); handoff() and the Definition of Done use them.
import fs from 'node:fs';
import path from 'node:path';
import { dataDir, projectPaths } from './paths.js';
import { loadLane, touchesUi } from './pipelines.js';
import { readText, readYaml } from './util/fs.js';
import { asRecord, asString, asStringList } from './util/coerce.js';
import type { FeatureStatus, GateLine, Project } from './types.js';

/** What design.md and the mockups must hold (data/dod.yaml "design"). */
export interface DesignRules {
  file: string;
  /** Headings design.md must have; each entry lists the words that may name it ("Colour|Color"). */
  sections: string[][];
  folder: string;
  types: string[];
  /** View -> words one of its mockup file names must contain (phone -> phone, mobile). */
  views: Record<string, string[]>;
  review: string;
}

export function loadDesignRules(): DesignRules {
  const d = asRecord(asRecord(readYaml(path.join(dataDir(), 'dod.yaml'))).design);
  const m = asRecord(d.mockups);
  return {
    file: asString(d.file, 'design.md'),
    sections: asStringList(d.sections).map((s) => s.split('|').map((w) => w.trim().toLowerCase()).filter(Boolean)),
    folder: asString(m.folder, 'design'),
    types: asStringList(m.types).map((t) => t.toLowerCase()),
    views: Object.fromEntries(Object.entries(asRecord(m.views)).map(([v, words]) => [v, asStringList(words).map((w) => w.toLowerCase())])),
    review: asString(d.review, 'design-review.md'),
  };
}

function lastLine(file: string): string {
  return (readText(file).split('\n').filter((l) => l.trim() !== '').pop() ?? '').trim();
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
 * Check the designer's and the design critic's files for one item. Reads files only. The GD approval is
 * checked by the callers (the lane's gates), not here.
 */
export function checkDesign(root: string, slug: string, rules: DesignRules = loadDesignRules()): { lines: GateLine[]; missing: string[] } {
  const dir = projectPaths(root).feature(slug);
  const lines: GateLine[] = [];
  const missing: string[] = [];
  const pass = (text: string) => lines.push({ ok: true, text });
  const fail = (text: string, what: string) => (lines.push({ ok: false, text }), missing.push(what));

  const file = path.join(dir, rules.file);
  if (!fs.existsSync(file)) fail(`${rules.file} missing`, `${rules.file} from the UI designer`);
  else {
    const found = headings(readText(file));
    const absent = rules.sections.filter((words) => !found.some((h) => h.filled && words.some((w) => h.title.includes(w))));
    if (absent.length) {
      const names = absent.map((w) => w.join('/')).join(', ');
      fail(`${rules.file} has no filled section for: ${names}`, `${rules.file} sections: ${names}`);
    } else pass(`${rules.file}: every required section`);
  }

  const folder = path.join(dir, rules.folder);
  const mockups = fs.existsSync(folder)
    ? fs.readdirSync(folder, { recursive: true, withFileTypes: true })
        .filter((e) => e.isFile() && rules.types.includes(path.extname(e.name).slice(1).toLowerCase()))
        .filter((e) => fs.statSync(path.join(e.parentPath, e.name)).size > 0)
        .map((e) => e.name.toLowerCase())
    : [];
  for (const [view, words] of Object.entries(rules.views)) {
    const hit = mockups.find((n) => words.some((w) => n.includes(w)));
    if (hit) pass(`mockup for ${view}: ${rules.folder}/${hit}`);
    else fail(`no ${view} mockup in ${rules.folder}/ (a ${rules.types.join('/')} file named with ${words.join(' or ')})`, `a ${view} mockup in ${rules.folder}/`);
  }

  const review = path.join(dir, rules.review);
  if (!fs.existsSync(review)) fail(`${rules.review} missing`, `${rules.review} from the design critic`);
  else if (/^Verdict:\s*PASS$/i.test(lastLine(review))) pass(`${rules.review} Verdict: PASS`);
  else fail(`${rules.review} (${lastLine(review) || 'empty'})`, `${rules.review} with "Verdict: PASS"`);
  return { lines, missing };
}

/** Whether the item needs the design work before a builder starts: its lane builds code and it touches UI. */
export function designRequired(project: Pick<Project, 'has_ui'>, feature: Pick<FeatureStatus, 'lane' | 'affects'>): boolean {
  return loadLane(feature.lane).steps.some((s) => s.role === 'builders') && touchesUi(project, feature);
}

/** Thrown when a builder would start on a UI item before the design is done. */
export class DesignNotReadyError extends Error {
  constructor(readonly feature: string, readonly missing: string[]) {
    super(
      `${feature} changes what people see: no builder starts before the design is done, however small the change. ` +
        `Missing: ${missing.join('; ')}. Hand it to the UI designer first (deir handoff --to ui-designer), then to the design critic. ` +
        'A change with no UI: create the item with --affects naming its layers (for example --affects backend).',
    );
  }
}

/**
 * Throws DesignNotReadyError when a builder may not start on this item yet. The human's design approval (GD,
 * for a new page or section) is one of the lane's gates, which handoff() checks before this.
 */
export function assertDesignReady(project: Project, feature: FeatureStatus): void {
  if (!designRequired(project, feature)) return;
  const { missing } = checkDesign(project.root, feature.slug);
  if (missing.length) throw new DesignNotReadyError(feature.slug, missing);
}
