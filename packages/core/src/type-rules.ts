// The type rules a project or its owner really has: written before the item started, or approved by the owner. What an
// agent writes during the item does not lift the limits it is held to (design-type.ts).
import crypto from 'node:crypto';
import path from 'node:path';
import { listApprovals } from './approvals.js';
import { gitOutput } from './git.js';
import type { FeatureStatus } from './types.js';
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

/** What the project has when an item starts: git's commit, and the sizes of its rules files, which git may not know. */
export function typeRulesNow(root: string): NonNullable<NonNullable<FeatureStatus['design']>['rules']> {
  const commit = gitOutput(root, ['rev-parse', '--verify', '-q', 'HEAD'])?.trim();
  return { ...(commit ? { commit } : {}), files: Object.fromEntries(RULE_FILES.map((f) => [f, sizesOf(readText(path.join(root, f)))]).filter(([, v]) => v)) };
}

/** What an approval of a rules file (kind "other", its path as the ref) is about: these sizes, which the owner reads in its title. */
export function typeRulesAsked(root: string, ref: string, title: string): { ref: string; title: string; sizes: string } | null {
  const file = clean(ref);
  const text = readText(path.join(root, file));
  const sizes = sizesOf(text);
  return sizes ? { ref: file, sizes, title: `The type rules in ${file} win over Deir's size limits (${sizeLines(text).join(' | ')}): ${title}` } : null;
}

/** The file whose type rules decide for an item, and the ones that wait for the owner: known files, the item's brand.md, and the one design.md names. */
export function typeRulesFor(root: string, feature: Pick<FeatureStatus, 'slug' | 'design'>, design: string): { rules?: string; waiting: string[] } {
  const own = `.deir/features/${feature.slug}/`;
  const named = /^[\s>#*_-]*Type rules[*_]*[ \t]*:[ \t*_`]*([^\s*`]+)/im.exec(design)?.[1];
  const start = feature.design?.rules;
  const approved = listApprovals(root, { status: 'approved' });
  const waiting: string[] = [];
  for (const file of new Set([...RULE_FILES, `${own}brand.md`, ...(named ? [clean(named)] : [])])) {
    const sizes = sizesOf(readText(path.join(root, file)));
    if (!sizes) continue;
    const before = start?.files[file] === sizes || (!file.startsWith(own) && start?.commit && sizesOf(gitOutput(root, ['show', `${start.commit}:./${file}`]) ?? '') === sizes);
    if (before || approved.some((a) => a.kind === 'other' && a.ref === file && a.data?.sizes === sizes)) return { rules: file, waiting: [] };
    waiting.push(file);
  }
  return { waiting };
}
