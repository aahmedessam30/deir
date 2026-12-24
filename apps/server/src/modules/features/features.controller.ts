// The Features page: every work item the person can read, across organizations and projects (what waits for
// them, what is being built, what is done), and one item's page: its acceptance criteria with the test and
// reviewer verdicts, its rounds, its brief and plan. On it: one approval for the criteria and the plan together
// (the G1 and G2 approvals that are pending, each recorded as itself), changing a criterion while it is a
// draft, "Try 3 more rounds" on a stopped run, and changing the item's kind before its build starts. Those
// three change files, so they work where the project's clone is (the laptop's own office); a project shown
// from what linked laptops sent answers 409 for them.
import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query } from '@nestjs/common';
import {
  asRecord, asString, buildGraph, canDecideOn, canProject, cents, changeCriterion, changeKind, CriteriaLockedError, criteriaLocked, CriterionInputError, decide, featureFacts,
  findProjectEntry, getUser, homeDb, isWorkKind, kindChangeBlock, KindChangeError, kindChoices, listApprovals, loadCompany, loadScope, resumeRun, RunRefusedError,
  type Approval, type FeatureFacts, type Principal,
} from '@deir/core';
import { featureSpendOf, projectSummary, readableProjectsOf, SAFE_ID, SAFE_PROJECT_ID, spendOf, type ProjectSummary } from '../../common/views.js';
import { syncedApprovals, syncedFactsOf, syncedGraph, syncKey, type SyncedFacts } from '../../common/synced.js';
import { needProject, projectContext, projectLabel } from '../../common/access.js';
import { AppError } from '../../common/errors/app-error.js';
import { HttpError } from '../../common/errors/http-error.js';
import { User } from '../../common/http/request.js';
import { SERVER_OPTIONS, type ServerOptions } from '../../server-options.js';
import { isOnline } from '../presence/presence.controller.js';
import { AlreadyDecidedError, decideSynced, findSyncedApproval } from '../sync/down-queue.js';

const ORG = 'companies/:org/projects/:project/features/:feature';
const ONE = 'projects/:project/features/:feature';

/** The gates the one approval of a draft records: the criteria (G1) and the plan (G2). The design gate stays apart. */
const START_GATES = ['G1', 'G2'];
/** The gates that wait for the person on the Features page. */
const ITEM_GATES = ['G1', 'G2', 'GD'];

const NO_FACTS: FeatureFacts = { criteria: [], round: 1, failed_rounds: 0, limit: 3, stopped_at: null, rounds: [], brief: null, plan: null, origin: null };

type Laptop = { name: string; online: boolean; last_seen_at: string | null };

/** Criteria counts for the pips: passed (tested, and both reviewers said PASS) and sent back. */
function counts(f: FeatureFacts) {
  const passing = (c: FeatureFacts['criteria'][number]) => c.test === 'pass' && c.review === 'PASS' && c.qa === 'PASS';
  // Sent back: a FAIL verdict or a failing test now, or named in the last round when that round failed.
  const last = f.rounds[f.rounds.length - 1];
  const named = new Set(last?.result === 'FAIL' ? last.fails.map((x) => x.ac) : []);
  const failing = f.criteria.filter((c) => c.test === 'fail' || c.review === 'FAIL' || c.qa === 'FAIL' || named.has(c.id)).map((c) => c.id);
  const open = f.criteria.filter((c) => !passing(c)).map((c) => c.id);
  // QA has not run a failing test of every criterion yet: the build waits for the tests.
  const untested = f.criteria.filter((c) => !c.red).length;
  return { total: f.criteria.length, passed: f.criteria.length - open.length, failed: failing.length, open, failing, untested };
}

@Controller('api')
export class FeaturesController {
  constructor(@Inject(SERVER_OPTIONS) private readonly options: ServerOptions) {}

  private get home(): string {
    return this.options.home;
  }

  private get server(): boolean {
    return this.options.mode === 'server';
  }

  /** Server mode: the linked laptops by id, with whether each is online. */
  private laptops(): Map<string, Laptop> {
    if (!this.server) return new Map();
    const now = Date.now();
    return new Map(
      homeDb(this.home)
        .all<{ id: string; name: string; last_seen_at: string | null }>('SELECT id, name, last_seen_at FROM devices WHERE revoked_at IS NULL')
        .map((d) => [d.id, { name: d.name, online: isOnline(d.last_seen_at, now), last_seen_at: d.last_seen_at }]),
    );
  }

  /** The Features page's rows of one project, with each item's facts. */
  private rowsOf(r: ProjectSummary, laptops: Map<string, Laptop>, synced: Map<string, SyncedFacts> | null) {
    const cost = featureSpendOf(this.home, r.view.org, r.view.id, !!r.synced);
    const root = r.synced ? undefined : r.ctx?.project.root;
    return r.features.map((f) => {
      const s = synced?.get(f.slug);
      const facts = s ? s.facts : root ? featureFacts({ root }, f) : NO_FACTS;
      const row = {
        org: r.view.org,
        org_name: r.view.org_name,
        project: r.view.id,
        project_name: r.view.name,
        slug: f.slug,
        title: f.title,
        kind: f.kind,
        lane: f.lane,
        stage: f.stage,
        state: f.state,
        created_at: f.created_at,
        updated_at: f.updated_at,
        done_at: f.done_at,
        spent_usd: cents(cost.features.get(f.slug)?.usd ?? 0),
        criteria: counts(facts),
        round: facts.round,
        failed_rounds: facts.failed_rounds,
        stopped: facts.stopped_at !== null,
        waiting: r.pending.filter((a) => a.feature === f.slug && ITEM_GATES.includes(a.kind)).map((a) => ({ id: a.id, kind: a.kind, requested_at: a.requested_at })),
        working: r.view.working.filter((w) => w.feature === f.slug).map((w) => ({ role: w.role, name: w.name, status: w.status, since: w.since })),
        origin: facts.origin ?? f.origin ?? null,
        laptop: s?.device_id ? laptops.get(s.device_id) ?? null : null,
      };
      return { row, facts, synced: s ?? null };
    });
  }

  // Every work item the person can read, newest change first. Filtering and search are the page's: 200 items fit.
  @Get('features')
  list(@User() user: Principal): unknown {
    const spend = spendOf(this.home, this.server);
    const laptops = this.laptops();
    const rows = readableProjectsOf(this.home, user, spend, undefined, this.server);
    const features = rows
      .flatMap((r) => this.rowsOf(r, laptops, r.synced ? syncedFactsOf(this.home, syncKey(r.view.org, r.view.id)) : null).map((x) => x.row))
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
    const projects = rows.map((r) => ({ org: r.view.org, org_name: r.view.org_name, id: r.view.id, name: r.view.name }));
    return { mode: this.options.mode, features, projects };
  }

  @Get(ORG)
  orgFeature(@User() user: Principal, @Param('org') org: string, @Param('project') project: string, @Param('feature') feature: string): unknown {
    return this.feature(user, org, project, feature);
  }
  @Get(ONE)
  oneFeature(@User() user: Principal, @Query('org') org: string | undefined, @Param('project') project: string, @Param('feature') feature: string): unknown {
    return this.feature(user, org || null, project, feature);
  }

  @Post(`${ORG}/approve`)
  @HttpCode(200)
  orgApprove(@User() user: Principal, @Param('org') org: string, @Param('project') project: string, @Param('feature') feature: string, @Body() body: unknown): unknown {
    return this.approve(user, org, project, feature, body);
  }
  @Post(`${ONE}/approve`)
  @HttpCode(200)
  oneApprove(@User() user: Principal, @Query('org') org: string | undefined, @Param('project') project: string, @Param('feature') feature: string, @Body() body: unknown): unknown {
    return this.approve(user, org || null, project, feature, body);
  }

  @Post(`${ORG}/criteria`)
  @HttpCode(200)
  orgCriteria(@User() user: Principal, @Param('org') org: string, @Param('project') project: string, @Param('feature') feature: string, @Body() body: unknown): unknown {
    return this.criteria(user, org, project, feature, body);
  }
  @Post(`${ONE}/criteria`)
  @HttpCode(200)
  oneCriteria(@User() user: Principal, @Query('org') org: string | undefined, @Param('project') project: string, @Param('feature') feature: string, @Body() body: unknown): unknown {
    return this.criteria(user, org || null, project, feature, body);
  }

  @Post(`${ORG}/resume`)
  @HttpCode(200)
  orgResume(@User() user: Principal, @Param('org') org: string, @Param('project') project: string, @Param('feature') feature: string): unknown {
    return this.resume(user, org, project, feature);
  }
  @Post(`${ONE}/resume`)
  @HttpCode(200)
  oneResume(@User() user: Principal, @Query('org') org: string | undefined, @Param('project') project: string, @Param('feature') feature: string): unknown {
    return this.resume(user, org || null, project, feature);
  }

  @Post(`${ORG}/kind`)
  @HttpCode(200)
  orgKind(@User() user: Principal, @Param('org') org: string, @Param('project') project: string, @Param('feature') feature: string, @Body() body: unknown): unknown {
    return this.kind(user, org, project, feature, body);
  }
  @Post(`${ONE}/kind`)
  @HttpCode(200)
  oneKind(@User() user: Principal, @Query('org') org: string | undefined, @Param('project') project: string, @Param('feature') feature: string, @Body() body: unknown): unknown {
    return this.kind(user, org || null, project, feature, body);
  }

  /** The project's summary, or 404. */
  private summary(user: Principal, org: string | null, project: string): ProjectSummary {
    if ((org !== null && !SAFE_ID.test(org)) || !SAFE_PROJECT_ID.test(project)) throw new HttpError(404, `no project ${projectLabel(org, project)}`);
    needProject(user, 'read', org, project);
    const entry = findProjectEntry(org, project, this.home);
    if (!entry) throw new HttpError(404, `no project ${projectLabel(org, project)}`);
    return projectSummary(this.home, user, org, entry, spendOf(this.home, this.server), this.server);
  }

  /** The approvals of one item: of its clone, or those its laptops sent. */
  private approvalsOf(s: ProjectSummary, feature: string): Approval[] {
    const key = syncKey(s.view.org, s.view.id);
    if (s.synced) return syncedApprovals(this.home, key).filter((a) => a.feature === feature);
    return s.ctx ? listApprovals(s.ctx.project.root, { feature }) : [];
  }

  /** A person's name for an id a decision recorded ("local": the person at the laptop). */
  private nameOf(user: Principal, id: string | undefined): string | null {
    if (!id) return null;
    if (id === user.id || id === 'local') return user.name;
    return getUser(id, this.home)?.name ?? null;
  }

  private feature(user: Principal, org: string | null, project: string, slug: string) {
    const s = this.summary(user, org, project);
    const synced = s.synced ? syncedFactsOf(this.home, syncKey(org, project)) : null;
    const found = this.rowsOf(s, this.laptops(), synced).find((x) => x.row.slug === slug);
    if (!found) throw new HttpError(404, `no feature ${slug}`);
    const f = s.features.find((x) => x.slug === slug)!;
    const graph = s.ctx && !s.synced ? buildGraph(s.ctx, slug) : syncedGraph(this.home, org ? loadCompany(org, this.home) : loadScope(null, this.home, s.view.name), org, project, f);
    const team = graph.nodes.filter((n) => n.type === 'agent' && n.role).map((n) => ({ role: n.role!, name: n.label.replace(/ \(.*\)$/, '') }));
    // Approvals asked for before the item started again (its kind changed) belong to its earlier lane.
    const since = f.restarted_at ?? '';
    const approvals = this.approvalsOf(s, slug).map((a) => ({
      ...a,
      decided_by_name: this.nameOf(user, a.decided_by),
      canDecide: canDecideOn(user, a.kind, org, project),
      earlier: a.requested_at < since,
      // Withdrawn by the kind change: asked for before it, closed by it.
      withdrawn: a.requested_at < since && a.status === 'rejected' && (a.decided_at ?? '') >= since,
    }));
    const writable = !!s.ctx && !s.synced;
    const decider = canProject(user, 'decide_gate', org, project);
    const locked = writable ? criteriaLocked({ root: s.ctx!.project.root }, f) : null;
    const kindBlock = writable ? kindChangeBlock(s.ctx!.project, f) : 'the kind is changed on the laptop that runs the item';
    return {
      mode: this.options.mode,
      ...found.row,
      facts: found.facts,
      // A laptop's own office reads the files; a server has the text only when the project shares it.
      text_shared: found.synced ? found.synced.text_shared : true,
      synced: !!s.synced,
      team: [...new Map(team.map((x) => [x.role, x])).values()],
      approvals,
      criteria_locked: locked,
      kind_change: {
        // Who set the kind, when a person did; null: Horus chose it from the request.
        set_by_name: f.kind_set_by ? this.nameOf(user, f.kind_set_by) ?? f.kind_set_by : null,
        restarted_at: f.restarted_at ?? null,
        blocked: kindBlock,
        choices: writable ? kindChoices(s.ctx!.project) : [],
      },
      can: {
        approve: decider && approvals.some((a) => a.status === 'pending' && START_GATES.includes(a.kind)),
        edit_criteria: writable && decider && locked === null,
        resume: writable && decider && found.facts.stopped_at !== null,
        change_kind: writable && decider && kindBlock === null,
      },
    };
  }

  // One approval for the criteria and the plan: every pending G1 and G2 of the item, G1 first, each decided as
  // itself (its own event and audit row), so the runner sees two approvals. Only the gates that are pending count.
  private approve(user: Principal, org: string | null, project: string, slug: string, raw: unknown): unknown {
    const s = this.summary(user, org, project);
    if (!s.features.some((f) => f.slug === slug)) throw new HttpError(404, `no feature ${slug}`);
    const body = asRecord(raw);
    const said = asString(body.decision).toLowerCase();
    const decision = said === 'approve' ? 'approved' : said === 'reject' ? 'rejected' : null;
    if (!decision) throw new HttpError(400, 'decision must be "approve" or "reject"');
    const note = asString(body.note).slice(0, 2000);
    needProject(user, 'decide_gate', org, project);
    const pending = this.approvalsOf(s, slug)
      .filter((a) => a.status === 'pending' && START_GATES.includes(a.kind))
      .sort((a, b) => START_GATES.indexOf(a.kind) - START_GATES.indexOf(b.kind));
    if (!pending.length) throw new AppError(409, 'nothing_to_approve', `${slug} has no criteria or plan waiting for approval`);
    const decided: Approval[] = [];
    for (const a of pending) {
      if (s.synced) {
        const found = findSyncedApproval(homeDb(this.home), this.home, user, a.id);
        if (!found) continue;
        try {
          decided.push(decideSynced(homeDb(this.home), user, found, decision));
        } catch (e) {
          if (!(e instanceof AlreadyDecidedError)) throw e;
        }
      } else {
        decided.push(decide(projectContext(this.home, org, project, this.server), a.id, decision, 'dashboard', note, user.id));
      }
    }
    if (!decided.length) throw new AppError(409, 'approval_already_decided', `the approvals of ${slug} are decided already`);
    return { decided };
  }

  // Change one criterion while the criteria are a draft, in the item's spec on this machine.
  private criteria(user: Principal, org: string | null, project: string, slug: string, raw: unknown): unknown {
    needProject(user, 'decide_gate', org, project);
    const ctx = projectContext(this.home, org, project, this.server);
    const body = asRecord(raw);
    const id = asString(body.id);
    if (id && !/^AC-\d{1,3}$/.test(id)) throw new HttpError(400, 'id must look like AC-1');
    if (body.text !== null && typeof body.text !== 'string') throw new HttpError(400, 'text (a string, or null to remove the criterion) is required');
    try {
      return changeCriterion(ctx.project, slug, { ...(id ? { id } : {}), text: body.text as string | null });
    } catch (e) {
      if (e instanceof CriteriaLockedError) throw new AppError(409, 'criteria_locked', e.message);
      if (e instanceof CriterionInputError) throw new HttpError(400, e.message);
      if (e instanceof Error && /^no feature/.test(e.message)) throw new HttpError(404, e.message);
      throw e;
    }
  }

  // A new kind before the build starts: the item starts again on the new kind's lane (changeKind in @deir/core).
  private kind(user: Principal, org: string | null, project: string, slug: string, raw: unknown): unknown {
    needProject(user, 'decide_gate', org, project);
    const ctx = projectContext(this.home, org, project, this.server);
    const kind = asString(asRecord(raw).kind);
    if (!isWorkKind(kind)) throw new HttpError(400, 'kind must be feature, fix, docs or design');
    try {
      const r = changeKind(ctx, slug, kind, { actor: 'human:dashboard', source: 'dashboard', by: user.id });
      return { kind: r.feature.kind, lane: r.feature.lane, stage: r.feature.stage, from: r.from, withdrawn: r.withdrawn.map((a) => a.id), moved_to: r.moved_to };
    } catch (e) {
      if (e instanceof KindChangeError) throw new AppError(409, e.code, e.message);
      if (e instanceof Error && /^no feature/.test(e.message)) throw new HttpError(404, e.message);
      throw e;
    }
  }

  // "Try 3 more rounds": what "deir run resume" does, from the person's own dashboard.
  private resume(user: Principal, org: string | null, project: string, slug: string): unknown {
    needProject(user, 'decide_gate', org, project);
    const ctx = projectContext(this.home, org, project, this.server);
    try {
      const run = resumeRun(ctx.project, slug, 'human:dashboard');
      return { limit: run.limit };
    } catch (e) {
      if (e instanceof RunRefusedError) throw new AppError(409, 'run_not_stopped', e.message);
      if (e instanceof Error && /^no feature/.test(e.message)) throw new HttpError(404, e.message);
      throw e;
    }
  }
}
