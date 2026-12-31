// Lanes per work item: the classifier (English and Egyptian Arabic), overrides, allowed lanes, and the
// fix and docs lanes' gates and Definition of Done.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { classifyRequest, decide, laneApprovalGates, listApprovals, loadContext, loadFeature, loadLane, loadProject, parseKindOverride, parseLanes, requestApproval } from '@deir/core';
import { deir, git, hook, initProject, sandbox, startWork, writeFiles, type Sandbox } from './helpers.js';

describe('classifier', () => {
  const cases: [string, string][] = [
    ['Add a contact form with a WhatsApp button', 'feature'],
    ['Fix the login redirect', 'fix'],
    ['Checkout crashes on Safari', 'fix'],
    ['There is a bug in the invoice total', 'fix'],
    ['فيه مشكلة في صفحة الدفع', 'fix'],
    ['صلّح زرار الواتساب', 'fix'],
    ['الفورم باظ بعد آخر تحديث', 'fix'],
    ['Update the README with the new setup steps', 'docs'],
    ['عايزين توثيق للـ API', 'docs'],
    ['New design for the home page', 'design'],
    ['عايز تصميم جديد للهوم', 'design'],
    ['اعمل صفحة البروفايل', 'feature'],
  ];
  it('classifies requests in English and Egyptian Arabic; an explicit override wins over keywords', () => {
    for (const [text, kind] of cases) assert.equal(classifyRequest(text).kind, kind, text);
    assert.equal(parseKindOverride('make it a fix'), 'fix');
    assert.equal(parseKindOverride('no, treat it as a feature'), 'feature');
    assert.equal(parseKindOverride('خليها fix'), 'fix');
    assert.equal(parseKindOverride('خليها فيكس'), 'fix');
    assert.equal(parseKindOverride('لا خليها design'), 'design');
    assert.equal(parseKindOverride('make the button bigger'), null);
    const c = classifyRequest('Fix the docs typo, make it docs');
    assert.deepEqual([c.kind, c.source], ['docs', 'override']);
  });

  it('reads an old project.yaml with a single lane as the feature lane; the fix lane has no G1, and G2 only for a large item', () => {
    const lanes = parseLanes(undefined, 'fast');
    assert.equal(lanes.default_for.feature, 'fast');
    assert.equal(lanes.default_for.fix, 'fix');
    assert.ok(lanes.allowed.includes('fast') && lanes.allowed.includes('release'));
    const fix = loadLane('fix');
    assert.deepEqual(laneApprovalGates(fix, { size: 'small' }), []);
    assert.deepEqual(laneApprovalGates(fix, { size: 'large' }), ['G2', 'GD']);
    assert.deepEqual(laneApprovalGates(loadLane('docs')), []);
  });
});

describe('work items on a project', () => {
  let sb: Sandbox;
  let repo: string;
  before(() => {
    sb = sandbox();
    repo = initProject(sb);
  });
  after(() => sb.cleanup());

  it('init writes lanes per item into project.yaml, and the orchestration skill tells Horus to classify, say the lane, and accept overrides', () => {
    const p = loadProject(repo);
    assert.deepEqual(p.lanes.allowed, ['full', 'fix', 'docs', 'design', 'release']);
    assert.deepEqual(p.lanes.default_for, { feature: 'full', fix: 'fix', docs: 'docs', design: 'design' });
    assert.match(fs.readFileSync(path.join(repo, '.deir', 'project.yaml'), 'utf8'), /default_for:/);
    const skill = fs.readFileSync(path.join(repo, '.claude', 'skills', 'deir-feature-flow', 'SKILL.md'), 'utf8');
    assert.match(skill, /Classify every request, say the lane, let the human override/);
    assert.match(skill, /### fix lane \(fix\)/);
    assert.match(skill, /### docs lane \(docs\)/);
    assert.match(skill, /G2 \(a large item, or a bug that was not reproduced\)/);
  });

  it('feature new classifies the title and picks the lane; --kind overrides; a lane the project does not allow or an unknown kind is refused', () => {
    const r = deir(sb, ['feature', 'new', 'Login page crashes on submit', '--affects', 'backend'], { cwd: repo });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /fix login-page-crashes-on-submit created \(lane fix/);
    assert.match(r.stdout, /Treating this as a fix/);
    const f = loadFeature(repo, 'login-page-crashes-on-submit');
    assert.deepEqual([f.kind, f.lane, f.size, f.affects], ['fix', 'fix', 'small', ['backend']]);
    const d = deir(sb, ['feature', 'new', 'Fix the README typo', '--kind', 'docs', '--slug', 'readme-typo'], { cwd: repo });
    assert.equal(d.status, 0, d.stderr);
    assert.deepEqual([loadFeature(repo, 'readme-typo').kind, loadFeature(repo, 'readme-typo').lane], ['docs', 'docs']);
    assert.match(deir(sb, ['feature', 'classify', 'عايز تصميم للصفحة'], { cwd: repo }).stdout, /design.*lane design/);

    const notAllowed = deir(sb, ['feature', 'new', 'Quick change', '--lane', 'fast'], { cwd: repo });
    assert.equal(notAllowed.status, 64);
    assert.match(notAllowed.stderr, /lane "fast" is not allowed in project willow-studio/);
    assert.equal(deir(sb, ['feature', 'new', 'X', '--kind', 'chore'], { cwd: repo }).status, 64);
  });

  it('the hook records "خليها fix" on the open item and hints the lane for /feature', () => {
    deir(sb, ['feature', 'new', 'Add a newsletter signup', '--slug', 'newsletter'], { cwd: repo });
    assert.equal(loadFeature(repo, 'newsletter').kind, 'feature');
    const r = hook(sb, 'user-prompt-submit', { prompt: 'لا خليها fix' }, repo);
    assert.match(r.stdout, /newsletter is now a fix on lane fix/);
    assert.deepEqual([loadFeature(repo, 'newsletter').kind, loadFeature(repo, 'newsletter').lane], ['fix', 'fix']);
    const hint = hook(sb, 'user-prompt-submit', { prompt: '/feature the cart total is wrong, مشكلة في الحساب' }, repo);
    assert.match(hint.stdout, /Treating this as a fix/);
  });

  it('fix lane: a small fix builds without any gate and its DoD needs review, qa (affected layer only), security, no docs; a large fix needs G2 first', () => {
    const slug = 'login-page-crashes-on-submit';
    startWork(sb, repo, slug);
    const plan = 'Submit the empty form: it crashes.\nReproduced: yes\nNo test: only a label\n';
    writeFiles(repo, { [`.deir/features/${slug}/plan.md`]: plan, '.deir/features/double-charge/plan.md': plan });
    const h = deir(sb, ['handoff', '--feature', slug, '--from', 'imhotep', '--to', 'ptah'], { cwd: repo });
    assert.equal(h.status, 0, h.stderr);
    const dir = `.deir/features/${slug}`;
    const code = /\(code [0-9a-f]{12}\)/.exec(deir(sb, ['feature', 'base', slug], { cwd: repo }).stdout)?.[0];
    writeFiles(repo, {
      [`${dir}/review.md`]: 'ok\nVerdict: PASS\n',
      [`${dir}/security.md`]: `Full review: app/${slug}.php and its route ${code}.\nNo findings.\nVerdict: PASS\n`,
      [`${dir}/qa.md`]: '## Test evidence\n| suite | command | result |\n| --- | --- | --- |\n| backend | php artisan test | PASS (1 passed) |\n\nVerdict: PASS\n',
    });
    const r = deir(sb, ['gate', '--feature', slug, '--json'], { cwd: repo });
    assert.equal(r.status, 0, r.stdout);

    // Its work stays on its own branch: the next items do not carry it.
    git(sb, repo, ['add', 'app']);
    git(sb, repo, ['commit', '-q', '--no-verify', '-m', 'fix the login page']);
    git(sb, repo, ['switch', '-q', 'main']);

    // a large fix needs G2 before the build
    deir(sb, ['feature', 'new', 'Payments double charge bug', '--size', 'large', '--affects', 'backend', '--slug', 'double-charge'], { cwd: repo });
    const large = deir(sb, ['handoff', '--feature', 'double-charge', '--from', 'imhotep', '--to', 'ptah'], { cwd: repo });
    assert.equal(large.status, 1);
    assert.match(large.stderr, /gate G2 for double-charge is not approved/);
    const ctx = loadContext(repo);
    const a = requestApproval(repo, { kind: 'G2', feature: 'double-charge', title: 'plan', requested_by: 'chief-of-staff' });
    decide(ctx, a.id, 'approved', 'chat');
    assert.equal(deir(sb, ['handoff', '--feature', 'double-charge', '--from', 'imhotep', '--to', 'ptah'], { cwd: repo }).status, 0);
    assert.equal(listApprovals(repo).filter((x) => x.kind === 'G1' && x.feature === 'double-charge').length, 0);
  });

  it('docs lane: DoD needs only review.md and docs.md', () => {
    const dir = '.deir/features/readme-typo';
    startWork(sb, repo, 'readme-typo');
    let r = deir(sb, ['gate', '--feature', 'readme-typo', '--json'], { cwd: repo });
    assert.equal(r.status, 1);
    const missing = (JSON.parse(r.stdout) as { missing: string[] }).missing;
    assert.deepEqual(missing.sort(), ['docs.md', 'review.md']);
    writeFiles(repo, { [`${dir}/review.md`]: 'Matches the code.\nVerdict: PASS\n', [`${dir}/docs.md`]: 'Docs updated: README.md\n' });
    r = deir(sb, ['gate', '--feature', 'readme-typo'], { cwd: repo });
    assert.equal(r.status, 0, r.stdout);
  });
});
