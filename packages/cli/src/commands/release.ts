// deir release new|add|ship|list
import { addToRelease, listReleases, loadContext, loadRelease, newRelease, shipRelease } from '@deir/core';
import { out, parse, UsageError } from '../args.js';

/** deir release new <version> | add <version> <feature> | ship <version> [--marketing] | list */
export function releaseCommand(argv: string[]): number {
  const [sub, ...rest] = argv;
  const ctx = loadContext();
  const root = ctx.project.root;
  if (sub === 'new') {
    const a = parse(rest, { title: { type: 'string' } });
    const version = a.positionals[0];
    if (!version) throw new UsageError('usage: deir release new <version> [--title <text>]');
    newRelease(root, version, a.str('title') ?? '');
    out(`release ${version} created (draft)`);
    return 0;
  }
  if (sub === 'add') {
    const [version, slug] = parse(rest, {}).positionals;
    if (!version || !slug) throw new UsageError('usage: deir release add <version> <feature>');
    const rel = addToRelease(root, version, slug);
    out(`release ${version}: ${rel.features.join(', ')}`);
    return 0;
  }
  if (sub === 'ship') {
    const a = parse(rest, { marketing: { type: 'boolean' } });
    const version = a.positionals[0];
    if (!version) throw new UsageError('usage: deir release ship <version> [--marketing]');
    const r = shipRelease(ctx, version, { actor: 'chief-of-staff', marketing: a.bool('marketing') });
    out(...r.lines);
    return r.shipped ? 0 : 1;
  }
  if (sub === 'list') {
    for (const v of listReleases(root)) {
      const rel = loadRelease(root, v);
      out(`${v}  ${rel.status}  ${rel.features.join(', ') || '(no features)'}${rel.marketing !== 'none' ? `  marketing ${rel.marketing}` : ''}`);
    }
    return 0;
  }
  throw new UsageError('usage: deir release new|add|ship|list');
}
