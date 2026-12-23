// The design gate: a change people can see reaches a builder only through the UI designer (design.md with every
// required section, desktop and phone mockups) and the design critic's PASS; a new page also needs the human's GD.
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { checkDesign, decide, listApprovals, loadContext, loadFeature, requestApproval } from '@deir/core';
import { deir, DESIGN_MD, designFiles, hook, initProject, sandbox, writeFiles, type Sandbox } from './helpers.js';

describe('design gate', () => {
  let sb: Sandbox;
  let repo: string;
  const run = (args: string[]) => deir(sb, args, { cwd: repo });
  before(() => {
    sb = sandbox();
    repo = initProject(sb);
  });
  after(() => sb.cleanup());

  it('checks design.md sections, one mockup per view and the critic verdict', () => {
    const cases: [string, Record<string, string | null>, RegExp | null][] = [
      ['complete', {}, null],
      ['no motion section', { 'design.md': DESIGN_MD.replace('## Motion\nSee the mockups.\n', '') }, /sections: motion/],
      ['an empty heading', { 'design.md': DESIGN_MD.replace('## Spacing\nSee the mockups.\n', '## Spacing\n') }, /sections: spacing/],
      ['no phone mockup', { 'design/checkout-phone.svg': null }, /a phone mockup in design\//],
      ['an empty desktop file', { 'design/checkout-desktop.png': '' }, /a desktop mockup in design\//],
      ['the critic failed it', { 'design-review.md': 'Contrast too low.\nVerdict: FAIL\n' }, /design-review\.md with "Verdict: PASS"/],
    ];
    for (const [i, [name, over, missing]] of cases.entries()) {
      const slug = `case-${i}`;
      writeFiles(repo, designFiles(slug, over));
      const r = checkDesign(repo, slug);
      if (missing) assert.match(r.missing.join('; '), missing, name);
      else assert.deepEqual(r.missing, [], name);
    }
  });

  it('refuses a small UI fix to a builder without the design, and lets a backend fix through', () => {
    assert.equal(run(['feature', 'new', 'Checkout button colour is wrong', '--kind', 'fix', '--affects', 'frontend', '--slug', 'button-colour']).status, 0);
    assert.equal(run(['feature', 'new', 'Invoice total is wrong', '--kind', 'fix', '--affects', 'backend', '--slug', 'invoice-total']).status, 0);
    const refused = run(['handoff', '--feature', 'button-colour', '--from', 'horus', '--to', 'neith']);
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /changes what people see: no builder starts before the design is done/);
    assert.equal(run(['handoff', '--feature', 'invoice-total', '--from', 'horus', '--to', 'ptah']).status, 0, 'no UI, no design step');

    writeFiles(repo, designFiles('button-colour'));
    const ok = run(['handoff', '--feature', 'button-colour', '--from', 'bastet', '--to', 'neith', '--files', 'design-review.md']);
    assert.equal(ok.status, 0, ok.stderr);
    assert.equal(listApprovals(repo).filter((a) => a.feature === 'button-colour').length, 0, 'a small fix needs no GD');
  });

  it('a new page waits for GD, which the human approves in chat', () => {
    const slug = 'pricing-page';
    assert.equal(run(['feature', 'new', 'Pricing page', '--slug', slug]).status, 0);
    const ctx = loadContext(repo);
    for (const kind of ['G1', 'G2'] as const) decide(ctx, requestApproval(repo, { kind, feature: slug, title: kind, requested_by: 'chief-of-staff' }).id, 'approved', 'chat');
    writeFiles(repo, designFiles(slug));
    const refused = run(['handoff', '--feature', slug, '--from', 'imhotep', '--to', 'neith']);
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /gate GD for pricing-page is not approved/);

    assert.equal(run(['approval', 'request', '--kind', 'GD', '--feature', slug, '--title', 'Design for Pricing page']).status, 0);
    assert.equal(loadFeature(repo, slug).gates.GD, 'pending');
    assert.match(hook(sb, 'user-prompt-submit', { prompt: 'موافق على التصميم' }, repo).stdout, /approved/);
    assert.equal(loadFeature(repo, slug).gates.GD, 'approved');
    const ok = run(['handoff', '--feature', slug, '--from', 'imhotep', '--to', 'neith']);
    assert.equal(ok.status, 0, ok.stderr);
  });
});
