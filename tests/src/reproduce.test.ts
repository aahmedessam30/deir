// The fix lane: nobody writes a test or a fix for a bug that was not seen to happen.
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { createFeature, decide, handoff, listApprovals, loadContext, loadLane, laneApprovalGates, loadFeature, request, runStatus, updateFeature, type ProjectContext } from '@deir/core';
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
