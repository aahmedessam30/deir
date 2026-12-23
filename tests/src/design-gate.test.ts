// The design gate: a change people can see reaches a UI builder only through the UI designer (design.md with every
// required section, desktop and phone mockups) and the design critic's PASS; a new page also needs the human's GD.
// Planning and backend work do not wait for it, and the guard keeps the backend builder off UI files meanwhile.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { buildGraph, checkDesign, decide, isUiFile, listApprovals, loadContext, loadFeature, requestApproval } from '@deir/core';
import { deir, DESIGN_MD, designFiles, hook, initProject, sandbox, testsFirst, writeFiles, type Sandbox } from './helpers.js';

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

  it('refuses a small UI fix to a UI builder without the design, and lets a backend fix through', () => {
    assert.equal(run(['feature', 'new', 'Checkout button colour is wrong', '--kind', 'fix', '--affects', 'frontend', '--slug', 'button-colour']).status, 0);
    assert.equal(run(['feature', 'new', 'Invoice total is wrong', '--kind', 'fix', '--affects', 'backend', '--slug', 'invoice-total']).status, 0);
    const refused = run(['handoff', '--feature', 'button-colour', '--from', 'horus', '--to', 'neith']);
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /changes what people see: no UI builder starts before the design is done/);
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
    testsFirst(repo, slug);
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

  it('the plan and the backend go on beside the design; the UI builders and UI files wait', () => {
    const slug = 'booking-page';
    const hand = (from: string, to: string) => run(['handoff', '--feature', slug, '--from', from, '--to', to]);
    const stop = () => String((JSON.parse(hook(sb, 'stop', {}, repo).stdout) as { systemMessage: string }).systemMessage);
    const write = (agent: string, file: string) => hook(sb, 'pre-tool-use', { tool_name: 'Write', tool_input: { file_path: path.join(repo, file) }, agent_type: agent, agent_id: 'a1' }, repo);
    const approve = (kind: 'G1' | 'G2' | 'GD') => decide(loadContext(repo), requestApproval(repo, { kind, feature: slug, title: kind, requested_by: 'chief-of-staff' }).id, 'approved', 'chat');
    assert.equal(run(['feature', 'new', 'Booking page', '--slug', slug]).status, 0);
    assert.match(hand('isis', 'imhotep').stderr, /gate G1 for booking-page is not approved/);
    approve('G1');
    for (const to of ['imhotep', 'khepri']) assert.equal(hand('isis', to).status, 0, `${to} starts once the spec is approved`);
    assert.equal(loadFeature(repo, slug).stage, 'plan', 'design work does not take the item back');

    assert.match(hand('imhotep', 'ptah').stderr, /gate G2 for booking-page is not approved/);
    writeFiles(repo, { [`.deir/features/${slug}/plan.md`]: '# Plan\n' });
    assert.match(stop(), /plan is written and waits for G2.*The design goes on meanwhile/);
    approve('G2');
    testsFirst(repo, slug);
    assert.equal(hand('imhotep', 'ptah').status, 0, 'the backend does not wait for the design');
    const next = () => run(['run', 'next', '--feature', slug]).stdout;
    assert.match(next(), /next backend-builder: .*the UI builders wait for the design: design\.md/);
    assert.notEqual(hand('imhotep', 'neith').status, 0);
    assert.match(run(['feature', 'status', slug]).stdout, /design: not ready, the UI builders wait \(missing: design\.md/);

    const files: [string, string, number][] = [
      ['ptah', 'resources/js/Pages/Booking.tsx', 2],
      ['ptah', 'app/Http/Controllers/BookingController.php', 0],
      ['ptah', 'resources/views/emails/booked.blade.php', 0],
      ['neith', 'resources/js/Pages/Booking.tsx', 0],
    ];
    for (const [agent, file, status] of files) assert.equal(write(agent, file).status, status, `${agent} writes ${file}`);
    assert.match(write('ptah', files[0]![1]).stderr, /is a UI file, and the design of booking-page is not ready/);

    writeFiles(repo, designFiles(slug));
    assert.match(stop(), /design-review is written and waits for GD.*Planning and backend work go on/);
    assert.equal(write('ptah', files[0]![1]).status, 2, 'GD still holds it');
    approve('GD');
    assert.equal(write('ptah', files[0]![1]).status, 0);
    assert.match(next(), /next backend-builder \+ frontend-builder: (?!.*wait)/);
    assert.match(run(['feature', 'status', slug]).stdout, /design: ready/);
  });

  it('the lane graph and the handoff skills show planning beside the design', () => {
    const gates = buildGraph(loadContext(repo), 'booking-page').edges.filter((e) => e.kind === 'gate' && !e.from.startsWith('agent:')).map((e) => `${e.from}>${e.to}`);
    for (const edge of ['gate:G1>agent:architect', 'gate:G2>agent:backend-builder', 'gate:G2>agent:frontend-builder', 'gate:GD>agent:frontend-builder']) assert.ok(gates.includes(edge), edge);
    for (const edge of ['gate:GD>agent:architect', 'gate:GD>agent:backend-builder']) assert.ok(!gates.includes(edge), edge);
    const next = (slug: string) => /Usually the next agent is (.*)/.exec(fs.readFileSync(path.join(repo, '.claude', 'skills', `deir-handoff-${slug}`, 'SKILL.md'), 'utf8'))?.[1] ?? '';
    assert.match(next('isis'), /khepri.* and imhotep/);
    assert.match(next('bastet'), /^neith/);
    assert.match(next('imhotep'), /ptah.* and neith/);
  });

  it('knows a UI file by its name, outside email, docs and test folders', () => {
    const cases: [string, boolean][] = [
      ['src/App.vue', true], ['resources\\views\\home.blade.php', true], ['app/globals.css', true],
      ['app/Models/Booking.php', false], ['src/routes.ts', false], ['docs/api.html', false], ['tests/fixtures/page.html', false],
    ];
    for (const [file, ui] of cases) assert.equal(isUiFile(file), ui, file);
  });
});
