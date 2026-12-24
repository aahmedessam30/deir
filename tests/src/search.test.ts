// The header search (GET /api/search): it finds organizations, projects, features and agents by name, folds
// case, accents and Arabic diacritics and letter variants, caps each group, and only ever names what the
// person may read, in server mode by role and in local mode everything.
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import {
  createCompany, createSession, createUser, endSession, eventStore, foldSearchText, homeDb, rankSearch, recordSession, registerProject, setMember, setProjectMember,
  type Role, type SearchCandidate,
} from '@deir/core';
import { officeApp, type OfficeTestApp } from './office-app.js';
import { deir, initProject, sandbox, type Sandbox } from './helpers.js';

interface Hit {
  kind: string;
  id: string;
  name: string;
  org: string | null;
  org_name: string | null;
  project?: string;
  project_name?: string;
  feature?: string;
  named?: boolean;
  started_at?: string;
  status?: string;
  office_project?: string;
}
interface Answer {
  query: string;
  groups: { kind: string; total: number; items: Hit[] }[];
}

const base = 'http://office.test';

describe('search text folding and ranking', () => {
  it('ignores case, accents and Arabic diacritics and letter variants', () => {
    assert.equal(foldSearchText('Café  Willow_Studio'), 'cafe willow studio');
    assert.equal(foldSearchText('نُورٌ'), foldSearchText('نور'));
    assert.equal(foldSearchText('أمل إلى آخر'), 'امل الي اخر');
    assert.equal(foldSearchText('مدرسة'), foldSearchText('مدرسه'));
    assert.equal(foldSearchText('مـــدير'), 'مدير');
  });

  it('puts whole-name and start matches first, caps each group, and ranks a few thousand things quickly', () => {
    const names = ['Old storefront', 'Store', 'Storefront', 'Restore tool', 'Store 2', 'Store 3', 'Store 4', 'Store 5'];
    const candidates: SearchCandidate<string>[] = names.map((n) => ({ kind: 'project', texts: [n], item: n }));
    const [g] = rankSearch(candidates, 'store');
    assert.equal(g?.total, 8);
    assert.deepEqual(g?.items, ['Store', 'Storefront', 'Store 2', 'Store 3', 'Store 4']);
    assert.deepEqual(rankSearch(candidates, '   '), []);
    const many: SearchCandidate<number>[] = Array.from({ length: 2000 }, (_, i) => ({ kind: i % 2 ? 'feature' : 'project', texts: [`Northwind item ${i}`, `item-${i}`], item: i }));
    const started = performance.now();
    const groups = rankSearch(many, 'item 19');
    assert.ok(performance.now() - started < 500);
    assert.deepEqual(groups.map((g) => g.items.length), [5, 5]);
  });
});

describe('GET /api/search in server mode', () => {
  let sb: Sandbox;
  let app: OfficeTestApp;
  const cookies: Record<string, string> = {};

  // Who: the workspace owner, a member and a viewer of Northwind, a viewer of the Arabic-named organization,
  // a viewer of one Northwind project only, and someone with no role at all.
  const PEOPLE: { who: string; org?: [string, Role]; project?: Role; ws?: boolean }[] = [
    { who: 'ws', ws: true },
    { who: 'member', org: ['northwind', 'member'] },
    { who: 'viewer', org: ['northwind', 'viewer'] },
    { who: 'noorViewer', org: ['noor', 'viewer'] },
    { who: 'projectViewer', project: 'viewer' },
    { who: 'outsider' },
    { who: 'busy', org: ['northwind', 'viewer'] },
  ];

  before(() => {
    sb = sandbox();
    const repo = initProject(sb);
    deir(sb, ['feature', 'new', 'Contact form'], { cwd: repo });
    deir(sb, ['feature', 'new', 'Invoice export'], { cwd: repo });
    createCompany('noor', { name: 'نُورٌ للبرمجيات' }, sb.deirHome);
    registerProject('noor', { id: 'garden', name: 'حديقة أمل' }, sb.deirHome);
    registerProject(null, { id: 'sketchbook', name: 'Sketchbook' }, sb.deirHome);
    for (const p of PEOPLE) {
      const u = createUser({ name: `Sam Carter ${p.who}`, email: `${p.who.toLowerCase()}@example.com`, password: 'a-long-password-1', workspaceOwner: !!p.ws }, sb.deirHome);
      if (p.org) setMember(p.org[0], u.id, p.org[1], sb.deirHome);
      if (p.project) setProjectMember('northwind', 'willow-studio', u.id, p.project, sb.deirHome);
      cookies[p.who] = `deir_session=${createSession(u.id, sb.deirHome).token}`;
    }
    app = officeApp({ home: sb.deirHome, mode: 'server', webDir: null });
  });
  after(() => sb.cleanup());

  const get = (who: string, q: string | null) => app.request(`${base}/api/search${q === null ? '' : `?q=${encodeURIComponent(q)}`}`, { headers: { cookie: cookies[who]!, origin: base } });
  const search = async (who: string, q: string): Promise<Answer> => {
    const res = await get(who, q);
    assert.equal(res.status, 200, `${who} ${q}`);
    return (await res.json()) as Answer;
  };
  const names = (a: Answer, kind?: string) => a.groups.filter((g) => !kind || g.kind === kind).flatMap((g) => g.items.map((i) => i.name));

  it('finds organizations, projects, features and agents, grouped, with where each lives, Arabic whatever its forms', async () => {
    const a = await search('ws', 'willow');
    assert.deepEqual(a.groups.map((g) => g.kind), ['project']);
    const [p] = a.groups[0]!.items;
    assert.deepEqual({ ...p }, { kind: 'project', id: 'willow-studio', name: 'Willow Studio', org: 'northwind', org_name: 'Northwind', project: 'willow-studio', project_name: 'Willow Studio' });

    const f = (await search('ws', 'CONTACT')).groups.find((g) => g.kind === 'feature')?.items[0];
    assert.equal(f?.name, 'Contact form');
    assert.equal(f?.feature, 'contact-form');
    assert.equal(f?.project_name, 'Willow Studio');

    const org = await search('ws', 'north');
    assert.deepEqual(names(org, 'org'), ['Northwind']);
    const agents = await search('ws', 'builder');
    assert.ok(agents.groups.find((g) => g.kind === 'agent')!.total > 0);
    // Arabic, whatever the diacritics and hamza forms.
    assert.deepEqual(names(await search('ws', 'نور'), 'org'), ['نُورٌ للبرمجيات']);
    assert.deepEqual(names(await search('ws', 'امل'), 'project'), ['حديقة أمل']);
    assert.deepEqual(names(await search('ws', 'حَدِيقَة'), 'project'), ['حديقة أمل']);
  });

  it('names only what each person may read: their organizations, a project shared on its own, nothing without a role', async () => {
    // [who, query, kind or undefined for all groups, names expected]
    const cases: [string, string, string | undefined, string[]][] = [
      ['member', 'willow', undefined, ['Willow Studio']],
      ['member', 'invoice', 'feature', ['Invoice export']],
      ['member', 'نور', undefined, []],
      ['member', 'garden', undefined, []],
      ['member', 'sketch', undefined, []],
      ['viewer', 'contact', undefined, ['Contact form']],
      ['noorViewer', 'امل', undefined, ['حديقة أمل']],
      ['noorViewer', 'willow', undefined, []],
      ['noorViewer', 'north', undefined, []],
      ['projectViewer', 'willow', undefined, ['Willow Studio']],
      ['projectViewer', 'contact', undefined, ['Contact form']],
      ['projectViewer', 'north', undefined, []],
      ['projectViewer', 'builder', undefined, []],
      ...['willow', 'north', 'نور', 'sketch', 'builder', 'a'].map((q): [string, string, undefined, string[]] => ['outsider', q, undefined, []]),
    ];
    for (const [who, q, kind, expected] of cases) {
      const a = await search(who, q);
      if (expected.length) assert.deepEqual(names(a, kind), expected, `${who} ${q}`);
      else assert.deepEqual(a.groups, [], `${who} ${q}: no group at all`);
    }
    const agents = (await search('member', 'builder')).groups.find((g) => g.kind === 'agent')!.items;
    assert.ok(agents.length > 0 && agents.every((i) => i.org === 'northwind'), 'a member sees the agents of their organization only');
  });

  it('gives the whole list of one kind when asked, still only what the person may read', async () => {
    const list = async (who: string, q: string, kind: string) => app.request(`${base}/api/search?q=${q}&kind=${kind}`, { headers: { cookie: cookies[who]!, origin: base } });
    const short = (await search('member', 'er')).groups.find((g) => g.kind === 'agent')!;
    assert.ok(short.total > short.items.length, 'more agents match than the first list shows');
    const all = (await (await list('member', 'er', 'agent')).json()) as Answer;
    assert.deepEqual(all.groups.map((g) => [g.kind, g.items.length]), [['agent', short.total]]);
    assert.deepEqual(((await (await list('outsider', 'er', 'agent')).json()) as Answer).groups, []);
    assert.equal((await list('member', 'er', 'secrets')).status, 400);
  });

  it('needs a signed-in person, answers an empty query with no results, and refuses one that is too long', async () => {
    assert.equal((await app.request(`${base}/api/search?q=willow`)).status, 401);
    for (const q of [null, '', '   ']) {
      const res = await get('ws', q);
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), { query: '', groups: [] });
    }
    assert.equal((await get('ws', 'w'.repeat(100))).status, 200);
    const res = await get('ws', 'w'.repeat(101));
    assert.equal(res.status, 400);
    assert.equal(((await res.json()) as { error: { code: string } }).error.code, 'query_too_long');
  });

  it('slows down someone who searches too often', async () => {
    let status = 200;
    let n = 0;
    while (status === 200 && n < 400) {
      status = (await get('busy', `w${n}`)).status;
      n++;
    }
    assert.equal(status, 429);
    assert.equal(n, 241);
    assert.equal((await get('member', 'willow')).status, 200);
  });
});

describe('GET /api/search finds sessions', () => {
  let sb: Sandbox;
  let app: OfficeTestApp;
  const cookies: Record<string, string> = {};
  const hourAgo = new Date(Date.now() - 60 * 60_000).toISOString();

  before(() => {
    sb = sandbox();
    const repo = initProject(sb);
    createCompany('noor', { name: 'نُورٌ للبرمجيات' }, sb.deirHome);
    const named = (id: string, name: string) => {
      recordSession(repo, { id, kind: 'horus', role: 'chief-of-staff', cwd: repo });
      eventStore(repo).append({ type: 'session.named', session: id, data: { name } });
    };
    named('s-invoice', 'Invoice cleanup');
    named('s-arabic', 'مراجعة الفاتورة');
    named('s-ended', 'Invoice archive');
    endSession(repo, 's-ended', 'merged');
    recordSession(repo, { id: 's-plain', kind: 'horus', role: 'chief-of-staff', cwd: repo });
    homeDb(sb.deirHome).run('UPDATE work_sessions SET started_at = ?, last_at = ? WHERE id = ?', hourAgo, hourAgo, 's-plain');
    const people: [string, (id: string) => void][] = [
      ['member', (id) => setMember('northwind', id, 'member', sb.deirHome)],
      ['projectViewer', (id) => setProjectMember('northwind', 'willow-studio', id, 'viewer', sb.deirHome)],
      ['noorViewer', (id) => setMember('noor', id, 'viewer', sb.deirHome)],
      ['outsider', () => undefined],
    ];
    for (const [who, grant] of people) {
      const u = createUser({ name: `Riley Moss ${who}`, email: `${who.toLowerCase()}@example.com`, password: 'a-long-password-1' }, sb.deirHome);
      grant(u.id);
      cookies[who] = `deir_session=${createSession(u.id, sb.deirHome).token}`;
    }
    app = officeApp({ home: sb.deirHome, mode: 'server', webDir: null });
  });
  after(() => sb.cleanup());

  const sessions = async (who: string, q: string): Promise<Hit[]> => {
    const res = await app.request(`${base}/api/search?q=${encodeURIComponent(q)}`, { headers: { cookie: cookies[who]!, origin: base } });
    assert.equal(res.status, 200);
    return ((await res.json()) as Answer).groups.find((g) => g.kind === 'session')?.items ?? [];
  };

  it('finds open sessions by name (Arabic whatever its letter forms) or by project, most recent first, and leaves finished ones out', async () => {
    const [hit, ...rest] = await sessions('member', 'invoice');
    assert.equal(rest.length, 0, 'the ended session is left out');
    assert.deepEqual(
      { id: hit?.id, name: hit?.name, named: hit?.named, project: hit?.project, project_name: hit?.project_name, org: hit?.org, status: hit?.status },
      { id: 's-invoice', name: 'Invoice cleanup', named: true, project: 'willow-studio', project_name: 'Willow Studio', org: 'northwind', status: 'working' },
    );
    assert.deepEqual((await sessions('member', 'مراجعه الفاتوره')).map((h) => h.id), ['s-arabic']);
    // By project: an unnamed one shows as its project and start.
    const hits = await sessions('member', 'willow');
    assert.deepEqual(hits.map((h) => h.id).slice(-1), ['s-plain']);
    assert.equal(hits.length, 3);
    const plain = hits.at(-1)!;
    assert.deepEqual({ named: plain.named, name: plain.name, started_at: plain.started_at, status: plain.status }, { named: false, name: 'Willow Studio', started_at: hourAgo, status: 'idle' });
  });

  it('shows sessions only to those who may read the project, and gives an agent a project of its organization to open the office on', async () => {
    assert.deepEqual((await sessions('projectViewer', 'invoice')).map((h) => h.id), ['s-invoice']);
    assert.deepEqual(await sessions('noorViewer', 'invoice'), []);
    assert.deepEqual(await sessions('outsider', 'willow'), []);
    const res = await app.request(`${base}/api/search?q=builder`, { headers: { cookie: cookies.member!, origin: base } });
    const agents = ((await res.json()) as Answer).groups.find((g) => g.kind === 'agent')!.items;
    assert.ok(agents.length > 0 && agents.every((a) => a.office_project === 'willow-studio'));
  });
});

describe('GET /api/search in local mode', () => {
  let sb: Sandbox;
  let app: OfficeTestApp;
  const token = 'search-token-0123456789abcdef0123';
  before(() => {
    sb = sandbox();
    initProject(sb);
    createCompany('noor', { name: 'نُورٌ للبرمجيات' }, sb.deirHome);
    app = officeApp({ home: sb.deirHome, token, webDir: null });
  });
  after(() => sb.cleanup());

  it('finds everything for the owner at this machine', async () => {
    const res = await app.request(`http://127.0.0.1/api/search?q=${encodeURIComponent('o')}`, { headers: { 'x-deir-token': token } });
    assert.equal(res.status, 200);
    const a = (await res.json()) as Answer;
    assert.deepEqual(a.groups.find((g) => g.kind === 'org')?.items.map((i) => i.id).sort(), ['noor', 'northwind']);
    assert.ok(a.groups.find((g) => g.kind === 'project')?.items.some((i) => i.id === 'willow-studio'));
    assert.equal((await app.request('http://127.0.0.1/api/search?q=willow')).status, 403);
  });
});
