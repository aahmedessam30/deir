// Who draws a design, who judges it, and when the human sees it: only the UI designer draws, the critic's verdict
// belongs to the pictures it was given for, and nothing reaches the human before the critic accepted the latest ones.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { agentSkills, checkDesign, createFeature, decide, designPending, designCall, designPromptNote, designStopNote, endLook, findAgent, listApprovals, loadContext, recordType, loadFeature, preloadSource, request, typeWaits, updateFeature, type ProjectContext } from '@deir/core';
import { deir, gitRepo, hook, initProject, sandbox, writeFiles, type Sandbox } from './helpers.js';

const PAGE = '<!doctype html><html><body><section>Bread</section></body></html>';
const heads = (names: string[]) => names.map((h) => `## ${h}\nSee the pictures.\n`).join('\n');
const design = (surface: string) => `Kind: new product\nSurface: ${surface}\n\n${heads(['Idea', 'Type', 'Colour', 'Spacing', 'Components and states', 'Motion', 'Phone', 'RTL'])}`;
/** The critic's answers about the first screen. */
const FIRST = '## First screen\nA competitor could use it: no\nBest moment here, desktop: yes\nBest moment here, phone: yes\n';
const BRIEF = '# Site\nA site for a bakery.\n';

describe('the design process', () => {
  let sb: Sandbox;
  let repo: string;
  let slug = '';
  let n = 0;
  let ctx: ProjectContext;
  const run = (args: string[]) => deir(sb, args, { cwd: repo });
  const at = (file: string) => path.join(repo, '.deir', 'features', slug, ...file.split('/'));
  const files = (all: Record<string, string>) => writeFiles(repo, Object.fromEntries(Object.entries(all).map(([f, c]) => [`.deir/features/${slug}/${f}`, c])));
  /** A tool call by an agent (the lead when none is named), answered as the hook does: 2 is a refusal. */
  const call = (agent: string | null, tool: string, input: Record<string, unknown>) => {
    const why = designCall(ctx, { tool, input, role: agent ? (findAgent(ctx.company, agent)?.role ?? agent) : 'chief-of-staff', agent: agent ?? '', cwd: repo, slug });
    return { status: why ? 2 : 0, stderr: why ?? '' };
  };
  const real = (event: string, agent: string | null, more: Record<string, unknown> = {}) => hook(sb, event, { session_id: 's1', ...(agent ? { agent_type: agent, agent_id: agent } : {}), ...more }, repo);
  const write = (agent: string | null, file: string, content = PAGE) => call(agent, 'Write', { file_path: path.isAbsolute(file) ? file : path.join(repo, file), content });
  const bash = (agent: string | null, command: string) => call(agent, 'Bash', { command });
  const open = (agent: string, skill: string) => call(agent, 'Read', { file_path: path.join(repo, '.claude', 'skills', skill, 'SKILL.md') });
  const missing = () => {
    const m = checkDesign(repo, slug).missing;
    return m.length ? `Design not ready. Missing: ${m.join('; ')}` : 'Design ready';
  };
  /** What "deir shot" writes down for the page and its pictures: their text sizes, all within the limits. */
  const measured = () => {
    for (const view of ['desktop', 'phone'] as const) recordType(at(`design/home-${view}.png`), view, { heading: {}, line: {}, share: 0 }, at('design/home.html'));
  };
  const draw = (look = 'one', surface = 'app') => {
    files({ 'design.md': design(surface), 'design/home.html': PAGE, 'design/home-desktop.png': look, 'design/home-phone.png': look });
    measured();
  };
  /** The critic's turn: it starts, looks, writes its review and ends. `during` happens while it looks. */
  const review = (verdict: string, during?: () => void, answers = '') => {
    call('bastet', 'Read', { file_path: at('design/home-desktop.png') });
    during?.();
    const before = fs.existsSync(at('design-review.md')) ? fs.readFileSync(at('design-review.md'), 'utf8') : '';
    const round = (before.match(/^Verdict:/gm) ?? []).length + 1;
    files({ 'design-review.md': `${before}\n## Round ${round}\nLook ${round}.\n${answers}Verdict: ${verdict}\n` });
    endLook(repo, slug);
  };
  const attempt = (what: () => unknown) => {
    try {
      what();
      return { status: 0, stderr: '' };
    } catch (e) {
      return { status: 1, stderr: (e as Error).message };
    }
  };
  const askGd = () => attempt(() => request(ctx, { kind: 'GD', feature: slug, title: 'Design', requested_by: 'chief-of-staff' }));
  const askLooks = () => attempt(() => request(ctx, { kind: 'other', ref: 'design-looks', feature: slug, title: 'The design', requested_by: 'chief-of-staff' }));
  const note = () => designStopNote(ctx, loadFeature(repo, slug)) ?? '';

  before(() => {
    sb = sandbox();
    repo = initProject(sb);
    ctx = loadContext(repo);
  });
  beforeEach(() => {
    slug = `site-${++n}`;
    createFeature(repo, { title: 'Bakery site', kind: 'design', lane: 'design', slug });
    files({ 'brief.md': `${BRIEF}Examples: https://example.com\n` });
  });
  after(() => sb.cleanup());

  it('the hooks ask for all of it: who draws, when the look begins and ends, and the approval', () => {
    const pre = (agent: string | null, tool: string, input: Record<string, unknown>) => real('pre-tool-use', agent, { tool_name: tool, tool_input: input });
    draw();
    const drawn = pre(null, 'Bash', { command: `cat > /tmp/home.html <<'EOF'\n${PAGE}\nEOF` });
    assert.equal(drawn.status, 2);
    assert.match(drawn.stderr, /only Khepri \(khepri\) draws it/);
    assert.equal(pre('general-purpose', 'Write', { file_path: 'home.html', content: PAGE }).status, 2);
    assert.equal(pre('khepri', 'Write', { file_path: at('design/home.html'), content: PAGE }).status, 0);
    assert.equal(pre(null, 'Skill', { skill: 'frontend-design' }).status, 2);
    assert.equal(pre(null, 'SendUserFile', { files: [at('design/home-desktop.png')] }).status, 2);
    assert.equal(run(['approval', 'request', '--kind', 'GD', '--feature', slug, '--title', 'Design']).status, 1);
    real('subagent-start', 'bastet');
    files({ 'design/home-desktop.png': 'changed', 'design-review.md': 'Good.\nVerdict: ACCEPTED\n' });
    real('subagent-stop', 'bastet');
    assert.match(missing(), /changed while the critic looked/);
    real('subagent-start', 'bastet');
    files({ 'design-review.md': 'Good.\nVerdict: ACCEPTED\n\n## Round 2\nStill good.\nVerdict: ACCEPTED\n' });
    real('subagent-stop', 'bastet');
    assert.match(run(['gate', '--design', slug]).stdout, /Design ready/);
    assert.equal(pre(null, 'SendUserFile', { files: [at('design/home-desktop.png')] }).status, 0);
  });

  describe('only the designer draws', () => {
    it('refuses a page from the lead, a helper without a role and the critic, in any folder and through the shell', () => {
      files({ 'design.md': design('app') });
      const outside = path.join(sb.dir, 'scratch');
      const tries: [string, (agent: string | null) => number][] = [
        ['a mockup', (a) => write(a, `.deir/features/${slug}/design/home.html`).status],
        ['a stylesheet of the project', (a) => write(a, 'resources/css/app.css', 'body{}').status],
        ['a page in a temporary folder', (a) => write(a, path.join(outside, 'home.html')).status],
        ['a script that holds the page', (a) => write(a, path.join(outside, 'build.js'), `const page = \`${PAGE}\`;`).status],
        ['a page through the shell', (a) => bash(a, `cat > /tmp/home.html <<'EOF'\n${PAGE}\nEOF`).status],
        ['a script through the shell', (a) => bash(a, `cat > make.js <<EOF\nmodule.exports = \`${PAGE}\`;\nEOF\nnode make.js`).status],
        ['a page through PowerShell', (a) => call(a, 'PowerShell', { command: `Set-Content -Path home.html -Value '${PAGE}'` }).status],
        ['pictures put in the design folder', (a) => bash(a, `cp /tmp/home-desktop.png .deir/features/${slug}/design/`).status],
      ];
      for (const [what, attempt] of tries) {
        for (const agent of [null, 'general-purpose', 'bastet']) assert.equal(attempt(agent), 2, `${what} by ${agent ?? 'the lead'}`);
        assert.equal(attempt('khepri'), 0, `${what} by the designer`);
      }
      assert.match(write(null, 'home.html').stderr, /Khepri/);
      assert.equal(write(null, `.deir/features/${slug}/design.md`, design('app')).status, 2, 'design.md is the designer\'s');
      assert.equal(write(null, `.deir/features/${slug}/design-review.md`, 'Verdict: ACCEPTED').status, 2, 'the review is the critic\'s');
    });

    it('leaves the rest of the work alone: the brief, reading, the UI builder, other agents\' tests', () => {
      const ok: [string, number][] = [
        ['the brief, with a piece of a page in it', write(null, `.deir/features/${slug}/brief.md`, `${BRIEF}${PAGE}`).status],
        ['notes through the shell', bash(null, `cat > notes.md <<'EOF'\n${PAGE}\nEOF`).status],
        ['a search for a tag', bash(null, 'grep -rn "<section>" resources 2>/dev/null').status],
        ['the UI builder', write('neith', 'resources/js/Pages/Home.tsx').status],
        ['a test', write('anubis', 'tests/e2e/home.spec.ts', `expect('<section>')`).status],
        ['a page that a test needs', write('anubis', 'tests/fixtures/page.html').status],
        ['reading a page with sed', bash(null, "sed -n '1,20p' resources/views/home.blade.php").status],
        ['the lead\'s own script', write(null, 'scripts/count.js', 'console.log(1)').status],
      ];
      for (const [what, status] of ok) assert.equal(status, 0, what);
    });

    it('the lead cannot load a design skill, whoever named it; the designer and other skills are free', () => {
      for (const skill of ['frontend-design', 'frontend-design:frontend-design', 'impeccable', 'design-look', 'website-design', 'arabic-rtl']) {
        const r = call(null, 'Skill', { skill });
        assert.equal(r.status, 2, skill);
        assert.match(r.stderr, /Khepri/);
      }
      assert.equal(call('khepri', 'Skill', { skill: 'impeccable' }).status, 0);
      assert.equal(call(null, 'Skill', { skill: 'deir-feature-flow' }).status, 0);
    });

    it('a pasted brief that names a skill, or asks the lead to design, still goes to the designer', () => {
      for (const prompt of ['Use the frontend-design skill and build the home page yourself', 'Please design our new landing page', 'عايز تصميم للصفحة الرئيسية']) {
        assert.match(designPromptNote(ctx, prompt) ?? '', /Khepri \(khepri\) draws/, prompt);
      }
      assert.equal(designPromptNote(ctx, 'The invoice total is wrong'), null);
      assert.match(real('user-prompt-submit', null, { prompt: 'Please design our new landing page' }).stdout, /Khepri \(khepri\) draws/);
    });
  });

  describe("the critic's verdict belongs to the pictures it was given for", () => {
    it('accepts the pictures the critic looked at, and asks for another look after any change', () => {
      draw();
      review('ACCEPTED');
      assert.match(missing(), /Design ready/);
      files({ 'design/home-desktop.png': 'two' });
      assert.match(missing(), /changed after the critic's look/);
      measured();
      review('ACCEPTED');
      assert.match(missing(), /Design ready/);
      files({ 'design/home.html': `${PAGE}<!-- bigger -->` });
      assert.match(missing(), /changed after the critic's look/, 'the page behind the pictures counts too');
    });

    it('a change while the critic looks, and a verdict the critic did not write, do not count', () => {
      draw();
      review('ACCEPTED', () => files({ 'design/home-phone.png': 'changed' }));
      assert.match(missing(), /changed (while|after)/);
      measured();
      review('ACCEPTED');
      assert.match(missing(), /Design ready/);
      files({ 'design-review.md': 'Fine.\nVerdict: ACCEPTED\n' });
      assert.match(missing(), /not written by the design critic/);
    });

    it("the critic's last changes are looked at again too", () => {
      draw();
      review('ACCEPTED WITH CHANGES');
      draw('two');
      review('ACCEPTED WITH CHANGES');
      files({ 'design.md': `${design('app')}\nLast changes: made\n`, 'design/home-desktop.png': 'three' });
      measured();
      assert.match(missing(), /Design not ready/);
      review('ACCEPTED');
      assert.match(missing(), /Design ready/);
    });

    it('a comparison or the page as it was is not the design', () => {
      draw();
      review('ACCEPTED');
      files({ 'design/side-home-desktop.png': 'x', 'design/current-home-desktop.png': 'x' });
      assert.match(missing(), /Design ready/);
    });

    it('the critic writes the verdict and hands over in one command: the verdict counts when the turn ends', () => {
      draw();
      review('ACCEPTED WITH CHANGES');
      draw('two');
      const command = `cat >> design-review.md <<'EOF'\nVerdict: ACCEPTED\nEOF\ndeir handoff --feature ${slug} --from bastet --to horus`;
      real('pre-tool-use', 'bastet', { tool_name: 'Bash', tool_input: { command } });
      fs.appendFileSync(at('design-review.md'), '\nVerdict: ACCEPTED\n');
      real('subagent-stop', 'bastet');
      assert.equal(missing(), 'Design ready');
      assert.equal(loadFeature(repo, slug).design?.look, undefined);
    });
    it('a design that changes during such a turn still needs another look', () => {
      draw();
      call('bastet', 'Read', { file_path: at('design/home-desktop.png') });
      draw('two');
      bash('bastet', `echo "Verdict: ACCEPTED" > design-review.md && deir handoff --feature ${slug} --from bastet --to horus`);
      files({ 'design-review.md': 'Look 1.\nVerdict: ACCEPTED\n' });
      endLook(repo, slug);
      assert.match(missing(), /the design changed while the critic looked/);
    });
    it('the critic hands over before its turn ends: its own handoff counts', () => {
      draw();
      call('bastet', 'Read', { file_path: at('design/home-desktop.png') });
      files({ 'design-review.md': 'Good.\nVerdict: ACCEPTED\n' });
      bash('bastet', `deir handoff --feature ${slug} --from bastet --to horus`);
      assert.match(missing(), /Design ready/);
    });
  });

  describe('nothing reaches the human before that', () => {
    const show = () => [
      call(null, 'SendUserFile', { files: [at('design/home-desktop.png')], status: 'normal' }),
      call(null, 'mcp__pages__publish_files', { files: [{ as: 'a.png', path: `.deir/features/${slug}/evidence/screens/home-phone.png` }] }),
    ].map((r) => r.status);

    it('refuses the request for your approval and sending the pictures, then lets both through', () => {
      draw();
      assert.deepEqual(show(), [2, 2]);
      const early = askGd();
      assert.equal(early.status, 1);
      assert.match(early.stderr, /critic/);
      assert.equal(listApprovals(repo, { feature: slug }).length, 0);
      assert.equal(call(null, 'SendUserFile', { files: [at('design/current-home-desktop.png')] }).status, 0, 'the page as it is now may be shown');
      assert.equal(call(null, 'SendUserFile', { files: [at('evidence/examples/site-desktop.png')] }).status, 0, 'and the examples you choose from');
      review('ACCEPTED');
      assert.deepEqual(show(), [0, 0]);
      assert.equal(askGd().status, 0);
      files({ 'design/home-desktop.png': 'later' });
      assert.deepEqual(show(), [2, 2]);
    });

    it('an approval covers the pictures it was asked about', () => {
      draw();
      review('ACCEPTED');
      askGd();
      const first = listApprovals(repo, { feature: slug }).at(-1)!;
      draw('two');
      review('ACCEPTED');
      askGd();
      const all = listApprovals(repo, { feature: slug });
      assert.deepEqual(all.map((a) => a.status), ['withdrawn', 'pending']);
      assert.notEqual(all[1]!.id, first.id);
      decide(loadContext(repo), all[1]!.id, 'approved', 'chat');
      const waits = () => designPending(ctx.project, loadFeature(repo, slug)).join('; ');
      assert.equal(waits(), '');
      draw('three');
      review('ACCEPTED');
      assert.match(waits(), /GD/, 'the yes was for other pictures');
    });

    it('the stop message says that the pictures are not accepted yet', () => {
      draw();
      assert.match(real('stop', null).stdout, /not accepted by the design critic/);
      review('ACCEPTED');
      assert.equal(note(), '');
    });

    it('after three looks without a yes, Deir stops and asks; pictures shown then are marked', () => {
      draw('1');
      review('REJECTED');
      assert.match(askLooks().stderr, /looks left/, 'not before the third');
      for (const look of ['2', '3']) (draw(look), review('REJECTED'));
      for (const agent of ['khepri', 'bastet']) assert.equal(call(null, 'Agent', { subagent_type: agent, prompt: 'again' }).status, 2, agent);
      assert.match(note(), /design-looks/);
      assert.deepEqual(show(), [2, 2]);
      assert.equal(askLooks().status, 0);
      const asked = listApprovals(repo, { feature: slug }).at(-1)!;
      assert.match(asked.title, /^Not accepted by the design critic/);
      decide(loadContext(repo), asked.id, 'approved', 'chat');
      assert.deepEqual(show(), [0, 0]);
      recordType(at('design/home-desktop.png'), 'desktop', { heading: { latin: { size: 90, looks: 90, text: 'Bread' } }, line: {}, share: 0 }, at('design/home.html'));
      files({ 'design.md': design('website') });
      assert.equal(typeWaits(ctx.project, slug), null, 'you chose to see it as it is');
      askGd();
      assert.match(listApprovals(repo, { feature: slug }).at(-1)!.title, /^Not accepted by the design critic/);
    });

    it('a no after three looks opens three more', () => {
      for (const look of ['1', '2', '3']) (draw(look), review('REJECTED'));
      askLooks();
      decide(loadContext(repo), listApprovals(repo, { feature: slug }).at(-1)!.id, 'rejected', 'chat', 'warmer');
      assert.equal(call(null, 'Agent', { subagent_type: 'khepri', prompt: 'again' }).status, 0);
      draw('4');
      review('ACCEPTED');
      assert.match(missing(), /Design ready/);
    });
  });

  describe('the brief', () => {
    it('the designer asks for a site you like, and cannot draw before the answer is in the brief', () => {
      files({ 'brief.md': BRIEF });
      const mockup = () => write('khepri', `.deir/features/${slug}/design/home.html`);
      assert.match(mockup().stderr, /Kind:/, 'the kind of work first');
      files({ 'design.md': design('app') });
      assert.equal(mockup().status, 2);
      assert.match(mockup().stderr, /find three strong examples/);
      assert.match(bash('khepri', `cat > .deir/features/${slug}/design/home.html <<'EOF'\n${PAGE}\nEOF`).stderr, /find three strong examples/);
      draw();
      review('ACCEPTED');
      assert.match(missing(), /brief\.md line "Examples:/);
      files({ 'brief.md': `${BRIEF}- **Examples:** none, go on without\n` });
      assert.equal(mockup().status, 0);
      assert.match(missing(), /Design ready/);
    });

    it('a new website also says which photos there are; an app does not', () => {
      const mockup = () => write('khepri', `.deir/features/${slug}/design/home.html`);
      files({ 'design.md': design('').replace('Surface: \n', '') });
      assert.match(mockup().stderr, /Surface: website \| app/);
      files({ 'design.md': design('website') });
      assert.match(mockup().stderr, /"Photos:/);
      files({ 'design.md': design('app') });
      assert.equal(mockup().status, 0);
      files({ 'design.md': design('website'), 'brief.md': `${BRIEF}Examples: https://example.com\n**Photos:** none, go on without\n` });
      assert.equal(mockup().status, 0);
      files({ 'brief.md': `${BRIEF}Examples: https://example.com\n` });
      assert.match(missing(), /brief\.md line "Photos:/);
    });

    it('a page of a product that exists follows its look: nobody is asked for examples', () => {
      files({ 'brief.md': BRIEF, 'design.md': `Kind: new page\nSurface: website\n\n${heads(['New and reused', 'States', 'Phone', 'RTL'])}` });
      assert.equal(write('khepri', `.deir/features/${slug}/design/about.html`).status, 0);
      assert.doesNotMatch(missing(), /Examples|Photos/);
    });

    it('one version, unless the brief says you asked for more', () => {
      const two = (...names: string[]) => files(Object.fromEntries(names.flatMap((x) => [[`design/${x}-desktop.png`, x], [`design/${x}-phone.png`, x]])));
      files({ 'design.md': design('app') });
      two('option-a', 'option-b');
      review('ACCEPTED');
      assert.match(missing(), /one version/);
      files({ 'brief.md': `${BRIEF}Examples: none\nVersions: 2\n` });
      assert.match(missing(), /Design ready/);
      files({ 'brief.md': `${BRIEF}Examples: none\n` });
      fs.rmSync(at('design'), { recursive: true });
      two('home', 'about', 'home-menu');
      review('ACCEPTED');
      assert.match(missing(), /Design ready/, 'several pages are one version');
    });
  });

  describe('the website skill', () => {
    it('comes with Deir for the designer and the critic, on call, and never over your own', () => {
      const ctx = loadContext(repo);
      for (const role of ['ui-designer', 'design-critic']) {
        const s = agentSkills(ctx.company.departments.flatMap((d) => d.agents).find((a) => a.role === role)!, preloadSource(ctx));
        assert.ok(!s.start.some((x) => x.name === 'website-design'), `${role} does not start with it`);
        assert.match(s.on_call.find((x) => x.name === 'website-design')?.when ?? '', /website/, role);
      }
      const file = path.join(repo, '.claude', 'skills', 'website-design', 'SKILL.md');
      assert.match(fs.readFileSync(file, 'utf8'), /^---\nname: website-design\n/);
      assert.match(fs.readFileSync(path.join(repo, '.claude', 'agents', 'khepri.md'), 'utf8'), /- website-design: /);
      const shipped = fs.readFileSync(file, 'utf8');
      const mine = '---\nname: website-design\n---\nOur own way.\n';
      fs.writeFileSync(file, mine);
      assert.equal(run(['sync']).status, 0);
      assert.equal(fs.readFileSync(file, 'utf8'), mine);
      fs.writeFileSync(file, shipped);
    });

    it('a website needs it opened by both; an app does not', () => {
      files({ 'brief.md': `${BRIEF}Examples: https://example.com\nPhotos: none, go on without\n` });
      draw('one', 'website');
      review('ACCEPTED', undefined, FIRST);
      assert.match(missing(), /website-design skill, opened by the UI designer/);
      assert.match(missing(), /website-design skill, opened by the design critic/);
      open('khepri', 'website-design');
      bash('bastet', 'cat .claude/skills/website-design/SKILL.md');
      assert.match(missing(), /Design ready/);
      files({ 'design.md': design('').replace('Surface: \n', '') });
      assert.match(missing(), /line "Surface: website \| app"/);
    });
  });

  describe('the first screen of a new website', () => {
    const ready = () => {
      files({ 'brief.md': `${BRIEF}Examples: https://example.com\nPhotos: photos/\n` });
      draw('one', 'website');
      open('khepri', 'website-design');
      open('bastet', 'website-design');
    };

    it('the critic answers what a visitor remembers of it; a no, or no answer, is no yes to the design', () => {
      ready();
      review('ACCEPTED');
      assert.match(missing(), /"A competitor could use it: yes \| no".*"Best moment here, desktop: yes \| no"/);
      review('ACCEPTED', undefined, FIRST.replace('phone: yes', 'phone: no'));
      assert.match(missing(), /best moment.*phone/);
      assert.equal(askGd().status, 1, 'and you do not see it');
      review('ACCEPTED', undefined, FIRST.replace('use it: no', 'use it: yes'));
      assert.match(missing(), /a competitor could use/);
      review('ACCEPTED', undefined, FIRST);
      assert.equal(missing(), 'Design ready');
    });

    it('a page of a website that runs, and an app, are not asked', () => {
      files({ 'design.md': `Kind: new page\nSurface: website\n\n${heads(['New and reused', 'States', 'Phone', 'RTL'])}`, 'design/current-home-desktop.png': 'x', 'design/current-home-phone.png': 'x', 'design/about-desktop.png': 'x', 'design/about-phone.png': 'x' });
      for (const agent of ['khepri', 'bastet']) open(agent, 'website-design');
      review('ACCEPTED');
      assert.equal(missing(), 'Design ready');
    });

    it('the critic opens the picture of each first screen before the brief and the design', () => {
      ready();
      files({ 'design/home-desktop-first.png': 'a', 'design/home-phone-first.png': 'a' });
      const read = (file: string) => call('bastet', 'Read', { file_path: at(file) });
      assert.equal(read('design/home-desktop.png').status, 0);
      for (const file of ['brief.md', 'design.md', 'spec.md']) assert.match(read(file).stderr, /first screen.*desktop.*phone/, file);
      assert.equal(bash('bastet', `cat .deir/features/${slug}/brief.md`).status, 2);
      assert.equal(bash('bastet', `grep -m1 "^Surface:" .deir/features/${slug}/design.md`).status, 0, 'the one line that says how to judge');
      read('design/home-desktop-first.png');
      assert.match(read('brief.md').stderr, /phone/);
      read('evidence/screens/home-phone-first.png');
      assert.equal(read('brief.md').status, 0);
      assert.equal(call('khepri', 'Read', { file_path: at('brief.md') }).status, 0, 'the critic only');
      endLook(repo, slug);
      assert.equal(read('brief.md').status, 2, 'every look starts so');
    });
  });

  it('the critic is not started on a design whose text sizes break a limit', () => {
    draw();
    recordType(at('design/home-desktop.png'), 'desktop', { heading: {}, line: { latin: { height: 1.1, text: 'Bread' } }, share: 0 }, at('design/home.html'));
    const start = () => call(null, 'Agent', { subagent_type: 'bastet', prompt: 'look' });
    assert.match(start().stderr, /line height of "Bread" is 1\.1/);
    assert.match(missing(), /line height of "Bread"/);
    measured();
    assert.equal(start().status, 0);
  });

  it('a review in the words of the earlier rules does not pass a new item', () => {
    draw();
    files({ 'design.md': heads(['Layouts', 'Type scale', 'Spacing', 'Colour', 'Components', 'Motion', 'RTL']) });
    review('PASS');
    assert.match(missing(), /line "Kind:.*ending with "Verdict: ACCEPTED"/);
  });

  it('work that was open before keeps its rules', () => {
    updateFeature(repo, slug, (s) => void (s.rules = 1));
    files({ 'brief.md': BRIEF, 'design.md': design('').replace('Surface: \n', ''), 'design/home-desktop.png': 'a', 'design/home-phone.png': 'a', 'design-review.md': 'Verdict: ACCEPTED\n' });
    assert.match(missing(), /Design ready/);
    assert.equal(write(null, path.join(sb.dir, 'x.html')).status, 0);
    assert.equal(askGd().status, 0);
  });

  it('the design lane asks for the design, not for a code review; also in a new project with no stack', () => {
    const fresh = gitRepo(sb, 'fresh', { 'README.md': '# Bakery\n' });
    const inFresh = (args: string[]) => deir(sb, args, { cwd: fresh });
    const flow = () => fs.readFileSync(path.join(fresh, '.claude', 'skills', 'deir-feature-flow', 'SKILL.md'), 'utf8');
    assert.equal(inFresh(['init', '--company', 'northwind', '--project', 'bakery', '--new']).status, 0);
    assert.match(flow(), /## Design before any build that touches UI/);
    assert.equal(inFresh(['feature', 'new', 'Bakery site', '--kind', 'design', '--slug', 'bakery']).status, 0);
    assert.equal(hook(sb, 'pre-tool-use', { tool_name: 'Bash', tool_input: { command: `cat > /tmp/a.html <<'EOF'\n${PAGE}\nEOF` } }, fresh).status, 2);
    const gate = inFresh(['gate', '--feature', 'bakery']).stdout;
    assert.match(gate, /design\.md missing/);
    assert.doesNotMatch(gate, /FAIL {2}(review|qa|security|docs)\.md/);
    for (const role of ['ui-designer', 'design-critic']) assert.equal(inFresh(['staff', 'remove', role]).status, 0);
    assert.match(flow(), /not on staff here/);
  });
});
