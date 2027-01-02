// What is measured on a page besides the sizes of its text (design-type.ts): the contrast of text (WCAG 2.2 AA 1.4.3),
// the size of targets (2.5.8), text that is cut, sideways scrolling (1.4.10), and Arabic letters and direction. Read in
// the rendered page by "deir shot", with no model. What cannot be measured is listed, and the critic looks at it.
import { loadDesignRules } from './design-gate.js';
import type { ShotView } from './shot.js';

export const PAGE_LIMITS = ['contrast', 'target', 'cut', 'scroll', 'arabic'] as const;
export type PageLimit = (typeof PAGE_LIMITS)[number];

export interface PageFault {
  limit: PageLimit;
  text: string;
  /** How bad it is: larger is worse, to compare a page with the product's current ones. */
  worse: number;
  /** Worth a look, never a refusal. */
  note?: true;
}

/** `at`: which element, and how far down the page: "#visit h2, 1240 px down". */
interface Place { text: string; at: string }
/** What READ_PAGE returns. */
export interface PageReading {
  contrast: (Place & { ratio: number; large: boolean; ink: string; ground: string })[];
  unsure: string[];
  targets: (Place & { width: number; height: number; crowded: boolean })[];
  cut: (Place & { how: 'cut' | 'dots' | 'moved'; off?: number })[];
  arabic: (Place & { how: 'spaced' | 'split' | 'left'; room?: number })[];
  /** The smallest field people type in. */
  field: { size: number; text: string; at: string } | null;
}

/** Shared by the page scripts: whether an element flows inside a line, whether a visitor sees it, and where it is. */
export const SEEN = `
  const inline = (e) => /^(inline|contents)/.test(getComputedStyle(e).display) && !/^inline-(block|flex|grid)/.test(getComputedStyle(e).display);
  const shown = (e) => {
    if (!e.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
    for (let p = e; p && p !== document.body; p = p.parentElement) {
      const r = p.getBoundingClientRect();
      if ((r.width < 2 || r.height < 2) && getComputedStyle(p).overflow !== 'visible') return false;
    }
    return true;
  };
  const where = (e) => {
    const up = e.id ? null : e.parentElement?.closest('[id]');
    return (up ? '#' + up.id + ' ' : '') + (e.id ? '#' + e.id : e.tagName.toLowerCase() + (e.classList[0] ? '.' + e.classList[0] : '')) + ', ' + Math.round(e.getBoundingClientRect().top + scrollY) + ' px down';
  };`;

/** Runs in the page: what sticks out sideways, and whether that is only a table, a map or code, which may. */
export const READ_WIDTH = `(() => {
  ${SEEN}
  const root = document.documentElement;
  const over = root.scrollWidth - root.clientWidth;
  if (over <= 1) return { over: 0 };
  const held = (e) => { for (let p = e.parentElement; p && p !== document.body; p = p.parentElement) if (getComputedStyle(p).overflowX !== 'visible') return true; return false; };
  // Only what stands past the end of the lines makes a page scroll: a menu that waits before their start does not.
  const box = root.getBoundingClientRect();
  const past = (r) => (getComputedStyle(root).direction === 'rtl' ? r.left < box.left - 1 : r.right > box.right + 1);
  const out = [...document.body.querySelectorAll('*')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && past(r) && !e.parentElement.closest('svg') && !held(e); });
  const deepest = out.filter((e) => !out.some((o) => o !== e && e.contains(o)));
  const first = deepest[0]?.closest('a,button') ?? deepest[0];
  const name = (first?.getAttribute('aria-label') ?? first?.textContent ?? '').trim().replace(/\\s+/g, ' ').slice(0, 30);
  return { over, table: deepest.length > 0 && deepest.every((e) => e.closest('table,pre,iframe')), what: first ? (name ? '"' + name + '" ' : 'an element ') + '(' + where(first) + ')' : '' };
})()`;
export interface PageWidth { over: number; table?: boolean; what?: string }

/** Runs in the page, after it settled. */
export const READ_PAGE = String.raw`(() => {
  ${SEEN}
  const styles = new Map();
  const css = (e) => styles.get(e) ?? (styles.set(e, getComputedStyle(e)), styles.get(e));
  const short = (t) => { const s = t.trim().replace(/\s+/g, ' '); return s.length > 40 ? s.slice(0, 40).trim() + '...' : s; };
  const ARABIC = /[\u0621-\u064a\u066e-\u06d3\u0750-\u077f\u08a0-\u08ff]/g;
  const arabicIn = (t) => (t.match(ARABIC) ?? []).length;
  const meets = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 2 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 2;
  const around = (rs) => ({ left: Math.min(...rs.map((r) => r.left)), right: Math.max(...rs.map((r) => r.right)), top: Math.min(...rs.map((r) => r.top)), bottom: Math.max(...rs.map((r) => r.bottom)) });
  const blockOf = (e) => { while (e !== document.body && inline(e)) e = e.parentElement; return e; };

  const texts = [];
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walk.nextNode()) {
    const node = walk.currentNode;
    const e = node.parentElement;
    if (!node.textContent.trim() || e.closest('svg,script,style,noscript,template,select,textarea') || !shown(e)) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    const rects = [...range.getClientRects()].filter((r) => r.width > 1 && r.height > 1);
    if (rects.length) texts.push({ node, e, rects, text: node.textContent });
  }

  // Contrast.
  const canvas = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true });
  const colours = new Map();
  const rgba = (c) => {
    if (colours.has(c)) return colours.get(c);
    const m = /^rgba?\(([\d.]+), ([\d.]+), ([\d.]+)(?:, ([\d.]+))?\)$/.exec(c);
    let v = m && [+m[1], +m[2], +m[3], m[4] === undefined ? 1 : +m[4]];
    if (!v) {
      canvas.clearRect(0, 0, 1, 1);
      canvas.fillStyle = c;
      canvas.fillRect(0, 0, 1, 1);
      const d = canvas.getImageData(0, 0, 1, 1).data;
      v = [d[0], d[1], d[2], d[3] / 255];
    }
    colours.set(c, v);
    return v;
  };
  const over = (top, under) => [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3])).concat(1);
  const light = (c) => { const [r, g, b] = c.map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const ratio = (a, b) => { const [x, y] = [light(a), light(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
  const hex = (c) => '#' + c.slice(0, 3).map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
  const clear = (c) => rgba(c)[3] === 0;
  // Pictures, and painted things that stand out of the flow: they may lie behind a text that is not inside them.
  const covers = [...document.body.querySelectorAll('*')].filter((e) => (/^(img|video|canvas|svg|iframe)$/i.test(e.tagName) && !e.parentElement.closest('svg')) || (!e.closest('svg') && (css(e).backgroundImage !== 'none' || (/absolute|fixed|sticky/.test(css(e).position) && !clear(css(e).backgroundColor)))))
    .map((e) => ({ e, r: e.getBoundingClientRect() })).filter((c) => c.r.width > 8 && c.r.height > 8);
  /** The colour behind an element's text and how much the text fades, or null when it is not one plain colour. */
  const behind = (e, box) => {
    const layers = [];
    let fade = 1;
    let solid = null;
    for (let p = e; p && !solid; p = p.parentElement) {
      const s = css(p);
      if (s.filter !== 'none' || (s.backdropFilter && s.backdropFilter !== 'none') || s.mixBlendMode !== 'normal' || s.backgroundImage !== 'none') return null;
      for (const w of ['::before', '::after']) {
        const q = getComputedStyle(p, w);
        if (q.content === 'none' || q.content === 'normal' || !/absolute|fixed/.test(q.position) || (q.backgroundImage === 'none' && clear(q.backgroundColor))) continue;
        if (parseFloat(q.width) > (box.right - box.left) * 0.5 && parseFloat(q.height) > (box.bottom - box.top) * 0.8) return null;
      }
      const c = rgba(s.backgroundColor);
      if (c[3] > 0) layers.push(c);
      if (c[3] === 1) solid = p;
      if (+s.opacity < 1) {
        if (layers.length) return null;
        fade *= +s.opacity;
      }
    }
    if (!solid && /dark/.test(css(document.documentElement).colorScheme)) return null;
    if (covers.some((c) => !c.e.contains(e) && !e.contains(c.e) && (!solid || solid.contains(c.e)) && meets(c.r, box))) return null;
    return { ground: layers.reverse().reduce((under, top) => over(top, under), [255, 255, 255, 1]), fade };
  };
  const contrast = [];
  const unsure = new Set();
  const judge = (e, text, box, ink) => {
    if (e.closest('[disabled],[aria-disabled=true],fieldset[disabled],[class*=logo i]')) return;
    const b = e.closest('[aria-hidden=true]') || clear(ink) ? null : behind(e, box);
    if (!b) return void unsure.add(short(text));
    const c = rgba(ink);
    const s = css(e);
    const size = parseFloat(s.fontSize);
    const seen = over([c[0], c[1], c[2], c[3] * b.fade], b.ground);
    contrast.push({ text: short(text), at: where(e), ratio: ratio(seen, b.ground), large: size >= 24 || (size >= 18.66 && +s.fontWeight >= 700), ink: hex(seen), ground: hex(b.ground) });
  };
  for (const t of texts) if (/[\p{L}\p{N}]/u.test(t.text)) judge(t.e, t.text, around(t.rects), css(t.e).webkitTextFillColor || css(t.e).color);
  for (const f of document.querySelectorAll('input,textarea,select')) {
    if (!shown(f) || /^(checkbox|radio|range|color|file|hidden|image)$/.test(f.type)) continue;
    const text = f.tagName === 'SELECT' ? f.selectedOptions[0]?.textContent : f.value || f.placeholder;
    if (text?.trim()) judge(f, text, f.getBoundingClientRect(), f.value ? css(f).color : getComputedStyle(f, '::placeholder').color);
  }

  const typed = [...document.querySelectorAll('input,textarea')].filter((f) => shown(f) && !f.disabled && !/^(checkbox|radio|range|color|file|hidden|image|button|submit|reset)$/.test(f.type))
    .map((f) => ({ at: where(f), size: parseFloat(css(f).fontSize), text: short(f.labels?.[0]?.textContent || f.getAttribute('aria-label') || f.placeholder || f.name || f.tagName.toLowerCase()) })).sort((a, b) => a.size - b.size);

  // Targets.
  const PRESS = 'a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=checkbox],[role=radio],[role=switch],[role=tab],[role=menuitem],[role=option]';
  const pressed = new Map();
  const reach = (e) => {
    const rs = [e, ...(inline(e) ? e.querySelectorAll('*') : [])].map((x) => x.getBoundingClientRect()).filter((r) => r.width > 0 && r.height > 0);
    if (!rs.length) return null;
    const b = around(rs);
    for (const w of ['::before', '::after']) {
      const q = getComputedStyle(e, w);
      if (q.content === 'none' || q.content === 'normal' || q.position !== 'absolute' || css(e).position === 'static' || q.pointerEvents === 'none') continue;
      const [dx, dy] = [(parseFloat(q.width) - (b.right - b.left)) / 2, (parseFloat(q.height) - (b.bottom - b.top)) / 2];
      if (dx > 0) { b.left -= dx; b.right += dx; }
      if (dy > 0) { b.top -= dy; b.bottom += dy; }
    }
    return b;
  };
  for (const e of document.querySelectorAll(PRESS)) {
    if (e.closest('[disabled],[aria-disabled=true]')) continue;
    const labels = [...(e.labels ?? [])].filter(shown);
    const own = shown(e);
    if (!own && !labels.length) continue;
    const text = e.getAttribute('aria-label') || e.textContent.trim() || labels[0]?.textContent || e.title || e.querySelector('img[alt]')?.alt || '<' + e.tagName.toLowerCase() + '>';
    if (/^(checkbox|radio)$/.test(e.type)) {
      // A bare box as the browser draws it is the browser's.
      if (!labels.length && css(e).appearance !== 'none' && e.offsetWidth <= 16) continue;
      pressed.set(e, { e, text, b: around([...labels, ...(own ? [e] : [])].map((x) => x.getBoundingClientRect())) });
      continue;
    }
    if (!own || e.type === 'range') continue;
    if (inline(e)) {
      const around = blockOf(e);
      const rest = [...around.childNodes].map((c) => (c === e || c.contains?.(e) ? '' : c.nodeType === 3 || (c.nodeType === 1 && !c.matches(PRESS) && !c.querySelector(PRESS)) ? c.textContent : '')).join('');
      if ((rest.match(/\p{L}/gu) ?? []).length >= 3) continue;
    }
    const b = reach(e);
    // A link over two lines is its lines, not the box around them.
    const lines = inline(e) ? [...e.getClientRects()] : [];
    if (b) pressed.set(e, { e, text, b, ...(lines.length > 1 ? { lines } : {}) });
  }
  const all = [...pressed.values()].map((t) => ({ ...t, w: t.b.right - t.b.left, h: t.b.bottom - t.b.top, x: (t.b.left + t.b.right) / 2, y: (t.b.top + t.b.bottom) / 2 }));
  const little = (t) => t.w < 23.5 || t.h < 23.5;
  const targets = all.map((t) => ({
    text: short(t.text), at: where(t.e), width: Math.round(t.w), height: Math.round(t.h),
    // A small one is fine with room around it: a circle of 24 on it touches no other target.
    crowded: little(t) && all.some((o) => {
      if (o === t || o.e.contains(t.e) || t.e.contains(o.e)) return false;
      if (little(o) && Math.hypot(o.x - t.x, o.y - t.y) < 24) return true;
      return (o.lines ?? [o.b]).some((r) => Math.hypot(Math.max(r.left - t.x, 0, t.x - r.right), Math.max(r.top - t.y, 0, t.y - r.bottom)) < 12);
    }),
  }));

  // Cut text.
  const cut = new Map();
  const wide = document.documentElement.clientWidth;
  const scrolls = document.documentElement.scrollWidth > wide + 1;
  const whole = (t) => t.trim().replace(/\s+/g, ' ');
  for (const t of texts) {
    const block = blockOf(t.e);
    let out = false;
    let [x, y] = [true, true];
    for (let p = t.e; p && p !== document.body; p = p.parentElement) {
      const s = css(p);
      if (out && s.position === 'static') continue;
      out = s.position === 'absolute';
      const [hideX, hideY] = [/hidden|clip/.test(s.overflowX), /hidden|clip/.test(s.overflowY)];
      if ((hideX && s.textOverflow === 'ellipsis' && p.scrollWidth > p.clientWidth + 1) || (hideY && s.webkitLineClamp !== 'none' && p.scrollHeight > p.clientHeight + 1)) {
        const full = whole(p.textContent);
        // The rest stands in a name or a title, in what it opens, or elsewhere on the page.
        const told = [...document.querySelectorAll('[title],[aria-label]')].some((e) => (e.contains(p) || p.contains(e)) && [e.title, e.getAttribute('aria-label') ?? ''].some((v) => whole(v).includes(full)));
        const opens = p.closest('a[href],summary') || p.querySelector('a[href]');
        const again = texts.some((o) => !p.contains(o.e) && whole(blockOf(o.e).textContent).includes(full) && !/ellipsis/.test(css(blockOf(o.e)).textOverflow) && css(blockOf(o.e)).webkitLineClamp === 'none');
        if (!told && !opens && !again) cut.set(p, { text: short(full), at: where(p), how: 'dots' });
        x = y = false;
        break;
      }
      if (/auto|scroll/.test(s.overflowX)) x = false;
      if (/auto|scroll/.test(s.overflowY)) y = false;
      if (!(hideX && x) && !(hideY && y)) { if (s.position === 'fixed') break; continue; }
      const r = p.getBoundingClientRect();
      const box = { left: r.left + p.clientLeft, top: r.top + p.clientTop, right: r.left + p.clientLeft + p.clientWidth, bottom: r.top + p.clientTop + p.clientHeight };
      const seen = t.rects.filter((q) => meets(q, box));
      if (!seen.length) { x = y = false; break; }
      const side = hideX && x && seen.some((q) => box.left - q.left > 2 || q.right - box.right > 2);
      const down = hideY && y && t.rects.some((q) => Math.max(box.top - q.top, q.bottom - box.bottom) > q.height * 0.35);
      if (side || down) {
        const b = block.getBoundingClientRect();
        // An item of a row that moves, or text with a button that opens it.
        const moved = side && block !== p && (b.left < box.left - 2 || b.right > box.right + 2) && (p.children.length > 1 || p.firstElementChild?.children.length > 1);
        const folded = down && p.parentElement.querySelector('[aria-expanded=false]');
        const off = side ? Math.max(...seen.map((q) => Math.max(box.left - q.left, q.right - box.right))) : Math.max(...t.rects.map((q) => Math.max(box.top - q.top, q.bottom - box.bottom)));
        cut.set(p, { text: short(t.text), at: where(p), off: Math.round(off), how: moved || folded ? 'moved' : 'cut' });
        x = y = false;
        break;
      }
      if (s.position === 'fixed') break;
    }
    if (x && !scrolls && t.rects.some((q) => (q.left < -2 && q.right > 2) || (q.right > wide + 2 && q.left < wide - 2))) cut.set(block, { text: short(t.text), at: where(block), off: Math.round(Math.max(...t.rects.map((q) => Math.max(-q.left, q.right - wide)))), how: 'cut' });
  }

  // Arabic.
  const arabic = new Map();
  const ENDS = /[\u0621-\u0625\u0627\u0629\u062f-\u0632\u0648\u0649\u0671-\u0673\u0675-\u0677\u0688-\u0699\u06c0-\u06cb\u06cf\u06d2\u06d3\u06d5]$/;
  const bare = (t) => t.replace(/[\u064b-\u065f\u0670]/g, '');
  const room = (e) => Math.max(...['paddingLeft', 'paddingRight', 'marginLeft', 'marginRight', 'borderLeftWidth', 'borderRightWidth'].map((k) => parseFloat(css(e)[k]) || 0));
  const apart = (e) => !inline(e) || room(e) > 0;
  const blocks = new Map();
  let run = [];
  texts.forEach((t, i) => {
    const block = blockOf(t.e);
    if (arabicIn(t.text) >= 2 && Math.abs(parseFloat(css(t.e).letterSpacing) || 0) > 0.01) arabic.set('s' + texts.findIndex((o) => blockOf(o.e) === block), { text: short(t.text), at: where(block), room: parseFloat(css(t.e).letterSpacing), how: 'spaced' });
    if (!t.e.closest('code,pre,kbd,samp')) blocks.set(block, (blocks.get(block) ?? '') + ' ' + t.text);
    const next = texts[i + 1];
    const [a, b] = [bare(t.text), bare(next?.text ?? '')];
    const joins = next && arabicIn(a.slice(-1)) && arabicIn(b.slice(0, 1)) && !ENDS.test(a);
    // One element inside a word, with room of its own; a row of links has none of its text beside them.
    const [inside, outside] = next ? (next.e.contains(t.e) ? [t.e, next.e] : t.e.contains(next.e) ? [next.e, t.e] : []) : [];
    if (joins && inside && inside !== outside) for (let p = inside; p !== outside; p = p.parentElement) if (apart(p)) { arabic.set('j' + i, { text: short(blockOf(outside).textContent), at: where(blockOf(outside)), room: room(p), how: 'split' }); break; }
    // Every letter in an element of its own.
    if (arabicIn(a) === 1 && a.trim().length === 1 && apart(t.e)) run.push(t);
    else run = [];
    if (run.length === 3) arabic.set('r' + i, { text: short(t.e.parentElement.textContent), at: where(t.e.parentElement), room: room(t.e), how: 'split' });
  });
  const plain = (t) => t.replace(/\S+@\S+|(https?:|www\.)\S+/g, ' ');
  const count = (t) => [arabicIn(t), (t.match(/\p{L}/gu) ?? []).length];
  const mostly = (t, least) => { const [a, l] = count(t); return a >= least && a * 2 > l; };
  const left = [...blocks].filter(([e, t]) => css(e).direction === 'ltr' && mostly(plain(t), 10));
  if (css(document.body).direction === 'ltr' && mostly(plain([...blocks.values()].join(' ')), 40)) arabic.set('page', { text: 'the whole page', at: 'html, 0 px down', how: 'left' });
  else left.forEach(([e, t], i) => arabic.set('l' + i, { text: short(t), at: where(e), how: 'left' }));

  return { contrast, unsure: [...unsure], targets, cut: [...cut.values()], arabic: [...arabic.values()], field: typed[0] ?? null };
})()`;

/** Only the worst few are told: one cause often has many places. */
const TOLD = 6;
const more = (n: number) => (n > 1 ? ` (and ${n - 1} more like it)` : '');
/** The worst few, and on the last of them how many more there are. */
const told = <T>(all: T[], tell: (x: T) => PageFault): PageFault[] =>
  all.slice(0, TOLD).map(tell).map((f, i) => (i === TOLD - 1 && all.length > TOLD ? { ...f, text: `${f.text}; ${all.length - TOLD} more of this kind` } : f));
const named = (p: Place) => `"${p.text}" (${p.at})`;

/** What breaks a limit on a page, and what is worth a look. */
export function pageFaults(page: PageReading, widths: { at: number; width: PageWidth }[], view: ShotView): PageFault[] {
  const { contrast, target } = loadDesignRules().type;
  const out: PageFault[] = [];
  const pairs = new Map<string, PageReading['contrast']>();
  for (const c of page.contrast) {
    if (c.ratio >= (c.large ? contrast.large : contrast.text)) continue;
    const key = `${c.ink} ${c.ground} ${c.large}`;
    pairs.set(key, [...(pairs.get(key) ?? []), c]);
  }
  out.push(...told([...pairs.values()].sort((a, b) => a[0]!.ratio - b[0]!.ratio), ([c, ...same]) => {
    const others = same.map((x) => /(\d+) px down$/.exec(x.at)?.[1]);
    const like = same.length ? ` and ${same.length} more like it (${others.slice(0, 8).join(', ')}${others.length > 8 ? ', ...' : ''} px down)` : '';
    // Cut, not rounded: 4.496 is not 4.5.
    return { limit: 'contrast', worse: 21 - c!.ratio, text: `${named(c!)}${like} has a contrast of ${Math.floor(c!.ratio * 100) / 100}:1 (${c!.ink} on ${c!.ground}); at least ${c!.large ? contrast.large : contrast.text}:1${c!.large ? ' for large text' : ''}` };
  }));
  const least = (t: { width: number; height: number }) => Math.min(t.width, t.height);
  out.push(...told(page.targets.filter((x) => x.crowded).sort((a, b) => least(a) - least(b)), (t) => (
    { limit: 'target', worse: target.least - least(t), text: `${named(t)} is ${t.width} x ${t.height} px to press, with another target beside it; at least ${target.least} x ${target.least}, or that much room around it` })));
  const small = view === 'phone' ? page.targets.filter((t) => !t.crowded && least(t) < target.phone).sort((a, b) => least(a) - least(b)) : [];
  if (small[0]) out.push({ limit: 'target', worse: 0, note: true, text: `${named(small[0])}${more(small.length)} is ${small[0].width} x ${small[0].height} px to press; ${target.phone} x ${target.phone} is better for a thumb` });
  const CUT = {
    cut: (c: { off?: number }) => `is cut off by ${c.off} px; at most 0 px`,
    dots: () => 'ends in "…" and the full text was not found elsewhere on the page: check that people can reach it',
    moved: () => 'is cut at the edge of a row that moves or a part that opens: check that it is meant',
  };
  out.push(...told(page.cut, (c) => ({ limit: 'cut', worse: c.off ?? 1, text: `${named(c)} ${CUT[c.how](c)}`, ...(c.how === 'cut' ? {} : { note: true }) })));
  const { at, width } = widths.find((w) => w.width.over > 0) ?? {};
  if (at && width) out.push({ limit: 'scroll', worse: width.over, text: `${width.what ? `${width.what} sticks out, so the page scrolls sideways: it` : 'the page scrolls sideways: it'} is ${at + width.over} px wide; at most ${at} px on this screen`, ...(width.table ? { note: true } : {}) });
  const ARABIC = {
    spaced: (a: { room?: number }) => `has a letter-spacing of ${a.room} px, which breaks the joins of Arabic; it must be 0 px`,
    split: (a: { room?: number }) => `has an element with ${a.room ? `${a.room} px of room` : 'a box'} of its own inside an Arabic word, so the letters do not join; it must be ${a.room ? '0 px' : 'inline'}`,
    left: () => 'is Arabic that runs from the left; it must have dir="rtl"',
  };
  out.push(...told(page.arabic, (a) => ({ limit: 'arabic', worse: 1, text: `${named(a)} ${ARABIC[a.how](a)}` })));
  return out;
}
