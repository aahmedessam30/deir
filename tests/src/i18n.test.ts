// The dashboard in Arabic: every English text passed to t()/tp() has an Arabic entry, the Arabic keeps the
// same {placeholders}, and the layout uses logical (RTL-safe) spacing classes.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import { DEPARTMENT_COLOURS, DEPARTMENT_ICONS } from '@deir/core';

const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'apps', 'web', 'src');
const PLURAL = new Set(['zero', 'one', 'two', 'few', 'many', 'other']);

function sources(dir: string, out: string[] = []): string[] {
  for (const n of fs.readdirSync(dir)) {
    const p = path.join(dir, n);
    if (fs.statSync(p).isDirectory()) {
      if (n !== 'i18n') sources(p, out);
    } else if (/\.tsx?$/.test(n) && !n.endsWith('.d.ts')) out.push(p);
  }
  return out;
}

const unquote = (s: string) => s.replace(/\\(['"`\\])/g, '$1');

/** English texts used in code: t('...'), tr('...') and the `other` form of tp(n, '...', '...'). */
function usedKeys(): Map<string, string> {
  const used = new Map<string, string>();
  const str = String.raw`(['"\`])((?:\\.|(?!\1).)*)\1`;
  const tRe = new RegExp(String.raw`\b(?:t|tr)\(\s*` + str, 'g');
  const tpRe = new RegExp(String.raw`\btp\(\s*[^,]+,\s*(['"\`])(?:\\.|(?!\1).)*\1\s*,\s*(['"\`])((?:\\.|(?!\2).)*)\2`, 'g');
  for (const f of sources(WEB)) {
    const s = fs.readFileSync(f, 'utf8').replace(/^\s*(\/\/|\*).*$/gm, '');
    for (const m of s.matchAll(tRe)) if (!(m[1] === '`' && m[2]!.includes('${'))) used.set(unquote(m[2]!), path.relative(WEB, f));
    for (const m of s.matchAll(tpRe)) used.set(unquote(m[3]!), path.relative(WEB, f));
  }
  return used;
}

/** Arabic entries by key, read from the dictionary files as text: key -> value text (or the plural object's text). */
function dictionary(): Map<string, string> {
  const dict = new Map<string, string>();
  const dir = path.join(WEB, 'i18n', 'ar');
  for (const n of fs.readdirSync(dir)) {
    const s = fs.readFileSync(path.join(dir, n), 'utf8');
    const re = /^\s*(?:'((?:\\.|[^'])*)'|"((?:\\.|[^"])*)"|([A-Za-z_]\w*))\s*:\s*(.*)$/gm;
    for (const m of s.matchAll(re)) {
      const key = unquote(m[1] ?? m[2] ?? m[3]!);
      if (PLURAL.has(key) || key === 'AR') continue;
      dict.set(key, m[4]!);
    }
  }
  return dict;
}

const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

describe('the dashboard in Arabic', () => {
  const used = usedKeys();
  const dict = dictionary();

  it('has an Arabic entry for every text the screens translate', () => {
    assert.ok(used.size > 800, `found ${used.size} texts`);
    const missing = [...used].filter(([k]) => !dict.has(k)).map(([k, f]) => `${f}: ${k}`);
    assert.deepEqual(missing, []);
  });

  it('draws and names every colour and icon a department can have', () => {
    const form = fs.readFileSync(path.join(WEB, 'components', 'agents', 'Department.tsx'), 'utf8');
    const palette = fs.readFileSync(path.join(WEB, 'office', 'floor-config.ts'), 'utf8').split('DEPARTMENT_PALETTE')[1]!;
    const wrong: string[] = [];
    for (const icon of DEPARTMENT_ICONS) {
      const label = new RegExp(`^ +'?${icon}'?: \\[\\w+, '([^']+)'\\],`, 'm').exec(form)?.[1];
      if (!label || !dict.has(label)) wrong.push(`icon ${icon}`);
    }
    for (const colour of DEPARTMENT_COLOURS) {
      const label = new RegExp(`\\b${colour}: '([^']+)'`).exec(form)?.[1];
      if (!label || !dict.has(label) || !new RegExp(`^ +${colour}: \\{ c:`, 'm').test(palette)) wrong.push(`colour ${colour}`);
    }
    assert.deepEqual(wrong, []);
  });

  it('keeps the placeholders of each text', () => {
    const wrong: string[] = [];
    for (const [k] of used) {
      const v = dict.get(k);
      if (!v || !v.trim().startsWith("'") || !k.includes('{')) continue; // plural objects span lines
      const ar = /^'((?:\\.|[^'])*)'/.exec(v.trim())?.[1] ?? '';
      if (placeholders(ar).join() !== placeholders(k).join()) wrong.push(`${k} -> ${ar}`);
    }
    assert.deepEqual(wrong, []);
  });

  it('defines each text once across the dictionary files (a later file would silently win)', () => {
    const dir = path.join(WEB, 'i18n', 'ar');
    const where = new Map<string, string[]>();
    for (const n of fs.readdirSync(dir)) {
      const s = fs.readFileSync(path.join(dir, n), 'utf8');
      for (const m of s.matchAll(/^  (?:'((?:\\.|[^'])*)'|"((?:\\.|[^"])*)"|([A-Za-z_]\w*))\s*:/gm)) {
        const key = unquote(m[1] ?? m[2] ?? m[3]!);
        where.set(key, [...(where.get(key) ?? []), n]);
      }
    }
    const twice = [...where].filter(([, files]) => files.length > 1).map(([k, files]) => `${k}: ${files.join(', ')}`);
    assert.deepEqual(twice, []);
  });

  it('uses logical spacing, so Arabic mirrors the layout', () => {
    const physical = /className=["'`{][^"'`]*\b(ml|mr|pl|pr)-\d/;
    const bad = sources(WEB).filter((f) => physical.test(fs.readFileSync(f, 'utf8'))).map((f) => path.relative(WEB, f));
    assert.deepEqual(bad, []);
  });

  it('sets lang and dir on the page and keeps Western digits', () => {
    const lib = fs.readFileSync(path.join(WEB, 'lib', 'i18n.ts'), 'utf8');
    assert.match(lib, /root\.dir = locale === 'ar' \? 'rtl' : 'ltr'/);
    assert.match(lib, /ar-EG-u-nu-latn/);
  });
});
