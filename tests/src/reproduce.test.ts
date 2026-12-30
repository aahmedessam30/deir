// The fix lane: nobody writes a test or a fix for a bug that was not seen to happen.
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { checkDod, createFeature, decide, featureWait, handoff, listApprovals, loadContext, loadLane, laneApprovalGates, loadFeature, request, runStatus, updateFeature, type ProjectContext } from '@deir/core';
import { initProject, sandbox, writeFiles, type Sandbox } from './helpers.js';

const AC = '- AC-1: The total no longer counts the discount twice\n';

describe('reproduce before fixing', () => {
  let sb: Sandbox;
  let ctx: ProjectContext;
  let n = 0;
  before(() => {
    sb = sandbox();
    ctx = loadContext(initProject(sb, 'repo', ['--no-githooks']));
  });
  after(() => sb.cleanup());

  const root = () => ctx.project.root;
  function fix(plan: string | null, at = ctx): string {
    const slug = `wrong-total-${(n += 1)}`;
    createFeature(at.project.root, { title: 'Wrong total', slug, kind: 'fix', lane: 'fix', affects: ['backend'] });
    if (plan !== null) writeFiles(at.project.root, { [`.deir/features/${slug}/plan.md`]: `# Plan\nOpen the cart and add a discount.\n${plan}` });
    return slug;
  }
  const give = (slug: string, to: string, at = ctx) => handoff(at, { feature: slug, from: 'architect', to });

  // null: the handoff goes through; else what the refusal says.
  const CASES: { name: string; plan: string | null; toQa: RegExp | null; toBuilder: RegExp | null }[] = [
    { name: 'no plan yet', plan: null, toQa: /does not say whether the bug was reproduced/, toBuilder: /does not say whether/ },
    { name: 'a plan without the line', plan: AC, toQa: /does not say whether/, toBuilder: /does not say whether/ },
    { name: 'reproduced: QA first, the builder after the failing test', plan: `Reproduced: yes\n${AC}`, toQa: null, toBuilder: /the tests come first/ },
    { name: 'reproduced, with neither criteria nor a reason', plan: 'Reproduced: yes\n', toQa: /no criteria for a failing test/, toBuilder: /no criteria/ },
    { name: 'no sensible test, with the reason', plan: '**Reproduced:** yes\nNo test: a typo in one word\n', toQa: null, toBuilder: null },
    { name: 'not reproduced', plan: `Reproduced: no\n${AC}`, toQa: /gate G2 .*nobody fixes a guess/, toBuilder: /gate G2 .*nobody fixes a guess/ },
  ];
  for (const c of CASES) {
    it(c.name, () => {
      const slug = fix(c.plan);
      for (const [to, refused] of [['qa-tester', c.toQa], ['backend-builder', c.toBuilder]] as const) {
        if (refused) assert.throws(() => give(slug, to), refused, to);
        else assert.doesNotThrow(() => give(slug, to), to);
      }
    });
  }

  it('not reproduced: the request says so first, and the approval of a small fix lets the work go on', () => {
    const slug = fix('Reproduced: no\nNo test: the bug was not seen\n');
    assert.deepEqual(laneApprovalGates(loadLane('fix'), loadFeature(root(), slug), ctx.project), ['G2']);
    const asked = request(ctx, { kind: 'G2', feature: slug, title: 'Plan for the wrong total', requested_by: 'chief-of-staff' });
    assert.equal(asked.title, 'Not reproduced: Plan for the wrong total');
    decide(ctx, asked.id, 'approved', 'chat');
    assert.equal(listApprovals(root(), { feature: slug, status: 'pending' }).length, 0);
    assert.doesNotThrow(() => give(slug, 'backend-builder'));
  });

  it('an approval given before plan.md said "no" is no yes to go on without seeing the bug', () => {
    const no = 'Reproduced: no\nNo test: the bug was not seen\n';
    const g2 = (slug: string) => request(ctx, { kind: 'G2', feature: slug, title: 'Plan', requested_by: 'chief-of-staff' });
    const dod = (slug: string) => checkDod(ctx.project, slug).lines.find((l) => l.text.startsWith('approval G2'))?.ok;
    for (const size of ['small', 'large'] as const) {
      const slug = fix('Reproduced: yes\nNo test: a word\n');
      updateFeature(root(), slug, (s) => void (s.size = size));
      decide(ctx, g2(slug).id, 'approved', 'chat');
      assert.doesNotThrow(() => give(slug, 'qa-tester'), size);
      writeFiles(root(), { [`.deir/features/${slug}/plan.md`]: no });
      assert.throws(() => give(slug, 'backend-builder'), /gate G2 .*nobody fixes a guess/, size);
      assert.equal(dod(slug), false, size);
      const wait = featureWait(root(), loadFeature(root(), slug));
      assert.deepEqual(wait?.kind === 'gate' && wait.gates.map((g) => [g.gate, g.requested]), [['G2', false]], size);
      const again = g2(slug);
      assert.match(again.title, /^Not reproduced: /);
      decide(ctx, again.id, 'approved', 'chat');
      assert.doesNotThrow(() => give(slug, 'backend-builder'), size);
      assert.equal(dod(slug), true, size);
    }

    const slug = fix('Reproduced: yes\nNo test: a word\n');
    const old = g2(slug);
    writeFiles(root(), { [`.deir/features/${slug}/plan.md`]: no });
    const asked = g2(slug);
    assert.deepEqual([/^Not reproduced: /.test(asked.title), listApprovals(root(), { feature: slug }).map((a) => a.status)], [true, ['withdrawn', 'pending']]);
    assert.notEqual(asked.id, old.id);
    assert.equal(g2(slug).id, asked.id, 'asking twice is one request');
  });

  it('a fix opened before this keeps the checks it started with', () => {
    const slug = fix(null);
    updateFeature(root(), slug, (s) => void delete s.rules);
    assert.doesNotThrow(() => give(slug, 'backend-builder'));
  });

  it('the runner sends a fix with no "Reproduced:" line to the architect, not to QA', () => {
    assert.deepEqual(runStatus(ctx.project, fix(AC)).next.who, ['architect']);
  });

  it("a project with its own flow gets a note, and the work goes on", () => {
    const own = loadContext(initProject(sb, 'own-flow', ['--no-githooks']));
    writeFiles(own.project.root, { '.deir/flow.md': '# How we work\n' });
    assert.doesNotThrow(() => give(fix(null, own), 'backend-builder', own));
  });
});
