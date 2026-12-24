// Arabic text keeps Latin names readable (each Latin run in an isolate), and {placeholders} that rich()
// fills with elements stay intact, or the page shows "{branch}" instead of the branch.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isolateLatin, setDictionary, setLocale, t } from '../src/lib/i18n.js';

const FSI = '\u2068';
const PDI = '\u2069';

describe('isolateLatin', () => {
  it('wraps a Latin run inside Arabic text', () => {
    assert.equal(isolateLatin('فرع main جاهز'), `فرع ${FSI}main${PDI} جاهز`);
  });

  it('leaves {placeholders} as they are', () => {
    const out = isolateLatin('branch {branch} · فُتح {time}');
    assert.ok(out.includes('{branch}') && out.includes('{time}'), out);
    assert.ok(out.startsWith(`${FSI}branch${PDI}`), out);
  });

  it('returns text without Arabic letters unchanged', () => {
    assert.equal(isolateLatin('Branch {branch} opened {time}'), 'Branch {branch} opened {time}');
  });
});

describe('t with a context', () => {
  it('shows "Fix|kind" as Fix in English and as its own word in Arabic, apart from "Fix"', () => {
    setDictionary({ Fix: 'الإصلاح', 'Fix|kind': 'إصلاح' });
    setLocale('en');
    assert.equal(t('Fix|kind'), 'Fix');
    setLocale('ar');
    assert.deepEqual([t('Fix|kind'), t('Fix'), t('Docs|kind')], ['إصلاح', 'الإصلاح', 'Docs']);
    setLocale('en');
  });
});
