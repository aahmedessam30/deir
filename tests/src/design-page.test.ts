// What "deir shot" measures on a page besides its text sizes: contrast, the size of targets, cut text, sideways
// scrolling and Arabic letters and direction. Each rule has what it refuses and what it must leave alone.
import assert from 'node:assert/strict';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { findBrowser, shoot, typeProblems, type PageFault, type ShotView } from '@deir/core';
import { sandbox, writeFiles, type Sandbox } from './helpers.js';

describe('what a page is measured for', { skip: !findBrowser() }, () => {
  let sb: Sandbox;
  let n = 0;
  before(() => void (sb = sandbox()));
  after(() => sb.cleanup());

  /** Measures a page with this body. */
  const measure = async (body: string, view: ShotView = 'desktop', html = 'lang="en"') => {
    const name = `p${++n}.html`;
    writeFiles(sb.dir, { [name]: `<!doctype html><html ${html}><meta name="viewport" content="width=device-width"><style>body{margin:20px;font:16px/1.6 Arial;color:#111;background:#fff}a{color:#00458a}</style><body>${body}</body></html>` });
    const [shot] = await shoot(path.join(sb.dir, name), { out: path.join(sb.dir, 'out'), views: [view] });
    return { faults: shot?.type?.faults ?? [], unsure: shot?.type?.unsure ?? [] };
  };
  const refused = (r: { faults: PageFault[] }) => r.faults.filter((f) => !f.note).map((f) => f.limit);
  const noted = (r: { faults: PageFault[] }) => r.faults.filter((f) => f.note).map((f) => f.limit);

  it('contrast: 4.5 to 1 for text, 3 to 1 for large text, on the colour that is really behind it', async () => {
    const bad = await measure(`
      <p style="color:#808080">Grey bread</p>
      <div style="background:#000"><div style="background:rgba(255,255,255,.5)"><p style="color:#fff">On a veil</p></div></div>
      <p style="opacity:.4">Faded bread</p>
      <input placeholder="Your name" style="color:#111"><style>::placeholder{color:#bbb}</style>`);
    assert.deepEqual(refused(bad), ['contrast', 'contrast', 'contrast', 'contrast']);
    assert.match(bad.faults.map((f) => f.text).join(), /"Grey bread".*3\.9\d?:1.*4\.5:1/);
    const good = await measure(`
      <p style="color:#808080;font-size:24px">Large grey</p>
      <p style="color:#808080;font-size:19px;font-weight:700">Large and bold</p>
      <button disabled style="color:#ccc;background:#fff;height:44px">Send</button>
      <div style="background:#111"><p style="color:#fff">White on ink</p></div>
      <div style="position:absolute;width:1px;height:1px;overflow:hidden;color:#fff">Skip</div>`);
    assert.deepEqual(good.faults, []);
  });

  it('contrast over a picture or a gradient is not guessed: it is listed for the critic', async () => {
    const r = await measure(`
      <div style="background:linear-gradient(#fff,#000)"><p style="color:#888">On a gradient</p></div>
      <div style="position:relative;height:200px"><img alt="" src="data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'/>" style="position:absolute;inset:0;width:100%;height:100%"><p style="position:relative;color:#eee">On a picture</p></div>
      <div style="background:linear-gradient(#fff,#000)"><div style="background:#fff"><p>On a card</p></div></div>`);
    assert.deepEqual(r.faults, []);
    assert.deepEqual(r.unsure.sort(), ['On a gradient', 'On a picture']);
  });

  it('targets: 24 by 24 at least, with the exceptions of the standard; under 44 on a phone is a note', async () => {
    const icon = (style: string) => `<button aria-label="Close" style="padding:0;border:0;width:16px;height:16px;${style}"></button>`;
    const close = await measure(`<div style="display:flex;gap:2px">${icon('')}${icon('')}</div>`);
    assert.deepEqual(refused(close), ['target', 'target']);
    assert.match(close.faults[0]!.text, /16 x 16.*24/);
    const fine = await measure(`
      <p>We bake at night, and <a href="#">ovens</a> <a href="#">or</a> tins are old.</p>
      <div style="display:flex;gap:30px">${icon('')}${icon('')}</div>
      <style>.big{position:relative}.big::after{content:"";position:absolute;inset:-14px}</style>
      <div style="display:flex;gap:2px;margin:40px">${icon('').replace('<button', '<button class="big"')}</div>
      <label style="display:block;padding:12px 0"><input type="checkbox"> I agree</label>`);
    assert.deepEqual(fine.faults, [], 'in a sentence, with room around it, with a larger hit area, with its label');
    const wrapped = '<div style="width:260px;line-height:28px;font-size:14px"><a href="#">See it on the map</a> <span>|</span> <a href="#">Tell us about a problem with this bakery</a></div>';
    assert.deepEqual(refused(await measure(wrapped)), [], 'a link over two lines is its lines, not the box around them');
    const phone = await measure('<button style="height:32px;width:120px">Book</button>', 'phone');
    assert.deepEqual([refused(phone), noted(phone)], [[], ['target']]);
    assert.deepEqual(noted(await measure('<button style="height:32px;width:120px">Book</button>')), [], 'not on a desktop');
  });

  it('text that is cut by accident is refused; a deliberate "…" is not', async () => {
    const cut = await measure(`
      <div style="width:120px;overflow:hidden;white-space:nowrap">A long name that does not fit here</div>
      <div style="height:40px;overflow:hidden;width:200px">Three lines of text in a box that is made for one line and a half, no more than that.</div>`);
    assert.deepEqual(refused(cut), ['cut', 'cut']);
    const dots = 'width:120px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis';
    const full = await measure(`
      <div style="${dots}" title="A long name that does not fit here">A long name that does not fit here</div>
      <a href="#x" style="display:block;${dots};padding:12px 0">Another name that does not fit</a>
      <div style="${dots}">Written in full below this line</div><p>Written in full below this line</p>
      <div style="height:40px;overflow:auto;width:200px">Three lines of text in a box that scrolls, so that all of it can be read by everyone.</div>
      <h2 style="line-height:1;overflow:hidden;font-size:40px">Tight but whole</h2>`);
    assert.deepEqual(full.faults, []);
    const unknown = await measure(`<div style="${dots}">A name whose end stands nowhere else</div>`);
    assert.deepEqual([refused(unknown), noted(unknown)], [[], ['cut']], 'nobody knows where the rest is: the critic looks');
  });

  it('sideways scrolling is refused, also on the narrowest phone; a wide table is a note', async () => {
    const wide = '<div style="width:360px;height:40px;background:#eee"></div>';
    assert.deepEqual(refused(await measure(wide, 'phone')), ['scroll'], 'fits 390, not 320');
    assert.deepEqual((await measure(wide)).faults, []);
    assert.deepEqual(refused(await measure('<div style="width:1600px;height:40px"></div>')), ['scroll']);
    assert.deepEqual(refused(await measure('<div style="width:700px;height:40px"></div>', 'phone', 'lang="ar" dir="rtl"')), ['scroll'], 'to the left too');
    const table = await measure(`<table><tr>${'<td style="min-width:120px">100</td>'.repeat(6)}</tr></table>`, 'phone');
    assert.deepEqual([refused(table), noted(table)], [[], ['scroll']]);
    assert.deepEqual((await measure(`<div style="overflow-x:auto"><table><tr>${'<td style="min-width:120px">100</td>'.repeat(6)}</tr></table></div>`, 'phone')).faults, []);
  });

  it('names what sticks out, not a menu that waits beside the page', async () => {
    const shop = '<nav style="position:fixed;top:0;inset-inline-start:0;width:200px;height:300px;transform:translateX(VAR)"><a href="#">Menu</a></nav><div style="display:flex;width:360px"><button class="theme" style="flex:none;width:340px;height:44px"><svg width="16" height="16"><path d="M0 0h16v16z"/></svg>Dark</button></div>';
    for (const [html, away] of [['lang="en"', '-220px'], ['lang="ar" dir="rtl"', '220px']] as const) {
      const { faults } = await measure(shop.replace('VAR', away), 'phone', html);
      assert.match(faults.find((f) => f.limit === 'scroll')?.text ?? '', /"Dark" \(button\.theme, \d+ px down\) sticks out/, html);
    }
  });

  it('reads the smallest field people type in, not a box to tick', async () => {
    writeFiles(sb.dir, { 'form.html': '<!doctype html><meta name="viewport" content="width=device-width"><body style="font:16px Arial"><input aria-label="Your name" style="font-size:14px"><textarea style="font-size:18px"></textarea><input type="checkbox" style="font-size:10px">' });
    const [shot] = await shoot(path.join(sb.dir, 'form.html'), { out: path.join(sb.dir, 'out'), views: ['phone'] });
    assert.deepEqual([shot?.type?.field?.size, shot?.type?.field?.text], [14, 'Your name']);
  });

  it('every refusal says which element, where it is, what was found and what is needed', async () => {
    const said = async (name: string, body: string, view: ShotView = 'desktop', html = 'lang="en"') => {
      writeFiles(sb.dir, { [`${name}.html`]: `<!doctype html><html ${html}><meta name="viewport" content="width=device-width"><style>*{margin:0}body{font:16px/1.6 Arial;color:#111;background:#fff}</style><body>${body}</body></html>` });
      const [shot] = await shoot(path.join(sb.dir, `${name}.html`), { out: path.join(sb.dir, 'out'), views: [view] });
      return typeProblems(shot!.type!, view, { page: 'marketing' }).filter((p) => !p.warning).map((p) => `${p.limit}: ${p.text}`).join('\n');
    };
    const LONG = 'We bake every loaf by hand before the town wakes up, and we have done so since the first oven was built here.';
    const sizes = await said('sizes', `<h1 class="top" style="font-size:80px;line-height:80px">Bread</h1><p style="padding-top:20px;font-size:14px;line-height:16px;width:400px">${LONG}</p><section id="visit"><h2 style="font-size:72px;line-height:72px;padding-top:10px">Visit</h2><p style="padding-top:20px;font-size:14px;width:400px">${LONG}</p></section>`);
    assert.match(sizes, /^heading: .*"Bread" \(h1\.top, 0 px down\) is 80 px; at most 72 px/m);
    assert.match(sizes, /^section: .*"Visit" \(#visit h2, \d+ px down\) is 72 px, 90% of the main heading's 80 px; at most 80%, 64 px/m);
    assert.match(sizes, /^body: .*14 px.*\(p, \d+ px down\); at least 16 px/m);
    assert.match(sizes, /^line: .*\(p, \d+ px down, 14 px\) is 1\.14; at least 1\.4/m);
    assert.match(sizes, /^space: .*"Visit" \(#visit h2, \d+ px down\) has \d+ px above and \d+ px below; .*at least \d+ px/m);
    const rest = await said('rest', `
      <p class="pale" style="padding-top:100px;color:#999">Pale bread</p><p class="pale" style="padding-top:100px;color:#999">Pale flour</p>
      <div style="display:flex;gap:2px"><button class="x" aria-label="Close" style="padding:0;border:0;width:16px;height:16px"></button><button aria-label="Open" style="padding:0;border:0;width:40px;height:40px"></button></div>
      <div id="name" style="width:120px;overflow:hidden;white-space:nowrap">A long name that does not fit here</div>
      <div class="wide" style="width:1500px;height:20px"></div>`);
    assert.match(rest, /^contrast: "Pale bread" \(p\.pale, \d+ px down\) and 1 more like it \(\d+ px down\).*2\.84:1.*at least 4\.5:1/m);
    assert.match(rest, /^target: "Close" \(button\.x, \d+ px down\) is 16 x 16 px.*at least 24 x 24/m);
    assert.match(rest, /^cut: .*\(#name, \d+ px down\).* \d+ px.*at most 0 px/m);
    assert.match(rest, /^scroll: .*div\.wide, \d+ px down.* 1500 px wide; at most 1440 px/m);
    const arabic = await said('arabic', `
      <p class="a" style="letter-spacing:.5px">نخبز كل رغيف بأيدينا</p><p class="b">خب<span style="padding:0 4px">ز</span> المدينة القديمة</p><p class="c" dir="ltr">نخبز كل رغيف بأيدينا كل يوم</p>`, 'desktop', 'lang="ar" dir="rtl"');
    assert.match(arabic, /\(p\.a, 0 px down\).*0\.5 px.*0 px/);
    assert.match(arabic, /\(p\.b, \d+ px down\).*4 px.*0 px/);
    assert.match(arabic, /\(p\.c, \d+ px down\).*left.*dir="rtl"/);
    assert.match(await said('field', '<form id="book"><input placeholder="Your name" style="font-size:14px;height:44px"></form>', 'phone'), /^body: the field "Your name" \(#book input, \d+ px down\) is 14 px; at least 16 px/m);
  });

  it('Arabic letters stay joined and run from the right; numbers, addresses and code do not have to', async () => {
    const TEXT = 'نخبز كل رغيف بأيدينا قبل أن تستيقظ المدينة';
    const bad = await measure(`
      <p dir="rtl" style="letter-spacing:.5px">${TEXT}</p>
      <p dir="rtl">خب<span style="padding:0 4px">ز</span> المدينة القديمة</p>
      <p dir="ltr">${TEXT} كل يوم</p>`, 'desktop', 'lang="ar" dir="rtl"');
    assert.deepEqual(refused(bad), ['arabic', 'arabic', 'arabic'], JSON.stringify(bad.faults));
    const good = await measure(`
      <p>${TEXT}</p><p>خب<span style="color:#00458a">ز</span> المدينة</p>
      <p dir="ltr">+971 50 123 4567</p><p dir="ltr">hello@example.com</p><p dir="ltr">https://example.com/خبز-المدينة-القديمة</p><pre dir="ltr">let خبز = "المدينة القديمة";</pre>
      <p dir="ltr" style="letter-spacing:1px">BREAD</p>
      <nav style="display:flex;gap:30px"><a href="#" style="padding:12px">الرئيسية</a><a href="#" style="padding:12px">خدماتنا</a></nav>`, 'desktop', 'lang="ar" dir="rtl"');
    assert.deepEqual(good.faults, []);
    assert.deepEqual(refused(await measure(`<p>${TEXT} ${TEXT}</p>`, 'desktop', 'lang="ar"')), ['arabic'], 'a whole page from the left');
  });
});
