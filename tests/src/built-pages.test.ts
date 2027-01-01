// The built page against the accepted design: who looks at it, how often, and what happens without pictures.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { builtPages, checkDesign, checkDod, createFeature, handoff, listApprovals, loadContext, loadFeature, namesPassword, notePictures, parseApprovalPrompt, decide, recordAgentEnd, recordSpend, request, runNext, runNextLine, trackedPictures, updateFeature, type ProjectContext } from '@deir/core';
import { changeFiles, deir, designFiles, git, initProject, lookedAt, sandbox, writeFiles, type Sandbox } from './helpers.js';

const PAGE = 'resources/js/Pages/Checkout.tsx';
const SHOTS = { 'evidence/built/checkout-desktop.png': 'built', 'evidence/built/checkout-phone.png': 'built' };
const built = (...verdicts: string[]) => `Reach: page\nVerdict: ACCEPTED\n\n## Built pages\n${verdicts.map((v) => `The button is lower than designed.\nVerdict: ${v}\n`).join('\n')}`;

describe('built pages', () => {
  let sb: Sandbox;
  let ctx: ProjectContext;
  let n = 0;
  before(() => {
    sb = sandbox();
    ctx = loadContext(initProject(sb, 'repo', ['--no-githooks']));
  });
  after(() => sb.cleanup());

  const root = () => ctx.project.root;
  const write = (slug: string, files: Record<string, string>) => writeFiles(root(), Object.fromEntries(Object.entries(files).map(([f, c]) => [`.deir/features/${slug}/${f}`, c])));
  /** A fix that touches UI, on its own branch with its page built, its design accepted and no test to write first. */
  function item(reach: 'local' | 'page', plan = 'Reproduced: yes\nNo test: only a position\n'): string {
    const slug = `checkout-${(n += 1)}`;
    git(sb, root(), ['switch', '-q', 'main']);
    git(sb, root(), ['switch', '-q', '-c', `fix/${slug}`]);
    createFeature(root(), { title: 'Checkout button', slug, kind: 'fix', lane: 'fix', affects: ['frontend'] });
    writeFiles(root(), { ...designFiles(slug, changeFiles(reach)), [PAGE]: `// ${slug}\n` });
    write(slug, { 'plan.md': plan });
    lookedAt(root(), slug);
    if (reach === 'page') decide(ctx, request(ctx, { kind: 'GD', feature: slug, title: 'Design', requested_by: 'chief-of-staff' }).id, 'approved', 'chat');
    return slug;
  }
  const give = (slug: string, from: string, to: string) => handoff(ctx, { feature: slug, from, to });
  const state = (slug: string) => builtPages(ctx.project, loadFeature(root(), slug));

  const CASES: { name: string; reach: 'local' | 'page'; files: Record<string, string>; who: string[]; text: RegExp }[] = [
    { name: 'no pictures yet', reach: 'page', files: {}, who: ['qa-tester'], text: /no pictures of the built pages yet/ },
    { name: 'the phone is not pictured', reach: 'local', files: { 'evidence/built/checkout-desktop.png': 'built' }, who: ['qa-tester'], text: /no phone picture/ },
    { name: 'a local change needs no critic', reach: 'local', files: SHOTS, who: [], text: /before \(\.deir\/features\/\S+\/design\/current-checkout-desktop\.png, .*and after \(\.deir\/features\/\S+\/evidence\/built\/checkout-desktop\.png/ },
    { name: 'a change of the page goes to the critic', reach: 'page', files: SHOTS, who: ['design-critic'], text: /before the code review/ },
    { name: 'the critic accepted', reach: 'page', files: { ...SHOTS, 'design-review.md': built('ACCEPTED') }, who: [], text: /accepted/ },
    { name: 'the critic found a difference', reach: 'page', files: { ...SHOTS, 'design-review.md': built('REJECTED') }, who: ['frontend-builder'], text: /found differences/ },
    { name: 'the page cannot be pictured', reach: 'page', files: { 'qa.md': 'Built pages: not pictured: the login needs a phone code\n' }, who: [], text: /NOT REVIEWED.*phone code/ },
  ];
  for (const c of CASES) {
    it(c.name, () => {
      const slug = item(c.reach);
      write(slug, c.files);
      notePictures(ctx.project, slug, 'design-critic');
      const s = state(slug);
      assert.deepEqual(s?.who, c.who);
      assert.match(s?.text ?? '', c.text);
    });
  }

  it('two looks at most, before the code review, then the human decides about the pictures they saw', () => {
    const slug = item('page');
    const look = (picture: string, ...verdicts: string[]) => {
      writeFiles(root(), { [PAGE]: `// ${picture}\n` });
      assert.throws(() => give(slug, 'frontend-builder', 'code-reviewer'), /the built pages come before the code review: (no pictures|the UI changed)/);
      give(slug, 'frontend-builder', 'qa-tester');
      write(slug, { ...SHOTS, 'evidence/built/checkout-desktop.png': picture });
      if (!verdicts.length) return give(slug, 'qa-tester', 'chief-of-staff');
      give(slug, 'qa-tester', 'design-critic');
      write(slug, { 'design-review.md': built(...verdicts) });
      return give(slug, 'design-critic', 'chief-of-staff');
    };
    const ask = () => request(ctx, { kind: 'other', ref: 'built-pages', feature: slug, title: 'Built pages', requested_by: 'chief-of-staff' });
    const answer = (text: string) => {
      const said = parseApprovalPrompt(text, listApprovals(root(), { status: 'pending', feature: slug }));
      assert.equal(said.kind, 'decision', text);
      if (said.kind === 'decision') decide(ctx, said.approval.id, said.decision, 'chat');
    };
    assert.doesNotThrow(() => give(slug, 'chief-of-staff', 'human'), 'a question before the build');
    updateFeature(root(), slug, (f) => void (f.stage = 'reproduce-plan'));
    give(slug, 'architect', 'frontend-builder');
    assert.throws(() => give(slug, 'chief-of-staff', 'human'), /the built pages come before/);
    look('first', 'REJECTED');
    assert.deepEqual(state(slug)?.who, ['frontend-builder']);
    look('second', 'REJECTED', 'ACCEPTED WITH CHANGES');
    assert.deepEqual(state(slug)?.who, ['human']);
    assert.ok(checkDod(ctx.project, slug).missing.some((m) => /built pages: the critic found differences.*2 times at most/.test(m)));

    ask();
    answer('مرفوض الصفحة المبنية');
    assert.deepEqual(state(slug)?.who, ['frontend-builder'], 'a rejection goes to the builders');
    look('third');
    assert.deepEqual(state(slug)?.who, ['human'], 'and no third look follows');
    const old = ask();
    look('fourth');
    assert.notEqual(ask().id, old.id, 'newer pictures are asked about anew');
    answer('approve built pages');
    assert.doesNotThrow(() => give(slug, 'frontend-builder', 'code-reviewer'));
    look('fifth');
    assert.deepEqual(state(slug)?.who, ['human'], 'the approval covers the pictures it was given for');
  });

  it('a fix after the code review goes back to the critic only when the look changed', () => {
    const slug = item('page');
    write(slug, SHOTS);
    give(slug, 'qa-tester', 'design-critic');
    write(slug, { 'design-review.md': built('ACCEPTED') });
    give(slug, 'design-critic', 'code-reviewer');
    for (const [picture, who] of [['built', []], ['another look', ['design-critic']]] as const) {
      writeFiles(root(), { [PAGE]: `// after the review: ${picture}\n` });
      assert.deepEqual(state(slug)?.who, ['qa-tester'], 'new pictures first');
      write(slug, { 'evidence/built/checkout-desktop.png': picture });
      const later = new Date(Date.now() + 5000);
      fs.utimesSync(path.join(root(), '.deir/features', slug, 'evidence/built/checkout-desktop.png'), later, later);
      give(slug, 'qa-tester', 'chief-of-staff');
      assert.deepEqual(state(slug)?.who, who, picture);
    }
  });

  it("QA's picture turn is no review round, recorded once or twice; a first review written with the pictures is one", () => {
    const evidence = '## Test evidence\n| suite | command | result | ac |\n| --- | --- | --- | --- |\n| e2e | npx playwright test | PASS (1 passed) | AC-1 |\n';
    const reviews = (slug: string) => Object.keys(loadFeature(root(), slug).run?.reviews ?? {});
    for (const [reach, verdict] of [['page', ''], ['local', ''], ['local', '- AC-1: PASS\n']] as const) {
      const slug = item(reach, 'Reproduced: yes\n- AC-1: The button is at the top\n');
      updateFeature(root(), slug, (s) => void (s.run = { tests: { 'tests/checkout.spec.ts': 'missing' }, red: { 'AC-1': { suite: 'e2e', command: 'x', result: 'FAIL', at: '' } }, edits: [], reviews: {}, rounds: [], fixing: false, limit: 3 }));
      write(slug, { ...SHOTS, 'qa.md': evidence + verdict });
      const past = new Date(Date.now() - 5000);
      fs.utimesSync(path.join(root(), '.deir/features', slug, 'qa.md'), past, past);
      assert.deepEqual(recordAgentEnd(ctx, slug, 'qa-tester', null), []);
      if (verdict) {
        assert.deepEqual(reviews(slug), ['qa-tester']);
        continue;
      }
      give(slug, 'qa-tester', reach === 'page' ? 'design-critic' : 'code-reviewer');
      assert.deepEqual(reviews(slug), [], reach);
      if (reach === 'page') continue;
      assert.match(runNextLine(runNext(ctx.project, slug)), /next code-reviewer \+ qa-tester.*Built pages: a local change/);
      const later = new Date(Date.now() + 5000);
      write(slug, { 'qa.md': `${evidence}\n- AC-1: PASS\n` });
      fs.utimesSync(path.join(root(), '.deir/features', slug, 'qa.md'), later, later);
      give(slug, 'qa-tester', 'security-reviewer');
      assert.deepEqual(reviews(slug), ['qa-tester']);
    }
  });

  it('an item opened before this has no such check', () => {
    const slug = item('page');
    updateFeature(root(), slug, (s) => void delete s.rules);
    assert.equal(state(slug), null);
    assert.doesNotThrow(() => give(slug, 'frontend-builder', 'code-reviewer'));
  });

  it('a second computer without the pictures says so and goes on; the one that never took them waits', () => {
    const slug = item('page');
    write(slug, SHOTS);
    give(slug, 'ui-designer', 'design-critic');
    give(slug, 'qa-tester', 'design-critic');
    write(slug, { 'design-review.md': built('ACCEPTED') });
    git(sb, root(), ['add', `.deir/features/${slug}`, PAGE]);
    git(sb, root(), ['commit', '-q', '-m', 'checkout']);
    const listed = JSON.parse(fs.readFileSync(path.join(root(), '.deir/features', slug, 'pictures.json'), 'utf8')) as Record<string, Record<string, string>>;
    assert.deepEqual(Object.keys(listed.built!), ['checkout-desktop.png', 'checkout-phone.png']);
    assert.ok(Object.values(listed.built!).every((v) => /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(v)), 'names and dates only');

    const other = sandbox();
    try {
      const clone = path.join(other.dir, 'clone');
      git(other, other.dir, ['clone', '-q', '-b', `fix/${slug}`, root(), clone]);
      assert.equal(deir(other, ['init', '--company', 'northwind', '--project', 'willow-studio', '--name', 'Willow Studio', '--all-agents', '--no-githooks'], { cwd: clone }).status, 0);
      const there = loadContext(clone, other.deirHome);
      assert.ok(!fs.existsSync(path.join(clone, '.deir/features', slug, 'evidence/built')), 'the pictures are not in git');
      const f = createFeature(clone, { title: 'Checkout button', slug, kind: 'fix', lane: 'fix', affects: ['frontend'] });
      const design = checkDesign(clone, slug);
      assert.deepEqual(design.missing, []);
      assert.match(design.lines.map((l) => l.text).join('\n'), /pictures \(checkout-desktop\.png.*are not on this computer/);
      const pages = builtPages(there.project, f);
      assert.equal(pages?.ok, true);
      assert.match(pages!.text, /not on this computer; the critic accepted them in writing/);
      fs.rmSync(path.join(clone, '.deir/features', slug, 'pictures.json'));
      assert.match(builtPages(there.project, f)!.text, /not known here/);
      assert.deepEqual(checkDesign(clone, slug).missing, []);
      // Built on this computer after that: its own pictures are asked for.
      assert.deepEqual(builtPages(there.project, f, 'frontend-builder')?.who, ['qa-tester']);
    } finally {
      other.cleanup();
    }

    const none = item('page');
    fs.rmSync(path.join(root(), '.deir/features', none, 'design'), { recursive: true });
    assert.match(checkDesign(root(), none).missing.join(), /a desktop mockup/);
  });

  it('item pictures stay out of git: in a project that is not synced, in its worktrees, and when forced', () => {
    const slug = item('local');
    write(slug, SHOTS);
    fs.rmSync(path.join(root(), '.deir', '.gitignore'), { force: true });
    const wt = path.join(sb.dir, 'pictures-worktree');
    git(sb, root(), ['worktree', 'add', '-q', '--detach', wt]);
    writeFiles(wt, { '.deir/features/x/design/home-phone.png': 'png' });
    for (const [dir, file] of [[root(), `.deir/features/${slug}/evidence/built/checkout-phone.png`], [wt, '.deir/features/x/design/home-phone.png']] as const) {
      assert.equal(git(sb, dir, ['check-ignore', '-q', file], true).status, 0, dir);
    }
    git(sb, root(), ['add', '-f', `.deir/features/${slug}/evidence/built/checkout-phone.png`]);
    const refused = deir(sb, ['privacy', 'check'], { cwd: root() });
    assert.equal(refused.status, 1);
    assert.match(refused.stdout + refused.stderr, /a picture or a recording of a work item/);
    assert.deepEqual(trackedPictures(root()), [`.deir/features/${slug}/evidence/built/checkout-phone.png`]);
    git(sb, root(), ['commit', '-q', '-m', 'an old picture']);
    git(sb, root(), ['switch', '-q', '-c', `later-${slug}`, 'main']);
    git(sb, root(), ['merge', '-q', '--no-ff', '--no-commit', `fix/${slug}`]);
    assert.equal(deir(sb, ['privacy', 'check'], { cwd: root() }).status, 0, 'a merge that brings an old picture goes on');
    git(sb, root(), ['commit', '-q', '-m', 'merge']);
    for (const args of [['gate', slug], ['sync', '--dry-run']]) assert.match(deir(sb, args, { cwd: root() }).stdout, /NOTE {2}1 picture of work items is in git already: \S+checkout-phone\.png/, args.join(' '));
    git(sb, root(), ['rm', '-q', '--cached', `.deir/features/${slug}/evidence/built/checkout-phone.png`]);
    assert.equal(deir(sb, ['privacy', 'check'], { cwd: root() }).status, 0, 'and it may be taken out');
    git(sb, root(), ['commit', '-q', '-m', 'out']);
  });

  it('refuses a password in a recorded command, and lets correct commands through', () => {
    const cases: [string, boolean][] = [
      ['npx playwright test --password hunter2', true],
      ['TEST_PASSWORD=hunter2 npx playwright test', true],
      ["curl -d 'email=sam@example.com&password=hunter2' localhost", true],
      ['curl https://sam:hunter2@example.com/login', true],
      ['npx playwright test --password "$TEST_PASSWORD"', false],
      ['TEST_PASSWORD=$SECRET npx playwright test', false],
      ['php artisan test --filter PasswordResetTest', false],
      ['npx vitest run -t "asks for a password"', false],
      ['curl http://localhost:8000/reset?for=sam@example.com', false],
    ];
    for (const [command, found] of cases) assert.equal(namesPassword(command), found, command);
    const slug = item('local');
    write(slug, { 'qa.md': 'Signed in as sam@example.com, a test account\nRun: login --password hunter2\n', 'evidence/e2e.txt': 'TEST_PASSWORD=$SECRET npx playwright test\n' });
    const said = checkDod(ctx.project, slug).missing.filter((m) => /password/.test(m));
    assert.equal(said.length, 1);
    assert.match(said[0]!, /qa\.md:2/);
    assert.doesNotMatch(said[0]!, /hunter2/);
  });

  it('deir budget says what the look at the built pages cost', () => {
    const slug = item('page');
    const spend = (usd: number) => recordSpend(sb.deirHome, { company: 'northwind', project: 'willow-studio', agent: 'design-critic', usd, input_tokens: 100, output_tokens: 10, source: 'test', feature: slug });
    spend(1);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
    give(slug, 'design-critic', 'frontend-builder');
    spend(0.25);
    const r = JSON.parse(deir(sb, ['budget', '--feature', slug, '--json'], { cwd: root() }).stdout) as { usd: number; built_pages: unknown };
    assert.deepEqual([r.usd, r.built_pages], [1.25, { usd: 0.25, input_tokens: 100, output_tokens: 10 }]);
  });
});
