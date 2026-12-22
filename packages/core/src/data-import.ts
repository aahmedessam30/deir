// "deir data import|status": the one-time import of the files that held runtime state before the database,
// for every registered project and the DEIR_HOME at once. Each store also imports its own files the first
// time it is opened (db/legacy-import.ts); this runs them all now, or shows what would be imported.
import fs from 'node:fs';
import path from 'node:path';
import { listApprovals } from './approvals.js';
import { importLegacyAuth, authPaths } from './auth.js';
import { readLedger } from './budget.js';
import { homeDb, projectKey } from './db/database.js';
import { importOf, listImports, type ImportRecord } from './db/legacy-import.js';
import { eventStore } from './events.js';
import { listFeatures } from './features.js';
import { homePaths, projectPaths } from './paths.js';
import { preferencesFile, readPreferences } from './preferences.js';
import { activeFeature, allProjectRoots, allScopes } from './project.js';
import { listReleases } from './releases.js';
import { listSessions, listWorktrees } from './sessions.js';
import { discoveryPaths, readProposals } from './skills-discovery.js';

/** Old files of one store that are still there and not imported. */
export interface PendingImport {
  store: string;
  /** The project's repo root, or "home" for DEIR_HOME. */
  scope: string;
  files: string[];
  /** Lines, files or documents that would be imported. */
  items: number;
}

const lines = (f: string) => fs.readFileSync(f, 'utf8').split('\n').filter((l) => l.trim()).length;
const jsonFiles = (d: string) => fs.readdirSync(d).filter((n) => n.endsWith('.json')).length;
const exists = (f: string) => fs.existsSync(f);

function projectCandidates(root: string): { store: string; files: string[]; items: (files: string[]) => number }[] {
  const p = projectPaths(root);
  const featureFiles = exists(p.features) ? fs.readdirSync(p.features).map((d) => path.join(p.features, d, 'status.json')).filter(exists) : [];
  const releaseFiles = exists(p.releases) ? fs.readdirSync(p.releases).filter((f) => f.endsWith('.yaml')).map((f) => path.join(p.releases, f)) : [];
  return [
    { store: 'events', files: [p.events].filter(exists), items: (f) => lines(f[0]!) },
    { store: 'approvals', files: [p.approvals].filter(exists), items: (f) => lines(f[0]!) },
    { store: 'sessions', files: [path.join(p.dir, 'sessions')].filter(exists), items: (f) => jsonFiles(f[0]!) },
    { store: 'worktrees', files: [path.join(p.dir, 'worktrees.json')].filter(exists), items: () => 1 },
    { store: 'features', files: featureFiles, items: (f) => f.length },
    { store: 'active_feature', files: [p.active].filter(exists), items: () => 1 },
    { store: 'releases', files: releaseFiles, items: (f) => f.length },
  ];
}

function homeCandidates(home: string): { store: string; files: string[]; items: (files: string[]) => number }[] {
  const a = authPaths(home);
  return [
    { store: 'ledger', files: [homePaths(home).ledger].filter(exists), items: (f) => lines(f[0]!) },
    { store: 'transcripts', files: [homePaths(home).sessions].filter(exists), items: (f) => jsonFiles(f[0]!) },
    { store: 'settings:preferences', files: [preferencesFile(home)].filter(exists), items: () => 1 },
    { store: 'settings:skill_proposals', files: [discoveryPaths(home).proposals].filter(exists), items: () => 1 },
    ...(['users', 'members', 'sessions', 'resets'] as const).map((k) => ({ store: `settings:auth:${k}`, files: [a[k]].filter(exists), items: () => 1 })),
  ];
}

/** What an import would do now: the old files still there and not imported yet. */
export function pendingImports(home: string): PendingImport[] {
  const db = homeDb(home);
  const out: PendingImport[] = [];
  const roots = allProjectRoots(home, allScopes(home)).map((r) => r.entry.local_path).filter((p): p is string => Boolean(p));
  for (const root of [...new Set(roots)]) {
    for (const c of projectCandidates(root)) {
      if (!c.files.length || importOf(db, c.store, projectKey(root))) continue;
      out.push({ store: c.store, scope: root, files: c.files, items: c.items(c.files) });
    }
  }
  for (const c of homeCandidates(home)) {
    if (!c.files.length || importOf(db, c.store, 'home')) continue;
    out.push({ store: c.store, scope: 'home', files: c.files, items: c.items(c.files) });
  }
  return out;
}

/** Import everything that is pending, now. Returns what was imported. */
export function importAll(home: string): ImportRecord[] {
  const db = homeDb(home);
  const before = new Set(listImports(db).map((i) => `${i.store}\u0000${i.scope}`));
  const roots = allProjectRoots(home, allScopes(home)).map((r) => r.entry.local_path).filter((p): p is string => Boolean(p));
  for (const root of [...new Set(roots)]) {
    eventStore(root, home);
    listApprovals(root);
    listSessions(root);
    listWorktrees(root);
    listFeatures(root);
    activeFeature(root);
    listReleases(root);
  }
  readLedger(home);
  readPreferences(home);
  readProposals(home);
  importLegacyAuth(home);
  return listImports(db).filter((i) => !before.has(`${i.store}\u0000${i.scope}`));
}

/** Every import that ran. */
export function importStatus(home: string): ImportRecord[] {
  return listImports(homeDb(home));
}
