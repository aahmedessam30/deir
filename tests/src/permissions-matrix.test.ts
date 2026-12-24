// The permission matrix through the HTTP API, server mode: every role against every route that changes
// something, and the read routes. Each row says who may; everyone else must get 403 (or 404 where the route
// hides what an outsider may not see). An allowed call is sent with a body that fails after the permission
// check where it can (400/404/409), so the matrix does not change the office as it runs. Last, a viewer goes
// through every write and the office (database and files) must be byte for byte the same afterwards.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { APPROVAL_KINDS, appendDecision, canDecide, createSession, createUser, homeDb, listApprovals, requestApproval, setMember, setProjectMember, type Approval, type Role } from '@deir/core';
import { officeApp, type OfficeTestApp } from './office-app.js';
import { tablesOf } from './databases.js';
import { deir, initProject, sandbox, type Sandbox } from './helpers.js';

const base = 'http://office.test';

/**
 * The people of the matrix: the workspace owner, each organization role, each project role, an outsider.
 * pBilling is a member of the organization with billing on the project: both roles count there.
 */
const PEOPLE = ['ws', 'owner', 'admin', 'approver', 'billing', 'member', 'viewer', 'pOwner', 'pAdmin', 'pApprover', 'pBilling', 'pViewer', 'outsider'] as const;
type Person = (typeof PEOPLE)[number];

const ORG_ROLE: Partial<Record<Person, Role>> = { owner: 'owner', admin: 'admin', approver: 'approver', billing: 'billing', member: 'member', viewer: 'viewer', pBilling: 'member' };
const PROJECT_ROLE: Partial<Record<Person, Role>> = { pOwner: 'owner', pAdmin: 'admin', pApprover: 'approver', pBilling: 'billing', pViewer: 'viewer' };

// Who may, by the rule each route uses.
const WS: Person[] = ['ws'];
const ORG_MANAGE: Person[] = ['ws', 'owner'];
const ORG_BUDGET: Person[] = ['ws', 'owner', 'billing'];
const PROJECT_MANAGE: Person[] = ['ws', 'owner', 'pOwner'];
const PROJECT_BUDGET: Person[] = [...PROJECT_MANAGE, 'billing', 'pBilling'];
const PROJECT_SWAP: Person[] = ['ws', 'owner', 'admin', 'pOwner', 'pAdmin'];
const DECIDE_GATE: Person[] = [...PROJECT_SWAP, 'approver', 'pApprover'];
const DECIDE_OTHER: Person[] = PROJECT_SWAP;
const deciders = (kind: string): Person[] => (['G1', 'G2', 'GD'].includes(kind) ? DECIDE_GATE : kind === 'budget' ? PROJECT_MANAGE : DECIDE_OTHER);
const ORG_ADMIN: Person[] = ['ws', 'owner', 'admin'];
const ORG_READ: Person[] = ['ws', 'owner', 'admin', 'approver', 'billing', 'member', 'viewer', 'pBilling'];
const PROJECT_READ: Person[] = [...ORG_READ, 'pOwner', 'pAdmin', 'pApprover', 'pViewer'];

interface Case {
  method: string;
  url: string;
  body?: unknown;
  allowed: Person[];
  /** The exact status an allowed person gets (default: anything but 401 and 403). */
  allowedStatus?: number;
  /** Statuses that count as a refusal (default 403). */
  refused?: number[];
}

const P = '/api/companies/northwind/projects/willow-studio';
const S = '/api/projects/willow-studio';
const Q = '?org=northwind';

// Writes. `decided` is filled in before the matrix runs: one approval of every kind, already decided, so an
// allowed person gets 409 and nothing is decided twice.
let decided: Approval[] = [];
const writes = (): Case[] => [
  // The workspace owner only.
  { method: 'POST', url: '/api/companies', body: {}, allowed: WS },
  { method: 'POST', url: '/api/projects', body: { org: null }, allowed: WS },
  { method: 'POST', url: '/api/preferences', body: { language: 'xx' }, allowed: WS, allowedStatus: 400 },
  { method: 'POST', url: '/api/skills/proposals/nope/reject', allowed: WS, allowedStatus: 404 },
  { method: 'POST', url: '/api/skills/sources', body: { url: '' }, allowed: WS, allowedStatus: 400 },
  { method: 'DELETE', url: '/api/skills/sources?url=', allowed: WS },
  // Local mode only: refused for everyone in server mode (the name is part of the account there).
  { method: 'POST', url: '/api/profile/name', body: { name: 'x' }, allowed: [], refused: [400] },
  // Organization owners.
  { method: 'POST', url: '/api/projects', body: { org: 'northwind' }, allowed: ORG_MANAGE, allowedStatus: 400 },
  { method: 'POST', url: '/api/projects/validate-path', body: { org: 'northwind', path: '' }, allowed: ORG_MANAGE },
  { method: 'PUT', url: '/api/companies/northwind/budget', body: {}, allowed: ORG_BUDGET, allowedStatus: 400 },
  { method: 'POST', url: '/api/companies/northwind/members', body: { email: 'nobody@example.com', role: 'viewer' }, allowed: ORG_MANAGE, allowedStatus: 404 },
  { method: 'DELETE', url: '/api/companies/northwind/members/u-nobody', allowed: ORG_MANAGE, allowedStatus: 404 },
  // The tool and model of an agent: owners and admins.
  { method: 'PUT', url: '/api/companies/northwind/agents/code-reviewer/ai', body: {}, allowed: ORG_ADMIN, allowedStatus: 400 },
  // Invites: owners and admins (admins never as owner); reset links: the workspace owner.
  { method: 'POST', url: '/api/companies/northwind/invites', body: { email: 'not-an-email', role: 'viewer' }, allowed: ORG_ADMIN, allowedStatus: 400 },
  { method: 'POST', url: '/api/companies/northwind/invites', body: { email: 'not-an-email', role: 'owner' }, allowed: ORG_MANAGE, allowedStatus: 400 },
  { method: 'POST', url: '/api/companies/northwind/invites', body: { email: 'not-an-email', role: 'approver' }, allowed: ORG_ADMIN, allowedStatus: 400 },
  { method: 'POST', url: '/api/companies/northwind/invites', body: { email: 'not-an-email', role: 'billing' }, allowed: ORG_ADMIN, allowedStatus: 400 },
  { method: 'DELETE', url: '/api/companies/northwind/invites/inv-nope', allowed: ORG_ADMIN, allowedStatus: 404 },
  { method: 'POST', url: '/api/users/u-nobody/reset-link', allowed: WS, allowedStatus: 404 },
  // Owners of the project (organization owners and project owners), in both URL forms.
  ...[P, `${S}`].flatMap((p): Case[] => {
    const q = p === P ? '' : Q;
    return [
      { method: 'POST', url: `${p}/staff${q}`, body: {}, allowed: PROJECT_MANAGE, allowedStatus: 400 },
      { method: 'POST', url: `${p}/flows${q}`, body: {}, allowed: PROJECT_MANAGE, allowedStatus: 400 },
      // Owners and admins of the project; set on the laptop, so 409 on a server.
      { method: 'POST', url: `${p}/sync${q}`, body: { on: false }, allowed: PROJECT_SWAP, allowedStatus: 409 },
      { method: 'POST', url: `${p}/features/contact-form/preview${q}`, body: { url: 'ftp://example.com' }, allowed: PROJECT_MANAGE, allowedStatus: 400 },
      { method: 'POST', url: `${p}/sessions/no-such-feature/cleanup${q}`, allowed: PROJECT_MANAGE },
      { method: 'POST', url: `${p}/heavy/release${q}`, allowed: PROJECT_MANAGE },
      { method: 'PUT', url: `${p}/budget${q}`, body: {}, allowed: PROJECT_BUDGET, allowedStatus: 400 },
      { method: 'DELETE', url: `${p}/budget${q}`, allowed: PROJECT_BUDGET },
      { method: 'PUT', url: `${p}/features/contact-form/budget${q}`, body: {}, allowed: PROJECT_BUDGET, allowedStatus: 400 },
      { method: 'POST', url: `${p}/members${q}`, body: { email: 'nobody@example.com', role: 'viewer' }, allowed: PROJECT_MANAGE, allowedStatus: 404 },
      { method: 'DELETE', url: `${p}/members/u-nobody${q}`, allowed: PROJECT_MANAGE, allowedStatus: 404 },
      { method: 'POST', url: `${p}/capabilities/docs/swap${q}`, body: {}, allowed: PROJECT_SWAP, allowedStatus: 400 },
      { method: 'POST', url: `${p}/capabilities/docs/skills${q}`, body: {}, allowed: PROJECT_SWAP, allowedStatus: 400 },
      // The Features page: its one approval of a draft (nothing waits: 409), a criterion (no spec), more rounds (not stopped).
      { method: 'POST', url: `${p}/features/contact-form/approve${q}`, body: { decision: 'approve' }, allowed: DECIDE_GATE, allowedStatus: 409 },
      { method: 'POST', url: `${p}/features/contact-form/criteria${q}`, body: { text: 'x' }, allowed: DECIDE_GATE, allowedStatus: 409 },
      { method: 'POST', url: `${p}/features/contact-form/resume${q}`, allowed: DECIDE_GATE, allowedStatus: 409 },
      // Its kind, by the same people (a feature already: 409).
      { method: 'POST', url: `${p}/features/contact-form/kind${q}`, body: { kind: 'feature' }, allowed: DECIDE_GATE, allowedStatus: 409 },
    ];
  }),
  // Deciding approvals: gates, approvers and up; budget raises, owners; every other kind, and choosing skills: admins and up.
  ...decided.map((a): Case => ({ method: 'POST', url: `/api/approvals/${a.id}/decide`, body: { decision: 'approve' }, allowed: deciders(a.kind), allowedStatus: 409, refused: [403, 404] })),
  { method: 'POST', url: '/api/skills/proposals/nope/accept', body: { org: 'northwind', project: 'willow-studio' }, allowed: PROJECT_SWAP, allowedStatus: 400 },
  // A project nobody holds a project role on: only organization roles reach it.
  { method: 'POST', url: '/api/skills/discover', body: { org: 'northwind', project: 'no-such-project' }, allowed: ORG_ADMIN, allowedStatus: 404 },
];

const reads: Case[] = [
  { method: 'GET', url: '/api/companies/northwind', allowed: ORG_READ },
  { method: 'GET', url: '/api/companies/northwind/members', allowed: ORG_READ },
  { method: 'GET', url: '/api/companies/northwind/invites', allowed: ORG_ADMIN },
  { method: 'GET', url: P, allowed: PROJECT_READ },
  { method: 'GET', url: `${P}/members`, allowed: PROJECT_READ },
  { method: 'GET', url: `${P}/capabilities`, allowed: PROJECT_READ },
  { method: 'GET', url: `${P}/features/contact-form/cost`, allowed: PROJECT_READ },
  { method: 'GET', url: `${S}/members${Q}`, allowed: PROJECT_READ },
  { method: 'GET', url: `${P}/features/contact-form`, allowed: PROJECT_READ },
  { method: 'GET', url: `${S}/features/contact-form${Q}`, allowed: PROJECT_READ },
];

describe('permission matrix through the API', () => {
  let sb: Sandbox;
  let repo: string;
  let app: OfficeTestApp;
  const cookies = {} as Record<Person, string>;

  before(async () => {
    sb = sandbox();
    repo = initProject(sb);
    deir(sb, ['feature', 'new', 'Contact form'], { cwd: repo });
    for (const kind of APPROVAL_KINDS) requestApproval(repo, { kind, feature: 'contact-form', title: `A ${kind} request`, requested_by: 'horus' });
    for (const who of PEOPLE) {
      const u = createUser({ name: `Sam Carter ${who}`, email: `${who.toLowerCase()}@example.com`, password: 'a-long-password-1', workspaceOwner: who === 'ws' }, sb.deirHome);
      const orgRole = ORG_ROLE[who];
      const projectRole = PROJECT_ROLE[who];
      if (orgRole) setMember('northwind', u.id, orgRole, sb.deirHome);
      if (projectRole) setProjectMember('northwind', 'willow-studio', u.id, projectRole, sb.deirHome);
      cookies[who] = `deir_session=${createSession(u.id, sb.deirHome).token}`;
    }
    app = officeApp({ home: sb.deirHome, mode: 'server', pollMs: 20 });
    decided = listApprovals(repo, { status: 'pending' });
    assert.equal(decided.length, APPROVAL_KINDS.length);
    for (const a of decided) appendDecision(repo, a.id, 'rejected', 'dashboard');
  });
  after(() => sb.cleanup());

  const send = (cookie: string, c: Case): Promise<Response> =>
    app.request(`${base}${c.url}`, {
      method: c.method,
      headers: { cookie, origin: base, ...(c.body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(c.body === undefined ? {} : { body: JSON.stringify(c.body) }),
    });

  const check = async (c: Case): Promise<void> => {
    for (const who of PEOPLE) {
      const status = (await send(cookies[who], c)).status;
      const label = `${who}: ${c.method} ${c.url} -> ${status}`;
      if (c.allowed.includes(who)) {
        if (c.allowedStatus !== undefined) assert.equal(status, c.allowedStatus, label);
        else assert.ok(status !== 401 && status !== 403, label);
      } else {
        assert.ok((c.refused ?? [403]).includes(status), label);
      }
    }
  };

  it('every write route lets exactly the right roles through', async () => {
    for (const c of writes()) await check(c);
  });

  it('every read route lets members in and keeps outsiders out', async () => {
    for (const c of reads) await check(c);
  });

  it('every page offers Approve and Reject to exactly the people the decide route lets through', async () => {
    type Row = { kind: string; canDecide: boolean };
    for (const who of PROJECT_READ) {
      const get = async (url: string) => (await send(cookies[who], { method: 'GET', url, allowed: [] })).json();
      const lists = [(await get('/api/approvals')) as Row[], ((await get(`${P}/overview`)) as { approvals: Row[] }).approvals];
      for (const rows of lists) {
        assert.equal(rows.length, APPROVAL_KINDS.length, who);
        for (const r of rows) assert.equal(r.canDecide, deciders(r.kind).includes(who), `${who} ${r.kind}`);
      }
    }
    assert.deepEqual((['owner', 'admin', 'approver', 'billing', 'member'] as const).map((r) => [canDecide(r, 'GD'), canDecide(r, 'budget')]), [[true, true], [true, false], [true, false], [false, false], [false, false]]);
  });

  it('the sessions board offers its buttons to exactly the people the routes let through', async () => {
    for (const who of PEOPLE) {
      const res = await send(cookies[who], { method: 'GET', url: `${P}/sessions`, allowed: [] });
      if (!PROJECT_READ.includes(who)) {
        assert.equal(res.status, 403, who);
        continue;
      }
      const board = (await res.json()) as { canManage: boolean; canChangeSettings: boolean };
      assert.equal(board.canManage, PROJECT_MANAGE.includes(who), `${who} canManage`);
      assert.equal(board.canChangeSettings, WS.includes(who), `${who} canChangeSettings`);
    }
  });

  it('a viewer changes nothing anywhere through the API', async () => {
    const snapshot = (): string => {
      const db = homeDb(sb.deirHome);
      const h = crypto.createHash('sha256');
      for (const name of tablesOf(db)) h.update(name).update(JSON.stringify(db.all(`SELECT * FROM ${name}`)));
      const walk = (dir: string): void => {
        for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((x, y) => x.name.localeCompare(y.name))) {
          if (e.name === '.git' || e.name.startsWith('deir.db')) continue;
          const p = path.join(dir, e.name);
          if (e.isDirectory()) walk(p);
          else h.update(p).update(fs.readFileSync(p));
        }
      };
      walk(sb.dir);
      return h.digest('hex');
    };
    deir(sb, ['approval', 'request', '--kind', 'G2', '--feature', 'contact-form', '--title', 'Plan'], { cwd: repo });
    const open = listApprovals(repo, { status: 'pending' });
    assert.equal(open.length, 1);
    const tries: Case[] = [...writes(), { method: 'POST', url: `/api/approvals/${open[0]!.id}/decide`, body: { decision: 'approve' }, allowed: [] }];
    const before = snapshot();
    for (const who of ['viewer', 'pViewer'] as const) {
      for (const c of tries) {
        const status = (await send(cookies[who], c)).status;
        assert.equal(status, c.refused?.[0] ?? 403, `${who}: ${c.method} ${c.url}`);
      }
    }
    assert.equal(snapshot(), before, 'the database and the files are unchanged');
    assert.equal(listApprovals(repo, { status: 'pending' }).length, 1, 'the open approval is still open');
  });
});
