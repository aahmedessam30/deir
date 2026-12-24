// @ts-nocheck
// The office engine on real floors: floors built from a project's departments (planFromRoster), a calm
// floor with no fake activity, live actions (handoff walk, approval at your desk, busy / done / failed),
// cleanup on unmount, and the scene built with the real three@0.128 (WebGLRenderer stubbed).
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { agentSessions, eventToOffice, pendingAsks, sessionHolds, sessionTags, sessionWorkers } from '../src/office/live.js';
import { planFromRoster } from '../src/office/plan.js';
import { boot, checkLayout, makeEl, rectOverlap } from './office-harness.js';

// The software-company template's roster (packages/core/templates/software-company/departments.yaml).
const TEMPLATE = [
  { id: 'leadership', name: 'Leadership', agents: [['chief-of-staff', 'Horus']] },
  { id: 'product', name: 'Product', agents: [['researcher', 'Thoth'], ['product-manager', 'Isis']] },
  { id: 'design', name: 'Design', agents: [['ui-designer', 'Hathor'], ['design-critic', 'Bastet']] },
  { id: 'engineering', name: 'Engineering', agents: [['architect', 'Imhotep'], ['backend-builder', 'Ptah'], ['frontend-builder', 'Neith'], ['mobile-builder', 'Khnum'],
    ['code-reviewer', 'Maat'], ['qa-tester', 'Anubis'], ['security-reviewer', 'Sekhmet'], ['devops', 'Shu'], ['tech-writer', 'Seshat']] },
  { id: 'marketing', name: 'Marketing', agents: [['marketer', 'Hapi']] },
  { id: 'operations', name: 'Operations', agents: [['finance', 'Khonsu', 'off'], ['recruiter', 'Bes', 'off']] },
].map((d) => ({ id: d.id, name: d.name, agents: d.agents.map(([id, name, status]) => ({ id, name, role: id, status: status || 'idle' })) }));
const roster = new Map(TEMPLATE.flatMap((d) => d.agents.map((a) => [a.id, { name: a.name }])));

const many = (n, prefix) => Array.from({ length: n }, (_, i) => ({ id: `${prefix}-${i}`, name: `${prefix} ${i}`, status: 'idle' }));
const FLOORS = {
  template: TEMPLATE,
  'one department': [{ id: 'engineering', name: 'Engineering', agents: many(4, 'eng') }],
  'one person': [{ id: 'leadership', name: 'Leadership', agents: many(1, 'lead') }],
  'eight departments, big and small': [
    { id: 'leadership', name: 'Leadership', agents: many(1, 'a') }, { id: 'product', name: 'Product', agents: many(5, 'b') },
    { id: 'design', name: 'Design', agents: many(3, 'c') }, { id: 'engineering', name: 'Engineering', agents: many(14, 'd') },
    { id: 'qa', name: 'Quality', agents: many(7, 'e') }, { id: 'sales', name: 'Sales', agents: many(2, 'f') },
    { id: 'support', name: 'Support', agents: many(6, 'g') }, { id: 'you', name: 'Clash with you', agents: many(2, 'h') },
  ],
};

describe('office floors built from real departments', () => {
  for (const [name, depts] of Object.entries(FLOORS)) {
    it(`${name}: rooms apart, desks inside, walks through doors only, decor clear of routes and walls`, async () => {
      const b = await boot({ plan: planFromRoster(depts, 'Sam (you)'), demo: false });
      const n = checkLayout(b.api, assert.ok);
      assert.equal(b.api.agents.length, depts.reduce((s, d) => s + d.agents.filter((a) => a.status !== 'off').length, 0), 'everybody on shift has a desk, nobody else');
      assert.equal(new Set(b.api.ROOMS.map((r) => r.id)).size, b.api.ROOMS.length, 'room ids are unique');
      assert.ok(n > 0 || b.api.agents.length <= 1);
      b.engine.destroy();
    });
  }

  it('the template floor: your office at the top, Leadership below it, Operations closed, signs never overlap in either view', async () => {
    const plan = planFromRoster(TEMPLATE, 'Sam (you)');
    assert.deepEqual(plan.rooms.map((r) => r.id).sort(), ['design', 'engineering', 'leadership', 'marketing', 'operations', 'product', 'you']);
    assert.equal(plan.rooms.find((r) => r.id === 'operations').name, 'Operations · Off');
    assert.equal(plan.agents.find((a) => a.id === 'code-reviewer').attr, 'feather');
    for (const [W, H] of [[1200, 700], [390, 520]]) {
      const b = await boot({ W, H, plan, demo: false });
      for (const which of ['2d', '3d']) {
        const V = which === '2d' ? b.api.V2 : b.api.V3;
        if (which === '3d') b.api.setPr3(b.api.o3);
        const placed = b.api.layoutLabels(b.api.buildItems(V), W, H);
        for (let i = 0; i < placed.length; i++) for (let j = i + 1; j < placed.length; j++) {
          const p = placed[i], q = placed[j];
          if (p.forced || q.forced || (p.kind !== 'sign' && q.kind !== 'sign')) continue;
          assert.ok(!rectOverlap({ x: p.rx, y: p.ry, w: p.w, h: p.h }, { x: q.rx, y: q.ry, w: q.w, h: q.h }), `${W}x${H} ${which}: ${p.text} overlaps ${q.text}`);
        }
      }
      b.engine.destroy();
    }
  });
});

describe('office floor: Horus by your door, closed rooms', () => {
  it("a department of the organization's own has a room in its colour: closed until its first agent, open after", () => {
    const care = (agents) => ({ id: 'care', name: 'Care', name_ar: 'خدمة العملاء', colour: 'violet', custom: true, agents });
    for (const [agents, closed] of [[[], true], [many(2, 'care'), false]]) {
      const plan = planFromRoster([...TEMPLATE, care(agents)], 'You');
      const room = plan.rooms.find((r) => r.id === 'care');
      assert.deepEqual([room.c, !!room.closed, plan.agents.filter((a) => a.dept === 'care').length], [['#7A3E9D', '#CB9BE8'], closed, agents.length]);
    }
  });

  it("Horus sits in Leadership, a room of its own right below your office, door facing yours; his walk to your desk is short", async () => {
    const b = await boot({ plan: planFromRoster(TEMPLATE, 'You'), demo: false });
    const h = b.api.A['chief-of-staff'], lead = b.api.R.leadership, you = b.api.R.you;
    assert.equal(h.dept, 'leadership');
    assert.equal((lead.r[0] + lead.r[2]) / 2, (you.r[0] + you.r[2]) / 2); assert.equal(lead.r[1] - you.r[3], 3);
    const path = [[h.x, h.y]].concat(b.api.route(b.api.seatSpot(h), b.api.slotSpot(0)));
    const len = path.slice(1).reduce((s, q, i) => s + Math.hypot(q[0] - path[i][0], q[1] - path[i][1]), 0);
    assert.ok(len < 25, `Horus walks ${len.toFixed(1)} to your desk`);
    b.engine.destroy();
  });

  it('a closed room has no doorway (a whole wall on the corridor) and is reported to the screen for its Enable button, in 2D and 3D', async () => {
    const b = await boot({ plan: planFromRoster(TEMPLATE, 'You'), demo: false });
    const ops = b.api.R.operations, [x0, , x1] = ops.r, y = ops.side === 's' ? ops.r[3] : ops.r[1];
    assert.ok(b.api.WALLS.some((w) => w[1] === y && w[3] === y && Math.min(w[0], w[2]) === x0 && Math.max(w[0], w[2]) === x1), 'the door wall is not whole');
    for (const view of ['2d', '3d']) {
      b.engine.setView(view); b.step(5);
      assert.deepEqual(b.closed.map((r) => r.id), ['operations'], view);
      const q = b.closed[0];
      assert.ok(q.x > 0 && q.y > 0 && q.x < 1200 && q.y < 700, `${view}: off screen`);
    }
    b.engine.destroy();
  });
});

describe('office engine: live floor', () => {
  const livePlan = () => planFromRoster(TEMPLATE, 'You');

  it('with no events the floor stays calm: nobody walks, no bubbles, no feed, no asks (no fake activity)', async () => {
    const b = await boot({ plan: livePlan(), demo: false });
    b.step(3000); // ~48 s
    assert.ok(b.api.agents.every((a) => !a.path.length && a.state === 'seat' && !a.bubble), 'someone moved or spoke');
    assert.equal(b.feed.length, 0); assert.equal(b.api.needs.size, 0);
    assert.equal(b.engine.state.demo, false);
    b.engine.destroy();
  });

  it('a new task: the sender walks to the receiver, says the task in a bubble, walks back; then the receiver works', async () => {
    const b = await boot({ plan: livePlan(), demo: false });
    const [act] = eventToOffice({ at: '2026-12-19T10:00:00Z', type: 'handoff', actor: 'architect', feature: 'contact-form',
      data: { from: 'architect', to: 'backend-builder', note: 'Plan v2 ready', status: 'done', files: ['plan.md'] } }, roster).actions;
    assert.equal(act.kind, 'task');
    b.engine.apply(act);
    const imhotep = b.api.A.architect, ptah = b.api.A['backend-builder'];
    assert.equal(imhotep.state, 'walk', 'the sender gets up');
    assert.equal('packets' in b.api, false, 'no packet any more');
    let arrived = false;
    for (let i = 0; i < 4000 && !arrived; i++) { b.step(1); arrived = imhotep.state === 'visit'; }
    assert.ok(arrived, 'the sender never reached the desk');
    assert.ok(Math.hypot(imhotep.x - ptah.out[0][0], imhotep.y - ptah.out[0][1]) < 0.01, "he stands behind the receiver's chair");
    assert.equal(ptah.status, 'idle', 'the receiver waits for the task');
    b.engine.setView('2d'); b.step(2);
    const bubble = b.api.buildItems(b.api.V2).find((it) => it.kind === 'bubble' && it.task);
    assert.match(bubble?.lines.join(' ') ?? '', /Plan v2 ready/, 'the task name shows in a bubble over the sender');
    for (let i = 0; i < 400 && ptah.status !== 'working'; i++) b.step(1);
    assert.equal(ptah.status, 'working', 'the receiver starts once told');
    assert.match(b.api.actOf(ptah), /Plan v2 ready/);
    for (let i = 0; i < 4000 && imhotep.state !== 'seat'; i++) b.step(1);
    assert.equal(imhotep.state, 'seat', 'he walks back to his desk');
    assert.ok(Math.hypot(imhotep.x - imhotep.seat.x, imhotep.y - imhotep.seat.y) < 0.01);
    assert.equal(imhotep.status, 'done');
    b.step(3000); // > 40 s later
    assert.equal(imhotep.status, 'idle', 'done never settled');
    b.engine.destroy();
  });

  it('a short message: nobody walks; a chat bubble over the sender and a message icon on the receiver desk', async () => {
    const b = await boot({ plan: livePlan(), demo: false });
    b.engine.apply({ t: 'msg', kind: 'chat', from: 'code-reviewer', to: 'backend-builder', text: 'Review back: validate the phone field', after: 'done', toAfter: 'working', quiet: true });
    const maat = b.api.A['code-reviewer'], ptah = b.api.A['backend-builder'];
    assert.equal(maat.state, 'seat'); assert.equal(ptah.state, 'seat');
    assert.equal(maat.path.length + ptah.path.length, 0, 'nobody walks');
    assert.equal(maat.bubble.kind, 'chat');
    assert.equal(ptah.status, 'working');
    for (const view of ['2d', '3d']) {
      b.engine.setView(view); if (view === '3d') b.api.setPr3(b.api.o3); b.step(2);
      const items = b.api.buildItems(view === '2d' ? b.api.V2 : b.api.V3);
      assert.ok(items.some((it) => it.kind === 'bubble' && it.chat), `${view}: no chat bubble`);
      assert.ok(items.some((it) => it.kind === 'mail'), `${view}: no message icon on the desk`);
    }
    b.step(1200); // ~20 s: the icon goes out
    assert.equal(ptah.mail, null);
    b.engine.destroy();
  });

  it('an approval request walks to your desk and waits (gold); approving sends the agent back to work; at load it is there already', async () => {
    const b = await boot({ plan: livePlan(), demo: false });
    const m = eventToOffice({ at: '2026-12-19T10:00:00Z', type: 'approval.requested', actor: 'architect', feature: 'contact-form', data: { id: 'appr-1', kind: 'G2', title: 'Plan v2 for G2' } }, roster);
    m.actions.forEach((a) => b.engine.apply(a));
    const imhotep = b.api.A.architect;
    for (let i = 0; i < 3000 && imhotep.state !== 'waiting'; i++) b.step(1);
    assert.equal(imhotep.state, 'waiting'); assert.equal(imhotep.status, 'waiting');
    assert.equal(imhotep.spot.room, 'you'); assert.ok(b.needs.some((n) => n.id === 'appr-1'));
    b.engine.apply({ t: 'ask', id: 'appr-1', from: 'architect', text: 'again', instant: true }); // the approvals reload: no duplicate
    assert.equal(b.api.needs.size, 1);
    eventToOffice({ at: '2026-12-19T10:05:00Z', type: 'approval.decided', actor: 'human:dashboard', data: { id: 'appr-1', kind: 'G2', decision: 'approved' } }, roster).actions.forEach((a) => b.engine.apply(a));
    assert.equal(b.api.needs.size, 0);
    for (let i = 0; i < 3000 && imhotep.state !== 'seat'; i++) b.step(1);
    assert.equal(imhotep.state, 'seat'); assert.equal(imhotep.status, 'working');

    const c = await boot({ plan: livePlan(), demo: false });
    pendingAsks([{ id: 'a1', title: 'Ship 1.3', requested_by: 'chief-of-staff' }, { id: 'a2', title: 'Scope?', requested_by: 'someone-unknown' }, { id: 'a3', title: 'Stack', requested_by: 'architect' }], roster)
      .forEach((a) => c.engine.apply(a));
    const horus = c.api.A['chief-of-staff'];
    assert.equal(horus.state, 'waiting'); assert.equal(horus.spot.room, 'you', 'not at your desk at load');
    assert.equal(c.api.needs.size, 2, 'the second ask of one agent waits its turn');
    assert.equal(c.api.queue.length, 1);
    c.engine.apply({ t: 'resolve', id: 'a1', decision: 'rejected' });
    for (let i = 0; i < 3000 && !c.api.needs.has('a2'); i++) c.step(1);
    assert.ok(c.api.needs.has('a2'), 'the queued ask never came');
    b.engine.destroy(); c.engine.destroy();
  });

  it('more pending approvals than spots at your desk: the rest wait at their own desks', async () => {
    const b = await boot({ plan: livePlan(), demo: false });
    const who = ['chief-of-staff', 'architect', 'backend-builder', 'frontend-builder', 'devops'];
    who.forEach((w, i) => b.engine.apply({ t: 'ask', id: 'x' + i, from: w, text: 'Approve ' + i, instant: true }));
    assert.equal(b.api.needs.size, 5);
    assert.equal(who.filter((w) => b.api.A[w].spot.room === 'you').length, 3);
    assert.ok(who.every((w) => b.api.A[w].status === 'waiting'));
    assert.equal(b.api.links.filter((l) => l.kind === 'ask').length, 2, 'the two at their desks get a gold line to yours');
    b.engine.destroy();
  });

  it('tool use makes an agent busy; DoD fail turns it red ochre (failed); agent.stopped finishes a busy agent', async () => {
    const b = await boot({ plan: livePlan(), demo: false });
    const run = (e) => eventToOffice({ at: '2026-12-19T10:00:00Z', ...e }, roster).actions.forEach((a) => b.engine.apply(a));
    run({ type: 'file.write', actor: 'frontend-builder', feature: 'f', data: { file: 'build-log.md', tool: 'Write' } });
    assert.equal(b.api.A['frontend-builder'].status, 'working');
    run({ type: 'agent.stopped', actor: 'frontend-builder', feature: 'f' });
    assert.equal(b.api.A['frontend-builder'].status, 'done');
    run({ type: 'gate.result', actor: 'qa-tester', feature: 'f', data: { gate: 'DoD', ok: false, missing: ['qa.md'] } });
    assert.equal(b.api.A['qa-tester'].status, 'failed');
    run({ type: 'agent.stopped', actor: 'qa-tester', feature: 'f' });
    assert.equal(b.api.A['qa-tester'].status, 'failed', 'stopping does not hide a failure');
    run({ type: 'file.read', actor: 'finance', data: { file: 'x' } });
    assert.equal(b.api.A.finance, undefined, 'an agent that is off has no desk, and its events move nobody');
    b.engine.destroy();
  });

  it('a handoff that cannot start (the receiver is away) waits, and plays at once after 25 s', async () => {
    const b = await boot({ plan: livePlan(), demo: false });
    b.engine.apply({ t: 'ask', id: 'w1', from: 'code-reviewer', text: 'Hold on', instant: true }); // Maat waits at your desk
    b.engine.apply({ t: 'msg', from: 'backend-builder', to: 'code-reviewer', text: 'PR ready', after: 'done', toAfter: 'working', quiet: true });
    assert.equal(b.api.queue.length, 1);
    b.step(1700); // ~27 s
    assert.equal(b.api.queue.length, 0);
    assert.equal(b.api.A['backend-builder'].status, 'done');
    b.engine.destroy();
  });

  it('a handoff to the human walks to your desk, with no approval card', async () => {
    const b = await boot({ plan: livePlan(), demo: false });
    eventToOffice({ at: '2026-12-19T10:00:00Z', type: 'handoff', actor: 'tech-writer', data: { from: 'tech-writer', to: 'human', note: 'Docs done', status: 'done' } }, roster)
      .actions.forEach((a) => b.engine.apply(a));
    const s = b.api.A['tech-writer'];
    let there = false;
    for (let i = 0; i < 3000 && !there; i++) { b.step(1); there = s.state === 'visit' && s.spot.room === 'you'; }
    assert.ok(there, 'never reached your desk');
    assert.equal(b.api.needs.size, 0);
    for (let i = 0; i < 3000 && s.state !== 'seat'; i++) b.step(1);
    assert.equal(s.status, 'done');
    b.engine.destroy();
  });

  it('destroy stops the loop, removes the canvases and listeners, and disposes the renderer', async () => {
    let disposed = 0, lost = 0;
    const T = (await import('three')).default ?? (await import('three'));
    class StubRenderer { constructor() { this.domElement = makeEl('canvas'); this.shadowMap = {}; this.capabilities = { getMaxAnisotropy: () => 8 }; }
      setPixelRatio() {} setSize() {} render() {} dispose() { disposed++; } forceContextLoss() { lost++; } }
    const b = await boot({ plan: livePlan(), demo: false, load: async () => ({ ...T, WebGLRenderer: StubRenderer }) });
    assert.ok(b.api.ready3);
    assert.equal(b.host.children.length, 3, 'canvases: 2D, WebGL, overlay');
    const handlers = () => b.api.c2.handlers.pointerdown.length + b.api.gl.handlers.pointerdown.length;
    assert.equal(handlers(), 2);
    b.engine.destroy();
    assert.equal(b.host.children.length, 0, 'canvases left behind');
    assert.equal(handlers(), 0, 'listeners left behind');
    assert.equal(disposed, 1); assert.equal(lost, 1); assert.equal(b.cancelled, 1); assert.equal(b.observers, 0);
    const before = b.raf.length; b.step(5); assert.ok(b.raf.length <= before, 'the loop kept going');
  });
});

describe('office engine with the real three@0.128 (WebGLRenderer stubbed)', () => {
  it('builds the whole scene (skinned figures, merged scenery, instanced rings), renders both themes and both floors without errors', async () => {
    const mod = await import('three');
    const T = mod.default && mod.default.REVISION ? mod.default : mod;
    assert.equal(T.REVISION, '128');
    let renders = 0;
    class StubRenderer {
      constructor() { this.domElement = makeEl('canvas'); this.shadowMap = {}; this.capabilities = { getMaxAnisotropy: () => 8 }; }
      setPixelRatio() {} setSize() {} dispose() {} forceContextLoss() {}
      render(scene, cam) { scene.updateMatrixWorld(); cam.updateMatrixWorld(); renders++; }
    }
    const three = { ...T, WebGLRenderer: StubRenderer };
    for (const plan of [undefined, planFromRoster(TEMPLATE, 'You')]) {
      const b = await boot({ load: async () => three, plan, demo: !plan });
      assert.ok(b.api.ready3, '3D did not start: ' + b.api.note);
      const scene = b.api.scene3;
      let skinned = 0, meshes = 0;
      scene.traverse((o) => { if (o.isSkinnedMesh) skinned++; if (o.isMesh) meshes++; });
      assert.equal(skinned, b.api.agents.length + 1, 'one skinned figure per agent and the owner');
      for (const a of b.api.agents) assert.equal(b.api.A3[a.id].mesh.skeleton.bones.length, 11);
      assert.ok(b.api.A3[b.api.agents[0].id].mesh.material.skinning, 'r128 skinning flag');
      b.step(200);
      b.engine.setTheme('dark'); b.step(50); b.engine.setTheme('light'); b.step(50);
      b.engine.apply({ t: 'status', who: b.api.agents[1].id, status: 'working' }); b.step(20);
      console.log(`# INFO real three r${T.REVISION}: ${plan ? 'template' : 'demo'} floor, ${meshes} meshes, ${skinned} skinned figures, ${b.api.stats3.meshes + b.api.stats3.shadow} draw calls`);
      b.engine.destroy();
    }
    assert.ok(renders > 300, 'the scene did not render');
  });
});

describe('office engine: live activity (sessions, bubbles, chats, lit rooms, approval marks, the agent card)', () => {
  const livePlan = () => planFromRoster(TEMPLATE, 'You');

  const cards = [
    { id: 'nw', name: 'NW · Northwind API', kind: 'horus', role: 'chief-of-staff', title: 'Horus', status: 'working', live: true, last_at: '2026-12-19T10:00:00Z', running: ['code-reviewer'] },
    { id: 'ws', name: 'WS · Willow Studio web', kind: 'horus', role: 'chief-of-staff', title: 'Horus', status: 'working', live: true, last_at: '2026-12-19T10:00:00Z' },
  ];

  it('two live sessions light Horus once at his own desk, and the sub-agent at its own; nobody is named after a session', async () => {
    const b = await boot({ plan: livePlan(), demo: false });
    assert.equal(b.api.agents.length, livePlan().agents.length, 'one figure per agent, no desk per session');
    assert.equal(new Set(b.api.agents.map((a) => a.id)).size, b.api.agents.length);
    assert.ok(b.api.agents.every((a) => !/Northwind|Willow/.test(a.name)));
    const horus = b.api.A['chief-of-staff'], maat = b.api.A['code-reviewer'];
    b.engine.setHeld(sessionHolds(cards, roster));
    b.step(2);
    assert.equal(horus.status, 'working'); assert.equal(maat.status, 'working');
    assert.equal(b.engine.state.counts.working, 2, 'each agent counted once');
    assert.equal(b.engine.agentInfo('chief-of-staff').act, 'In a session with you');
    horus.statusAt = -1000; // no news for a long time: a held agent does not settle to idle
    b.step(2);
    assert.equal(horus.status, 'working');
    b.engine.setHeld(null);
    assert.equal(horus.status, 'idle', 'the sessions stopped: idle at once');
    b.engine.destroy();
  });

  it("a session tab: only that session's workers are lit, the rest faded", async () => {
    const b = await boot({ plan: livePlan(), demo: false });
    b.engine.setHeld(sessionHolds(cards, roster));
    b.engine.setFocus(sessionWorkers(cards[1]));
    b.step(2);
    assert.equal(b.api.dimmed(b.api.A['chief-of-staff']), false);
    assert.equal(b.api.dimmed(b.api.A['code-reviewer']), true, "the reviewer works in another session: faded");
    b.engine.setFocus(sessionWorkers(cards[0]));
    assert.equal(b.api.dimmed(b.api.A['code-reviewer']), false);
    assert.equal(b.api.dimmed(b.api.A['backend-builder']), true);
    b.engine.destroy();
  });

  it('all sessions: room for the session tags right under the name, reported where the screen draws them', async () => {
    const b = await boot({ plan: livePlan(), demo: false });
    b.engine.setView('2d');
    b.engine.resetView(false);
    const byAgent = agentSessions(cards);
    b.engine.setTags(Object.fromEntries([...byAgent].map(([id, list]) => [id, sessionTags(list).map((x) => x.text)])));
    b.engine.setHeld(sessionHolds(cards, roster));
    b.step(3);
    const names = b.api.buildItems(b.api.V2).filter((i) => i.kind === 'name' && i.tagW);
    assert.deepEqual(names.map((i) => i.id).sort(), ['chief-of-staff', 'code-reviewer']);
    const horus = names.find((i) => i.id === 'chief-of-staff');
    assert.ok(horus.h > 20 && horus.w >= horus.tagW, 'the label keeps a row for the tags');
    const rows = b.tags;
    assert.deepEqual(rows.map((r) => r.id).sort(), ['chief-of-staff', 'code-reviewer']);
    for (const r of rows) assert.ok(r.w > 0 && r.x > 0 && r.y > 0);
    // the tags row sits inside its label, so it never covers another label
    const placed = b.api.layoutLabels(b.api.buildItems(b.api.V2), b.api.S.W, b.api.S.H);
    for (const r of rows) {
      const own = placed.find((l) => l.kind === 'name' && l.id === r.id);
      for (const l of placed) if (l !== own) assert.ok(!rectOverlap({ x: r.x - r.w / 2, y: r.y, w: r.w, h: 18 }, { x: l.rx, y: l.ry, w: l.w, h: l.h }), `${r.id} tags over ${l.kind}`);
    }
    b.engine.setTags(null);
    b.step(1);
    assert.deepEqual(b.tags, []);
    b.engine.destroy();
  });

  it('working agents carry a one-line action bubble (Demo), idle ones none', async () => {
    const b = await boot({ demo: true });
    b.engine.setView('2d'); b.step(2);
    const acts = b.api.buildItems(b.api.V2).filter((i) => i.kind === 'act');
    assert.ok(acts.length >= 3, `only ${acts.length} action bubbles`);
    for (const it of acts) assert.ok(it.text.length <= 30, `too long: ${it.text}`);
    const idle = b.api.agents.filter((a) => a.status === 'idle').map((a) => b.api.actOf(a));
    assert.ok(idle.every((x) => x === null));
    b.engine.destroy();
  });

  it('reduced motion: a new task draws a link and nobody walks', async () => {
    const b = await boot({ plan: livePlan(), demo: false, reducedMotion: true });
    const [act] = eventToOffice({ at: '2026-12-19T10:00:00Z', type: 'handoff', data: { from: 'architect', to: 'backend-builder', note: 'Plan v2', status: 'done' } }, roster).actions;
    b.engine.apply(act);
    assert.equal(b.api.A.architect.path.length, 0);
    assert.equal(b.api.links.length, 1);
    assert.equal(b.api.A['backend-builder'].status, 'working');
    b.engine.destroy();
  });

  it('a room lights up while someone inside works; the others stay unlit', async () => {
    const b = await boot({ plan: livePlan(), demo: false });
    const ptah = b.api.A['backend-builder'];
    b.engine.apply({ t: 'status', who: 'backend-builder', status: 'working', act: 'Writing tests' });
    b.step(200);
    assert.ok(b.api.R[ptah.dept].lit > 0.9, 'the room did not light up');
    assert.ok(b.api.ROOMS.filter((r) => r.id !== ptah.dept).every((r) => (r.lit || 0) < 0.01));
    b.engine.apply({ t: 'status', who: 'backend-builder', status: 'idle' });
    b.step(200);
    assert.ok(b.api.R[ptah.dept].lit < 0.1, 'the room stayed lit');
    b.engine.destroy();
  });

  it('an orange mark over someone waiting on you opens that approval; a click on an agent opens its card, elsewhere closes it', async () => {
    const b = await boot({ plan: livePlan(), demo: false });
    for (const a of pendingAsks([{ id: 'ap-1', title: 'Plan v2', requested_by: 'backend-builder' }], roster)) b.engine.apply(a);
    b.engine.setView('2d'); b.step(2);
    assert.equal(b.api.marks.length, 1);
    const m = b.api.marks[0];
    b.api.click(b.api.V2, { x: m.x, y: m.y });
    assert.deepEqual(b.approvals, ['ap-1']);

    const maat = b.api.A['code-reviewer'], q = b.api.V2.proj(maat.x, maat.y, 1 - 0.3 * maat.sit);
    b.api.click(b.api.V2, q);
    assert.equal(b.api.selected, 'code-reviewer');
    b.step(1);
    const s = b.selects.at(-1);
    assert.equal(s.id, 'code-reviewer');
    assert.ok(s.x > 0 && s.y > 0);
    b.api.click(b.api.V2, { x: -400, y: -400 });
    assert.equal(b.api.selected, null);
    assert.equal(b.selects.at(-1), null);
    b.engine.destroy();
  });
});
