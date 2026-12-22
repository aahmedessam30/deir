// @ts-nocheck
// A headless stage for the office engine (src/office/engine.ts): stub DOM, canvas and three.js, as in the
// prototype's own test runner (deir-design/office-page/tests/run.js), so the same checks run in node.
import { createOfficeEngine } from '../src/office/engine.js';

export function makeEl(tag, id) {
  const el = {
    tagName: tag, id, style: {}, dataset: {}, attrs: {}, children: [], hidden: false, disabled: false, textContent: '', handlers: {}, parentNode: null,
    className: '', classList: { toggle() {}, add() {}, remove() {} },
    setAttribute(k, v) { this.attrs[k] = String(v); }, getAttribute(k) { return this.attrs[k] ?? null; },
    append(...n) { for (const x of n) if (typeof x === 'object') { this.children.push(x); x.parentNode = this; } },
    insertBefore(n, ref) { const i = this.children.indexOf(ref); this.children.splice(i < 0 ? this.children.length : i, 0, n); n.parentNode = this; },
    removeChild(n) { this.children = this.children.filter((c) => c !== n); n.parentNode = null; return n; },
    remove() {}, contains() { return false; }, focus() {},
    addEventListener(t, f) { (this.handlers[t] = this.handlers[t] || []).push(f); },
    removeEventListener(t, f) { this.handlers[t] = (this.handlers[t] || []).filter((g) => g !== f); },
    getBoundingClientRect() { return { left: 0, top: 0 }; }, setPointerCapture() {},
    getContext(kind) { return kind === '2d' ? ctxStub() : {}; }, clientWidth: 0, clientHeight: 0,
  };
  return el;
}
export function ctxStub() {
  let font = '12px x';
  const target = { measureText: (s) => ({ width: String(s).length * parseFloat(font.match(/(\d+)px/)[1]) * 0.56 }) };
  const grad = { addColorStop() {} }; // gradients and patterns
  return new Proxy(target, { get: (t, k) => (k in t ? t[k] : k === 'font' ? font : () => grad), set: (t, k, v) => { if (k === 'font') font = v; return true; } });
}
export function threeStub() { // any constructor, method or property works; numbers read as 0
  const make = () => {
    const store = {};
    const fn = function () {};
    return new Proxy(fn, {
      get: (t, k) => (k === Symbol.toPrimitive ? () => 0 : k === 'then' ? undefined : k in store ? store[k] : (store[k] = make())),
      set: (t, k, v) => { store[k] = v; return true; }, apply: () => make(), construct: () => make(),
    });
  };
  return make();
}

const tick = () => new Promise((r) => setImmediate(r));

/**
 * Start an engine on a stub page. load: 'ok' (stub three), 'error' (the import fails), or a function
 * returning the three namespace (for example the real three@0.128 with a stubbed renderer).
 */
export async function boot({ W = 1200, H = 700, webgl = true, load = 'ok', reducedMotion = false, plan, demo, theme = 'light' } = {}) {
  const raf = [];
  const feed = [], states = [];
  let needs = [], closed = [], tags = [];
  const selects = [], approvals = [];
  const host = makeEl('div', 'scene');
  host.clientWidth = W; host.clientHeight = H;
  const document = {
    fonts: { addEventListener() {}, removeEventListener() {} },
    createElement: (tag) => { const e = makeEl(tag); if (tag === 'canvas') e.getContext = (k) => (k === '2d' ? ctxStub() : webgl ? {} : null); return e; },
  };
  const win = { devicePixelRatio: 2, WebGLRenderingContext: webgl ? function () {} : undefined };
  let cancelled = 0, observers = 0;
  const env = {
    document, window: win, performance,
    requestAnimationFrame: (f) => { raf.push(f); return raf.length; },
    cancelAnimationFrame: () => { cancelled++; },
    ResizeObserver: class { observe() { observers++; } disconnect() { observers--; } },
    console: { error() {} },
  };
  const loadThree = load === 'ok' ? async () => threeStub() : load === 'error' ? async () => { throw new Error('no three'); } : load;
  const engine = createOfficeEngine({ host, env, plan, demo, theme, reduced: reducedMotion, view: '3d', loadThree,
    on: { feed: (f) => feed.push(f), needs: (n) => { needs = n; }, state: (s) => states.push(s), closed: (c) => { closed = c; }, select: (s) => selects.push(s), approval: (id) => approvals.push(id), tags: (r) => { tags = r; } } });
  await tick(); await tick();
  let t = 1000;
  const step = (n, ms = 16) => { for (let i = 0; i < n; i++) { t += ms; const f = raf.shift(); if (!f) return; f(t); } };
  return { api: engine.test, engine, host, step, feed, states, selects, approvals, get needs() { return needs; }, get closed() { return closed; }, get tags() { return tags; }, get cancelled() { return cancelled; }, get observers() { return observers; }, raf };
}

export const rectOverlap = (a, b, gap = 0) => a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap;

/** Segment p-q crosses wall segment w (the prototype's test). */
export function crossesWall(p, q, w) {
  const [ax, ay, bx, by] = w, d = (q[0] - p[0]) * (by - ay) - (q[1] - p[1]) * (bx - ax);
  if (Math.abs(d) < 1e-9) return false;
  const t = ((ax - p[0]) * (by - ay) - (ay - p[1]) * (bx - ax)) / d, u = ((ax - p[0]) * (q[1] - p[1]) - (ay - p[1]) * (q[0] - p[0])) / d;
  return t > 1e-6 && t < 1 - 1e-6 && u >= -0.05 && u <= 1.05;
}

/** Floor layout checks shared by the demo floor and generated floors; throws on the first problem. */
export function checkLayout(api, assert) {
  const rooms = api.ROOMS;
  for (let i = 0; i < rooms.length; i++) for (let j = i + 1; j < rooms.length; j++) {
    const [a0, b0, a1, b1] = rooms[i].r, [c0, d0, c1, d1] = rooms[j].r;
    const gx = Math.max(c0 - a1, a0 - c1), gy = Math.max(d0 - b1, b0 - d1), gap = Math.max(gx, gy);
    assert(gap - api.WALL_T >= api.DESK_W, `${rooms[i].id}/${rooms[j].id} clear gap ${(gap - api.WALL_T).toFixed(2)} < desk ${api.DESK_W}`);
  }
  const desks = api.agents.map((a) => [a.dept, api.deskRect(a.desk)]).concat([['you', api.deskRect(api.ME.desk)]]);
  desks.forEach(([dept, [x0, y0, x1, y1]], i) => {
    const [rx0, ry0, rx1, ry1] = api.R[dept].r, m = api.WALL_T / 2 + 0.1;
    assert(x0 >= rx0 + m && y0 >= ry0 + m && x1 <= rx1 - m && y1 <= ry1 - m, `desk ${i} in ${dept} pokes out of its room`);
    desks.forEach(([, o], j) => { if (j > i) assert(!(x0 < o[2] + 0.6 && o[0] < x1 + 0.6 && y0 < o[3] + 0.6 && o[1] < y1 + 0.6), `desks ${i} and ${j} closer than 0.6`); });
  });
  const dk = desks.map(([, d]) => d);
  const spots = api.agents.filter((a) => a.status !== 'off').map((a) => [a.id, api.seatSpot(a)]);
  const visit = (b) => api.visitSpot(b);
  const targets = spots.concat(api.agents.map((b) => ['visit ' + b.id, visit(b)]), api.SLOTS.map((s, i) => ['slot ' + i, { x: s[0], y: s[1], room: 'you', via: [] }]));
  const segs = [];
  for (const [fid, from] of spots) for (const [tid, to] of targets) {
    const pts = [[from.x, from.y]].concat(api.route(from, to));
    for (let k = 1; k < pts.length; k++) {
      const p = pts[k - 1], q = pts[k]; segs.push([p, q]);
      for (const w of api.WALLS) assert(!crossesWall(p, q, w), `${fid} -> ${tid} crosses wall ${w}`);
      for (let s = 0; s <= 20; s++) {
        const x = p[0] + (q[0] - p[0]) * s / 20, y = p[1] + (q[1] - p[1]) * s / 20;
        dk.forEach((d) => assert(!(x > d[0] - 0.12 && x < d[2] + 0.12 && y > d[1] - 0.12 && y < d[3] + 0.12), `${fid} -> ${tid} walks through a desk at ${x.toFixed(2)},${y.toFixed(2)}`));
      }
    }
  }
  const dist = (p, [a, q]) => { const dx = q[0] - a[0], dy = q[1] - a[1], l = dx * dx + dy * dy, t = l ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l)) : 0; return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy); };
  api.DECOR.forEach((d) => {
    const r = api.DECOR_R[d.t], near = segs.length ? Math.min(...segs.map((s) => dist([d.x, d.y], s))) : Infinity;
    assert(near >= r + 0.25, `${d.t} at ${d.x},${d.y} is ${near.toFixed(2)} from a walking route`);
    api.WALLS.forEach((w) => { const dw = dist([d.x, d.y], [[w[0], w[1]], [w[2], w[3]]]); assert(dw >= r + api.WALL_T / 2 - 1e-9, `${d.t} at ${d.x},${d.y} touches a wall`); });
  });
  return segs.length;
}
