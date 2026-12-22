// @ts-nocheck
// The approved office prototype's 26 headless checks (deir-design/office-page/tests/run.js), ported to run
// against the engine module (src/office/engine.ts) on the prototype's own floor (Demo), in node.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { boot, crossesWall, makeEl, rectOverlap } from './office-harness.js';

const info = (m) => console.log('# INFO ' + m);

describe('office engine: the prototype checks (demo floor)', () => {
  // ---------- layout ----------
  it('no two rooms overlap or touch; every gap leaves a corridor at least one desk wide', async () => {
    const { api, engine } = await boot();
    const rooms = api.ROOMS;
    for (let i = 0; i < rooms.length; i++) for (let j = i + 1; j < rooms.length; j++) {
      const [a0, b0, a1, b1] = rooms[i].r, [c0, d0, c1, d1] = rooms[j].r;
      const gx = Math.max(c0 - a1, a0 - c1), gy = Math.max(d0 - b1, b0 - d1), gap = Math.max(gx, gy);
      assert.ok(gap - api.WALL_T >= api.DESK_W, `${rooms[i].id}/${rooms[j].id} clear gap ${(gap - api.WALL_T).toFixed(2)} < desk ${api.DESK_W}`);
    }
    engine.destroy();
  });

  it('every desk sits fully inside its room, clear of walls and of other desks', async () => {
    const { api, engine } = await boot();
    const desks = api.agents.map((a) => [a.dept, api.deskRect(a.desk)]).concat([['you', api.deskRect(api.ME.desk)]]);
    desks.forEach(([dept, [x0, y0, x1, y1]], i) => {
      const [rx0, ry0, rx1, ry1] = api.R[dept].r, m = api.WALL_T / 2 + 0.1;
      assert.ok(x0 >= rx0 + m && y0 >= ry0 + m && x1 <= rx1 - m && y1 <= ry1 - m, `desk ${i} in ${dept} pokes out of its room`);
      desks.forEach(([, o], j) => { if (j > i) assert.ok(!(x0 < o[2] + 0.6 && o[0] < x1 + 0.6 && y0 < o[3] + 0.6 && o[1] < y1 + 0.6), `desks ${i} and ${j} closer than 0.6`); });
    });
    engine.destroy();
  });

  it('every walk path goes through doorways and corridors, never through a wall or a desk', async () => {
    const { api, engine } = await boot();
    const desks = api.agents.map((a) => api.deskRect(a.desk)).concat([api.deskRect(api.ME.desk)]);
    const spots = api.agents.filter((a) => a.status !== 'off').map((a) => [a.id, api.seatSpot(a)]);
    const visit = (b) => api.visitSpot(b);
    const targets = spots.concat(api.agents.map((b) => ['visit ' + b.id, visit(b)]), api.SLOTS.map((s, i) => ['slot ' + i, { x: s[0], y: s[1], room: 'you', via: [] }]));
    let n = 0;
    for (const [fid, from] of spots) for (const [tid, to] of targets) {
      const pts = [[from.x, from.y]].concat(api.route(from, to));
      for (let k = 1; k < pts.length; k++) {
        const p = pts[k - 1], q = pts[k]; n++;
        for (const w of api.WALLS) assert.ok(!crossesWall(p, q, w), `${fid} -> ${tid} crosses wall ${w}`);
        for (let s = 0; s <= 20; s++) {
          const x = p[0] + (q[0] - p[0]) * s / 20, y = p[1] + (q[1] - p[1]) * s / 20;
          desks.forEach((d) => assert.ok(!(x > d[0] - 0.12 && x < d[2] + 0.12 && y > d[1] - 0.12 && y < d[3] + 0.12), `${fid} -> ${tid} walks through a desk at ${x.toFixed(2)},${y.toFixed(2)}`));
        }
      }
    }
    info(`walk segments checked: ${n}`);
    engine.destroy();
  });

  for (const [W, H, tag] of [[1200, 700, 'desktop 1200x700'], [1440, 860, 'desktop 1440x860'], [390, 520, 'phone 390x520']]) {
    for (const which of ['2d', '3d']) {
      it(`room signs do not overlap each other or anything else, ${which.toUpperCase()} default view, ${tag}`, async () => {
        const b = await boot({ W, H });
        const V = which === '2d' ? b.api.V2 : b.api.V3;
        if (which === '3d') b.api.setPr3(b.api.o3);
        const placed = b.api.layoutLabels(b.api.buildItems(V), b.api.S.W, b.api.S.H);
        const signs = placed.filter((i) => i.kind === 'sign');
        const want = which === '2d' ? b.api.ROOMS.filter((r) => { const q = b.api.V2.signAt(r); return q.x > -40 && q.x < W + 40 && q.y > -40 && q.y < H + 40; }).length : null;
        if (want !== null) assert.equal(signs.length, want, 'some on-screen signs missing');
        signs.forEach((s) => assert.ok(!s.forced, `sign ${s.text} had to be forced`));
        for (let i = 0; i < placed.length; i++) for (let j = i + 1; j < placed.length; j++) {
          const p = placed[i], q = placed[j];
          if (p.kind === 'sign' || q.kind === 'sign') assert.ok(!rectOverlap({ x: p.rx, y: p.ry, w: p.w, h: p.h }, { x: q.rx, y: q.ry, w: q.w, h: q.h }), `${p.text || 'bubble'} overlaps ${q.text || 'bubble'}`);
        }
        signs.forEach((sg) => { // the closest doorway on screen to each sign is its own room's
          const cx = sg.rx + sg.w / 2, cy = sg.ry + sg.h / 2, own = b.api.ROOMS.find((r) => r.name === sg.text);
          const dist = (r) => { const d = V.doorAt(r); return Math.hypot(d.x - cx, d.y - cy); };
          const nearest = b.api.ROOMS.reduce((m, r) => (dist(r) < dist(m) ? r : m));
          assert.equal(nearest.id, own.id, `sign ${sg.text} is closer to the ${nearest.name} door`);
        });
        b.engine.destroy();
      });
    }
  }

  // ---------- simulation through both views ----------
  it('shared loop: 3D by default, switching to 2D mid-walk keeps positions, bubbles, Needs you and feed', async () => {
    const b = await boot();
    assert.equal(b.api.view, '3d'); assert.ok(b.api.ready3, '3D did not start with the stubbed library');
    let walker = null;
    for (let i = 0; i < 4000 && !walker; i++) { b.step(1); walker = b.api.agents.find((a) => a.path.length > 2); }
    assert.ok(walker, 'nobody walked');
    const before = { x: walker.x, y: walker.y, path: walker.path.length, feed: b.feed.length };
    b.api.setView('2d'); b.step(1, 0);
    assert.equal(b.api.view, '2d'); assert.ok(!b.api.c2.hidden && b.api.ov.hidden, 'canvases not switched');
    assert.ok(Math.abs(walker.x - before.x) < 1e-9 && walker.path.length === before.path, 'switching moved the walker');
    b.step(600); b.api.setView('3d'); b.step(600);
    assert.ok(b.feed.length > before.feed, 'feed stopped');
    assert.ok(b.api.needs.size > 0 || b.api.agents.some((a) => a.ask), 'no approval request reached Needs you');
    info(`after ~20 s: feed ${b.feed.length} items, needs ${b.api.needs.size}, walking ${b.api.agents.filter((a) => a.path.length).length}`);
    b.engine.destroy();
  });

  it('labels: asks from people queueing at your office sit side by side in one row, never piled up', async () => {
    for (const W of [1200, 390]) {
      const b = await boot({ W, H: 700 });
      const ask = (ax) => ({ kind: 'bubble', ask: true, lines: ['Approve the scope of the contact form'], iw: 22, w: 240, h: 28, x: ax - 120, y: 300 - 38, ax, ay: 300, pri: 92, must: true });
      const placed = b.api.layoutLabels([ask(560), ask(600), ask(640), ask(680)], W, 700).filter((p) => p.kind === 'bubble');
      assert.equal(placed.length, 4);
      for (let x = 0; x < placed.length; x++) for (let y = x + 1; y < placed.length; y++) {
        const p = placed[x], q = placed[y];
        assert.ok(!rectOverlap({ x: p.rx, y: p.ry, w: p.w, h: p.h }, { x: q.rx, y: q.ry, w: q.w, h: q.h }), `${W}: bubbles ${x} and ${y} overlap`);
      }
      if (W === 1200) assert.equal(new Set(placed.map((p) => p.ry)).size, 1, 'one row on a wide view');
      placed.forEach((p) => { assert.ok(p.rx >= 0 && p.rx + p.w <= W, 'inside the view'); assert.ok(!p.forced); });
      b.engine.destroy();
    }
  });

  it('labels: two bubbles never overlap and nothing overlaps a sign, sampled over 90 s in both views (desktop and phone)', async () => {
    for (const [W, H] of [[1200, 700], [390, 520]]) {
      const b = await boot({ W, H }); let frames = 0, maxBubbles = 0;
      for (let i = 0; i < 5600; i++) {
        b.step(1);
        if (i % 25) continue;
        if (i % 1000 === 0) b.api.setView(b.api.view === '3d' ? '2d' : '3d');
        for (const [id] of [...b.api.needs]) if (Math.random() < 0.02) b.api.finish(id, null);
        const which = b.api.view, V = which === '2d' ? b.api.V2 : b.api.V3;
        if (which === '3d') b.api.setPr3(b.api.o3);
        const placed = b.api.layoutLabels(b.api.buildItems(V), W, H); frames++;
        maxBubbles = Math.max(maxBubbles, placed.filter((p) => p.kind === 'bubble').length);
        const r = (p) => ({ x: p.rx, y: p.ry, w: p.w, h: p.h });
        for (let x = 0; x < placed.length; x++) for (let y = x + 1; y < placed.length; y++) {
          const p = placed[x], q = placed[y];
          if (p.forced || q.forced) continue;
          assert.ok(!rectOverlap(r(p), r(q)), `frame ${i} ${which}: ${p.kind} ${p.text || p.lines} overlaps ${q.kind} ${q.text || q.lines}`);
        }
        placed.forEach((p) => assert.ok(p.kind === 'sign' || p.w >= 20, 'tiny label'));
      }
      info(`${W}x${H}: ${frames} sampled frames, up to ${maxBubbles} bubbles at once`);
      b.engine.destroy();
    }
  });

  it('reduced motion: switching on mid-walk lands walkers, then nobody walks and links replace walks', async () => {
    const b = await boot();
    let w = null; for (let i = 0; i < 4000 && !w; i++) { b.step(1); w = b.api.agents.find((a) => a.path.length > 2); }
    b.api.setReduced(true);
    assert.ok(b.api.agents.every((a) => a.path.length === 0), 'someone still has a path');
    let sawLink = false;
    for (let i = 0; i < 3000; i++) { b.step(1); assert.ok(b.api.agents.every((a) => a.path.length === 0), 'walked in reduced motion'); if (b.api.links.length) sawLink = true; if (i % 400 === 0) b.api.setView(i % 800 ? '2d' : '3d'); }
    assert.ok(sawLink, 'no dashed link drawn');
    for (const [id] of [...b.api.needs]) b.api.finish(id, 'ok, go');
    b.step(10);
    assert.equal(b.api.o3.sway, 0, 'camera swayed');
    b.engine.destroy();
  });

  it('reduced motion from the start runs both views', async () => {
    const b = await boot({ reducedMotion: true }); b.step(1500); b.api.setView('2d'); b.step(1500); b.engine.destroy();
  });

  it('falls back to 2D with a note when WebGL is missing', async () => {
    const b = await boot({ webgl: false });
    assert.equal(b.api.view, '2d'); assert.match(b.api.note, /WebGL/);
    assert.ok(b.engine.state.failed3, '3D still offered'); b.step(300);
    b.engine.setView('3d'); assert.equal(b.api.view, '2d', '3D can be chosen after the fallback');
    b.engine.destroy();
  });

  it('falls back to 2D with a note when three.js fails to load', async () => {
    const b = await boot({ load: 'error' });
    assert.equal(b.api.view, '2d'); assert.ok(b.api.note.length > 0); b.step(300); b.engine.destroy();
  });

  it('phone default zooms in to a readable level (2D and 3D) and Fit shows the whole floor', async () => {
    const b = await boot({ W: 390, H: 520 });
    const z2 = b.api.v2.z; b.api.reset2(true); const zf = b.api.v2.z; b.api.reset2(false);
    assert.ok(z2 > zf * 1.5, `2D phone zoom ${z2.toFixed(2)} vs fit ${zf.toFixed(2)}`);
    assert.ok(b.api.o3.r < b.api.o3.fit * 0.6, `3D phone radius ${b.api.o3.r.toFixed(1)} vs fit ${b.api.o3.fit.toFixed(1)}`);
    b.engine.destroy();
  });

  it('at Fit zoom on a phone, signs never overlap (compact signs; any that cannot fit are left out)', async () => {
    for (const which of ['2d', '3d']) {
      const b = await boot({ W: 390, H: 520 });
      if (which === '2d') b.api.reset2(true); else { b.api.reset3(true); b.api.setPr3(b.api.o3); }
      const signs = b.api.layoutLabels(b.api.buildItems(which === '2d' ? b.api.V2 : b.api.V3), 390, 520).filter((p) => p.kind === 'sign');
      for (let i = 0; i < signs.length; i++) for (let j = i + 1; j < signs.length; j++) {
        const p = signs[i], q = signs[j];
        assert.ok(!rectOverlap({ x: p.rx, y: p.ry, w: p.w, h: p.h }, { x: q.rx, y: q.ry, w: q.w, h: q.h }), `${p.text} overlaps ${q.text}`);
      }
      b.engine.destroy();
    }
  });

  // ---------- 3D camera ----------
  it('3D orbit: plain rotate goes all the way round (360°+), vertical angle stays clamped above the floor, damping converges, Reset returns to the default angle', async () => {
    const b = await boot(), api = b.api, { G3, o3, H3, ORBIT, DEF } = api;
    const th0 = G3.th; let seen = 0;
    for (let i = 0; i < 200; i++) { H3.rotate(-10, 0); seen = Math.max(seen, Math.abs(G3.th - th0)); }
    assert.ok(seen >= 2 * Math.PI, `orbit only reached ${(seen * 180 / Math.PI).toFixed(0)}°`);
    for (const dy of [1e5, -1e5]) {
      H3.rotate(0, dy);
      assert.ok(dy > 0 ? G3.ph <= 0.1 : G3.ph >= 1.2, dy > 0 ? 'cannot reach near top-down' : 'cannot reach a low angle');
      assert.ok(G3.ph >= ORBIT.phMin - 1e-9 && G3.ph <= ORBIT.phMax + 1e-9, `ph ${G3.ph} escaped the clamp`);
      for (const r of [ORBIT.rMin, o3.fit * 1.4]) { const y = api.camPos(Object.assign({}, G3, { r, sway: 0 }))[1]; assert.ok(y > 0.5, `camera y ${y.toFixed(2)} at r ${r.toFixed(1)}`); }
    }
    for (let i = 0; i < 400; i++) api.step3(1 / 60);
    assert.ok(Math.abs(o3.th - G3.th) < 1e-3 && Math.abs(o3.ph - G3.ph) < 1e-3, 'damping did not converge');
    H3.zoom(1e6); assert.ok(Math.abs(G3.r - ORBIT.rMin) < 1e-9, 'zoom-in limit'); H3.zoom(1e-6); assert.ok(G3.r <= o3.fit * 1.4 + 1e-9, 'zoom-out limit');
    api.reset3(false, true);
    for (let i = 0; i < 600; i++) api.step3(1 / 60);
    const d = Math.atan2(Math.sin(o3.th - DEF.th), Math.cos(o3.th - DEF.th));
    assert.ok(Math.abs(d) < 1e-3 && Math.abs(o3.ph - DEF.ph) < 1e-3, `reset left th off by ${d}, ph ${o3.ph}`);
    b.engine.destroy();
  });

  it('3D labels from every angle: signs stay anchored to their own door and nothing overlaps a sign (12 azimuths x 3 elevations, desktop and phone)', async () => {
    for (const [W, H] of [[1200, 700], [390, 520]]) {
      const b = await boot({ W, H }), api = b.api;
      api.reset3(W < 700);
      for (let k = 0; k < 12; k++) for (const ph of [0.15, 0.6, 1.2]) {
        Object.assign(api.o3, { th: api.DEF.th + k * Math.PI / 6, ph, sway: 0 }); api.setPr3(api.o3);
        const placed = api.layoutLabels(api.buildItems(api.V3), W, H), signs = placed.filter((p) => p.kind === 'sign');
        signs.forEach((sg) => {
          const room = api.ROOMS.find((r) => r.name === sg.text), door = api.V3.doorAt(room);
          assert.ok(Math.abs(sg.ax - door.x) < 1e-6 && Math.abs(sg.ay - door.y) < 1e-6, `${sg.text} sign is not anchored to its door`);
          const dx = Math.max(sg.rx - door.x, 0, door.x - (sg.rx + sg.w)), dy = Math.max(sg.ry - door.y, 0, door.y - (sg.ry + sg.h));
          assert.ok(Math.hypot(dx, dy) < 110, `${sg.text} sign drifted ${Math.hypot(dx, dy).toFixed(0)} px from its door`);
        });
        for (let i = 0; i < placed.length; i++) for (let j = i + 1; j < placed.length; j++) {
          const p = placed[i], q = placed[j];
          if (p.forced || q.forced || (p.kind !== 'sign' && q.kind !== 'sign')) continue;
          assert.ok(!rectOverlap({ x: p.rx, y: p.ry, w: p.w, h: p.h }, { x: q.rx, y: q.ry, w: q.w, h: q.h }), `th step ${k}, ph ${ph}: ${p.text || 'bubble'} overlaps ${q.text || 'bubble'}`);
        }
      }
      b.engine.destroy();
    }
  });

  // ---------- figures ----------
  const REQUIRED = ['head', 'nose', 'neck', 'torso', 'shoulderL', 'shoulderR', 'upperArmL', 'upperArmR', 'forearmL', 'forearmR', 'handL', 'handR',
    'thighL', 'thighR', 'shinL', 'shinR', 'footL', 'footR', 'sandalL', 'sandalR', 'nemesCap', 'nemesBack', 'nemesWingL', 'nemesWingR', 'lappetL', 'lappetR',
    'lappetTopL', 'lappetTopR', 'nemesTail', 'nemesBand', 'uraeus', 'collar', 'collarRim', 'kilt', 'apron', 'belt', 'armbandL', 'armbandR', 'braceletL', 'braceletR'];
  it('every agent figure has the expected parts (head, neck, torso, arms, legs, feet, nemes with lappets, usekh collar, kilt with belt) and role attributes', async () => {
    const b = await boot(), api = b.api;
    for (const a of api.agents) {
      const names = api.figureParts(a).map((p) => p.n), st = api.figureStyle(a);
      REQUIRED.forEach((n) => assert.ok(names.includes(n), `${a.id} lacks ${n}`));
      assert.deepEqual(api.A3[a.id].parts, names, `${a.id}: 3D build differs from the part list`);
      const parts = api.figureParts(a);
      parts.forEach((p) => { assert.ok(p.bone in Object.fromEntries(api.BONES.map((x) => [x[0], 1])), `${a.id} ${p.n} on unknown bone ${p.bone}`); assert.match(p.color, /^#[0-9A-Fa-f]{6}$/, `${a.id} ${p.n} colour`); });
      assert.ok(parts.filter((p) => p.tex === 'nemes').length >= 8, `${a.id} nemes not striped`);
      assert.equal(parts.find((p) => p.n === 'collar').tex, 'collar'); assert.equal(parts.find((p) => p.n === 'kilt').tex, 'kilt'); assert.equal(parts.find((p) => p.n === 'head').tex, 'face');
      assert.ok(st.collar.length >= 5 && st.collar.includes('#24459A') && st.collar.includes('#2A9D96'), `${a.id} collar lacks lapis or turquoise bands`);
      assert.equal(st.nemesB.length, 7); assert.equal(st.skin, a.skin);
    }
    const has = (id, n) => api.figureParts(api.A[id]).some((p) => p.n === n);
    assert.ok(has('thoth', 'scroll'), 'Thoth scroll'); assert.ok(has('maat', 'feather'), 'Maat feather'); assert.ok(has('sekhmet', 'sunDisk'), 'Sekhmet sun disk');
    assert.ok(has('horus', 'falconBody') && has('horus', 'falconWingL'), 'Horus falcon'); assert.ok(has('imhotep', 'plans'), 'Imhotep plans');
    const lum = (h) => { const n = parseInt(h.slice(1), 16); return ((n >> 16) & 255) * 0.3 + ((n >> 8) & 255) * 0.59 + (n & 255) * 0.11; };
    const others = api.agents.filter((a) => a.id !== 'anubis').map((a) => lum(api.figureStyle(a).nemesA));
    assert.ok(lum(api.figureStyle(api.A.anubis).nemesA) < Math.min(...others), 'Anubis nemes is not the darkest');
    assert.equal(api.figureStyle(api.A.sekhmet).belt, '#B8321F', 'Sekhmet red belt');
    assert.ok(new Set(api.agents.map((a) => a.skin)).size >= 5, 'too little skin tone variety');
    const me = api.figureParts(api.ME).map((p) => p.n);
    ['head', 'torso', 'hair', 'thighL', 'footR', 'handL'].forEach((n) => assert.ok(me.includes(n), `the owner lacks ${n}`)); assert.ok(!me.includes('nemesCap'), 'the owner wears a nemes');
    assert.ok(api.A3.me && api.A3.me.bones.length === api.BONES.length, 'owner figure not built');
    b.engine.destroy();
  });

  function fk(api, P) { // forward kinematics on the bone list, to check proportions and poses without a GPU
    const rotX = (a) => [[1, 0, 0], [0, Math.cos(a), -Math.sin(a)], [0, Math.sin(a), Math.cos(a)]], rotZ = (a) => [[Math.cos(a), -Math.sin(a), 0], [Math.sin(a), Math.cos(a), 0], [0, 0, 1]];
    const mul = (A, B) => A.map((r) => [0, 1, 2].map((j) => r[0] * B[0][j] + r[1] * B[1][j] + r[2] * B[2][j])), app = (A, v) => A.map((r) => r[0] * v[0] + r[1] * v[1] + r[2] * v[2]);
    const local = { pelvis: [rotX(0), [0, P.pelvisY, P.pelvisZ]], spine: [rotX(P.spineX)], neck: [rotX(P.neckX)], shoulderL: [mul(rotX(P.shL), rotZ(P.shLz))], elbowL: [rotX(P.elL)],
      shoulderR: [mul(rotX(P.shR), rotZ(P.shRz))], elbowR: [rotX(P.elR)], hipL: [rotX(P.hipL)], kneeL: [rotX(P.kneeL)], hipR: [rotX(P.hipR)], kneeR: [rotX(P.kneeR)] };
    const W = [], bind = [];
    api.BONES.forEach(([n, par, pos], i) => {
      const [R, t] = local[n], tp = t || pos;
      bind[i] = par < 0 ? pos.slice() : bind[par].map((v, k) => v + pos[k]);
      if (par < 0) W[i] = { R, t: tp }; else { const pw = W[par]; W[i] = { R: mul(pw.R, R), t: app(pw.R, tp).map((v, k) => v + pw.t[k]) }; }
    });
    const idx = Object.fromEntries(api.BONES.map((b, i) => [b[0], i]));
    return (bone, p) => { const i = idx[bone], d = p.map((v, k) => v - bind[i][k]), w = W[i]; return app(w.R, d).map((v, k) => v + w.t[k]); };
  }
  it('figure proportions and poses: feet on the floor standing, seated hands on the desk top, feet near the floor, legs swing when walking', async () => {
    const b = await boot(), api = b.api, parts = api.figureParts(api.A.ptah), part = (n) => parts.find((p) => p.n === n);
    const top = part('nemesCap').pos[1] + part('nemesCap').dims[0], headH = part('head').dims[0] * 2 * part('head').scl[1];
    assert.ok(top > 1.7 && top < 1.9, `height ${top}`); const heads = top / headH; assert.ok(heads > 6.2 && heads < 7.6, `${heads.toFixed(1)} heads tall`);
    const stand = fk(api, api.poseOf({}));
    for (const s of ['L', 'R']) { const f = stand('knee' + s, part('sandal' + s).pos); assert.ok(Math.abs(f[1]) < 0.03, `standing sandal ${s} at y ${f[1].toFixed(3)}`); }
    const sit = fk(api, api.poseOf({ sit: 1, work: true, t: 0, still: true }));
    for (const s of ['L', 'R']) {
      const h = sit('elbow' + s, part('hand' + s).pos);
      assert.ok(h[1] > 0.74 && h[1] < 0.9, `seated hand ${s} height ${h[1].toFixed(3)} (desk top 0.79)`);
      assert.ok(h[2] > 0.4 && h[2] < 0.75, `seated hand ${s} reach ${h[2].toFixed(3)} (desk front edge 0.40)`);
      const f = sit('knee' + s, part('foot' + s).pos); assert.ok(f[1] > -0.02 && f[1] < 0.16, `seated foot ${s} at y ${f[1].toFixed(3)}`);
      const k = sit('knee' + s, [s === 'L' ? 0.1 : -0.1, 0.5, 0]); assert.ok(k[1] > 0.5 && k[1] < 0.66 && k[2] > 0.35, `knee ${s} ${k.map((v) => v.toFixed(2))}`);
    }
    let lift = 0, swing = 0;
    for (let ph = 0; ph < 6.3; ph += 0.3) { const w = fk(api, api.poseOf({ walk: 1, phase: ph })); const f = w('kneeL', part('sandalL').pos); lift = Math.max(lift, f[1]); swing = Math.max(swing, Math.abs(f[2])); }
    assert.ok(lift > 0.03 && swing > 0.2, `walk lift ${lift.toFixed(3)}, swing ${swing.toFixed(3)}`);
    b.engine.destroy();
  });

  // ---------- scenery and budget ----------
  it('decor (papyrus, lotus, palms, columns, obelisk) stays clear of every walking route and of walls', async () => {
    const b = await boot(), api = b.api, segs = [];
    const spots = api.agents.filter((a) => a.status !== 'off').map((a) => api.seatSpot(a));
    const targets = spots.concat(api.agents.map((x) => api.visitSpot(x)), api.SLOTS.map((s) => ({ x: s[0], y: s[1], room: 'you', via: [] })));
    for (const f of spots) for (const t of targets) { const pts = [[f.x, f.y]].concat(api.route(f, t)); for (let k = 1; k < pts.length; k++) segs.push([pts[k - 1], pts[k]]); }
    const dist = (p, [a, q]) => { const dx = q[0] - a[0], dy = q[1] - a[1], l = dx * dx + dy * dy, t = l ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l)) : 0; return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy); };
    api.DECOR.forEach((d) => {
      const r = api.DECOR_R[d.t], near = Math.min(...segs.map((s) => dist([d.x, d.y], s)));
      assert.ok(near >= r + 0.25, `${d.t} at ${d.x},${d.y} is ${near.toFixed(2)} from a walking route`);
      api.WALLS.forEach((w) => { const dw = dist([d.x, d.y], [[w[0], w[1]], [w[2], w[3]]]); assert.ok(dw >= r + api.WALL_T / 2 - 1e-9, `${d.t} at ${d.x},${d.y} touches a wall`); });
    });
    const first = api.ROOMS.find((r) => r.side === 's' && !r.closed);
    assert.ok(api.DECOR.some((d) => d.t === 'column' && first.door.x - d.x > 0 && Math.abs(d.y - first.door.y) < 1), 'no column at the first room\'s entrance');
    assert.ok(api.DECOR.some((d) => d.t === 'obelisk' && d.x > api.R.you.r[0] && d.x < api.R.you.r[2]), 'no obelisk in your office');
    assert.ok(api.DECOR.filter((d) => d.t === 'palm').length >= 1, 'no palm');
    b.engine.destroy();
  });

  it('3D draw calls stay well under 200 (static scenery and each figure merged into single meshes)', async () => {
    const b = await boot(), s = b.api.stats3;
    assert.ok(s.meshes > 0, 'nothing counted'); assert.ok(s.meshes + s.shadow <= 200, `${s.meshes} meshes + ${s.shadow} shadow casters`);
    info(`3D scene: ${s.meshes} meshes (${s.shadow} cast shadows), about ${s.meshes + s.shadow} draw calls per frame`);
    b.engine.destroy();
  });

  it('2D Reset view eases back (no jump) and both views render every frame state without errors', async () => {
    const b = await boot(), api = b.api; api.setView('2d'); b.step(2);
    api.v2.z *= 2; api.v2.px += 300; api.v2.touched = true; const z0 = api.v2.z;
    api.reset2(false, true); assert.ok(api.anim2, 'no easing started'); b.step(1); assert.ok(api.v2.z !== z0 && api.anim2, 'jumped instead of easing');
    b.step(200); assert.ok(!api.anim2, 'easing never ended');
    b.step(2500); api.setView('3d'); b.step(2500);
    b.engine.destroy();
  });

  it('3D gestures: plain drag orbits, Shift-drag and right-drag pan, wheel zooms, arrow keys rotate and plus/minus zoom', async () => {
    const b = await boot(), api = b.api, el = makeEl('canvas'), G = api.G3; api.bindGestures(el, api.H3);
    const fire = (t, e) => el.handlers[t].forEach((f) => f(Object.assign({ pointerId: 1, pointerType: 'mouse', clientX: 0, clientY: 0, buttons: 1, preventDefault() {} }, e)));
    const snap = () => ({ th: G.th, ph: G.ph, tx: G.tx, tz: G.tz, r: G.r });
    let s0 = snap(); fire('pointerdown', { clientX: 100, clientY: 100 }); fire('pointermove', { clientX: 180, clientY: 120 }); fire('pointerup', {});
    assert.ok(G.th !== s0.th && G.ph !== s0.ph && G.tx === s0.tx && G.tz === s0.tz, 'plain drag did not orbit (or it panned)');
    for (const mod of [{ shiftKey: true }, { buttons: 2 }]) {
      s0 = snap(); fire('pointerdown', { clientX: 100, clientY: 100 }); fire('pointermove', Object.assign({ clientX: 160, clientY: 140 }, mod)); fire('pointerup', {});
      assert.ok(G.th === s0.th && (G.tx !== s0.tx || G.tz !== s0.tz), `${JSON.stringify(mod)} drag did not pan`);
    }
    s0 = snap(); fire('wheel', { deltaY: -100 }); assert.ok(G.r < s0.r, 'wheel did not zoom in');
    const key = (k, e) => el.handlers.keydown.forEach((f) => f(Object.assign({ key: k, preventDefault() {} }, e)));
    s0 = snap(); key('ArrowLeft'); assert.ok(G.th !== s0.th && G.tx === s0.tx, 'ArrowLeft did not rotate');
    s0 = snap(); key('ArrowUp'); assert.ok(G.ph < s0.ph, 'ArrowUp did not tilt towards top-down');
    s0 = snap(); key('ArrowRight', { shiftKey: true }); assert.ok(G.th === s0.th && G.tx !== s0.tx, 'Shift+arrow did not pan');
    s0 = snap(); key('-'); assert.ok(G.r > s0.r, 'minus did not zoom out');
    b.engine.destroy();
  });

  it('every palette colour the 3D scenery asks for exists in both themes', async () => {
    const src = fs.readFileSync(fileURLToPath(new URL('../../../src/office/engine.ts', import.meta.url)), 'utf8');
    const b = await boot(), keys = [...new Set([...src.matchAll(/'@(\w+)'/g)].map((m) => m[1]))];
    assert.ok(keys.length > 8, 'no palette references found');
    for (const t of ['light', 'dark']) keys.forEach((k) => assert.equal(typeof b.api.PAL[t][k], 'string', `${t} palette lacks ${k}`));
    for (const t of ['light', 'dark']) for (const s of ['working', 'done', 'idle', 'waiting', 'blocked', 'failed', 'off']) assert.equal(typeof b.api.PAL[t].st[s], 'string', `${t} lacks status ${s}`);
    b.engine.destroy();
  });
});
