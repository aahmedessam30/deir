// A change to money, sign-in or permissions needs a full security review of that change before the merge. What
// changed decides, not the words of the request; only a person lets one through, with a reason that is kept.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { checkCommand, checkDod, createFeature, eventStore, fullReviewProblem, handoff, itemChange, loadContext, loadFeature, runGate, sensitiveChange, setItemBase, updateFeature } from '@deir/core';
import { deir, git, initProject, sandbox, writeFiles, type Sandbox } from './helpers.js';

describe('a change to money, sign-in or permissions', () => {
  let sb: Sandbox;
  let root: string;
  let n = 0;
  let slug = '';
  const project = () => loadContext(root).project;
  /** A new item on its own branch from main. */
  const item = (title: string, brief = '') => {
    slug = createFeature(root, { title: `${title} ${++n}`, lane: 'fix', kind: 'fix', brief }).slug;
    git(sb, root, ['checkout', '-q', '-f', 'main']);
    git(sb, root, ['checkout', '-q', '-b', loadFeature(root, slug).branch]);
  };
  const security = (text: string) => writeFiles(path.join(root, '.deir', 'features', slug), { 'security.md': text });
  /** The gate's lines about the full review. */
  const gate = () => checkDod(project(), slug).lines.filter((l) => /security review|request mentions/i.test(l.text));
  /** The review a reviewer writes now: what was read, the files, and the version of the code the gate names. */
  const review = (files: string[], said = `read ${files.join(', ')}`) =>
    `# Security\nFull review: ${said} (code ${/\bcode ([0-9a-f]{12})\b/.exec(gate()[0]?.text ?? '')?.[1] ?? 'unknown'})\nNo findings.\nVerdict: PASS\n`;
  const commit = (message: string) => {
    git(sb, root, ['add', '-A']);
    git(sb, root, ['commit', '-q', '--no-verify', '-m', message]);
  };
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
    git(sb, root, ['clean', '-fdq']);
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
    security(review(['app/Billing/Refund.php']));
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

      security(review([file]));
      assert.deepEqual(runGate(project(), slug).missing, [], area);
    }
  });

  it('is found by the lines that changed, one that went away too, and by a new dependency', () => {
    const page = path.join(root, 'app/Http/Controllers/PageController.php');
    fs.writeFileSync(page, fs.readFileSync(page, 'utf8').replace('    $this->authorize("view");\n', ''));
    assert.deepEqual(areas(), ['permissions: app/Http/Controllers/PageController.php']);
    git(sb, root, ['checkout', '-q', '-f']);
    const manifest = path.join(root, 'package.json');
    const pkg = JSON.parse(fs.readFileSync(manifest, 'utf8')) as { dependencies?: Record<string, string> };
    fs.writeFileSync(manifest, JSON.stringify({ ...pkg, dependencies: { ...pkg.dependencies, stripe: '^20.0.0' } }, null, 2));
    assert.deepEqual(areas(), ['money: package.json']);
    git(sb, root, ['checkout', '-q', '-f']);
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

  it('starts where the start of the item is written down, wherever the gate is asked from', () => {
    const start = git(sb, root, ['rev-parse', 'main']).stdout;
    const remote = path.join(sb.dir, 'start.git');
    git(sb, sb.dir, ['init', '-q', '--bare', remote]);
    git(sb, root, ['remote', 'add', 'origin', remote]);
    const own = () => loadFeature(root, slug).branch;
    try {
      // The team's own branch name, the gate asked from main.
      item('Team branch');
      git(sb, root, ['branch', '-q', '-m', own(), 'fix/team-name']);
      writeFiles(root, { 'app/Billing/Refund.php': '<?php\n' });
      commit('refund');
      assert.equal(itemChange(project(), slug, root).commit, start);
      git(sb, root, ['checkout', '-q', 'main']);
      assert.deepEqual(areas(), ['money: app/Billing/Refund.php'], 'a branch with the team\'s own name');

      // A harmless item on a branch made from that one: not asked for the refund of the other item.
      git(sb, root, ['checkout', '-q', 'fix/team-name']);
      slug = createFeature(root, { title: 'Small label', lane: 'fix', kind: 'fix' }).slug;
      git(sb, root, ['checkout', '-q', '-b', 'fix/label']);
      writeFiles(root, { 'app/Label.php': '<?php\n' });
      commit('label');
      assert.deepEqual(itemChange(project(), slug, root).changed, ['app/Label.php']);
      assert.deepEqual(areas(), [], 'built on a branch with a money change');
      git(sb, root, ['checkout', '-q', 'main']);
      assert.deepEqual(areas(), [], 'the same, asked from main');

      // Work on main itself, already pushed: the start is named by hand.
      slug = createFeature(root, { title: 'On main', lane: 'fix', kind: 'fix' }).slug;
      writeFiles(root, { 'app/Auth/Login.php': '<?php\n' });
      commit('login');
      git(sb, root, ['push', '-q', '--no-verify', 'origin', 'main']);
      assert.equal(sensitiveChange(project(), loadFeature(root, slug)).unread, true, 'an unknown start is not a harmless change');
      assert.equal(gate()[0]?.ok, false);
      setItemBase(project(), slug, start, root);
      assert.deepEqual(areas(), ['sign-in: app/Auth/Login.php'], 'work on main, pushed');

      // The start that is written down is no longer there.
      updateFeature(root, slug, (f) => { f.base!.commit = 'c0ffee0000000000000000000000000000000009'; });
      assert.equal(sensitiveChange(project(), loadFeature(root, slug)).unread, true, 'a start that is gone');
      assert.equal(gate()[0]?.ok, false);
    } finally {
      git(sb, root, ['checkout', '-q', '-f', 'main']);
      git(sb, root, ['reset', '-q', '--hard', start]);
      git(sb, root, ['remote', 'remove', 'origin']);
    }
  });

  it('work that went into main half way is still the item\'s: the later commits do not hide it', () => {
    const start = git(sb, root, ['rev-parse', 'main']).stdout;
    const { branch } = loadFeature(root, slug);
    writeFiles(root, { 'app/Billing/Refund.php': '<?php\n' });
    commit('refund');
    git(sb, root, ['checkout', '-q', 'main']);
    git(sb, root, ['merge', '-q', '--ff-only', branch]);
    git(sb, root, ['checkout', '-q', branch]);
    writeFiles(root, { 'app/Label.php': '<?php\n' });
    commit('label');
    assert.deepEqual(areas(), ['money: app/Billing/Refund.php']);
    git(sb, root, ['checkout', '-q', 'main']);
    git(sb, root, ['reset', '-q', '--hard', start]);
  });

  it('a review that says nothing, or leaves out a file Deir found, is not a full one', () => {
    const files = ['app/Billing/Refund.php', 'app/Auth/Login.php'];
    writeFiles(root, Object.fromEntries(files.map((f) => [f, '<?php\n'])));
    const both = files.join(', ');
    const change = sensitiveChange(project(), loadFeature(root, slug));
    const problem = (said: string) => fullReviewProblem(`# Security\nFull review: ${said} (code ${change.version})\nFiles: ${both}\nVerdict: PASS\n`, change);
    for (const said of ['none', 'No', 'N/A', '-', 'not needed', 'Not needed.', 'later', '', 'مفيش', 'لاحقا', 'لاحقًا', '**none**', 'ok', 'waived', 'see above', both, 'read',
      `did not review ${both}`, `will review ${both} later`, `read ${both} later`, `read nothing of ${both}`, `not read ${both}`, `read N/A, ${both}`, `لم تتم مراجعة ${both}`, `هراجع ${both} بعدين`]) {
      assert.ok(problem(said), `"${said}"`);
    }
    security(review(files, `did not review ${both}`));
    assert.equal(gate()[0]?.ok, false, 'the gate asks the same');
    security(review(['app/Billing/Refund.php']));
    assert.equal(gate()[0]?.ok, false, 'one file is not named');
    assert.match(gate()[0]?.text ?? '', /does not name app\/Auth\/Login\.php/);
    // One form, with the files in any order, in code marks or not, and others that were read too. Findings go below it.
    for (const said of [`read ${both}`, 'read `app/Auth/Login.php` and `app/Billing/Refund.php`', `read ${both}, routes/web.php`]) {
      assert.equal(problem(said), null, `"${said}"`);
    }
    security('');
    const line = /"(Full review: [^"]+)"/.exec(gate()[0]?.text ?? '')?.[1] ?? '';
    security(`${line}\n`);
    assert.equal(gate()[0]?.ok, true, `the line as it is printed: ${line}`);
    // A name that holds a mark or a space, and one that is the start of another.
    const odd = ['app/Auth/*.php', 'app/Auth/My Login.php', 'app/Auth/a.ts', 'app/Auth/a.tsx'].map((file) => ({ area: 'sign-in', file }));
    assert.equal(fullReviewProblem(`Full review: read ${odd.map((f) => f.file).join(', ')} (code abc)`, { found: odd, version: 'abc' }), null);
    assert.match(fullReviewProblem('Full review: read app/Auth/a.tsx (code abc)', { found: odd.slice(2), version: 'abc' }) ?? '', /does not name app\/Auth\/a\.ts$/);
  });

  it('a full review is of the code as it is: a later change asks for it again, a commit or a document does not', () => {
    const file = 'app/Billing/Refund.php';
    writeFiles(root, { [file]: '<?php\nreturn 1;\n' });
    security(review([file]));
    assert.equal(gate()[0]?.ok, true);
    writeFiles(root, { 'docs/refunds.md': 'How it works.\n' });
    commit('refund');
    assert.equal(gate()[0]?.ok, true, 'committed as it was, with a document');
    writeFiles(root, { 'app/Helper.php': '<?php\nreturn 2;\n' });
    assert.equal(gate()[0]?.ok, false, 'other code changed after the review');
    assert.match(gate()[0]?.text ?? '', /changed after/);
    security(review([file]));
    assert.equal(gate()[0]?.ok, true);
    const printed = deir(sb, ['feature', 'base', slug], { cwd: root }).stdout;
    assert.match(printed, /full security review.*app\/Billing\/Refund\.php/i, 'the reviewer is told before the review');
    assert.match(printed, /code [0-9a-f]{12}/);
  });

  it('code in a folder called tests is code; test files are not', () => {
    const quiet = ['tests/Feature/LoginTest.php', 'test/login.js', 'apps/shop/tests/login.ts', 'packages/auth/test/login.ts', 'src/auth/__tests__/login.ts', 'src/auth/login.test.ts', 'src/auth/login.spec.ts',
      'auth/login_test.go', 'src/test/java/shop/LoginTest.java', 'spec/models/login_spec.rb', 'e2e/login.ts', 'shop/tests/test_login.py'];
    const code = ['src/modules/tests/tests.controller.ts', 'app/Http/Controllers/Test/ResultController.php', 'src/spec/spec.controller.ts', 'app/specs/specs.service.ts', 'src/test/test.controller.ts'];
    writeFiles(root, Object.fromEntries([...quiet, ...code].map((f) => [f, '@UseGuards(SessionGuard)\n'])));
    assert.deepEqual([...new Set(areas().map((a) => a.replace(/^.*: /, '')))].sort(), code.sort());
  });

  it('another repository that moves after the review asks for the review again', () => {
    const start = git(sb, root, ['rev-parse', 'main']).stdout;
    const kit = path.join(root, 'vendor-kit');
    const move = () => git(sb, kit, ['commit', '-q', '--no-verify', '--allow-empty', '-m', 'next']);
    git(sb, root, ['checkout', '-q', 'main']);
    fs.mkdirSync(kit);
    git(sb, kit, ['init', '-q']);
    move();
    commit('another repository');
    item('Kit');
    try {
      move();
      security(review(['vendor-kit']));
      assert.equal(gate()[0]?.ok, true);
      commit('moved');
      assert.equal(gate()[0]?.ok, true, 'committed as it was');
      move();
      assert.equal(gate()[0]?.ok, false, 'moved again');
    } finally {
      fs.rmSync(kit, { recursive: true, force: true });
      git(sb, root, ['checkout', '-q', '-f', 'main']);
      git(sb, root, ['reset', '-q', '--hard', start]);
    }
  });

  it('a translation is a file that holds only texts, whatever its folder is called', () => {
    writeFiles(root, {
      'src/modules/messages/messages.controller.ts': "@Controller('messages')\n@UseGuards(SessionGuard)\nexport class MessagesController {}\n",
      'lang/en/helpers.php': "<?php\nreturn ['a' => login('x')];\n",
      'lang/en/shell.php': "<?php\nreturn ['a' => `php login($x)`];\n",
      'lang/en/lines.php': '<?php\nreturn ["a" => "one\n{$user->logout()}\n"];\n',
      'lang/en/fees.php': '<?php\nreturn ["fee" => "Costs $5,\nor \\$x"];\n',
      'lang/en/passwords.php': "<?php\n\n// Texts of the form\nreturn [\n    'reset' => 'Your password was reset.',\n    'more' => ['token' => \"It's not valid\"],\n];\n",
      'src/locales/en/login.ts': "/* texts */\nexport default {\n  title: 'Sign in',\n  'password-hint': \"Your password\",\n} as const;\n",
      'src/i18n/billing.json': '{"price":"Price","more":{"refund":"Refund"}}\n',
      'src/i18n/access.json': '{"is_admin":true}\n',
    });
    const seen = () => [...new Set(areas().map((a) => a.replace(/^.*: /, '')))].sort();
    assert.deepEqual(seen(), ['lang/en/helpers.php', 'lang/en/lines.php', 'lang/en/shell.php', 'src/i18n/access.json', 'src/modules/messages/messages.controller.ts']);
    // Another repository under such a name, asked from main: its content cannot be read.
    commit('texts');
    git(sb, root, ['update-index', '--add', '--cacheinfo', `160000,${git(sb, root, ['rev-parse', 'HEAD']).stdout},lang/en/more.php`]);
    git(sb, root, ['commit', '-q', '--no-verify', '-m', 'another repository']);
    git(sb, root, ['checkout', '-q', '-f', 'main']);
    assert.ok(seen().includes('lang/en/more.php'));
  });

  it('lines git would hide are read, and code that cannot be read counts as sensitive', () => {
    const start = git(sb, root, ['rev-parse', 'main']).stdout;
    git(sb, root, ['checkout', '-q', 'main']);
    writeFiles(root, { '.gitattributes': 'hidden/*.ts -diff\nbinary/*.ts binary\n', 'hidden/a.ts': '@UseGuards(SessionGuard)\nconst a = 1;\n', 'binary/a.ts': '@UseGuards(SessionGuard)\nconst a = 1;\n', 'zero/a.ts': '@UseGuards(SessionGuard)\nconst a = "\0";\n' });
    commit('hidden lines');
    item('Hidden');
    writeFiles(root, { 'hidden/a.ts': 'const a = 1;\n', 'binary/a.ts': 'const a = 1;\n', 'zero/a.ts': 'const a = "\0";\n', 'new/zero.ts': 'const b = "\0";\n', 'new/large.ts': 'const c = 1;\n'.repeat(200_000) });
    const files = new Set(areas().map((a) => a.replace(/^.*: /, '')));
    assert.deepEqual(['hidden/a.ts', 'binary/a.ts', 'zero/a.ts', 'new/zero.ts', 'new/large.ts'].filter((f) => !files.has(f)), []);
    assert.equal(gate()[0]?.ok, false);
    git(sb, root, ['checkout', '-q', '-f', 'main']);
    git(sb, root, ['clean', '-fdq']);
    git(sb, root, ['reset', '-q', '--hard', start]);
  });

  it('requirements.txt is a list of packages, not a document', () => {
    writeFiles(root, { 'requirements.txt': 'stripe==20.0.0\n', 'notes.txt': 'stripe\n' });
    assert.deepEqual(areas(), ['money: requirements.txt']);
  });

  it('a privacy policy page is not about permissions; a policy class is', () => {
    writeFiles(root, { 'resources/js/Pages/PrivacyPolicy.tsx': 'export const Page = () => <p />;\n', 'resources/views/privacy-policy.blade.php': '<p></p>\n', 'app/PagePolicy.php': '<?php\n' });
    assert.deepEqual(areas(), ['permissions: app/PagePolicy.php']);
  });
});
