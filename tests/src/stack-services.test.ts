// The Stack card also shows the services a project uses (realtime, queues, search, storage, mail, push,
// payments, monitoring) and the versions behind it: the runtime first, then each layer, read from the
// lockfiles, composer.json, .nvmrc, the Dockerfile and compose.
import assert from 'node:assert/strict';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { coreStack, detectStack, stackCard, stackVersions } from '@deir/core';
import { sandbox, writeFiles, type Sandbox } from './helpers.js';

const LARAVEL = {
  'composer.json': JSON.stringify({ require: { php: '^8.4', 'laravel/framework': '^13.0', 'laravel/reverb': '^1.10', 'laravel/horizon': '^5.30' } }),
  'composer.lock': JSON.stringify({ packages: [{ name: 'laravel/framework', version: 'v13.2.1' }, { name: 'laravel/reverb', version: 'v1.10.4' }], 'packages-dev': [] }),
  '.env.example': 'DB_CONNECTION=mysql\nBROADCAST_CONNECTION=reverb\nQUEUE_CONNECTION=redis\nFILESYSTEM_DISK=s3\nMAIL_MAILER=ses\n',
  'docker-compose.yml': 'services:\n  search:\n    image: getmeili/meilisearch:v1.12\n  cache:\n    image: redis:7.4-alpine\n',
};

describe('stack card: services and versions', () => {
  let sb: Sandbox;
  before(() => {
    sb = sandbox();
  });
  after(() => sb.cleanup());

  const repo = (name: string, files: Record<string, string>) => {
    const dir = path.join(sb.dir, name);
    writeFiles(dir, files);
    return dir;
  };

  it('finds the services a Laravel app names in composer.json, .env.example and compose', () => {
    const s = detectStack(repo('laravel', LARAVEL));
    for (const id of ['reverb', 'horizon', 's3', 'ses', 'meilisearch']) assert.ok(s.services.includes(id), id);
    assert.ok(!s.services.includes('smtp'));
  });

  it('reads Firebase Cloud Messaging from code, and keeps Firebase off the databases', () => {
    const dir = repo('next-push', {
      'package.json': JSON.stringify({ dependencies: { next: '^16', react: '^19', firebase: '^12' } }),
      'src/lib/push.ts': "import { getMessaging } from 'firebase/messaging';\nexport const m = () => getMessaging();\n",
    });
    const s = detectStack(dir);
    assert.ok(s.services.includes('fcm'));
    assert.ok(!s.database.includes('firebase'));
  });

  it('reads versions from the lockfiles first, then composer.json and compose', () => {
    const dir = repo('laravel-versions', LARAVEL);
    const v = stackVersions(dir, coreStack(detectStack(dir)));
    assert.equal(v.laravel, '13');
    assert.equal(v.php, '8.4');
    assert.equal(v.reverb, '1.10');
    assert.equal(v.redis, '7.4');
    assert.equal(v.meilisearch, '1.12');
  });

  it('puts Node.js first, with its version from .nvmrc, and gives each entry its label', () => {
    const dir = repo('next-node', {
      'package.json': JSON.stringify({ dependencies: { next: '^16.0.3', react: '^19.2.0' } }),
      'package-lock.json': JSON.stringify({ packages: { '': {}, 'node_modules/next': { version: '16.1.0' }, 'node_modules/next/node_modules/x': { version: '9.0.0' } } }),
      '.nvmrc': 'v24.11.0\n',
    });
    const card = stackCard(coreStack(detectStack(dir)), dir);
    assert.deepEqual(card[0], { layer: 'runtime', label: 'Runtime', items: [{ id: 'node', label: 'Node.js', version: '24' }] });
    const next = card.find((r) => r.layer === 'frontend')?.items.find((i) => i.id === 'nextjs');
    assert.deepEqual(next, { id: 'nextjs', label: 'Next.js', version: '16' });
  });

  it('shows no runtime and no versions when there is no code to read', () => {
    const card = stackCard({ backend: ['laravel'] }, null);
    assert.deepEqual(card, [{ layer: 'backend', label: 'Backend', items: [{ id: 'laravel', label: 'Laravel' }] }]);
  });
});
