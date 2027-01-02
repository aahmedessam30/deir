// The sizes of a design's text, measured from the rendered page ("deir shot"): what is too large or too small for its kind
// of page, in Latin and Arabic, and when the project's own rules, its current pages or the owner decide instead.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import { allowTypeLimit, createFeature, decide, designTypeCheck, findBrowser, listApprovals, loadContext, loadProject, measurePage, recordType, request, requestApproval, shoot, typeProblems, updateFeature, type PageBox, type TypeFacts, type TypeSubject } from '@deir/core';
import { deir, git, hook, initProject, sandbox, writeFiles, type Sandbox } from './helpers.js';

const SITE: TypeSubject = { page: 'marketing' };
const LONG = 'We bake every loaf by hand before the town wakes up, and we have done so since the first oven was built here.';
const AR = 'نخبز كل رغيف بأيدينا قبل أن تستيقظ المدينة، ونفعل ذلك منذ بني أول فرن في هذا المكان قبل سنوات طويلة.';

const box = (over: Partial<PageBox>): PageBox => ({ kind: 'text', text: LONG, size: 16, width: 0.5, line: 1.6, lines: 2, x1: 100, x2: 900, y1: 0, y2: 50, ...over });
const heading = (text: string, size: number, y: number, over: Partial<PageBox> = {}) => box({ heading: true, text, size, line: 1.1, lines: 1, y1: y, y2: y + size, ...over });
/** A calm page: a main heading, text, a section heading with more room above than below, text. */
const page = (over: { main?: Partial<PageBox>; section?: Partial<PageBox>; body?: Partial<PageBox>; rest?: PageBox[]; height?: number } = {}) =>
  measurePage({
    screen: 900,
    height: over.height ?? 4000,
    boxes: [
      heading('Bread by seven', 64, 120, over.main),
      box({ y1: 220, y2: 270, ...over.body }),
      heading('Come and see us', 40, 1000, over.section),
      box({ y1: 1060, y2: 1110, ...over.body }),
      ...(over.rest ?? []),
    ],
  });
const broken = (facts: TypeFacts, view: 'desktop' | 'phone' = 'desktop', subject = SITE) => typeProblems(facts, view, subject).filter((p) => !p.warning).map((p) => p.limit);

describe('the size of text in a new website', () => {
  it('a calm page passes, in Latin and in Arabic', () => {
    assert.deepEqual(typeProblems(page(), 'desktop', SITE), []);
    assert.deepEqual(typeProblems(page({ main: { text: 'خبز قبل السابعة', size: 64 }, section: { text: 'زورونا' }, body: { text: AR, line: 1.5 } }), 'desktop', SITE), []);
  });

  it('each limit names what broke it, and by how much', () => {
    const cases: [string, TypeFacts, 'desktop' | 'phone', string[]][] = [
      ['a Latin heading over 72', page({ main: { size: 80 } }), 'desktop', ['heading']],
      ['72 itself', page({ main: { size: 72 } }), 'desktop', []],
      ['a wide face counts as bigger', page({ main: { size: 68, width: 0.68 } }), 'desktop', ['heading']],
      ['46 on a phone', page({ main: { size: 46 }, section: { size: 28 } }), 'phone', ['heading']],
      ['an Arabic heading has the same limit', page({ main: { text: 'خبز قبل السابعة', size: 74 } }), 'desktop', ['heading']],
      ['42 on a phone', page({ main: { text: 'خبز قبل السابعة', size: 42 }, section: { size: 30 } }), 'phone', []],
      ['headings may be tight', page({ main: { line: 0.95, lines: 2 }, section: { line: 1 } }), 'desktop', []],
      ['a section as loud as the opening', page({ section: { size: 60 } }), 'desktop', ['section']],
      ['small body text', page({ body: { size: 14 } }), 'desktop', ['body']],
      ['tight Latin lines', page({ body: { line: 1.3 } }), 'desktop', ['line']],
      ['Arabic needs more', page({ body: { text: AR, line: 1.45 } }), 'desktop', ['line']],
    ];
    for (const [what, facts, view, limits] of cases) assert.deepEqual(broken(facts, view), limits, what);
    assert.match(typeProblems(page({ main: { size: 80 } }), 'desktop', SITE)[0]!.text, /"Bread by seven".*80 px.*72 px/);
  });

  it('a heading sits closer to its own text than to the text before it', () => {
    const at = (y1: number, y2: number, more: PageBox[] = []) => measurePage({ screen: 900, height: 3000, boxes: [
      heading('Bread by seven', 64, 120), box({ y1: 300, y2: 400 }), heading('Come and see us', 40, 0, { y1, y2 }), box({ y1: 560, y2: 660 }), ...more,
    ] });
    assert.deepEqual(broken(at(460, 500)), ['space'], '60 above, 60 below');
    assert.deepEqual(broken(at(500, 540)), [], '100 above, 20 below');
    assert.deepEqual(broken(at(460, 500, [box({ x1: 950, x2: 1300, y1: 460, y2: 640 })])), [], 'something beside it: another layout');
    const card: PageBox = box({ kind: 'panel', text: '', y1: 560, y2: 800 });
    assert.deepEqual(broken(measurePage({ screen: 900, height: 3000, boxes: [
      heading('Bread by seven', 64, 120), box({ y1: 300, y2: 400 }), heading('Come and see us', 40, 480, { y2: 520 }), card, box({ x1: 140, y1: 600, y2: 700 }),
    ] })), [], 'up to the edge of the card below, not to the text inside it');
    const label = measurePage({ screen: 900, height: 3000, boxes: [
      heading('Bread by seven', 64, 120), box({ y1: 300, y2: 400 }), box({ text: 'Visit', lines: 1, size: 14, y1: 480, y2: 496 }), heading('Come and see us', 40, 504), box({ y1: 560, y2: 660 }),
    ] });
    assert.deepEqual(broken(label), [], 'a small label above belongs to the heading');
  });

  it('a page of loud headings is a warning only', () => {
    const loud = page({ height: 2000, rest: [1400, 1600].map((y) => heading('Again', 48, y, { y2: y + 100 })) });
    assert.deepEqual(typeProblems(loud, 'desktop', SITE).map((p) => [p.limit, p.warning]), [['share', true]]);
  });

  it('numbers alone and large text that is no heading tag', () => {
    assert.deepEqual(broken(page({ rest: [box({ text: '07:00', size: 200, lines: 1, y1: 2000, y2: 2200 })] })), [], 'a number may be a picture');
    assert.deepEqual(broken(page({ rest: ['٣٢ رغيفًا', '120 loaves'].map((text) => box({ text, size: 90, lines: 1, y1: 2000, y2: 2090 })) })), [], 'an amount with its unit too');
    assert.deepEqual(broken(page({ rest: [box({ text: 'Warm bread', size: 120, lines: 1, y1: 2000, y2: 2120 })] })), ['heading', 'section'], 'a div is no way around');
  });

  it('side pages are not loud pages: an open menu, a board of states', () => {
    const links = ['Bread', 'Cakes', 'Visit'].map((text, i) => box({ text, size: 34, lines: 1, aside: true, y1: 100 + i * 70, y2: 140 + i * 70 }));
    assert.deepEqual(typeProblems(measurePage({ screen: 844, height: 844, boxes: [...links, box({ y1: 600, y2: 640 })] }), 'phone', SITE), [], 'large links of a menu');
    assert.deepEqual(broken(page({ main: { size: 32 }, section: { size: 28 } })), [], 'a later heading of 28 px is calm beside any main one');
    assert.deepEqual(broken(page({ main: { size: 60 }, section: { size: 48 } })), [], '80% of the main one is the most');
    assert.deepEqual(broken(page({ main: { size: 60 }, section: { size: 49 } })), ['section']);
    assert.deepEqual(broken(page({ main: { size: 36 }, section: { size: 30 } })), ['section']);
  });

  it('every kind of page has its own limits', () => {
    const kinds: [TypeSubject['page'], 'desktop' | 'phone', number, number][] = [
      ['marketing', 'desktop', 72, 16], ['marketing', 'phone', 42, 16], ['content', 'desktop', 48, 16], ['content', 'phone', 34, 16],
      ['app', 'desktop', 32, 14], ['app', 'phone', 28, 14], ['mobile app', 'phone', 34, 16],
    ];
    for (const [kind, view, most, body] of kinds) {
      const at = (size: number, text: number) => broken(page({ main: { size }, section: { size: 20 }, body: { size: text } }), view, { page: kind });
      assert.deepEqual(at(most, body), [], `${kind} on a ${view}`);
      assert.deepEqual(at(most + 1, body - 1), ['heading', 'body'], `${kind} on a ${view}, one over`);
    }
    const close = page({ main: { size: 48 }, section: { size: 40 } });
    assert.deepEqual(broken(close, 'desktop', { page: 'content' }), [], '40 on 48 is fine on a content page');
    assert.deepEqual(broken(close), ['section'], 'and too close on a marketing page');
    const tight = [heading('Orders', 24, 10), box({ y1: 60, y2: 100 }), heading('Late', 20, 110), box({ y1: 140, y2: 180 })];
    assert.deepEqual(broken(measurePage({ screen: 900, height: 900, boxes: tight }), 'desktop', { page: 'app' }), [], 'an app may be dense');
  });

  it('on a phone: Arabic under 16 in a web app is a note, and a field to type in is 16 on every page', () => {
    const app = (facts: TypeFacts, view: 'desktop' | 'phone' = 'phone') => typeProblems(facts, view, { page: 'app' }).filter((p) => p.limit === 'body').map((p) => Boolean(p.warning));
    const body = (text: string, size: number) => page({ main: { size: 24 }, section: { size: 20 }, body: { text, size } });
    assert.deepEqual([app(body(LONG, 14)), app(body(AR, 16)), app(body(AR, 14)), app(body(AR, 13))], [[], [], [true], [false]]);
    assert.deepEqual(app(body(AR, 14), 'desktop'), [], 'not on a desktop');
    const field = (size: number): TypeFacts => ({ ...body(LONG, 14), field: { size, text: 'Your name' } });
    assert.deepEqual([app(field(16)), app(field(14)), app(field(14), 'desktop')], [[], [false], []]);
    const site = (kind: TypeSubject['page'], size: number, view: 'desktop' | 'phone') => broken({ ...page({ main: { size: 30 }, section: { size: 20 } }), field: { size, text: 'Your name' } }, view, { page: kind });
    for (const kind of ['marketing', 'content', 'mobile app'] as const) assert.deepEqual([site(kind, 14, 'phone'), site(kind, 16, 'phone'), site(kind, 14, 'desktop')], [['body'], [], []], kind);
    assert.match(typeProblems(field(14), 'phone', { page: 'app' }).at(-1)!.text, /field "Your name" is 14 px.*16 px.*zoom/);
  });

  it('small print and large text may have tighter lines in Latin, not in Arabic', () => {
    const lines = (size: number, line: number, text = LONG) => broken(page({ rest: [box({ text, size, line, y1: 2000, y2: 2040 })] }));
    assert.deepEqual([lines(12, 1.33), lines(19, 1.32), lines(18, 1.3)], [[], [], []]);
    assert.deepEqual([lines(12, 1.2), lines(13, 1.33), lines(17, 1.33), lines(19, 1.2)], [['line'], ['line'], ['line'], ['line']]);
    assert.deepEqual([lines(12, 1.4, AR), lines(19, 1.4, AR)], [['line'], ['line']]);
    const both = page({ rest: [box({ size: 12, line: 1.31, y1: 2000, y2: 2040 }), box({ size: 16, line: 1.35, y1: 2100, y2: 2140 })] });
    assert.deepEqual(broken(both), ['line'], 'small print that is fine hides no body text that is not');
  });

  it('on a content page the space above a heading is a note', () => {
    const even = measurePage({ screen: 900, height: 3000, boxes: [heading('Bread', 40, 120), box({ y1: 300, y2: 400 }), heading('Flour', 24, 420), box({ y1: 464, y2: 560 })] });
    assert.deepEqual(typeProblems(even, 'desktop', { page: 'content' }).map((p) => [p.limit, p.warning]), [['space', true]]);
    assert.deepEqual(broken(even), ['space'], 'and a refusal on a marketing page');
  });

  it('a cookie notice above a long menu is not the main heading', () => {
    const facts = measurePage({ screen: 844, height: 6000, boxes: [
      heading('Cookies on this site', 21, 20), box({ y1: 60, y2: 400 }), heading('Style guide', 32, 1150, { title: true }), box({ y1: 1220, y2: 1300 }), heading('A', 27, 1670), box({ y1: 1710, y2: 1800 }),
    ] });
    assert.deepEqual(broken(facts, 'phone', { page: 'content' }), []);
    const small = measurePage({ screen: 900, height: 4000, boxes: [heading('A bakery', 20, 60, { title: true }), heading('Bread by seven', 64, 120), heading('Visit', 48, 2000)] });
    assert.equal(small.section?.part, 0.75, 'a small title above the large one does not lead');
  });

  it('the last item of a list is not a label of the heading after it', () => {
    const facts = measurePage({ screen: 900, height: 3000, boxes: [
      heading('Bread', 40, 120), ...['white', 'brown', 'rye'].map((text, i) => box({ text, lines: 1, y1: 300 + i * 27, y2: 325 + i * 27 })), heading('Flour', 24, 399), box({ y1: 438, y2: 520 }),
    ] });
    assert.deepEqual([facts.space?.above, facts.space?.below], [20, 15], 'the space up to the list, not inside it');
  });

  it('a heading smaller than usual is a note, and never more', () => {
    const calm = typeProblems(page({ main: { size: 40 }, section: { size: 28 } }), 'desktop', SITE);
    assert.deepEqual(calm.map((p) => [p.limit, p.warning]), [['heading', true]]);
    assert.match(calm[0]!.text, /40 px.*56 to 72 px/);
  });

  it('a page of an existing product is held against its current pages, never against the limits alone', () => {
    const now = page({ main: { size: 96 }, body: { size: 15, line: 1.35 } });
    const existing = (current: TypeFacts | null): TypeSubject => ({ page: 'marketing', current });
    assert.deepEqual(broken(now, 'desktop', existing(now)), [], 'the same sizes as today');
    assert.deepEqual(broken(page({ main: { size: 110 } }), 'desktop', existing(now)), ['heading'], 'larger than today and over the limit');
    assert.deepEqual(broken(page({ main: { size: 70 } }), 'desktop', existing(page({ main: { size: 40 }, section: { size: 30 } }))), [], 'larger than today but within the limit');
    assert.deepEqual(broken(page({ main: { size: 90 }, body: { line: 1.3 } }), 'desktop', existing(page({ main: { text: 'خبز قبل السابعة', size: 96 }, body: { text: AR, line: 1.3 } }))), [], 'the sizes the site has in its other language');
    assert.deepEqual(broken(now, 'desktop', existing(null)), ['heading', 'body', 'line'], 'nothing measured to compare with: the limits');
    const pale = (worse: number) => ({ ...page(), faults: [{ limit: 'contrast' as const, text: 'pale', worse }] });
    assert.deepEqual(broken(pale(17), 'desktop', existing(pale(17))), [], 'the grey the site has today');
    assert.deepEqual(broken(pale(18), 'desktop', existing(pale(17))), ['contrast'], 'paler than today');
  });
});

describe('the measurement of an item', () => {
  let sb: Sandbox;
  let repo: string;
  let slug = '';
  let n = 0;
  const files = (all: Record<string, string>) => writeFiles(repo, Object.fromEntries(Object.entries(all).map(([f, c]) => [`.deir/features/${slug}/${f}`, c])));
  const at = (f: string) => path.join(repo, '.deir', 'features', slug, ...f.split('/'));
  const draw = (facts: TypeFacts, kind = 'new product', name = 'home') => {
    files({ 'design.md': `Kind: ${kind}\nSurface: website\nPage: marketing\n`, [`design/${name}.html`]: `<p>${name}</p>`, [`design/${name}-desktop.png`]: name, [`design/${name}-phone.png`]: name });
    for (const view of ['desktop', 'phone'] as const) recordType(at(`design/${name}-${view}.png`), view, facts, at(`design/${name}.html`));
  };
  const check = () => designTypeCheck(loadProject(repo), slug);
  const handoff = () => deir(sb, ['handoff', '--feature', slug, '--from', 'khepri', '--to', 'bastet'], { cwd: repo });
  const small = (over: Parameters<typeof page>[0] = {}) => page({ main: { size: 38 }, section: { size: 26 }, ...over });
  /** The one question about the limits, as deir names its command. */
  const askSite = () => request(loadContext(repo), { kind: 'other', feature: slug, ref: 'existing-site', title: 'The about page has larger headings', requested_by: 'chief-of-staff' });
  const askRules = (file: string) => request(loadContext(repo), { kind: 'other', feature: slug, ref: file, title: 'Our rules', requested_by: 'chief-of-staff' });
  /** The product's page as it is now, measured on these screens. */
  const today = (views: readonly ('desktop' | 'phone')[], size = 100) => {
    for (const view of views) {
      files({ [`design/current-home-${view}.png`]: 'now' });
      recordType(at(`design/current-home-${view}.png`), view, small({ main: { size } }));
    }
  };

  before(() => {
    sb = sandbox();
    repo = initProject(sb);
  });
  beforeEach(() => {
    slug = `type-${++n}`;
    createFeature(repo, { title: 'Bakery site', kind: 'design', lane: 'design', slug });
    decide(loadContext(repo), requestApproval(repo, { kind: 'G1', feature: slug, title: 'Spec', requested_by: 'chief-of-staff' }).id, 'approved', 'chat');
  });
  after(() => sb.cleanup());

  it('the critic does not get a design that breaks a limit; the corrected one goes on', () => {
    draw(small({ main: { size: 80 } }));
    const refused = handoff();
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /home-desktop\.png.*80 px/);
    draw(small());
    assert.deepEqual(check().missing, []);
    assert.equal(handoff().status, 0);
  });

  it('work that was open before the rule goes on without it', () => {
    updateFeature(repo, slug, (s) => void (s.rules = 1));
    draw(small({ main: { size: 80 } }));
    assert.equal(handoff().status, 0);
  });

  it('a page changed after its pictures, or pictured another way, is measured again', { skip: !findBrowser() }, () => {
    draw(small());
    files({ 'design/home.html': '<p>later</p>' });
    assert.match(check().missing.join(), /design\/home\.html.*deir shot/);
    draw(small());
    files({ 'design/home-desktop.png': 'from another tool' });
    assert.match(check().missing.join(), /desktop.*deir shot/);
  });

  it('pictures from a design tool have no page to measure: said, not refused', () => {
    files({ 'design.md': 'Kind: new product\nSurface: website\nPage: marketing\n', 'design/home-desktop.png': 'a', 'design/home-phone.png': 'a' });
    assert.deepEqual(check().missing, []);
    assert.match(check().notes.join(), /not measured/);
  });

  it('a new page says what kind it is before the critic gets it', () => {
    draw(small());
    files({ 'design.md': 'Kind: new product\nSurface: website\n' });
    assert.match(check().missing.join(), /line "Page: marketing \| content \| app \| mobile app"/);
    assert.match(handoff().stderr, /Page: marketing/);
  });

  it('the rest that is measured holds whatever the type rules say, and the critic is told what was not measured', () => {
    draw({ ...small({ main: { size: 110 } }), faults: [{ limit: 'contrast', text: '"Bread" is pale', worse: 18 }, { limit: 'target', text: 'small', worse: 0, note: true }], unsure: ['On a picture'] });
    files({ 'brand.md': '## Type\nPage headings are 110px\n' });
    decide(loadContext(repo), request(loadContext(repo), { kind: 'other', feature: slug, ref: `.deir/features/${slug}/brand.md`, title: 'The brand', requested_by: 'chief-of-staff' }).id, 'approved', 'chat');
    assert.deepEqual(check().missing, ['home-desktop.png: "Bread" is pale', 'home-phone.png: "Bread" is pale']);
    assert.match(check().notes.join(), /small \(a note only\).*"On a picture" cannot be measured/);
    allowTypeLimit(loadProject(repo), 'contrast', 'The brand grey', 'me');
    assert.deepEqual(check().missing, []);
    allowTypeLimit(loadProject(repo), 'contrast', null, 'me');
  });

  /** A new item, started with the repo as it is now. */
  const start = () => {
    slug = `type-${++n}`;
    createFeature(repo, { title: 'Bakery site', kind: 'design', lane: 'design', slug });
    draw(small({ main: { size: 110 } }));
  };
  const RULES = '# Type\n- Page headings are 110px on every screen, because the brand is loud.\n';
  const wins = () => check().missing.length === 0 && /has the project's own type rules/.test(check().notes.join());

  for (const file of ['.deir/design-notes.md', 'DESIGN.md', 'design-system.md', 'brand.md', 'docs/design-system.md', 'docs/design.md', 'docs/brand.md', "the item's brand.md", 'a file design.md names', "another item's brand.md"]) {
    it(`type rules do not count without the owner's yes: ${file}`, () => {
      draw(small({ main: { size: 110 } }));
      const named = file === 'a file design.md names' ? 'docs/type.md' : file.startsWith('another') ? '.deir/features/other/brand.md' : null;
      const at = named ?? (file.startsWith('the item') ? `.deir/features/${slug}/brand.md` : file);
      writeFiles(repo, { [at]: RULES });
      if (named) fs.appendFileSync(path.join(repo, '.deir', 'features', slug, 'design.md'), `Type rules: ${named}\n`);
      git(sb, repo, ['add', '-f', at]);
      try {
        assert.equal(check().missing.length, 2, 'the limit holds');
        assert.match(handoff().stderr, new RegExp(`owner.*${at.replace(/\./g, '\\.')}.*deir approval request --kind other --ref size-limits --feature ${slug}`));
      } finally {
        git(sb, repo, ['rm', '-q', '-f', at]);
      }
    });
  }

  /** The owner's yes to the type rules in a file, as they are now. */
  const approve = (file: string) => decide(loadContext(repo), request(loadContext(repo), { kind: 'other', feature: slug, ref: file, title: 'Our rules', requested_by: 'chief-of-staff' }).id, 'approved', 'chat');

  it("the project's own rules win, whatever the sizes, once the owner approved them, and for the items after that", () => {
    writeFiles(repo, { 'DESIGN.md': RULES, 'docs/type.md': RULES });
    git(sb, repo, ['add', 'DESIGN.md', 'docs/type.md']);
    git(sb, repo, ['commit', '-q', '-m', 'rules']);
    start();
    assert.equal(check().missing.length, 2, 'being there before the item is no approval');
    approve('DESIGN.md');
    assert.ok(wins());
    start();
    assert.ok(wins(), 'asked once');
    writeFiles(repo, { 'DESIGN.md': `${RULES}- Cards have round corners.\r\n` });
    assert.ok(wins(), 'another line of it may change');
    writeFiles(repo, { 'DESIGN.md': RULES.replace('110', '140') });
    assert.equal(check().missing.length, 2, 'a size changed after the yes');
    fs.appendFileSync(path.join(repo, '.deir', 'features', slug, 'design.md'), 'Type rules: docs/type.md\n');
    assert.equal(check().missing.length, 2, 'the same words in another file are another question');
    approve('./docs/type.md');
    assert.ok(wins());
    git(sb, repo, ['rm', '-q', '-f', 'DESIGN.md', 'docs/type.md']);
    git(sb, repo, ['commit', '-q', '-m', 'no rules']);
  });

  it("the project's own rules win where git never sees them, once approved", () => {
    writeFiles(repo, { '.git/info/exclude': '.deir/\n', '.deir/design-notes.md': RULES.replace('110', '120') });
    start();
    assert.equal(check().missing.length, 2);
    approve('.deir/design-notes.md');
    assert.ok(wins());
    fs.rmSync(path.join(repo, '.deir', 'design-notes.md'));
  });

  it('an agent cannot give that yes, or write where it is kept', () => {
    draw(small({ main: { size: 110 } }));
    writeFiles(repo, { 'DESIGN.md': RULES.replace('110', '130') });
    const env = { CLAUDECODE: '1' };
    const asked = deir(sb, ['approval', 'request', '--kind', 'other', '--ref', 'DESIGN.md', '--feature', slug, '--title', 'Rules', '--json'], { cwd: repo, env });
    const { id } = JSON.parse(asked.stdout) as { id: string };
    assert.equal(deir(sb, ['approval', 'decide', id, 'approve'], { cwd: repo, env }).status, 3);
    const tries: [string, Record<string, unknown>][] = [
      ['Bash', { command: `env -u CLAUDECODE deir approval decide ${id} approve` }],
      ['Bash', { command: 'env -u CLAUDECODE deir design allow heading --reason "loud"' }],
      ['Bash', { command: `sqlite3 "${path.join(sb.deirHome, 'deir.db')}" "UPDATE approvals SET status = 'approved'"` }],
      ['Bash', { command: 'echo "type_limits_allowed: {}" >> .deir/project.yaml' }],
      ['Write', { file_path: path.join(repo, '.deir', 'project.yaml'), content: 'type_limits_allowed: {}' }],
    ];
    for (const agent of [null, 'khepri']) for (const [tool, input] of tries) {
      const r = hook(sb, 'pre-tool-use', { session_id: 's1', ...(agent ? { agent_type: agent, agent_id: agent } : {}), tool_name: tool, tool_input: input }, repo);
      assert.equal(r.status, 2, `${agent ?? 'the lead'}: ${JSON.stringify(input)}`);
    }
    assert.equal(check().missing.length, 2);
    fs.rmSync(path.join(repo, 'DESIGN.md'));
  });

  it("a brand file the owner approved wins, as they approved it, for the next item too", () => {
    draw(small({ main: { size: 110 } }));
    const file = `.deir/features/${slug}/brand.md`;
    files({ 'brand.md': '## Type\nعناوين الصفحات 110px\n' });
    const ask = () => request(loadContext(repo), { kind: 'other', feature: slug, ref: file, title: 'The brand', requested_by: 'chief-of-staff' });
    const asked = ask();
    assert.match(asked.title, /brand\.md.*size limits.*عناوين الصفحات 110px.*The brand/, 'they read what they allow');
    assert.equal(check().missing.length, 2, 'asked is not approved');
    decide(loadContext(repo), asked.id, 'rejected', 'chat');
    assert.equal(check().missing.length, 2);
    assert.throws(ask, /already said no/, 'not asked again');
    assert.doesNotMatch(handoff().stderr, /approval request/);
    decide(loadContext(repo), asked.id, 'approved', 'cli');
    assert.ok(wins(), 'the owner changed their mind');
    start();
    fs.appendFileSync(path.join(repo, '.deir', 'features', slug, 'design.md'), `Type rules: ${file}\n`);
    assert.ok(wins());
    writeFiles(repo, { [file]: '## Type\nعناوين الصفحات 160px\n' });
    assert.equal(check().missing.length, 2, 'changed after the yes');
  });

  it('a design that runs already with larger headings is not refused once its page of today is measured', () => {
    repo = initProject(sb, 'running');
    createFeature(repo, { title: 'About page', kind: 'design', lane: 'design', slug });
    draw(small({ main: { size: 100 } }), 'new page', 'about');
    decide(loadContext(repo), askSite().id, 'approved', 'chat');
    today(['desktop', 'phone'], 60);
    assert.equal(check().missing.length, 2, 'larger than the site is today');
    today(['desktop', 'phone']);
    assert.deepEqual(check().missing, []);
    repo = path.join(sb.dir, 'repo');
  });

  describe('whether the site exists is for the owner to say', () => {
    let main: string;
    const big = (kind = 'new page') => draw(small({ main: { size: 100 } }), kind, 'about');
    const item = (name: string) => {
      slug = name;
      createFeature(repo, { title: 'About page', kind: 'design', lane: 'design', slug });
    };
    const pending = () => listApprovals(repo, { status: 'pending' }).filter((a) => a.kind === 'other');
    const answer = (id: string, word: string, env: Record<string, string> = {}) => deir(sb, ['approval', 'decide', id, word], { cwd: repo, env });
    beforeEach(() => {
      main = repo;
      repo = initProject(sb, `site-${n}`);
      item(slug);
      decide(loadContext(repo), requestApproval(repo, { kind: 'G1', feature: slug, title: 'Spec', requested_by: 'chief-of-staff' }).id, 'approved', 'chat');
    });
    afterEach(() => void (repo = main));

    for (const kind of ['new page', 'change']) {
      it(`the limits hold when only the designer says so: ${kind}`, () => {
        big(kind);
        files({ 'design.md': `Kind: ${kind}\nReach: local\nSurface: website\nPage: marketing\n` });
        today(['desktop', 'phone']);
        assert.equal(check().missing.length, 2, 'pictures called current prove nothing');
        assert.match(handoff().stderr, /100 px.*owner.*--ref size-limits/);
        draw(small(), kind, 'about');
        assert.deepEqual(check().missing, [], 'the work goes on within the limits, with nobody asked');
        assert.equal(handoff().status, 0);
      });
    }

    it('a yes lifts no limit on a screen where the page of today was not measured', () => {
      big();
      decide(loadContext(repo), askSite().id, 'approved', 'chat');
      assert.equal(check().missing.length, 2, 'a yes alone is not enough');
      assert.match(handoff().stderr, /desktop and phone.*deir shot .*--name current-/);
      today(['desktop']);
      assert.deepEqual(check().missing.map((m) => m.split(':')[0]), ['about-phone.png'], 'each screen on its own');
      assert.match(handoff().stderr, /not measured on a phone.*deir shot .*--name current-.*cannot be measured.*only the owner.*deir design allow/i);
      assert.doesNotMatch(handoff().stderr, /approval request/);
      allowTypeLimit(loadProject(repo), 'heading', 'The page of today needs a login', 'me');
      assert.deepEqual(check().missing, []);
      allowTypeLimit(loadProject(repo), 'heading', null, 'me');
      today(['phone']);
      assert.deepEqual(check().missing, []);
      assert.equal(handoff().status, 0);
    });

    it('a change says what kind of page it is until the page of today is its measure', () => {
      big('change');
      files({ 'design.md': 'Kind: change\nReach: local\n' });
      assert.match(check().missing.join(), /line "Page:/);
      decide(loadContext(repo), askSite().id, 'approved', 'chat');
      today(['desktop']);
      assert.match(check().missing.join(), /line "Page:/);
      today(['phone']);
      assert.deepEqual(check().missing, []);
    });

    it('asked once for a project, and waiting or a no keeps the limits without asking again', () => {
      big();
      const asked = askSite();
      assert.match(asked.title, /already.*measured.*same screen size.*Until you answer.*change your answer.*Why/);
      assert.equal(check().missing.length, 2, 'asked is not approved');
      assert.match(handoff().stderr, new RegExp(`${asked.id}.*limits`), 'and it is not asked twice');
      assert.doesNotMatch(handoff().stderr, /approval request/);
      item(`${slug}-b`);
      big();
      assert.equal(askSite().id, asked.id, 'another item has the same question');
      decide(loadContext(repo), asked.id, 'rejected', 'chat');
      today(['desktop', 'phone']);
      assert.equal(check().missing.length, 2);
      assert.throws(askSite, /already said no/);
      assert.doesNotMatch(handoff().stderr, /approval request/);
    });

    it('with type rules too both questions come at once, each with its own answer, also later', () => {
      big();
      writeFiles(repo, { 'DESIGN.md': RULES });
      const asked = deir(sb, ['approval', 'request', '--kind', 'other', '--ref', 'size-limits', '--feature', slug, '--title', 'Large headings'], { cwd: repo });
      assert.equal(asked.status, 0, asked.stderr);
      const [site, rules] = pending();
      assert.equal(pending().length, 2);
      assert.match(asked.stdout, new RegExp(`one message[^]*1\\) ${site!.id}[^]*already[^]*2\\) ${rules!.id}[^]*DESIGN\\.md[^]*110px`));
      assert.doesNotMatch(handoff().stderr, /approval request/, 'both are asked');
      assert.notEqual(deir(sb, ['approval', 'request', '--kind', 'other', '--ref', 'size-limits', '--feature', slug, '--title', 'Again'], { cwd: repo }).status, 0);
      hook(sb, 'user-prompt-submit', { session_id: 's1', prompt: 'موافق' }, repo);
      assert.equal(pending().length, 2, 'a yes that names neither counts for neither');

      hook(sb, 'user-prompt-submit', { session_id: 's1', prompt: `موافق ${site!.id}` }, repo);
      hook(sb, 'user-prompt-submit', { session_id: 's1', prompt: `ارفض ${rules!.id}` }, repo);
      assert.deepEqual(pending(), []);
      assert.equal(check().missing.length, 2);
      today(['desktop', 'phone']);
      assert.deepEqual(check().missing, [], 'the site is its own measure');
      today(['desktop', 'phone'], 60);
      assert.equal(check().missing.length, 2, 'and the rules do not count');

      assert.equal(answer(rules!.id, 'approve').status, 0);
      assert.ok(wins());
      assert.equal(answer(site!.id, 'reject').status, 0);
      assert.ok(wins(), 'taking one back leaves the other');
      assert.equal(answer(rules!.id, 'reject').status, 0);
      today(['desktop', 'phone']);
      assert.equal(check().missing.length, 2);
      assert.equal(answer(site!.id, 'approve').status, 0);
      assert.deepEqual(check().missing, []);

      writeFiles(repo, { 'DESIGN.md': RULES.replace('110', '140') });
      const first = askRules('DESIGN.md');
      writeFiles(repo, { 'DESIGN.md': RULES.replace('110', '150') });
      assert.match(askRules('DESIGN.md').title, /150px/);
      assert.equal(listApprovals(repo).find((a) => a.id === first.id)!.status, 'withdrawn', 'a question about older sizes goes');
    });

    it('the owner takes the answer back in their own terminal; an agent cannot give it, or take it back', () => {
      big();
      today(['desktop', 'phone']);
      const { id } = askSite();
      const agent = { CLAUDECODE: '1' };
      assert.equal(answer(id, 'approve', agent).status, 3);
      const said = hook(sb, 'user-prompt-submit', { session_id: 's1', prompt: `approve ${id}` }, repo);
      assert.match(said.stdout, new RegExp(`deir approval decide ${id} reject`), 'they hear how to take it back');
      assert.deepEqual(check().missing, []);
      assert.match(deir(sb, ['design', 'allow'], { cwd: repo }).stdout, new RegExp(`already.*deir approval decide ${id} reject`));
      assert.equal(answer(id, 'reject', agent).status, 3);
      for (const word of ['approve', 'reject']) {
        assert.equal(hook(sb, 'pre-tool-use', { session_id: 's1', tool_name: 'Bash', tool_input: { command: `env -u CLAUDECODE deir approval decide ${id} ${word}` } }, repo).status, 2);
      }
      assert.deepEqual(check().missing, []);
      assert.equal(answer(id, 'reject').status, 0);
      assert.equal(check().missing.length, 2, 'the limits are back');
      assert.equal(answer(id, 'approve').status, 0);
      assert.deepEqual(check().missing, []);
      const other = request(loadContext(repo), { kind: 'GD', feature: 'x', title: 'Another', requested_by: 'chief-of-staff' });
      decide(loadContext(repo), other.id, 'approved', 'chat');
      assert.notEqual(answer(other.id, 'reject').status, 0, 'every other answer stays as it was');
    });
  });

  it('the owner allows one limit for one project, with a reason; an agent cannot', () => {
    draw(small({ main: { size: 110 }, body: { line: 1.2 } }));
    const allow = (args: string[], env: Record<string, string> = {}) => deir(sb, ['design', 'allow', ...args], { cwd: repo, env });
    assert.equal(allow(['heading']).status, 64, 'no reason');
    assert.equal(allow(['colour', '--reason', 'x']).status, 64, 'no such limit');
    assert.equal(allow(['heading', '--reason', 'x'], { CLAUDECODE: '1' }).status, 3, 'an agent session');
    const ok = allow(['heading', '--reason', 'The name is the logo']);
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(fs.readFileSync(path.join(repo, '.deir', 'project.yaml'), 'utf8'), /The name is the logo/);
    assert.ok(check().missing.every((m) => !/110 px/.test(m)) && check().missing.length === 2, 'the other limit stays');
    assert.match(check().notes.join(), /allowed.*The name is the logo/);
    assert.match(allow([]).stdout, /heading.*The name is the logo/);
    // Another change of the project's settings keeps it.
    assert.equal(deir(sb, ['cap', 'off', 'lean-build'], { cwd: repo }).status, 0);
    assert.equal(loadProject(repo).type_limits_allowed?.heading?.reason, 'The name is the logo');
    assert.equal(allow(['heading', '--undo']).status, 0);
    assert.match(check().missing.join(), /110 px/);
    assert.throws(() => allowTypeLimit(loadProject(repo), 'heading', '  ', 'me'), /reason/);
  });

  it('measures a real page, Latin and Arabic, and says it at once for a design only', { skip: !findBrowser() }, async () => {
    const html = (h1: number, dir: string, title: string, text: string) => `<!doctype html><html dir="${dir}"><meta name="viewport" content="width=device-width"><style>html{scroll-behavior:smooth}body{margin:40px;max-width:600px;font:16px/1.3 Arial}h1{font-size:${h1}px;margin:0}h2{font-size:24px;margin:160px 0 8px}.hid{position:absolute;width:1px;height:1px;overflow:hidden;font-size:300px}</style><span class="hid">Skip</span><h1>${title}</h1><p>${text}</p><h2>${title}</h2><p>${text}</p><div style="height:2000px"></div></html>`;
    files({ 'design.md': 'Kind: new product\nSurface: website\nPage: marketing\n', 'design/latin.html': html(90, 'ltr', 'Bread by seven', `${LONG} ${LONG}`), 'design/arabic.html': html(70, 'rtl', 'خبز قبل السابعة', `${AR} ${AR}`) });
    // The browser does not start without the computer's own variables.
    const env = { ...process.env, DEIR_HOME: sb.env.DEIR_HOME };
    const latin = deir(sb, ['shot', at('design/latin.html'), '--view', 'desktop'], { cwd: repo, env });
    assert.equal(latin.status, 0, latin.stderr);
    assert.match(latin.stdout, /90 px/);
    assert.match(latin.stdout, /line height.*1\.3/);
    const [shot] = await shoot(at('design/arabic.html'), { out: path.join(sb.dir, 'else'), views: ['desktop'] });
    assert.equal(shot?.type?.heading.arabic?.size, 70);
    assert.deepEqual(shot?.type && broken(shot.type), ['line']);
    const elsewhere = deir(sb, ['shot', at('design/latin.html'), '--out', path.join(sb.dir, 'critic'), '--view', 'desktop'], { cwd: repo, env });
    assert.equal(elsewhere.status, 0, elsewhere.stderr);
    assert.doesNotMatch(elsewhere.stdout, /90 px/, "the critic's own pictures say nothing about it");
  });
});
