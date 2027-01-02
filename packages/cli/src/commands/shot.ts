// deir shot: pictures of a page or a mockup, on a desktop and a phone screen, for the design agents to look at.
import path from 'node:path';
import { designTypeCheck, loadProject, NoBrowserError, recordType, SHOT_VIEWS, shoot, shootSide, type Shot, type ShotView } from '@deir/core';
import { err, out, outJson, parse, UsageError } from '../args.js';

function describe(s: Shot): string[] {
  const name = path.basename(s.file);
  return [
    `${s.file}  ${s.width}x${s.height}`,
    ...(s.first ? [`  the first screen, as a visitor sees it: ${path.basename(s.first)}`] : []),
    ...(s.parts.length ? [`  the same page in ${s.parts.length} readable parts: ${path.basename(s.parts[0] ?? '')} to ${path.basename(s.parts[s.parts.length - 1] ?? '')}`] : []),
    ...(s.answered ? [`  WARNING ${name}: the site answered ${s.answered}, so this may not be the page you asked for`] : []),
    ...(s.overflow ? [`  WARNING ${name}: the page is ${s.overflow}px wide, wider than the ${s.width}px screen`] : []),
    ...(s.cutAt ? [`  WARNING ${name}: the page is ${s.cutAt}px tall; the picture stops at ${s.height}px`] : []),
  ];
}

/** Keep what was measured on pictures of a design, and say what breaks a limit. Says nothing about other pictures: the critic judges by eye. */
function measured(shots: Shot[], target: string): string[] {
  const items = shots.map((s) => (s.view && s.type ? recordType(s.file, s.view, s.type, target.replace(/[?#].*$/, '')) : null));
  const item = items.find((i) => i !== null);
  if (!item) return [];
  const names = items.flatMap((i) => i?.name ?? []);
  const { missing, notes } = designTypeCheck(loadProject(item.root), item.slug);
  const mine = (all: string[]) => all.filter((t) => names.some((n) => t.startsWith(`${n}:`)));
  return [...mine(missing).map((t) => `  FIX ${t}`), ...mine(notes).map((t) => `  NOTE ${t}`)];
}

/** deir shot <url|file> [--out <folder>] [--name <name>] [--view desktop|phone] | --side <example> <design> */
export async function shotCommand(argv: string[]): Promise<number> {
  const a = parse(argv, { out: { type: 'string' }, name: { type: 'string' }, view: { type: 'string' }, side: { type: 'boolean' }, json: { type: 'boolean' } });
  const [target, design] = a.positionals;
  const place = { ...(a.str('out') ? { out: a.str('out') } : {}), ...(a.str('name') ? { name: a.str('name') } : {}) };
  const view = a.str('view');
  if (!target || a.positionals.length !== (a.bool('side') ? 2 : 1)) throw new UsageError('deir shot <url|file> [--out <folder>] [--name <name>] [--view desktop|phone], or deir shot --side <example.png> <design.png>');
  if (view && !(view in SHOT_VIEWS)) throw new UsageError(`--view is ${Object.keys(SHOT_VIEWS).join(' or ')}`);
  try {
    const shots = a.bool('side') ? [await shootSide(target, design ?? '', place)] : await shoot(target, { ...place, ...(view ? { views: [view as ShotView] } : {}) });
    const sizes = a.bool('side') ? [] : measured(shots, target);
    if (a.bool('json')) outJson(shots);
    else out(...shots.flatMap(describe), ...sizes);
    return 0;
  } catch (e) {
    err(`deir shot: ${e instanceof Error ? e.message : String(e)}`);
    return e instanceof NoBrowserError ? 2 : 1;
  }
}
