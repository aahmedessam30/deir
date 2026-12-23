// Agents preload their skills: the rendered agent file lists (at most three) installed, allowed skills in
// Claude Code's `skills:` field and has Skill in its tools. Ponytail (lean build and review) is on by default,
// caveman stays off until the project switches it on, a switch either way is kept, and only the skill folders
// are installed, never a plugin's hooks.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkCommand, installPlan, installSkills, loadContext, loadProject, resolveAll, type Fetcher } from '@deir/core';
import { deir, initProject, sandbox, writeFiles, type Sandbox } from './helpers.js';

const PONYTAIL = 'github.com/DietrichGebert/ponytail';
const CAVEMAN = 'github.com/JuliusBrussee/caveman';

/** A fake git fetch: writes the files of the first matching source and returns a fixed commit. */
function fakeFetch(files: Record<string, Record<string, string>>): Fetcher {
  return (repoUrl, _ref, dest) => {
    fs.mkdirSync(dest, { recursive: true });
    const key = Object.keys(files).find((k) => repoUrl.includes(k));
    if (key) writeFiles(dest, files[key] ?? {});
    return 'c0ffee0000000000000000000000000000000002';
  };
}

const skill = (name: string) => `---\nname: ${name}\ndescription: ${name} skill\n---\nUse ${name}.\n`;

const FILES: Record<string, Record<string, string>> = {
  'example/many-skills': Object.fromEntries(['alpha', 'beta', 'gamma', 'delta', 'epsilon'].map((n) => [`skills/${n}/SKILL.md`, skill(n)])),
  [PONYTAIL]: {
    'skills/ponytail/SKILL.md': skill('ponytail'),
    'skills/ponytail-review/SKILL.md': skill('ponytail-review'),
    'skills/plugin.json': '{}\n',
    'hooks/ponytail-activate.js': 'console.log("hook")\n',
    'hooks/claude-band.json': '{"hooks":{}}\n',
    '.claude-plugin/plugin.json': '{"name":"ponytail"}\n',
  },
  [CAVEMAN]: {
    'skills/caveman/SKILL.md': skill('caveman'),
    'skills/caveman/README.md': '# caveman\n',
    '.codex/hooks.json': '{"hooks":{}}\n',
  },
};

/** The front matter of a rendered agent file. */
function frontMatter(repo: string, slug: string): { tools: string[]; skills: string[]; text: string } {
  const text = fs.readFileSync(path.join(repo, '.claude', 'agents', `${slug}.md`), 'utf8');
  const fm = /^---\n([\s\S]*?)\n---/.exec(text)?.[1] ?? '';
  const tools = (/^tools: (.*)$/m.exec(fm)?.[1] ?? '').split(',').map((t) => t.trim()).filter(Boolean);
  const block = /^skills:\n((?: {2}- .*\n?)*)/m.exec(fm)?.[1] ?? '';
  const skills = block.split('\n').map((l) => l.replace(/^ {2}- /, '').trim()).filter(Boolean);
  return { tools, skills, text };
}

function walk(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (e.name === '.git' ? [] : walk(path.join(dir, e.name))) : [path.join(dir, e.name)]));
}

describe('agents preload their installed skills', () => {
  let sb: Sandbox;
  let repo: string;
  let builder: string;
  let reviewer: string;
  let qa: string;
  const sync = () => {
    const r = deir(sb, ['sync'], { cwd: repo });
    assert.equal(r.status, 0, r.stderr);
  };
  before(() => {
    sb = sandbox();
    // tdd binds five skills from one source, so the cap of three shows.
    writeFiles(path.join(sb.deirHome, 'companies', 'northwind'), {
      'capabilities.yaml': 'capabilities:\n  tdd:\n    default: { skill: "many-skills:alpha,beta,gamma,delta,epsilon", source: https://github.com/example/many-skills }\n',
    });
    repo = initProject(sb, 'agent-skills');
    const agents = loadContext(repo).company.departments.flatMap((d) => d.agents);
    builder = agents.find((a) => a.role === 'backend-builder')?.slug ?? '';
    reviewer = agents.find((a) => a.role === 'code-reviewer')?.slug ?? '';
    qa = agents.find((a) => a.role === 'qa-tester')?.slug ?? '';
    assert.ok(builder && reviewer && qa);
  });
  after(() => sb.cleanup());

  it('gives every agent with a tools list the Skill tool, lists no skill before one is installed, and has Ponytail on by default and caveman off', () => {
    for (const slug of [builder, reviewer, qa]) {
      const fm = frontMatter(repo, slug);
      assert.ok(fm.tools.includes('Skill'), `${slug}: ${fm.tools.join(', ')}`);
      assert.equal(fm.tools.filter((t) => t === 'Skill').length, 1);
      assert.deepEqual(fm.skills, [], `${slug} lists no skill that is not installed`);
    }
    // Ponytail is on by default and caveman off: resolved, planned and named accordingly.
    const ctx = loadContext(repo);
    const ids = resolveAll(ctx.project, ctx.company, ctx.home).map((r) => r.id);
    assert.ok(ids.includes('lean-build') && ids.includes('lean-review'), ids.join(', '));
    assert.ok(!ids.includes('terse-output'));
    assert.equal(loadProject(repo).optional_capabilities, undefined, 'nothing written for a default');
    const sources = installPlan(ctx.project, ctx.company, ctx.home).map((i) => i.source);
    assert.ok(sources.some((s) => s.includes(PONYTAIL)), sources.join('\n'));
    assert.ok(!sources.some((s) => s.includes(CAVEMAN)), sources.join('\n'));
    assert.doesNotMatch(frontMatter(repo, builder).text, /caveman/);
  });

  it('lists only installed skills, at most three', () => {
    const ctx = loadContext(repo);
    installSkills(ctx.project, ctx.company, ctx.home, { fetch: fakeFetch(FILES) });
    // One installed skill vanishes from disk: it is never listed.
    fs.rmSync(path.join(repo, '.claude', 'skills', 'alpha'), { recursive: true, force: true });
    sync();
    const fm = frontMatter(repo, builder);
    assert.deepEqual(fm.skills, ['ponytail', 'beta', 'gamma'], 'the optional skill that is on comes first');
    for (const s of fm.skills) assert.ok(fs.existsSync(path.join(repo, '.claude', 'skills', s, 'SKILL.md')), s);
    assert.deepEqual(frontMatter(repo, reviewer).skills, ['ponytail-review'], 'the reviewer has no tdd capability');
  });

  it('never lists a skill whose review is not approved', () => {
    const lockFile = path.join(repo, '.deir', 'capabilities.lock.json');
    const before = fs.readFileSync(lockFile, 'utf8');
    const lock = JSON.parse(before) as { capabilities: Record<string, { skills: { review: string }[] }> };
    for (const m of lock.capabilities.tdd?.skills ?? []) m.review = 'pending-review';
    fs.writeFileSync(lockFile, JSON.stringify(lock));
    sync();
    assert.deepEqual(frontMatter(repo, builder).skills, ['ponytail']);
    fs.writeFileSync(lockFile, before);
    sync();
  });

  it('lists a skill the scan stopped once a person allowed it in', () => {
    // An install keeps a flagged skill only when a person allowed it (--allow-flagged, or "I read it: install").
    const lockFile = path.join(repo, '.deir', 'skills.lock.json');
    const before = fs.readFileSync(lockFile, 'utf8');
    const lock = JSON.parse(before) as { installed: Record<string, { skills: { name: string; scan: { status: string; findings: string[] } }[] }> };
    for (const rec of Object.values(lock.installed)) for (const sk of rec.skills) if (sk.name === 'beta') sk.scan = { status: 'flagged', findings: ['SKILL.md: reads .env secrets'] };
    fs.writeFileSync(lockFile, JSON.stringify(lock));
    sync();
    assert.deepEqual(frontMatter(repo, builder).skills, ['ponytail', 'beta', 'gamma']);
    fs.writeFileSync(lockFile, before);
    sync();
  });

  it('switches the optional skills on per project; only their skill folders are installed', () => {
    assert.ok(checkCommand('deir cap on lean-build'), 'agents cannot switch it on');
    const refused = deir(sb, ['cap', 'on', 'lean-build'], { cwd: repo, env: { CLAUDECODE: '1' } });
    assert.equal(refused.status, 3);
    assert.equal(deir(sb, ['cap', 'on', 'code-review'], { cwd: repo }).status, 64, 'only optional capabilities');
    for (const cap of ['lean-build', 'lean-review', 'terse-output']) {
      const r = deir(sb, ['cap', 'on', cap], { cwd: repo });
      assert.equal(r.status, 0, r.stderr);
    }
    assert.deepEqual(loadProject(repo).optional_capabilities, ['lean-build', 'lean-review', 'terse-output']);
    const ctx = loadContext(repo);
    const plan = installPlan(ctx.project, ctx.company, ctx.home);
    const ponytail = plan.filter((i) => i.source.includes(PONYTAIL));
    assert.deepEqual(ponytail.map((i) => i.names).flat().sort(), ['ponytail', 'ponytail-review']);
    assert.ok(ponytail.every((i) => i.subpath === 'skills' && /^[0-9a-f]{40}$/.test(i.ref ?? '')), 'pinned to a commit, from the skills folder');
    assert.ok(plan.some((i) => i.source.includes(CAVEMAN) && i.names.join() === 'caveman'));

    // This install also puts back the skill removed above.
    installSkills(ctx.project, ctx.company, ctx.home, { fetch: fakeFetch(FILES) });
    sync();
    assert.deepEqual(frontMatter(repo, builder).skills, ['ponytail', 'caveman', 'alpha']);
    assert.deepEqual(frontMatter(repo, reviewer).skills, ['ponytail-review', 'caveman']);
    assert.deepEqual(frontMatter(repo, qa).skills, ['caveman']);

    const files = walk(path.join(repo, '.claude')).map((f) => path.relative(repo, f).split(path.sep).join('/'));
    assert.ok(files.includes('.claude/skills/ponytail/SKILL.md') && files.includes('.claude/skills/caveman/SKILL.md'));
    assert.ok(!files.some((f) => /hooks|plugin\.json|ponytail-activate/.test(f)), files.filter((f) => /hooks|plugin/.test(f)).join(', '));
    assert.doesNotMatch(fs.readFileSync(path.join(repo, '.claude', 'settings.local.json'), 'utf8'), /ponytail|caveman/);
  });

  it('switching one off drops it from the agents, even with its folder still there', () => {
    const r = deir(sb, ['cap', 'off', 'lean-build'], { cwd: repo });
    assert.equal(r.status, 0, r.stderr);
    sync();
    assert.ok(fs.existsSync(path.join(repo, '.claude', 'skills', 'ponytail', 'SKILL.md')));
    const fm = frontMatter(repo, builder);
    assert.deepEqual(fm.skills, ['caveman', 'alpha', 'beta']);
    assert.doesNotMatch(fm.text, /\bponytail\b/);
    const p = loadProject(repo);
    assert.deepEqual(p.optional_capabilities_off, ['lean-build'], 'the off is written, so the default does not turn it back on');
    assert.ok(!(p.optional_capabilities ?? []).includes('lean-build'));
    const ctx = loadContext(repo);
    assert.ok(!resolveAll(ctx.project, ctx.company, ctx.home).some((r) => r.id === 'lean-build'));
    assert.ok(resolveAll(ctx.project, ctx.company, ctx.home).some((r) => r.id === 'lean-review'), 'lean-review keeps its default');
  });
});

describe('skills Deir no longer suggests', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'packages', 'core');
  const catalog = fs.readFileSync(path.join(root, 'templates', 'software-company', 'capabilities.yaml'), 'utf8');
  const stacks = fs.readFileSync(path.join(root, 'data', 'stacks.yaml'), 'utf8');

  it('drops documentation-and-adrs (keeping the other skill of that pack) and gha-security-review from the catalog and the stack list', () => {
    assert.doesNotMatch(catalog, /documentation-and-adrs/);
    assert.match(catalog, /addyosmani-agent-skills:api-and-interface-design"/);
    assert.doesNotMatch(catalog, /gha-security-review/);
    assert.doesNotMatch(stacks, /gha-security-review/);
    assert.match(stacks, /fallback: \{ pack: callstack, skills: github-actions, license: MIT \}/);
  });
});
