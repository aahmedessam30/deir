// Communications, answered by Nest (the full contract is in m3-communications). Here: both routes
// are moved, and the errors answer with their code and message.
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { isApiRoute } from '@deir/server';
import { officeApp, type OfficeTestApp } from './office-app.js';
import { initProject, sandbox, type Sandbox } from './helpers.js';

const token = 'e7-token-0123456789abcdef01234';
const local = 'http://127.0.0.1';
const read = { 'x-deir-token': token };

describe('E7 routes are answered by Nest', () => {
  it('lists them as moved', () => {
    assert.ok(isApiRoute('GET', '/api/communications?org=northwind'));
    assert.ok(isApiRoute('GET', '/api/communications/threads/northwind~willow-studio~project'));
  });
});

describe('communications errors', () => {
  let sb: Sandbox;
  let app: OfficeTestApp;
  before(() => {
    sb = sandbox();
    initProject(sb);
    app = officeApp({ home: sb.deirHome, token, webDir: null, database: ':memory:' });
  });
  after(() => sb.cleanup());

  it('answers the error code and the reason', async () => {
    const kinds = await app.request(`${local}/api/communications?kinds=shout`, { headers: read });
    assert.equal(kinds.status, 400);
    assert.match(((await kinds.json()) as { error: { message: string } }).error.message, /^kinds must be among /);
    const since = await app.request(`${local}/api/communications?since=yesterday`, { headers: read });
    assert.deepEqual(await since.json(), { error: { code: 'bad_request', message: 'since and until must be dates (ISO 8601)' } });
    const thread = await app.request(`${local}/api/communications/threads/nope`, { headers: read });
    assert.equal(thread.status, 400);
    assert.deepEqual(await thread.json(), { error: { code: 'bad_request', message: 'not a thread id' } });
  });

  it('lists the project with its features', async () => {
    const c = (await (await app.request(`${local}/api/communications`, { headers: read })).json()) as { projects: { id: string }[]; has_standalone: boolean };
    assert.deepEqual(c.projects.map((p) => p.id), ['willow-studio']);
    assert.equal(c.has_standalone, false);
  });
});
