// The design gate: a change people can see reaches a UI builder only through the UI designer (design.md with its
// kind of work, desktop and phone pictures) and the design critic; a new page, or a change that reaches further than one
// place, also needs the human's GD.
// Planning and backend work do not wait for it, and the guard keeps the backend builder off UI files meanwhile.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { buildGraph, builtPagesCheck, checkDesign, decide, isUiFile, laneApprovalGates, listApprovals, loadContext, loadFeature, loadLane, requestApproval } from '@deir/core';
import { changeFiles, deir, DESIGN_MD, designFiles, hook, initProject, lookedAt, sandbox, testsFirst, writeFiles, type Sandbox } from './helpers.js';

describe('design gate', () => {
  let sb: Sandbox;
  let repo: string;
  const run = (args: string[]) => deir(sb, args, { cwd: repo });
  before(() => {
    sb = sandbox();
    repo = initProject(sb);
  });
  after(() => sb.cleanup());

  it("checks design.md for its kind of work, the pictures per view and the critic's verdict", () => {
    const old = ['Layouts', 'Type scale', 'Spacing', 'Colour', 'Components', 'Motion', 'RTL'].map((h) => `## ${h}\nSee the board.\n`).join('\n');
    const review = (...lines: string[]) => ({ 'design-review.md': `${lines.join('\n')}\n` });
    const cases: [string, Record<string, string | null>, RegExp | null][] = [
      ['a new product', {}, null],
      ['no kind of work', { 'design.md': DESIGN_MD.replace('Kind: new product\n', '') }, /line "Kind: change \| new page \| new product"/],
      ['no motion section', { 'design.md': DESIGN_MD.replace('## Motion\nSee the pictures.\n', '') }, /sections: motion/],
      ['an empty heading', { 'design.md': DESIGN_MD.replace('## Spacing\nSee the pictures.\n', '## Spacing\n') }, /sections: spacing/],
      ['a change', changeFiles('local'), null],
      ['a change that does not say how far it reaches', { ...changeFiles('local'), 'design.md': changeFiles('')['design.md'] ?? '' }, /line "Reach: local \| page \| shared"/],
      ['a change without the page as it was', { ...changeFiles('local'), 'design/current-checkout-phone.png': null }, /phone picture of the current page/],
      ['a new page without its neighbour', { 'design.md': (changeFiles('local')['design.md'] ?? '').replace('Kind: change\nReach: local', '**Kind:** New page') }, /desktop picture of the current page/],
      ['only pictures that are not the design', { 'design/checkout-phone.png': null, 'design/current-home-phone.png': 'png', 'design/side-home-phone.png': 'png' }, /a phone mockup in design\//],
      ['a page that was never pictured', { 'design/checkout-phone.png': null, 'design/checkout-phone.html': '<p>' }, /a phone mockup in design\//],
      ['an empty desktop file', { 'design/checkout-desktop.png': '' }, /a desktop mockup in design\//],
      ['rejected', review('Looks made by AI.', 'Verdict: REJECTED'), /a design the critic accepts/],
      ['a verdict of another kind', review('Fine.', 'Verdict: PASS'), /ending with "Verdict: ACCEPTED"/],
      ['changes to make', review('# Round 1', 'Verdict: ACCEPTED WITH CHANGES'), /the critic's second look/],
      ['changes left in the last round', review('# Round 1', 'x', '## Round 2', '**Verdict: ACCEPTED WITH CHANGES**'), /the critic's last changes, recorded/],
      ['the last changes made', { ...review('# Round 1', 'x', '## Round 2', 'Verdict: ACCEPTED WITH CHANGES'), 'design.md': `${DESIGN_MD}\nLast changes: made, new pictures taken\n` }, null],
      ['built pages the critic sent back do not reopen the design', review('Verdict: ACCEPTED', '', '## Built pages', 'The button lost its colour.', 'Verdict: REJECTED'), null],
      ['passed before the kind of work was asked for', { 'design.md': old, 'design/checkout-phone.png': null, 'design/board-phone.svg': '<svg/>', ...review('Holds.', 'Verdict: PASS') }, null],
    ];
    for (const [i, [name, over, missing]] of cases.entries()) {
      const slug = `case-${i}`;
      writeFiles(repo, designFiles(slug, over));
      const r = checkDesign(repo, slug);
      if (missing) assert.match(r.missing.join('; '), missing, name);
      else assert.deepEqual(r.missing, [], name);
    }
  });

  it('the human approves a new page and a change that reaches a page or shared parts, in every lane; a local change does not wait', () => {
    const page = { ...changeFiles('page'), 'design.md': (changeFiles('page')['design.md'] ?? '').replace('Kind: change\nReach: page', 'Kind: new page') };
    const cases: [string, 'full' | 'fix' | 'fast', Record<string, string>, boolean][] = [
      ['nothing designed yet, new feature', 'full', {}, true],
      ['nothing designed yet, small fix', 'fix', {}, false],
      ['a local change', 'full', changeFiles('local'), false],
      ['a local change, not reviewed yet', 'full', { 'design.md': changeFiles('local')['design.md'] ?? '' }, false],
      ['a change to the look of the page', 'fix', changeFiles('page'), true],
      ['a change to shared parts', 'fast', changeFiles('shared'), true],
      ['the critic says it reaches further', 'fix', { ...changeFiles('local'), 'design-review.md': 'Reach: shared\nVerdict: ACCEPTED\n' }, true],
      ['the critic does not say', 'fix', { ...changeFiles('local'), 'design-review.md': 'Verdict: ACCEPTED\n' }, true],
      ['no reach', 'fix', { ...changeFiles('local'), 'design.md': 'Kind: change\n' }, true],
      ['a new page in a small fix', 'fix', page, true],
      ['a new page in the fast lane', 'fast', page, true],
    ];
    const { project } = loadContext(repo);
    for (const [i, [name, lane, files, waits]] of cases.entries()) {
      const slug = `reach-${i}`;
      writeFiles(repo, Object.fromEntries(Object.entries(files).map(([f, c]) => [`.deir/features/${slug}/${f}`, c])));
      assert.equal(laneApprovalGates(loadLane(lane), { slug, size: 'small', affects: ['frontend'] }, project).includes('GD'), waits, name);
    }
  });

  it("the critic's verdict on the built pages holds the Definition of Done, not the design", () => {
    const cases: [string, boolean | undefined][] = [['', undefined], ['## Built pages\nAs designed.\nVerdict: ACCEPTED\n', true], ['## Built pages\nVerdict: ACCEPTED WITH CHANGES\n', false]];
    for (const [built, ok] of cases) {
      writeFiles(repo, designFiles('built', { 'design-review.md': `Verdict: ACCEPTED\n\n${built}` }));
      assert.equal(builtPagesCheck(repo, 'built')?.ok, ok, built);
    }
  });

  it('deir gate --design names the design skills the agents work without', () => {
    assert.equal(run(['feature', 'new', 'Without skills', '--slug', 'without-skills']).status, 0);
    writeFiles(repo, designFiles('without-skills'));
    lookedAt(repo, 'without-skills');
    const r = run(['gate', '--design', 'without-skills']);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /NOTE {2}Khepri \(ui-designer\) works without these skills, which are not installed: impeccable/);
    assert.match(r.stdout, /NOTE {2}Bastet \(design-critic\).*: design-critique, accessibility-review/);
    assert.doesNotMatch(r.stdout, /design-look/);
  });

  it('refuses a small UI fix to a UI builder without the design, and lets a backend fix through', () => {
    assert.equal(run(['feature', 'new', 'Checkout button colour is wrong', '--kind', 'fix', '--affects', 'frontend', '--slug', 'button-colour']).status, 0);
    assert.equal(run(['feature', 'new', 'Invoice total is wrong', '--kind', 'fix', '--affects', 'backend', '--slug', 'invoice-total']).status, 0);
    for (const slug of ['button-colour', 'invoice-total']) writeFiles(repo, { [`.deir/features/${slug}/plan.md`]: 'Reproduced: yes\nNo test: one value\n' });
    const refused = run(['handoff', '--feature', 'button-colour', '--from', 'horus', '--to', 'neith']);
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /changes what people see: no UI builder starts before the design is done/);
    assert.equal(run(['handoff', '--feature', 'invoice-total', '--from', 'horus', '--to', 'ptah']).status, 0, 'no UI, no design step');

    writeFiles(repo, designFiles('button-colour', changeFiles('local')));
    lookedAt(repo, 'button-colour');
    const ok = run(['handoff', '--feature', 'button-colour', '--from', 'bastet', '--to', 'neith', '--files', 'design-review.md']);
    assert.equal(ok.status, 0, ok.stderr);
    assert.equal(listApprovals(repo).filter((a) => a.feature === 'button-colour').length, 0, 'a local change needs no GD');
  });

  it('a new page waits for GD, which the human approves in chat', () => {
    const slug = 'pricing-page';
    assert.equal(run(['feature', 'new', 'Pricing page', '--slug', slug]).status, 0);
    const ctx = loadContext(repo);
    for (const kind of ['G1', 'G2'] as const) decide(ctx, requestApproval(repo, { kind, feature: slug, title: kind, requested_by: 'chief-of-staff' }).id, 'approved', 'chat');
    writeFiles(repo, designFiles(slug));
    lookedAt(repo, slug);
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
    lookedAt(repo, slug);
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
    const verdicts = fs.readFileSync(path.join(repo, '.claude', 'skills', 'deir-handoff-bastet', 'SKILL.md'), 'utf8');
    assert.match(verdicts, /"Verdict: ACCEPTED WITH CHANGES"/);
    assert.doesNotMatch(verdicts, /Verdict: PASS/);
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
