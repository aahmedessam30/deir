// The Stack card shows the core stack only, and detection finds it: PHP from composer.json, Tailwind v4 with
// no config file, Vite from its config, nginx from the Dockerfile; html-css-js goes once a framework is
// found; Firebase used only for push messages is a service, not a database; a merge drops what the code rules out.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { coreStack, detectStackReport, emptyStack, loadProject, mergeDetectedStack, writeProjectStack } from '@deir/core';
import { officeApp } from './office-app.js';
import { initProject, sandbox, writeFiles, type Sandbox } from './helpers.js';

const pkg = (dependencies: Record<string, string>, devDependencies: Record<string, string> = {}) => JSON.stringify({ dependencies, devDependencies });
const NEXT = pkg({ next: '^16', react: '^19', firebase: '^12' }, { '@tailwindcss/postcss': '^4', vitest: '^4', vite: '^7' });

describe('stack detection: the core stack', () => {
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

  it('finds PHP, Tailwind v4 without a config, Vite from its config, nginx from the Dockerfile; html-css-js and Firebase only when they apply', () => {
    type Layer = 'frontend' | 'backend' | 'database' | 'devops' | 'services';
    const cases: { name: string; files: Record<string, string>; layer: Layer; equals?: string[]; has?: string[]; lacks?: string[]; ruledOut?: string }[] = [
      { name: 'plain-php', files: { 'composer.json': JSON.stringify({ require: { php: '^8.4' } }) }, layer: 'backend', equals: ['php'] },
      { name: 'tw4', files: { 'package.json': pkg({ react: '^19' }), 'src/app/globals.css': '@import "tailwindcss";\n@theme { --color-ink: #222; }\n' }, layer: 'frontend', has: ['tailwind'] },
      { name: 'tw4-cli', files: { 'package.json': pkg({}, { '@tailwindcss/cli': '^4' }) }, layer: 'frontend', has: ['tailwind'] },
      // Vitest brings the vite package along; that alone is not Vite.
      { name: 'next-vitest', files: { 'package.json': NEXT }, layer: 'frontend', lacks: ['vite'] },
      { name: 'vite-app', files: { 'package.json': pkg({ react: '^19' }, { vite: '^7' }), 'vite.config.ts': 'export default {}\n' }, layer: 'frontend', has: ['vite'] },
      { name: 'nginx', files: { Dockerfile: 'FROM php:8.4-fpm\nRUN apt-get install -y nginx\n' }, layer: 'devops', has: ['nginx', 'docker'] },
      { name: 'next-html', files: { 'package.json': NEXT, 'public/index.html': '<!doctype html>' }, layer: 'frontend', lacks: ['html-css-js'], ruledOut: 'html-css-js' },
      { name: 'plain', files: { 'index.html': '<!doctype html>', 'styles.css': 'body{}' }, layer: 'frontend', has: ['html-css-js'] },
      // Firebase for push messages only (a service worker naming firestore does not count) is not a database.
      { name: 'fcm', files: { 'package.json': NEXT, 'src/lib/firebase.ts': "import { initializeApp } from 'firebase/app';\nimport { getMessaging } from 'firebase/messaging';\n", 'public/sw.js': "importScripts('firebase/firestore');\n" }, layer: 'database', equals: [], ruledOut: 'firebase' },
      { name: 'fcm-service', files: { 'package.json': NEXT, 'src/lib/push.ts': "import { getMessaging } from 'firebase/messaging';\nexport const m = () => getMessaging();\n" }, layer: 'services', has: ['fcm'] },
      { name: 'firestore', files: { 'package.json': NEXT, 'src/lib/data/store/client.ts': "import { getFirestore } from 'firebase/firestore';\n" }, layer: 'database', equals: ['firebase'] },
    ];
    for (const c of cases) {
      const r = detectStackReport(repo(c.name, c.files));
      const got = r.stack[c.layer];
      if (c.equals) assert.deepEqual(got, c.equals, c.name);
      for (const id of c.has ?? []) assert.ok(got.includes(id), `${c.name}: ${id}`);
      for (const id of c.lacks ?? []) assert.ok(!got.includes(id), `${c.name}: not ${id}`);
      if (c.ruledOut) assert.ok(r.ruledOut.includes(c.ruledOut), `${c.name}: rules out ${c.ruledOut}`);
    }
  });

  it('keeps UI kits, ORMs and practices off the card, and unknown ids on it', () => {
    const s = { ...emptyStack(), frontend: ['nextjs', 'shadcn', 'a11y', 'tailwind'], database: ['postgres', 'prisma'], qa: ['vitest', 'my-own-runner'] };
    const core = coreStack(s);
    assert.deepEqual(core.frontend, ['nextjs', 'tailwind']);
    assert.deepEqual(core.database, ['postgres']);
    assert.deepEqual(core.qa, ['vitest', 'my-own-runner']);
  });
});

describe('re-detecting a project', () => {
  let sb: Sandbox;
  let root: string;
  before(() => {
    sb = sandbox();
    root = initProject(sb);
  });
  after(() => sb.cleanup());

  it('drops what the code rules out and keeps what was declared by hand', () => {
    writeFiles(root, { 'package.json': NEXT, 'public/index.html': '<!doctype html>', 'src/lib/firebase.ts': "import 'firebase/messaging';\n" });
    fs.rmSync(path.join(root, 'composer.json'), { force: true });
    const old = loadProject(root).stack;
    writeProjectStack(root, { ...old, frontend: [...old.frontend, 'html-css-js'], database: [...old.database, 'firebase', 'postgres'] });
    const r = mergeDetectedStack(root);
    assert.ok(!r.after.frontend.includes('html-css-js'), 'html-css-js goes: Next.js is found');
    assert.ok(!r.after.database.includes('firebase'), 'Firebase goes: push messages only');
    assert.ok(r.after.database.includes('postgres'), 'what was declared by hand stays');
    assert.ok(r.after.frontend.includes('nextjs'));
  });

  it('sends the core stack with the project, for the Stack card', async () => {
    const token = 'stack-card-token-0123456789abcd';
    const app = officeApp({ home: sb.deirHome, token, webDir: null, database: ':memory:' });
    const res = await app.request('http://127.0.0.1/api/companies/northwind/projects/willow-studio/overview', { headers: { 'x-deir-token': token } });
    const { project } = (await res.json()) as { project: { stack: Record<string, string[]>; core_stack: Record<string, string[]> } };
    assert.ok(project.stack.frontend?.includes('a11y'));
    assert.ok(!project.core_stack.frontend?.includes('a11y'));
    assert.ok(project.core_stack.frontend?.includes('nextjs'));
  });
});
