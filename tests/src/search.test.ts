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

  it('puts whole-name and start matches first and caps each group', () => {
    const names = ['Old storefront', 'Store', 'Storefront', 'Restore tool', 'Store 2', 'Store 3', 'Store 4', 'Store 5'];
    const candidates: SearchCandidate<string>[] = names.map((n) => ({ kind: 'project', texts: [n], item: n }));
    const [g] = rankSearch(candidates, 'store');
    assert.equal(g?.total, 8);
    assert.deepEqual(g?.items, ['Store', 'Storefront', 'Store 2', 'Store 3', 'Store 4']);
    assert.deepEqual(rankSearch(candidates, '   '), []);
  });

  it('ranks a few hundred things quickly', () => {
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

  it('finds organizations, projects, features and agents, grouped, with where each lives', async () => {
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
    assert.deepEqual(names(await search('ws', 'sketch')), ['Sketchbook']);
  });

  it('matches Arabic whatever the diacritics and hamza forms', async () => {
    assert.deepEqual(names(await search('ws', 'نور'), 'org'), ['نُورٌ للبرمجيات']);
    assert.deepEqual(names(await search('ws', 'امل'), 'project'), ['حديقة أمل']);
    assert.deepEqual(names(await search('ws', 'حَدِيقَة'), 'project'), ['حديقة أمل']);
  });

  it('shows a member only their organizations, never another one by name', async () => {
    assert.deepEqual(names(await search('member', 'willow')), ['Willow Studio']);
    assert.deepEqual(names(await search('member', 'invoice'), 'feature'), ['Invoice export']);
    const agents = (await search('member', 'builder')).groups.find((g) => g.kind === 'agent')!.items;
    assert.ok(agents.length > 0 && agents.every((i) => i.org === 'northwind'));
    assert.deepEqual((await search('member', 'نور')).groups, []);
    assert.deepEqual((await search('member', 'garden')).groups, []);
    assert.deepEqual((await search('member', 'sketch')).groups, []);
  });

  it('lets a viewer find what they can read, in their organization only', async () => {
    assert.deepEqual(names(await search('viewer', 'contact')), ['Contact form']);
    assert.deepEqual(names(await search('noorViewer', 'امل')), ['حديقة أمل']);
    assert.deepEqual((await search('noorViewer', 'willow')).groups, []);
    assert.deepEqual((await search('noorViewer', 'north')).groups, []);
  });

  it('finds a project shared on its own, but not its organization or agents', async () => {
    assert.deepEqual(names(await search('projectViewer', 'willow')), ['Willow Studio']);
    assert.deepEqual(names(await search('projectViewer', 'contact')), ['Contact form']);
    assert.deepEqual((await search('projectViewer', 'north')).groups, []);
    assert.deepEqual((await search('projectViewer', 'builder')).groups, []);
  });

  it('finds nothing for someone without a role', async () => {
    for (const q of ['willow', 'north', 'نور', 'sketch', 'builder', 'a']) assert.deepEqual((await search('outsider', q)).groups, [], q);
  });

  it('answers an empty query with no results, and refuses one that is too long', async () => {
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

  it('needs a signed-in person', async () => {
    assert.equal((await app.request(`${base}/api/search?q=willow`)).status, 401);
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

  it('finds open sessions by name, with their project and state, and leaves finished ones out', async () => {
    const [hit, ...rest] = await sessions('member', 'invoice');
    assert.equal(rest.length, 0);
    assert.deepEqual(
      { id: hit?.id, name: hit?.name, named: hit?.named, project: hit?.project, project_name: hit?.project_name, org: hit?.org, status: hit?.status },
      { id: 's-invoice', name: 'Invoice cleanup', named: true, project: 'willow-studio', project_name: 'Willow Studio', org: 'northwind', status: 'working' },
    );
  });

  it('matches an Arabic name whatever its letter forms', async () => {
    assert.deepEqual((await sessions('member', 'مراجعه الفاتوره')).map((h) => h.id), ['s-arabic']);
  });

  it('finds sessions by their project, the most recent first, an unnamed one by its project and start', async () => {
    const hits = await sessions('member', 'willow');
    assert.deepEqual(hits.map((h) => h.id).slice(-1), ['s-plain']);
    assert.equal(hits.length, 3);
    const plain = hits.at(-1)!;
    assert.deepEqual({ named: plain.named, name: plain.name, started_at: plain.started_at, status: plain.status }, { named: false, name: 'Willow Studio', started_at: hourAgo, status: 'idle' });
  });

  it('shows sessions only to those who may read the project', async () => {
    assert.deepEqual((await sessions('projectViewer', 'invoice')).map((h) => h.id), ['s-invoice']);
    assert.deepEqual(await sessions('noorViewer', 'invoice'), []);
    assert.deepEqual(await sessions('outsider', 'willow'), []);
  });

  it('gives an agent a project of its organization to open the office on', async () => {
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
