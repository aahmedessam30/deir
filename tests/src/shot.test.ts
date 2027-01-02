// "deir shot": pictures of a page at 1440 and 390 pixels wide with the browser on this computer, for the design
// agents. Without a browser the command says so, and that a person can give a screenshot instead.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { findBrowser, shoot, shootSide } from '@deir/core';
import { deir, sandbox, writeFiles, type Sandbox } from './helpers.js';

/** Width and height of a PNG, from its header. */
function size(file: string): [number, number] {
  const b = fs.readFileSync(file);
  assert.equal(b.toString('latin1', 1, 4), 'PNG', file);
  return [b.readUInt32BE(16), b.readUInt32BE(20)];
}

describe('deir shot', () => {
  let sb: Sandbox;
  before(() => {
    sb = sandbox();
    writeFiles(sb.dir, {
      'page.html': '<!doctype html><meta name="viewport" content="width=device-width"><body style="margin:0"><div style="height:4000px;background:teal"></div>',
      'wide.html': '<!doctype html><meta name="viewport" content="width=device-width"><body style="margin:0"><div style="width:700px;height:300px"></div>',
    });
  });
  after(() => sb.cleanup());

  it('finds the installed browser of each system, and DEIR_BROWSER before any', () => {
    const at = (rel: string) => path.join(sb.dir, ...rel.split('/'));
    writeFiles(sb.dir, {
      'win/Microsoft/Edge/Application/msedge.exe': '', 'mac/Applications/Google Chrome.app/Contents/MacOS/Google Chrome': '', 'bin/chromium': '', 'own/browser': '',
    });
    const cases: [NodeJS.Platform, NodeJS.ProcessEnv, string | null][] = [
      ['win32', { 'PROGRAMFILES(X86)': at('win') }, 'win/Microsoft/Edge/Application/msedge.exe'],
      ['linux', { PATH: ['/nowhere', at('bin')].join(path.delimiter) }, 'bin/chromium'],
      ['linux', { PATH: at('bin'), DEIR_BROWSER: at('own/browser') }, 'own/browser'],
      ['linux', { PATH: at('bin'), DEIR_BROWSER: at('own/missing') }, null],
      ['linux', { PATH: '/nowhere' }, null],
    ];
    for (const [platform, env, found] of cases) assert.equal(findBrowser(env, platform), found && at(found), `${platform} ${JSON.stringify(env)}`);
    if (!fs.existsSync('/Applications/Google Chrome.app')) assert.equal(findBrowser({ HOME: at('mac') }, 'darwin'), at('mac/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'));
  });

  it('says when a site answers with an error page', { skip: !findBrowser() }, async () => {
    const site = http.createServer((_q, res) => void res.writeHead(403, { 'content-type': 'text/html' }).end('<p>Blocked</p>')).listen(0, '127.0.0.1');
    await once(site, 'listening');
    try {
      const [shot] = await shoot(`http://127.0.0.1:${(site.address() as AddressInfo).port}/`, { out: path.join(sb.dir, 'site'), views: ['phone'] });
      assert.equal(shot?.answered, 403);
    } finally {
      site.close();
    }
  });

  it('says what to do when there is no browser, and refuses a file that is not there', () => {
    const none = deir(sb, ['shot', 'page.html'], { cwd: sb.dir, env: { DEIR_BROWSER: path.join(sb.dir, 'missing') } });
    assert.equal(none.status, 2);
    assert.match(none.stderr, /no Chrome, Edge or Chromium.*ask the human for a screenshot/);
    const gone = deir(sb, ['shot', 'gone.html'], { cwd: sb.dir });
    assert.equal(gone.status, 1);
    assert.match(gone.stderr, /no such file: gone\.html/);
  });

  it('pictures the whole page on both screens, a long one in parts too, and warns when it is wider than the phone', { skip: !findBrowser() }, async () => {
    const out = path.join(sb.dir, 'shots');
    writeFiles(out, { 'page-phone-1.png': 'old', 'page-phone-2.png': 'old', 'page-phone-3.png': 'old', 'page-phone-4.png': 'old' });
    const [desktop, phone] = await shoot(path.join(sb.dir, 'page.html'), { out });
    assert.ok(desktop && phone);
    assert.deepEqual([size(desktop.file), size(phone.file)], [[1440, 4000], [390, 4000]]);
    assert.deepEqual(phone.parts.map((p) => [path.basename(p), size(p)[1]]), [['page-phone-1.png', 1500], ['page-phone-2.png', 1500], ['page-phone-3.png', 1000]]);
    assert.ok(!fs.existsSync(path.join(out, 'page-phone-4.png')), 'a part of an older, longer page is gone');
    const [wide] = await shoot(path.join(sb.dir, 'wide.html'), { out, views: ['phone'] });
    assert.equal(wide?.overflow, 700);

    assert.deepEqual([desktop, phone].map((s) => [path.basename(s.first ?? ''), ...size(s.first ?? '')]), [['page-desktop-first.png', 1440, 900], ['page-phone-first.png', 390, 844]], 'what a visitor sees before they scroll');
    const [onScreen] = await shoot(path.join(sb.dir, 'wide.html'), { out, views: ['desktop'] });
    assert.equal(onScreen?.first, undefined, 'a page of one screen has no other first screen');

    const side = await shootSide(desktop.file, phone.file, { out, name: 'home' });
    assert.equal(path.basename(side.file), 'side-home.png');
    assert.equal(size(side.file)[0], 1440);
    assert.deepEqual(fs.readdirSync(out).filter((f) => f.endsWith('.html')), []);
  });
});
