// The pictures and recordings of a work item stay on the computer that made them: they can show real pages and data.
// .deir/.gitignore names them once a project is synced; the clone's own .git/info/exclude covers every project, and
// the pre-commit check refuses one that is added all the same (privacy.ts).
import fs from 'node:fs';
import path from 'node:path';
import { gitOutput } from './git.js';
import { mainCloneOf } from './git-worktree.js';
import { projectPaths } from './paths.js';
import { PICTURE_TYPES } from './project.js';
import { asRecord } from './util/coerce.js';
import { readJson, writeText } from './util/fs.js';

const BEGIN = '# >>> deir: pictures and recordings of work items (they can show real pages and data; never committed)';
const END = '# <<< deir pictures';

/** Keep item pictures out of git in this clone and all its worktrees. Reads files only, and never throws: it runs beside the work. */
export function ignorePictures(root: string): void {
  try {
    const git = path.join(mainCloneOf(root) ?? root, '.git');
    if (!fs.statSync(git, { throwIfNoEntry: false })?.isDirectory()) return;
    const file = path.join(git, 'info', 'exclude');
    const before = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    const block = [BEGIN, ...PICTURE_TYPES.map((t) => `.deir/features/**/*.${t}`), END].join('\n');
    if (before.replace(/\r\n/g, '\n').includes(block)) return;
    const start = before.indexOf(BEGIN);
    const end = start >= 0 ? before.indexOf(END, start) : -1;
    const rest = (end >= 0 ? before.slice(0, start) + before.slice(end + END.length) : before).trimEnd();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${rest}${rest ? '\n\n' : ''}${block}\n`);
  } catch {
    // the pre-commit check still refuses them
  }
}

/** Item pictures that are in git already, from before. */
export function trackedPictures(root: string): string[] {
  const type = new RegExp(`\\.(?:${PICTURE_TYPES.join('|')})$`, 'i');
  return (gitOutput(root, ['ls-files', '-z', '--', '.deir/features']) ?? '').split('\0').filter((f) => type.test(f));
}

/** What to tell the human about them. Deir takes nothing out of git by itself. */
export function trackedPicturesNote(root: string): string[] {
  const all = trackedPictures(root);
  if (!all.length) return [];
  return [`NOTE  ${all.length} picture${all.length === 1 ? '' : 's'} of work items ${all.length === 1 ? 'is' : 'are'} in git already: ${all.slice(0, 10).join(', ')}${all.length > 10 ? ', ...' : ''}. Deir removes nothing; tell the human, who decides ("git rm --cached <file>" keeps the file on disk).`];
}

type PictureGroup = 'design' | 'built';
const listOf = (root: string, slug: string) => path.join(projectPaths(root).feature(slug), 'pictures.json');
const readList = (root: string, slug: string) => (fs.existsSync(listOf(root, slug)) ? asRecord(readJson(listOf(root, slug), {})) : {});

/** Name an item's pictures, with their dates, in its pictures.json: it goes in git, so another computer knows they were taken. */
export function listPictures(root: string, slug: string, group: PictureGroup, pictures: { name: string; at: string }[]): void {
  if (!pictures.length) return;
  const next = `${JSON.stringify({ ...readList(root, slug), [group]: Object.fromEntries(pictures.map((p) => [p.name, p.at])) }, null, 2)}\n`;
  const file = listOf(root, slug);
  if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n') !== next) writeText(file, next);
}

/** The pictures of an item that were taken, on any computer, by name. */
export function listedPictures(root: string, slug: string): Record<PictureGroup, string[]> {
  const list = readList(root, slug);
  return { design: Object.keys(asRecord(list.design)), built: Object.keys(asRecord(list.built)) };
}
