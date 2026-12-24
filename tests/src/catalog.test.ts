// The full stack catalog: every layer, labels, icons and aliases, search, detection of the new stacks
// without changing what existing projects detect, and skills for stacks that have no pack of their own.
import assert from 'node:assert/strict';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { officeApp } from './office-app.js';
import {
  builderRoles, detectStack, LAYERS, loadContext, loadStacks, normalizeStack, resolveAll, resolveStackId, searchStacks, stackProblems, stackSkills,
} from '@deir/core';
import { deir, gitRepo, LARAVEL_REACT, sandbox, writeFiles, type Sandbox } from './helpers.js';

const OLD_IDS = (
  'react nextjs vue nuxt angular svelte astro blade livewire inertia html-css-js a11y tailwind typescript laravel nestjs node dotnet go ' +
  'django fastapi rails spring flutter react-native android ios postgres mysql mongodb redis sqlserver playwright cypress vitest jest pest ' +
  'pytest xunit go-test flutter-test mobile-e2e docker github-actions kubernetes terraform cloudflare vercel aws'
).split(' ');

describe('stack catalog', () => {
  it('loads every layer, keeps the old ids, and gives each stack a layer, a label and an icon', () => {
    const stacks = [...loadStacks().values()];
    assert.ok(stacks.length >= 140, `${stacks.length} stacks`);
    for (const id of OLD_IDS) assert.ok(loadStacks().has(id), id);
    for (const st of stacks) {
      assert.ok((LAYERS as readonly string[]).includes(st.layer), `${st.id} layer`);
      assert.ok(typeof st.raw.label === 'string' && st.label.length > 0, `${st.id} label`);
      assert.ok(/^[a-z0-9-]+$/.test(st.icon), `${st.id} icon slug: ${st.icon}`);
    }
    for (const layer of LAYERS) assert.ok(stacks.some((st) => st.layer === layer), `a stack in ${layer}`);
    const popular = stacks.filter((st) => st.popular).length;
    assert.ok(popular >= 25 && popular <= 40, `${popular} popular`);
    for (const id of ['nextjs', 'django', 'gin', 'flutter', 'spring', 'docker', 'terraform', 'electron', 'claude-api', 'wordpress', 'unity', 'kmp', 'ef-core', 'k6', 'pulumi', 'qdrant', 'magento', 'godot']) {
      assert.ok(loadStacks().has(id), id);
    }
  });

  it('no alias names two stacks', () => {
    const seen = new Map<string, string>();
    const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9+#]/g, '');
    for (const st of loadStacks().values()) {
      for (const name of new Set([st.id, st.label, ...st.aliases].map(squash))) {
        const other = seen.get(name);
        assert.ok(!other || other === st.id, `"${name}" names ${other} and ${st.id}`);
        seen.set(name, st.id);
      }
    }
  });

  it('searches labels, aliases and ids', () => {
    assert.equal(searchStacks('next.js')[0]?.id, 'nextjs');
    assert.equal(searchStacks('PostgreSQL')[0]?.id, 'postgres');
    assert.equal(searchStacks('k8s')[0]?.id, 'kubernetes');
    assert.equal(searchStacks('axum')[0]?.id, 'axum');
    assert.equal(searchStacks('spring')[0]?.id, 'spring');
    assert.equal(searchStacks('c#')[0]?.id, 'dotnet');
    assert.ok(searchStacks('vector').some((st) => st.id === 'pgvector'));
    assert.ok(searchStacks('sql').length > 3);
    assert.deepEqual(searchStacks('no-such-stack-anywhere'), []);
    assert.equal(searchStacks('').length, loadStacks().size);
    assert.ok(searchStacks('', { layer: 'game' }).every((st) => st.layer === 'game'));
    assert.ok(searchStacks('', { popular: true }).every((st) => st.popular));
  });

  it('reads labels and aliases typed by hand as stack ids', () => {
    assert.equal(resolveStackId('Next.js'), 'nextjs');
    assert.equal(resolveStackId('golang'), 'go');
    assert.equal(resolveStackId('laravel'), 'laravel');
    assert.equal(resolveStackId('not-a-stack'), undefined);
    const s = normalizeStack({ frontend: ['Next.js', 'Tailwind CSS'], backend: ['ASP.NET Core'], ai: ['Claude API / Agent SDK'] });
    assert.deepEqual([s.frontend, s.backend, s.ai], [['nextjs', 'tailwind'], ['dotnet'], ['claude-api']]);
    assert.deepEqual(stackProblems(s), []);
    assert.match(stackProblems(normalizeStack({ frontend: ['not-a-stack'] })).join(), /not-a-stack is not in data\/stacks.yaml/);
    assert.match(stackProblems(normalizeStack({ backend: ['unity'] })).join(), /unity belongs to game/);
  });

  it('gives a stack its own skills, or its layer\'s generic skills when it has none', () => {
    assert.equal(stackSkills('laravel').from, 'stack');
    assert.equal(stackSkills('hono').from, 'layer');
    assert.equal(stackSkills('godot').from, 'layer');
    assert.ok(stackSkills('hono').primary.length > 0);
  });
});

describe('stack detection', () => {
  let sb: Sandbox;
  before(() => {
    sb = sandbox();
  });
  after(() => sb.cleanup());

  const detect = (name: string, files: Record<string, string>) => {
    const dir = path.join(sb.dir, name);
    writeFiles(dir, files);
    return detectStack(dir);
  };

  it('finds the same stack as before for a Laravel + Inertia React project', () => {
    const s = detect('laravel', LARAVEL_REACT);
    assert.deepEqual(s.backend, ['laravel', 'php']);
    assert.deepEqual(s.database, ['mysql']);
    assert.deepEqual(s.frontend.sort(), ['a11y', 'inertia', 'react', 'tailwind', 'typescript']);
    assert.deepEqual(s.qa.sort(), ['pest', 'playwright', 'vitest']);
    assert.deepEqual(s.devops, ['github-actions']);
    for (const layer of ['mobile', 'desktop', 'ai', 'cms', 'game'] as const) assert.deepEqual(s[layer], [], layer);
  });

  it('finds stacks of every layer from their files', () => {
    const cases: [string, Record<string, string>, (s: ReturnType<typeof detectStack>) => void][] = [
      ['next', { 'package.json': JSON.stringify({ dependencies: { next: '^16', react: '^19' }, devDependencies: { '@tailwindcss/postcss': '^4' } }), 'next.config.ts': 'export default {}\n' }, (s) => {
        for (const id of ['nextjs', 'react', 'tailwind']) assert.ok(s.frontend.includes(id), id);
        assert.deepEqual(s.backend, []);
      }],
      ['django', { 'requirements.txt': 'Django>=5.1\npsycopg[binary]==3.2\npytest-django\npytest\n', 'manage.py': '#!/usr/bin/env python\n' }, (s) => {
        assert.deepEqual([s.backend, s.database], [['django'], ['postgres']]);
        assert.ok(s.qa.includes('pytest'));
      }],
      ['gin', { 'go.mod': 'module example.com/api\n\ngo 1.23\n\nrequire github.com/gin-gonic/gin v1.10.0\n' }, (s) => {
        assert.deepEqual(s.backend, ['go', 'gin']);
        assert.ok(s.qa.includes('go-test'));
      }],
      ['flutter', { 'pubspec.yaml': 'name: app\ndependencies:\n  flutter:\n    sdk: flutter\n' }, (s) => {
        assert.deepEqual(s.mobile, ['flutter']);
        assert.ok(s.qa.includes('flutter-test'));
      }],
      ['spring', { 'pom.xml': '<project><parent><artifactId>spring-boot-starter-parent</artifactId></parent><dependencies><dependency><artifactId>junit-jupiter</artifactId></dependency></dependencies></project>\n' }, (s) => {
        assert.deepEqual(s.backend, ['spring']);
        assert.ok(s.qa.includes('junit'));
      }],
      ['infra', { Dockerfile: 'FROM node:22\n', 'infra/main.tf': 'terraform {}\n' }, (s) => assert.ok(s.devops.includes('docker') && s.devops.includes('terraform'), s.devops.join())],
      ['electron', { 'package.json': JSON.stringify({ devDependencies: { electron: '^33' } }) }, (s) => assert.deepEqual(s.desktop, ['electron'])],
      ['agent', { 'requirements.txt': 'anthropic\nqdrant-client\n' }, (s) => assert.deepEqual(s.ai, ['claude-api', 'qdrant'])],
      ['wp', { 'wp-config-sample.php': '<?php\n', 'wp-content/themes/site/style.css': '/* Theme */\n' }, (s) => assert.deepEqual(s.cms, ['wordpress'])],
      ['godot', { 'project.godot': '[application]\n' }, (s) => assert.deepEqual(s.game, ['godot'])],
      ['tailwind-config', { 'tailwind.config.js': 'module.exports = {}\n' }, (s) => assert.deepEqual(s.frontend.filter((x) => x !== 'a11y'), ['tailwind'])],
    ];
    for (const [name, files, expect] of cases) {
      try {
        expect(detect(name, files));
      } catch (e) {
        throw new Error(`${name}: ${(e as Error).message}`);
      }
    }
  });

  it('resolves capabilities and builders for stacks without a skill pack', () => {
    const repo = gitRepo(sb, 'odd-stack', { 'README.md': '# odd\n' });
    const r = deir(sb, ['init', '--project', 'odd-stack', '--new', '--no-githooks', '--stack', 'backend=hono;ai=langchain;game=godot;desktop=Tauri'], { cwd: repo });
    assert.equal(r.status, 0, r.stderr);
    const ctx = loadContext(repo, sb.deirHome);
    assert.deepEqual([ctx.project.stack.backend, ctx.project.stack.desktop], [['hono'], ['tauri']]);
    assert.deepEqual(builderRoles(ctx.project), ['backend-builder', 'frontend-builder']);
    assert.equal(ctx.project.has_ui, true, 'a desktop app has a UI');
    const resolved = resolveAll(ctx.project, ctx.company, sb.deirHome);
    const backend = resolved.find((x) => x.id === 'backend-build');
    assert.equal(backend?.via, 'default', 'no by_stack entry: the capability default');
    assert.ok(resolved.length > 5);
  });

  it('the CLI catalog searches', () => {
    const r = deir(sb, ['stack', 'catalog', 'next.js'], { cwd: sb.dir });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /frontend: nextjs \(Next\.js\)/);
    const all = deir(sb, ['stack', 'catalog', '--layer', 'game'], { cwd: sb.dir });
    assert.match(all.stdout, /^game: unity, godot, unreal$/m);
  });
});

describe('office: GET /api/stacks', () => {
  let sb: Sandbox;
  const token = 'local-token-0123456789';
  before(() => {
    sb = sandbox();
  });
  after(() => sb.cleanup());

  type Body = { count: number; total: number; results?: { id: string }[]; layers: { layer: string; label: string; stacks: { id: string; label: string; icon: string; popular: boolean; aliases: string[]; skills_from: string; detect?: unknown; primary?: unknown }[] }[] };
  const get = async (q = '') => {
    const res = await officeApp({ home: sb.deirHome, token }).request(`http://127.0.0.1/api/stacks${q}`, { headers: { 'x-deir-token': token } });
    return { status: res.status, body: (await res.json()) as Body };
  };

  it('groups the catalog by layer with labels, icons and popular marks, searches with ?q= and narrows with ?layer= and ?popular=1', async () => {
    const { status, body } = await get();
    assert.equal(status, 200);
    assert.equal(body.count, body.total);
    assert.deepEqual(body.layers.map((l) => l.layer), ['frontend', 'backend', 'mobile', 'desktop', 'database', 'services', 'qa', 'devops', 'ai', 'cms', 'game']);
    const ai = body.layers.find((l) => l.layer === 'ai');
    assert.equal(ai?.label, 'AI / ML');
    const next = body.layers.find((l) => l.layer === 'frontend')?.stacks.find((s) => s.id === 'nextjs');
    assert.deepEqual([next?.label, next?.icon, next?.popular, next?.skills_from], ['Next.js', 'nextdotjs', true, 'stack']);
    assert.equal(next?.detect, undefined, 'detection rules stay on the server');
    const ids = (layer: string) => body.layers.find((l) => l.layer === layer)?.stacks.map((x) => x.id) ?? [];
    assert.ok(ids('backend').includes('laravel') && ids('backend').includes('dotnet') && ids('database').includes('sqlserver'));
    assert.ok(body.layers.find((l) => l.layer === 'backend')?.stacks.find((x) => x.id === 'laravel')?.primary, 'skills info is included');
    const searched = await get('?q=next');
    assert.equal(searched.body.results?.[0]?.id, 'nextjs');
    assert.ok(searched.body.layers.every((l) => l.stacks.length > 0), 'only layers with a match');
    const pg = await get('?q=postgresql');
    assert.equal(pg.body.results?.[0]?.id, 'postgres');
    const game = await get('?layer=game');
    assert.deepEqual(game.body.layers.map((l) => l.layer), ['game']);
    const popular = await get('?popular=1');
    assert.ok(popular.body.layers.every((l) => l.stacks.every((s) => s.popular)));
    assert.equal((await get('?layer=nope')).status, 400);
  });
});
