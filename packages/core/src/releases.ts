// Releases group features that passed their Definition of Done (DEIR_HOME/deir.db; the old
// .deir/releases/<version>.yaml files are imported once). Shipping needs the human's "release" approval;
// marketing (Hapi) runs per release, on request. Release notes and marketing files stay in .deir/releases/.
import fs from 'node:fs';
import path from 'node:path';
import { homeDb, projectKey, type Database } from './db/database.js';
import { importOnce } from './db/legacy-import.js';
import { deirHome, projectPaths } from './paths.js';
import { nowIso, readYaml } from './util/fs.js';
import { asRecord, asString, asStringList, optString } from './util/coerce.js';
import { isApproved, requestApproval } from './approvals.js';
import { checkDod } from './dod.js';
import { eventStore } from './events.js';
import { loadFeature, updateFeature } from './features.js';
import type { ProjectContext } from './project.js';
import type { Approval, Release } from './types.js';

const VERSION_RE = /^[0-9A-Za-z][0-9A-Za-z._-]*$/;

function parseRelease(raw: unknown, version: string): Release {
  const r = asRecord(raw);
  const marketing = asString(r.marketing, 'none');
  const rel: Release = {
    version,
    title: asString(r.title, version),
    status: r.status === 'shipped' ? 'shipped' : 'draft',
    features: asStringList(r.features),
    marketing: marketing === 'requested' || marketing === 'done' ? marketing : 'none',
    created_at: asString(r.created_at),
  };
  const shipped = optString(r.shipped_at);
  if (shipped) rel.shipped_at = shipped;
  return rel;
}

function writeRelease(db: Database, project: string, rel: Release): void {
  db.run(
    'INSERT INTO releases (project, version, release_json, created_at) VALUES (?, ?, ?, ?) ON CONFLICT (project, version) DO UPDATE SET release_json = excluded.release_json',
    project, rel.version, JSON.stringify(rel), rel.created_at || nowIso(),
  );
}

/** The database and key of a project's releases, with the old release files imported once. */
function scope(root: string, home: string = deirHome()): { db: Database; project: string } {
  const db = homeDb(home);
  const project = projectKey(root);
  const dir = projectPaths(root).releases;
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.yaml')).map((f) => path.join(dir, f)) : [];
  if (files.length) {
    importOnce(db, 'releases', project, files, (found: string[]) => {
      for (const f of found) writeRelease(db, project, parseRelease(readYaml(f), path.basename(f, '.yaml')));
      return found.length;
    });
  }
  return { db, project };
}

/** Versions of every release of a project. */
export function listReleases(root: string): string[] {
  const { db, project } = scope(root);
  return (db.all('SELECT version FROM releases WHERE project = ? ORDER BY version', project) as { version: string }[]).map((r) => r.version);
}

/** Load a release; throws when missing. */
export function loadRelease(root: string, version: string): Release {
  const { db, project } = scope(root);
  const row = db.get('SELECT release_json FROM releases WHERE project = ? AND version = ?', project, version) as { release_json: string } | undefined;
  if (!row) throw new Error(`no release "${version}"`);
  return parseRelease(JSON.parse(row.release_json) as unknown, version);
}

function saveRelease(root: string, rel: Release): void {
  const { db, project } = scope(root);
  writeRelease(db, project, rel);
}

/** Create a draft release. */
export function newRelease(root: string, version: string, title = ''): Release {
  if (!VERSION_RE.test(version)) throw new Error(`invalid release version "${version}"`);
  if (listReleases(root).includes(version)) throw new Error(`release "${version}" already exists`);
  const rel: Release = { version, title: title || version, status: 'draft', features: [], marketing: 'none', created_at: nowIso() };
  saveRelease(root, rel);
  eventStore(root).append({ type: 'release.created', data: { version } });
  return rel;
}

/** Add a feature to a draft release. */
export function addToRelease(root: string, version: string, slug: string): Release {
  const rel = loadRelease(root, version);
  if (rel.status === 'shipped') throw new Error(`release ${version} is already shipped`);
  loadFeature(root, slug);
  if (!rel.features.includes(slug)) rel.features.push(slug);
  saveRelease(root, rel);
  updateFeature(root, slug, (s) => {
    s.release = version;
  });
  eventStore(root).append({ type: 'release.feature_added', feature: slug, data: { version } });
  return rel;
}

/** Result of a ship attempt. */
export interface ShipResult {
  shipped: boolean;
  lines: string[];
  approval?: Approval;
}

/**
 * Ship a release: every feature must pass its Definition of Done, then the human's "release" approval
 * is needed (requested here when missing). With `marketing`, Hapi is asked to work on this release.
 */
export function shipRelease(ctx: ProjectContext, version: string, opts: { actor: string; marketing?: boolean }): ShipResult {
  const root = ctx.project.root;
  const rel = loadRelease(root, version);
  if (opts.marketing && rel.marketing === 'none') rel.marketing = 'requested';
  if (rel.status === 'shipped') {
    saveRelease(root, rel);
    return { shipped: true, lines: [`release ${version} is already shipped`] };
  }
  if (!rel.features.length) return { shipped: false, lines: [`release ${version} has no features`] };
  const lines: string[] = [];
  let ready = true;
  for (const slug of rel.features) {
    const r = checkDod(ctx.project, slug);
    lines.push(`${r.ok ? 'PASS' : 'FAIL'}  ${slug}${r.ok ? '' : `: missing ${r.missing.join('; ')}`}`);
    ready = ready && r.ok;
  }
  saveRelease(root, rel);
  if (!ready) return { shipped: false, lines: [...lines, `release ${version} is not ready`] };
  if (!isApproved(root, 'release', undefined, version)) {
    const approval = requestApproval(root, { kind: 'release', title: `Ship release ${version} (${rel.features.join(', ')})`, ref: version, requested_by: opts.actor });
    eventStore(root).append({ type: 'approval.requested', actor: opts.actor, data: { id: approval.id, kind: 'release', ref: version } });
    return { shipped: false, lines: [...lines, `waiting for the human's approval ${approval.id} (they answer in chat or on the dashboard)`], approval };
  }
  rel.status = 'shipped';
  rel.shipped_at = nowIso();
  saveRelease(root, rel);
  eventStore(root).append({ type: 'release.shipped', actor: opts.actor, data: { version, features: rel.features, marketing: rel.marketing } });
  if (rel.marketing === 'requested') eventStore(root).append({ type: 'release.marketing_requested', data: { version } });
  return { shipped: true, lines: [...lines, `release ${version} shipped${rel.marketing === 'requested' ? '; marketing requested for Hapi' : ''}`] };
}

/** Mark a release's marketing as done (after the human approved Hapi's drafts). */
export function markMarketingDone(root: string, version: string): void {
  const rel = loadRelease(root, version);
  rel.marketing = 'done';
  saveRelease(root, rel);
}
