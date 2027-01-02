// Features: the status of each feature in DEIR_HOME/deir.db (kind, lane, stage, gates, agents), and one folder
// per feature in .deir/features/<slug>/ with brief.md, the files the agents write (spec.md, plan.md, review.md,
// ...) and an evidence/ folder for test output. The old status.json files are imported once.
import fs from 'node:fs';
import path from 'node:path';
import { homeDb, projectKey, type Database } from './db/database.js';
import { importOnce } from './db/legacy-import.js';
import { deirHome, projectPaths } from './paths.js';
import { ensureDir, nowIso, readJson, slugify, writeText } from './util/fs.js';
import { asArray, asNumber, asRecord, asString, asStringList, isRecord, optString } from './util/coerce.js';
import { eventStore } from './events.js';
import { ignorePictures } from './pictures.js';
import { setActiveFeature } from './project.js';
import { typeRulesNow } from './type-rules.js';
import type { AcVerdict, AgentProgress, FeatureOrigin, FeatureStatus, GateState, ItemBase, Layer, RunState, WorkKind } from './types.js';
import { FEATURE_ORIGINS, LAYERS, WORK_KINDS } from './types.js';

const GATE_STATES: readonly GateState[] = ['pending', 'approved', 'rejected', 'pass', 'fail'];
const AGENT_STATES: readonly AgentProgress['status'][] = ['ready', 'working', 'done', 'blocked', 'failed', 'stopped'];

function parseStatus(v: unknown, slug: string): FeatureStatus {
  const r = asRecord(v);
  const gates: Record<string, GateState> = {};
  for (const [k, g] of Object.entries(asRecord(r.gates))) {
    if ((GATE_STATES as readonly string[]).includes(asString(g))) gates[k] = g as GateState;
  }
  const agents: Record<string, AgentProgress> = {};
  for (const [k, a] of Object.entries(asRecord(r.agents))) {
    const p = asRecord(a);
    const status = asString(p.status);
    if (!(AGENT_STATES as readonly string[]).includes(status)) continue;
    const entry: AgentProgress = { status: status as AgentProgress['status'], at: asString(p.at) };
    const note = optString(p.note);
    if (note) entry.note = note;
    agents[k] = entry;
  }
  const kind = asString(r.kind);
  const s: FeatureStatus = {
    slug,
    title: asString(r.title, slug),
    kind: (WORK_KINDS as readonly string[]).includes(kind) ? (kind as WorkKind) : 'feature',
    lane: asString(r.lane, 'full'),
    size: r.size === 'large' ? 'large' : 'small',
    affects: asStringList(r.affects).filter((l): l is Layer => (LAYERS as readonly string[]).includes(l)),
    stage: asString(r.stage, 'brief'),
    branch: asString(r.branch, `deir/${slug}`),
    created_at: asString(r.created_at),
    updated_at: asString(r.updated_at),
    gates,
    agents,
  };
  const release = optString(r.release);
  if (release) s.release = release;
  const preview = optString(r.preview_url);
  if (preview && /^https?:\/\//.test(preview)) s.preview_url = preview;
  const pause = optString(r.pause_after);
  if (pause) s.pause_after = pause;
  const max = asNumber(asRecord(r.budget).max_usd);
  if (max > 0) s.budget = { max_usd: max, set_at: asString(asRecord(r.budget).set_at) };
  if (isRecord(r.run)) s.run = parseRun(r.run);
  const origin = asString(r.origin);
  if ((FEATURE_ORIGINS as readonly string[]).includes(origin)) s.origin = origin as FeatureOrigin;
  const restarted = optString(r.restarted_at);
  if (restarted) s.restarted_at = restarted;
  const rules = asNumber(r.rules);
  if (rules > 0) s.rules = rules;
  if (r.found === true) s.found = true;
  if (isRecord(r.pictures)) {
    const [built, seen] = [asRecord(r.pictures.built), asRecord(r.pictures.seen)];
    const ui = optString(built.ui);
    s.pictures = {
      ...(built.at ? { built: { at: asString(built.at), shown: asString(built.shown), ...(ui ? { ui } : {}) } } : {}),
      ...(seen.shown ? { seen: { shown: asString(seen.shown), looks: asNumber(seen.looks), text: asString(seen.text) } } : {}),
    };
  }
  if (isRecord(r.design)) {
    const [look, seen] = [asRecord(r.design.look), asRecord(r.design.seen)];
    const opened = Object.entries(asRecord(r.design.opened)).map(([role, v]) => [role, asStringList(v)] as const);
    s.design = {
      ...(look.state ? { look: { state: asString(look.state), agent: asString(look.agent), ...(asStringList(look.first).length ? { first: asStringList(look.first) } : {}) } } : {}),
      ...(seen.state ? { seen: { state: asString(seen.state), text: asString(seen.text), looks: asNumber(seen.looks), ...(seen.moved === true ? { moved: true as const } : {}) } } : {}),
      ...(opened.length ? { opened: Object.fromEntries(opened) } : {}),
      ...(isRecord(r.design.rules) ? { rules: { ...(optString(r.design.rules.commit) ? { commit: asString(r.design.rules.commit) } : {}), files: asRecord(r.design.rules.files) as Record<string, string> } } : {}),
      ...(isRecord(r.design.type) ? { type: r.design.type as NonNullable<FeatureStatus['design']>['type'] } : {}),
    };
  }
  const b = asRecord(r.base);
  if (/^[0-9a-f]{40,64}$/.test(asString(b.commit))) {
    const branch = optString(b.branch);
    const how = asString(b.how) as ItemBase['how'];
    s.base = { ...(branch ? { branch } : {}), commit: asString(b.commit), head: asString(b.head), how: ['session', 'log', 'project', 'set'].includes(how) ? how : 'log', at: asString(b.at) };
  }
  const reviewed = Object.entries(asRecord(r.reviewed)).filter((e): e is [string, string] => typeof e[1] === 'string');
  if (reviewed.length) s.reviewed = Object.fromEntries(reviewed);
  const refused = Object.entries(asRecord(r.refused)).map(([role, v]) => {
    const x = asRecord(v);
    return [role, { why: x.why === 'empty' ? ('empty' as const) : ('unknown' as const), times: asNumber(x.times), attempt: asString(x.attempt), at: asString(x.at) }] as const;
  });
  if (refused.length) s.refused = Object.fromEntries(refused);
  const setBy = optString(r.kind_set_by);
  if (setBy) s.kind_set_by = setBy;
  if (r.full_review === true) s.full_review = true;
  const skipped = asRecord(r.review_skipped);
  if (asString(skipped.reason)) {
    s.review_skipped = { by: asString(skipped.by), at: asString(skipped.at), reason: asString(skipped.reason), files: asStringList(skipped.files), ...(skipped.unread === true ? { unread: true } : {}) };
  }
  return s;
}

/** The runner's record of an item, read leniently (fields of the wrong shape are dropped). */
function parseRun(r: Record<string, unknown>): RunState {
  const strings = (v: unknown): Record<string, string> =>
    Object.fromEntries(Object.entries(asRecord(v)).filter(([, x]) => typeof x === 'string')) as Record<string, string>;
  const red: RunState['red'] = {};
  for (const [id, v] of Object.entries(asRecord(r.red))) {
    const x = asRecord(v);
    red[id] = { suite: asString(x.suite), command: asString(x.command), result: asString(x.result), at: asString(x.at) };
  }
  const reviews: RunState['reviews'] = {};
  for (const [role, v] of Object.entries(asRecord(r.reviews))) {
    const x = asRecord(v);
    const verdicts: Record<string, AcVerdict> = {};
    for (const [id, vv] of Object.entries(asRecord(x.verdicts))) {
      const y = asRecord(vv);
      if (y.verdict === 'PASS' || y.verdict === 'FAIL') verdicts[id] = { verdict: y.verdict, reason: asString(y.reason) };
    }
    reviews[role] = { round: Number(x.round) || 0, hash: asString(x.hash), verdicts };
  }
  const run: RunState = {
    tests: strings(r.tests),
    red,
    edits: asArray(r.edits).map((e) => {
      const x = asRecord(e);
      return { file: asString(x.file), hash: asString(x.hash), reason: asString(x.reason), by: asString(x.by), at: asString(x.at) };
    }),
    reviews,
    rounds: asArray(r.rounds).map((e) => {
      const x = asRecord(e);
      return {
        round: Number(x.round) || 0,
        result: x.result === 'PASS' ? 'PASS' : 'FAIL',
        fails: asArray(x.fails).map((f) => {
          const y = asRecord(f);
          return { ac: asString(y.ac), by: asString(y.by), reason: asString(y.reason) };
        }),
        at: asString(x.at),
      };
    }),
    fixing: r.fixing === true,
    limit: Number(r.limit) > 0 ? Number(r.limit) : 3,
  };
  const started = optString(r.build_started_at);
  if (started) run.build_started_at = started;
  if (isRecord(r.stopped)) run.stopped = { at: asString(r.stopped.at), reason: asString(r.stopped.reason) };
  return run;
}

/** The database and key of a project's features, with the old status.json files imported once. */
function scope(root: string, home: string = deirHome()): { db: Database; project: string } {
  const db = homeDb(home);
  const project = projectKey(root);
  const dir = projectPaths(root).features;
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).map((d) => path.join(dir, d, 'status.json')).filter((f) => fs.existsSync(f)) : [];
  if (files.length) {
    importOnce(db, 'features', project, files, (found: string[]) => {
      let n = 0;
      for (const f of found) {
        const raw = readJson(f, null);
        if (!isRecord(raw)) continue;
        const s = parseStatus(raw, path.basename(path.dirname(f)));
        write(db, project, { ...s, created_at: s.created_at || nowIso(), updated_at: s.updated_at || nowIso() });
        n++;
      }
      return n;
    });
  }
  return { db, project };
}

function write(db: Database, project: string, s: FeatureStatus): void {
  db.run(
    `INSERT INTO features (project, slug, status_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (project, slug) DO UPDATE SET status_json = excluded.status_json, updated_at = excluded.updated_at`,
    project, s.slug, JSON.stringify(s), s.created_at, s.updated_at,
  );
}

/** Slugs of every feature of a project. */
export function listFeatures(root: string): string[] {
  const { db, project } = scope(root);
  return (db.all('SELECT slug FROM features WHERE project = ? ORDER BY slug', project) as { slug: string }[]).map((r) => r.slug);
}

/** True when the project has this feature. */
export function hasFeature(root: string, slug: string): boolean {
  const { db, project } = scope(root);
  return Boolean(db.get('SELECT 1 AS x FROM features WHERE project = ? AND slug = ?', project, slug));
}

/** The status of a feature; throws when there is no such feature. */
export function loadFeature(root: string, slug: string): FeatureStatus {
  const { db, project } = scope(root);
  const row = db.get('SELECT status_json FROM features WHERE project = ? AND slug = ?', project, slug) as { status_json: string } | undefined;
  if (!row) throw new Error(`no feature "${slug}"`);
  return parseStatus(JSON.parse(row.status_json) as unknown, slug);
}

/** Save a feature's status (updated_at is set to now). */
export function saveFeature(root: string, status: FeatureStatus): void {
  status.updated_at = nowIso();
  const { db, project } = scope(root);
  write(db, project, status);
}

/** Apply a change to a feature's status and save it, in one transaction (no lost update). */
export function updateFeature(root: string, slug: string, change: (s: FeatureStatus) => void): FeatureStatus {
  const { db } = scope(root);
  return db.transaction(() => {
    const s = loadFeature(root, slug);
    change(s);
    saveFeature(root, s);
    return s;
  });
}

/** Set the most a feature may cost in all (undefined: unlimited). Raises approved before this no longer count. */
export function setFeatureBudget(root: string, slug: string, maxUsd: number | undefined): FeatureStatus {
  if (maxUsd !== undefined && !(Number.isFinite(maxUsd) && maxUsd > 0)) throw new Error('the limit must be a number above 0');
  return updateFeature(root, slug, (s) => {
    if (maxUsd === undefined) delete s.budget;
    else s.budget = { max_usd: maxUsd, set_at: nowIso() };
  });
}

/** The checks a new item starts with. 1: a fix is reproduced first, and the built pages are pictured. 2: who draws, judges and shows a design (design-look.ts). An item keeps the ones it started with. */
export const ITEM_RULES = 2;

/** Options for a new feature. */
export interface NewFeature {
  title: string;
  slug?: string;
  /** feature (default), fix, docs or design. */
  kind?: WorkKind;
  lane: string;
  size?: 'small' | 'large';
  affects?: Layer[];
  brief?: string;
  actor?: string;
  origin?: FeatureOrigin;
  /** Who set the kind, when a person did (see FeatureStatus.kind_set_by); absent: Horus chose it. */
  kind_set_by?: string;
}

/** Create a feature (its status, and a folder with brief.md and evidence/), and make it the active feature. */
export function createFeature(root: string, opts: NewFeature): FeatureStatus {
  const slug = opts.slug ? slugify(opts.slug) : slugify(opts.title);
  if (!slug) throw new Error('the feature needs a title with Latin letters or digits, or a --slug');
  const dir = projectPaths(root).feature(slug);
  if (hasFeature(root, slug)) throw new Error(`feature "${slug}" already exists`);
  const found = fs.existsSync(dir) && fs.readdirSync(dir).some((f) => f === 'pictures.json' || (f.endsWith('.md') && f !== 'brief.md'));
  ensureDir(path.join(dir, 'evidence'));
  writeText(path.join(dir, 'evidence', '.gitkeep'), '');
  writeText(
    path.join(dir, 'brief.md'),
    `# ${opts.title}\n\n${opts.brief?.trim() || '(The chief of staff writes the request here in the human\'s words, with the goal, the users and any deadline.)'}\n`,
  );
  const at = nowIso();
  const status: FeatureStatus = {
    slug,
    title: opts.title,
    kind: opts.kind ?? 'feature',
    lane: opts.lane,
    size: opts.size ?? 'small',
    affects: opts.affects ?? [],
    stage: 'brief',
    branch: `deir/${slug}`,
    created_at: at,
    updated_at: at,
    gates: {},
    agents: {},
    full_review: true,
    rules: ITEM_RULES,
    design: { rules: typeRulesNow(root) },
    ...(found ? { found } : {}),
    ...(opts.origin ? { origin: opts.origin } : {}),
    ...(opts.kind_set_by ? { kind_set_by: opts.kind_set_by } : {}),
  };
  saveFeature(root, status);
  ignorePictures(root);
  setActiveFeature(root, slug);
  eventStore(root).append({ type: 'feature.created', feature: slug, actor: opts.actor ?? 'chief-of-staff', data: { title: opts.title, kind: status.kind, lane: opts.lane, size: status.size, ...(opts.origin ? { origin: opts.origin } : {}) } });
  return status;
}
