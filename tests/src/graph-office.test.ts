import assert from 'node:assert/strict';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { officeApp } from './office-app.js';
import { startServer } from '@deir/server';
import { listApprovals } from '@deir/core';
import { deir, hook, initProject, sandbox, type Sandbox } from './helpers.js';

interface GraphJson {
  nodes: { id: string; type: string; status: string }[];
  edges: { from: string; to: string; kind: string; observed: boolean }[];
}

describe('handoff graph', () => {
  let sb: Sandbox;
  let repo: string;
  before(() => {
    sb = sandbox();
    repo = initProject(sb);
    deir(sb, ['feature', 'new', 'Contact form'], { cwd: repo });
  });
  after(() => sb.cleanup());

  it('has agent, file and gate nodes with planned edges, marks edges observed from PostToolUse events, and renders Mermaid', () => {
    const r = deir(sb, ['graph', '--feature', 'contact-form', '--json'], { cwd: repo });
    assert.equal(r.status, 0, r.stderr);
    const g = JSON.parse(r.stdout) as GraphJson;
    const ids = g.nodes.map((n) => n.id);
    for (const id of ['agent:product-manager', 'agent:backend-builder', 'agent:frontend-builder', 'file:spec.md', 'gate:G1', 'gate:G2', 'gate:dod', 'human']) assert.ok(ids.includes(id), id);
    assert.ok(!ids.includes('agent:mobile-builder'), 'no mobile builder for a web stack');
    assert.ok(g.edges.some((e) => e.from === 'agent:product-manager' && e.to === 'file:spec.md' && e.kind === 'writes' && !e.observed));
    assert.equal(g.nodes.find((n) => n.id === 'file:brief.md')?.status, 'written');

    const spec = path.join(repo, '.deir', 'features', 'contact-form', 'spec.md');
    hook(sb, 'post-tool-use', { tool_name: 'Write', agent_type: 'isis', tool_input: { file_path: spec } }, repo);
    const seen = JSON.parse(deir(sb, ['graph', '--feature', 'contact-form', '--json'], { cwd: repo }).stdout) as GraphJson;
    assert.ok(seen.edges.some((e) => e.from === 'agent:product-manager' && e.to === 'file:spec.md' && e.observed), 'observed from a PostToolUse event');

    const mermaid = deir(sb, ['graph', '--feature', 'contact-form', '--mermaid'], { cwd: repo });
    assert.match(mermaid.stdout, /^flowchart LR/);
    assert.match(mermaid.stdout, /agent_product_manager ==> file_spec_md/);
  });
});

describe('office API', () => {
  let sb: Sandbox;
  let repo: string;
  const token = 'test-token-0123456789';
  before(() => {
    sb = sandbox();
    repo = initProject(sb);
    deir(sb, ['feature', 'new', 'Contact form'], { cwd: repo });
    deir(sb, ['approval', 'request', '--kind', 'G1', '--feature', 'contact-form', '--title', 'Spec'], { cwd: repo });
  });
  after(() => sb.cleanup());

  const app = () => officeApp({ home: sb.deirHome, token, pollMs: 20 });
  const headers = { 'x-deir-token': token, 'content-type': 'application/json' };

  it('refuses requests without the token, with a wrong token, or from a non-local host; with it serves companies, project, graph, capabilities and budget', async () => {
    assert.equal((await app().request('http://127.0.0.1/api/companies')).status, 403);
    assert.equal((await app().request('http://127.0.0.1/api/companies', { headers: { 'x-deir-token': 'nope' } })).status, 403);
    assert.equal((await app().request('http://evil.example/api/companies', { headers })).status, 403);
    const companies = (await (await app().request('http://127.0.0.1/api/companies', { headers })).json()) as { id: string; agents: number }[];
    assert.deepEqual(companies.map((c) => c.id), ['northwind']);
    const overview = (await (await app().request('http://127.0.0.1/api/companies/northwind/overview', { headers })).json()) as { agents: number };
    assert.ok(overview.agents > 0);
    assert.equal(companies[0]?.agents, overview.agents);
    for (const url of [
      '/api/companies/northwind',
      '/api/companies/northwind/projects/willow-studio',
      '/api/companies/northwind/projects/willow-studio/features/contact-form/graph',
      '/api/companies/northwind/projects/willow-studio/capabilities',
      '/api/budget',
      '/?token=' + token,
    ]) {
      const res = await app().request('http://127.0.0.1' + url, url.startsWith('/?') ? {} : { headers });
      assert.equal(res.status, 200, url);
    }
  });

  it('decides an approval (POST needs the header, not the URL token) and swaps a capability as a pending-review binding from the dashboard', async () => {
    const [a] = listApprovals(repo, { status: 'pending' });
    assert.ok(a);
    const viaQuery = await app().request(`http://127.0.0.1/api/approvals/${a.id}/decide?token=${token}`, { method: 'POST', body: JSON.stringify({ decision: 'approve' }) });
    assert.equal(viaQuery.status, 403);
    const res = await app().request(`http://127.0.0.1/api/approvals/${a.id}/decide`, { method: 'POST', headers, body: JSON.stringify({ decision: 'approve' }) });
    assert.equal(res.status, 200);
    const decided = listApprovals(repo).find((x) => x.id === a.id);
    assert.equal(decided?.status, 'approved');
    assert.equal(decided?.source, 'dashboard');
    const again = await app().request(`http://127.0.0.1/api/approvals/${a.id}/decide`, { method: 'POST', headers, body: JSON.stringify({ decision: 'reject' }) });
    assert.equal(again.status, 409);

    const swap = await app().request('http://127.0.0.1/api/companies/northwind/projects/willow-studio/capabilities/docs/swap', { method: 'POST', headers, body: JSON.stringify({ skill: 'our-docs' }) });
    assert.equal(swap.status, 200);
    assert.ok(listApprovals(repo, { status: 'pending' }).some((a) => a.kind === 'skill' && a.ref === 'docs'));
  });

  it('streams events as Server-Sent Events', async () => {
    const res = await app().request(`http://127.0.0.1/api/events?token=${token}`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') ?? '', /text\/event-stream/);
    const reader = res.body?.getReader();
    assert.ok(reader);
    const decoder = new TextDecoder();
    let text = '';
    while (!text.includes('event: ready')) {
      const { value, done } = await reader.read();
      if (done) break;
      text += decoder.decode(value);
    }
    assert.match(text, /event: ready/);
    deir(sb, ['handoff', '--feature', 'contact-form', '--from', 'thoth', '--to', 'isis'], { cwd: repo });
    while (!text.includes('event: deir')) {
      const { value, done } = await reader.read();
      if (done) break;
      text += decoder.decode(value);
    }
    assert.match(text, /"type":"handoff"/);
    await reader.cancel();
  });

  it('listens on 127.0.0.1 only, with the token kept in DEIR_HOME (the same across restarts)', async () => {
    const office = await startServer({ home: sb.deirHome, port: 0 });
    try {
      assert.match(office.url, /^http:\/\/127\.0\.0\.1:\d+\/\?token=[0-9a-f]{48}$/);
      const res = await fetch(`http://127.0.0.1:${office.port}/api/companies`, { headers: { 'x-deir-token': office.token } });
      assert.equal(res.status, 200);
      assert.equal((await fetch(`http://127.0.0.1:${office.port}/api/companies`)).status, 403);
      assert.match(office.browserUrl ?? '', /^http:\/\/deir\.localhost:\d+\/\?token=[0-9a-f]{48}$/);
    } finally {
      await office.close();
    }
    const again = await startServer({ home: sb.deirHome, port: 0 });
    try {
      assert.equal(again.token, office.token, 'a browser that opened the link once stays signed in after a restart');
    } finally {
      await again.close();
    }
    const fresh = await startServer({ home: sb.deirHome, port: 0, freshToken: true });
    await fresh.close();
    assert.notEqual(fresh.token, office.token);
  });
});
