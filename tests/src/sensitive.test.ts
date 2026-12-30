// A change to money, sign-in or permissions needs a full security review of that change before the merge. What
// changed decides, not the words of the request; only a person lets one through, with a reason that is kept.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { checkCommand, checkDod, createFeature, eventStore, handoff, loadContext, loadFeature, runGate, sensitiveChange, updateFeature } from '@deir/core';
import { deir, git, initProject, sandbox, writeFiles, type Sandbox } from './helpers.js';

const REVIEW = '# Security\nFull review: read app/Billing/Refund.php, its routes and callers.\nNo findings.\nVerdict: PASS\n';

describe('a change to money, sign-in or permissions', () => {
  let sb: Sandbox;
  let root: string;
  let n = 0;
  let slug = '';
  const project = () => loadContext(root).project;
  const item = (title: string, brief = '') => (slug = createFeature(root, { title: `${title} ${++n}`, lane: 'fix', kind: 'fix', brief }).slug);
  const security = (text: string) => writeFiles(path.join(root, '.deir', 'features', slug), { 'security.md': text });
  /** The gate's lines about the full review. */
  const gate = () => checkDod(project(), slug).lines.filter((l) => /security review|request mentions/i.test(l.text));
  const areas = () => sensitiveChange(project(), loadFeature(root, slug)).found.map((f) => `${f.area}: ${f.file}`);
  before(() => {
    sb = sandbox();
    root = initProject(sb, 'shop');
    writeFiles(root, { 'app/Http/Controllers/PageController.php': '<?php\nclass PageController {\n  function show() {\n    $this->authorize("view");\n    return 1;\n  }\n}\n' });
    git(sb, root, ['add', '-A']);
    git(sb, root, ['commit', '-q', '-m', 'deir']);
  });
  beforeEach(() => {
    git(sb, root, ['checkout', '-q', '-f', 'main']);
    git(sb, root, ['clean', '-fdq', 'app', 'docs', 'lang', 'resources', 'tests']);
    item('Small fix');
  });
  after(() => sb.cleanup());

  it('needs a full review: a one-line pass is not accepted', () => {
    writeFiles(root, { 'app/Billing/Refund.php': '<?php\nreturn 1;\n' });
    security('No auth touched.\nVerdict: PASS\n');
    const [line] = gate();
    assert.equal(line?.ok, false);
    assert.match(line?.text ?? '', /money.*app\/Billing\/Refund\.php/);
    assert.ok(checkDod(project(), slug).missing.some((m) => /Full review:/.test(m)));
    security(REVIEW);
    assert.deepEqual(gate().map((l) => l.ok), [true]);
    security('Full review:\nVerdict: PASS\n');
    assert.equal(gate()[0]?.ok, false, 'the line says what was read');
  });

  it('is refused though every reviewer said PASS on a real change, until the review is a full one', () => {
    const cases = [['money', 'app/Billing/Refund.php'], ['sign-in', 'app/Auth/Login.php'], ['permissions', 'app/Policies/PagePolicy.php']] as const;
    for (const [area, file] of cases) {
      git(sb, root, ['checkout', '-q', '-f', 'main']);
      git(sb, root, ['clean', '-fdq', 'app']);
      slug = createFeature(root, { title: `Small ${area} fix`, lane: 'fix', kind: 'fix', affects: ['backend'] }).slug;
      git(sb, root, ['checkout', '-q', '-b', loadFeature(root, slug).branch]);
      writeFiles(root, { [file]: '<?php\nreturn 1;\n' });
      writeFiles(path.join(root, '.deir', 'features', slug), {
        'plan.md': 'Reproduced: yes\nNo test: one word changed\n',
        'review.md': 'Looks right.\nVerdict: PASS\n',
        'security.md': 'No findings.\nVerdict: PASS\n',
        'qa.md': '## Test evidence\n| suite | command | result |\n| --- | --- | --- |\n| backend | php artisan test | PASS (1 passed) |\n\nVerdict: PASS\n',
      });
      updateFeature(root, slug, (f) => { f.stage = 'review'; });
      for (const role of ['code-reviewer', 'security-reviewer', 'qa-tester']) handoff(loadContext(root), { feature: slug, from: role, to: 'chief-of-staff' });
      assert.ok(loadFeature(root, slug).reviewed?.['security-reviewer'], `${area}: the PASS itself was accepted, on a change Deir saw`);

      const refused = runGate(project(), slug);
      assert.equal(refused.ok, false, area);
      assert.equal(refused.missing.length, 1, `${area}: ${refused.missing.join('; ')}`);
      assert.match(refused.missing[0] ?? '', new RegExp(`Full review:.*${area}`), area);
      assert.equal(loadFeature(root, slug).gates.DoD, 'fail', area);

      security(REVIEW);
      assert.deepEqual(runGate(project(), slug).missing, [], area);
    }
  });

  it('is found by the lines that changed, one that went away too, and by a new dependency', () => {
    const page = path.join(root, 'app/Http/Controllers/PageController.php');
    fs.writeFileSync(page, fs.readFileSync(page, 'utf8').replace('    $this->authorize("view");\n', ''));
    assert.deepEqual(areas(), ['permissions: app/Http/Controllers/PageController.php']);
    git(sb, root, ['checkout', '-q', '-f', 'main']);
    const manifest = path.join(root, 'package.json');
    const pkg = JSON.parse(fs.readFileSync(manifest, 'utf8')) as { dependencies?: Record<string, string> };
    fs.writeFileSync(manifest, JSON.stringify({ ...pkg, dependencies: { ...pkg.dependencies, stripe: '^20.0.0' } }, null, 2));
    assert.deepEqual(areas(), ['money: package.json']);
    git(sb, root, ['checkout', '-q', '-f', 'main']);
    writeFiles(root, { 'app/Menu.php': '<?php\nif ($user->role === "editor") { return 1; }\n' });
    assert.deepEqual(areas(), ['permissions: app/Menu.php']);
  });

  it('is not one of documents, translations, styles or tests only, nor words that only look alike', () => {
    writeFiles(root, {
      'docs/payments.md': 'How a refund() works.\n', 'lang/ar/passwords.php': "<?php return ['reset' => 'x'];\n", 'resources/js/locales/en/billing.json': '{"price":"Price"}\n',
      'resources/css/tokens.css': 'a{color:red}\n', 'tests/Feature/LoginTest.php': '<?php login("password");\n',
      'resources/js/Agent.tsx': 'export const Agent = (a) => <b title={a.role} />;\n', 'app/OpenSessions.php': '<?php\n',
      'app/Models/Author.php': '<?php\n// the authors of a page\n', 'resources/js/Menu.tsx': 'export const Menu = () => <ul role="menu" />;\n',
    });
    assert.deepEqual(areas(), []);
    assert.deepEqual(gate(), []);
  });

  it('a word in the request alone only warns', () => {
    item('Move the payment button');
    writeFiles(root, { 'resources/js/Button.tsx': 'export const Button = () => <b />;\n' });
    const [line] = gate();
    assert.equal(line?.ok, true);
    assert.match(line?.text ?? '', /request mentions money/);
  });

  it('asks nothing of an item opened before this rule', () => {
    updateFeature(root, slug, (f) => { delete f.full_review; });
    writeFiles(root, { 'app/Billing/Refund.php': '<?php\n' });
    assert.deepEqual(gate(), []);
  });

  it('is still found once its branch is merged on this computer, against the shared branch', () => {
    const remote = path.join(sb.dir, 'remote.git');
    git(sb, sb.dir, ['init', '-q', '--bare', remote]);
    git(sb, root, ['remote', 'add', 'origin', remote]);
    git(sb, root, ['push', '-q', '--no-verify', 'origin', 'main']);
    git(sb, root, ['checkout', '-q', '-b', loadFeature(root, slug).branch]);
    writeFiles(root, { 'app/Auth/Login.php': '<?php\n' });
    git(sb, root, ['add', 'app']);
    git(sb, root, ['commit', '-q', '--no-verify', '-m', 'login']);
    git(sb, root, ['checkout', '-q', 'main']);
    assert.deepEqual(areas(), ['sign-in: app/Auth/Login.php'], 'read from the branch, from another one');
    git(sb, root, ['merge', '-q', '--ff-only', loadFeature(root, slug).branch]);
    assert.deepEqual(areas(), ['sign-in: app/Auth/Login.php']);
    git(sb, root, ['reset', '-q', '--hard', 'origin/main']);
    git(sb, root, ['remote', 'remove', 'origin']);
  });

  it('a change Deir cannot read counts as one', () => {
    fs.renameSync(path.join(root, '.git'), path.join(root, '.git-away'));
    try {
      security('Verdict: PASS\n');
      assert.equal(gate()[0]?.ok, false);
      assert.match(gate()[0]?.text ?? '', /could not read/);
    } finally {
      fs.renameSync(path.join(root, '.git-away'), path.join(root, '.git'));
    }
  });

  it('only a person lets one through, with a reason that is kept, for the files it had then', () => {
    writeFiles(root, { 'app/Billing/Refund.php': '<?php\n' });
    const args = ['feature', 'skip-review', slug, '--reason', 'Only a comment moved.'];
    assert.ok(checkCommand(`deir ${args.join(' ')}`), 'the guard stops an agent');
    assert.equal(deir(sb, args, { cwd: root, env: { CLAUDECODE: '1' } }).status, 3);
    assert.equal(deir(sb, args.slice(0, 3), { cwd: root }).status, 64, 'a reason is required');
    assert.equal(gate()[0]?.ok, false);
    assert.equal(deir(sb, args, { cwd: root }).status, 0);
    assert.equal(gate()[0]?.ok, true);
    assert.match(gate()[0]?.text ?? '', /Only a comment moved\./);
    const kept = eventStore(root).list().filter((e) => e.type === 'security.skipped' && e.feature === slug);
    assert.equal(kept.length, 1);
    assert.equal((kept[0]?.data as { reason: string }).reason, 'Only a comment moved.');
    writeFiles(root, { 'app/Billing/Payout.php': '<?php\n' });
    assert.equal(gate()[0]?.ok, false, 'another sensitive file asks again');
  });
});
