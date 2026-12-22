// The Stack card shows the core stack only, and detection finds it: PHP from composer.json, Tailwind v4 with
// no config file, Vite from its config, nginx from the Dockerfile; html-css-js goes once a framework is
// found; Firebase used only for push messages is not a database; a merge drops what the code rules out.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { coreStack, detectStack, detectStackReport, emptyStack, loadProject, mergeDetectedStack, writeProjectStack } from '@deir/core';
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

  it('finds PHP, the language, in every Composer project', () => {
    assert.deepEqual(detectStack(repo('plain-php', { 'composer.json': JSON.stringify({ require: { php: '^8.4' } }) })).backend, ['php']);
  });

  it('finds Tailwind v4 set up in CSS only, with no tailwind.config file', () => {
    const s = detectStack(repo('tw4', { 'package.json': pkg({ react: '^19' }), 'src/app/globals.css': '@import "tailwindcss";\n@theme { --color-ink: #222; }\n' }));
    assert.ok(s.frontend.includes('tailwind'));
    const cli = detectStack(repo('tw4-cli', { 'package.json': pkg({}, { '@tailwindcss/cli': '^4' }) }));
    assert.ok(cli.frontend.includes('tailwind'));
  });

  it('finds Vite from its config, not from the package Vitest brings', () => {
    assert.ok(!detectStack(repo('next-vitest', { 'package.json': NEXT })).frontend.includes('vite'));
    assert.ok(detectStack(repo('vite-app', { 'package.json': pkg({ react: '^19' }, { vite: '^7' }), 'vite.config.ts': 'export default {}\n' })).frontend.includes('vite'));
  });

  it('finds nginx when the Dockerfile runs it', () => {
    const s = detectStack(repo('nginx', { Dockerfile: 'FROM php:8.4-fpm\nRUN apt-get install -y nginx\n' }));
    assert.ok(s.devops.includes('nginx'));
    assert.ok(s.devops.includes('docker'));
  });

  it('drops html-css-js once a framework is found, and keeps it for plain pages', () => {
    const next = detectStackReport(repo('next-html', { 'package.json': NEXT, 'public/index.html': '<!doctype html>' }));
    assert.ok(!next.stack.frontend.includes('html-css-js'));
    assert.ok(next.ruledOut.includes('html-css-js'));
    assert.ok(detectStack(repo('plain', { 'index.html': '<!doctype html>', 'styles.css': 'body{}' })).frontend.includes('html-css-js'));
  });

  it('counts Firebase as a database only when the code reads Firestore or the Realtime Database', () => {
    const push = detectStackReport(repo('fcm', { 'package.json': NEXT, 'src/lib/firebase.ts': "import { initializeApp } from 'firebase/app';\nimport { getMessaging } from 'firebase/messaging';\n", 'public/sw.js': "importScripts('firebase/firestore');\n" }));
    assert.deepEqual(push.stack.database, []);
    assert.ok(push.ruledOut.includes('firebase'));
    const db = detectStack(repo('firestore', { 'package.json': NEXT, 'src/lib/data/store/client.ts': "import { getFirestore } from 'firebase/firestore';\n" }));
    assert.deepEqual(db.database, ['firebase']);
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
