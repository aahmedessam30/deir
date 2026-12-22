// Event -> office mapping (src/office/live.ts): each core event type and what the floor does with it.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { actorName, agentSessions, eventToOffice, MAX_TAGS, pendingAsks, roleWords, sessionHolds, sessionTags, sessionWorkers, type HoldCard, type OfficeAction, type Roster } from '../src/office/live.js';
import { deskGrid, layoutOffice, meLabel, planFromRoster, roomSize } from '../src/office/plan.js';

const roster: Roster = new Map([
  ['chief-of-staff', { name: 'Horus' }],
  ['architect', { name: 'Imhotep' }],
  ['backend-builder', { name: 'Ptah' }],
  ['code-reviewer', { name: 'Maat' }],
  ['qa-tester', { name: 'Anubis' }],
  ['marketer', { name: 'Hapi' }],
]);
const at = '2026-12-19T10:00:00.000Z';
const map = (type: string, extra: Record<string, unknown> = {}) => eventToOffice({ at, type, ...extra }, roster);
const only = (a: OfficeAction[]) => {
  assert.equal(a.length, 1);
  return a[0]!;
};

describe('office: events to floor actions', () => {
  it('a handoff is a new task carried by hand; a review coming back is a chat (nobody walks)', () => {
    const m = map('handoff', { actor: 'backend-builder', feature: 'contact-form', data: { from: 'backend-builder', to: 'code-reviewer', note: 'PR #41 ready', status: 'done', files: [] } });
    assert.deepEqual(only(m.actions), { t: 'msg', from: 'backend-builder', to: 'code-reviewer', text: 'Review: PR #41 ready', kind: 'task', after: 'done', toAfter: 'working', quiet: true });
    assert.deepEqual(m.feed, { at, from: 'Ptah', to: 'Maat', text: 'Review: PR #41 ready', kind: 'msg' });
    const back = map('handoff', { data: { from: 'code-reviewer', to: 'backend-builder', note: 'Validate the phone field', status: 'done' } });
    assert.equal((only(back.actions) as { text: string }).text, 'Review back: Validate the phone field');
    assert.equal((only(back.actions) as { kind: string }).kind, 'chat');
  });

  it('a blocked or failed handoff ends the sender red ochre; files stand in for a missing note', () => {
    const m = map('handoff', { actor: 'architect', feature: 'f1', data: { from: 'architect', to: 'backend-builder', files: ['plan.md'], status: 'blocked' } });
    const a = only(m.actions) as { after: string; text: string };
    assert.equal(a.after, 'blocked');
    assert.equal(a.text, 'Handed over plan.md');
    assert.equal(m.feed?.kind, 'blocked');
    assert.equal((only(map('handoff', { data: { from: 'architect', to: 'backend-builder', status: 'failed' } }).actions) as { after: string }).after, 'failed');
  });

  it('a handoff to the human walks to your desk; unknown agents only change who is known', () => {
    assert.deepEqual(only(map('handoff', { data: { from: 'qa-tester', to: 'human', note: 'Ready to merge', status: 'done' } }).actions), {
      t: 'msg', from: 'qa-tester', to: 'me', text: 'Ready for you: Ready to merge', after: 'done', quiet: true,
    });
    const m = map('handoff', { data: { from: 'backend-builder', to: 'someone-new', status: 'done' } });
    assert.deepEqual(m.actions, [{ t: 'status', who: 'backend-builder', status: 'done', flash: true }]);
    assert.equal(m.feed?.to, 'Someone new');
  });

  it('approval.requested walks the requester to your desk and reloads Needs you; an unknown requester falls back to the chief of staff', () => {
    const m = map('approval.requested', { actor: 'architect', feature: 'f1', data: { id: 'a-1', kind: 'G2', title: 'Plan v2' } });
    assert.deepEqual(m.actions, [{ t: 'ask', id: 'a-1', from: 'architect', text: 'Plan v2', after: 'working', quiet: true }]);
    assert.equal(m.approvals, true);
    assert.equal(m.feed?.kind, 'ask');
    assert.equal((only(map('approval.requested', { actor: 'deir', data: { id: 'b', kind: 'budget', title: 'Raise the cap?' } }).actions) as { from: string }).from, 'chief-of-staff');
  });

  it('approval.decided resolves the ask (approved or rejected)', () => {
    assert.deepEqual(map('approval.decided', { actor: 'human:dashboard', data: { id: 'a-1', decision: 'approved', kind: 'G2' } }).actions, [{ t: 'resolve', id: 'a-1', decision: 'approved' }]);
    const r = map('approval.decided', { actor: 'human:chat', data: { id: 'a-2', decision: 'rejected', kind: 'G1', note: 'not yet' } });
    assert.deepEqual(r.actions, [{ t: 'resolve', id: 'a-2', decision: 'rejected' }]);
    assert.equal(r.feed?.from, 'You');
    assert.equal(r.feed?.text, 'Rejected G1: not yet');
  });

  it('tool use (file.read, file.write) makes the agent busy and says what it does; writes flash and show in the feed, reads do not', () => {
    assert.deepEqual(map('file.write', { actor: 'backend-builder', feature: 'f', data: { file: 'tests/build-log.md' } }).actions, [{ t: 'status', who: 'backend-builder', status: 'working', flash: true, act: 'Writing build-log.md' }]);
    const read = map('file.read', { actor: 'backend-builder', feature: 'f', data: { file: 'spec.md' } });
    assert.deepEqual(read.actions, [{ t: 'status', who: 'backend-builder', status: 'working', flash: false, act: 'Reading spec.md' }]);
    assert.equal(read.feed, null);
  });

  it('agent.stopped finishes a busy agent; gate.result passes (done) or misses (failed)', () => {
    assert.deepEqual(map('agent.stopped', { actor: 'qa-tester' }).actions, [{ t: 'status', who: 'qa-tester', status: 'done', ifStatus: ['working', 'idle'] }]);
    assert.equal((only(map('gate.result', { actor: 'qa-tester', data: { gate: 'DoD', ok: true, missing: [] } }).actions) as { status: string }).status, 'done');
    const fail = map('gate.result', { actor: 'qa-tester', feature: 'f', data: { gate: 'DoD', ok: false, missing: ['qa.md', 'docs.md'] } });
    assert.equal((only(fail.actions) as { status: string }).status, 'failed');
    assert.equal(fail.feed?.text, 'DoD misses (f): qa.md; docs.md');
  });

  it('feature, stack and release events', () => {
    assert.deepEqual(map('feature.created', { actor: 'chief-of-staff', feature: 'f', data: { title: 'Contact form', kind: 'feature' } }).actions, [{ t: 'status', who: 'chief-of-staff', status: 'working', flash: true, act: 'Opening Contact form' }]);
    assert.equal(map('feature.created', { feature: 'f', data: { title: 'X' } }).actions.length, 1, 'no actor: the chief of staff');
    assert.equal((only(map('stack.proposed', { actor: 'architect' }).actions) as { who: string }).who, 'architect');
    assert.equal((only(map('release.shipped', { actor: 'chief-of-staff', data: { version: '1.3' } }).actions) as { status: string }).status, 'done');
    assert.equal((only(map('release.marketing_requested', { data: { version: '1.3' } }).actions) as { who: string }).who, 'marketer');
    for (const type of ['release.created', 'release.feature_added', 'feature.reclassified', 'stack.approved', 'stack.detected', 'stack.set', 'capability.swapped', 'project.move', 'something.new']) {
      const m = map(type, { actor: 'deir', data: { version: '1.3' } });
      assert.deepEqual(m.actions, [], type);
      assert.ok(m.feed && m.feed.text.length > 0, type);
    }
  });

  it('pending approvals at load: each requester is already at your desk', () => {
    const asks = pendingAsks([{ id: 'x', title: 'Ship it', requested_by: 'chief-of-staff' }, { id: 'y', title: 'Budget', requested_by: 'deir' }], roster);
    assert.deepEqual(asks, [
      { t: 'ask', id: 'x', from: 'chief-of-staff', text: 'Ship it', after: 'working', instant: true, quiet: true },
      { t: 'ask', id: 'y', from: 'chief-of-staff', text: 'Budget', after: 'working', instant: true, quiet: true },
    ]);
  });

  it('names and labels', () => {
    assert.equal(roleWords('backend-builder'), 'Backend builder');
    assert.equal(actorName('human:chat', roster), 'You');
    assert.equal(actorName('backend-builder', roster), 'Ptah');
    assert.equal(meLabel('Sam Carter'), 'Sam (you)');
    assert.equal(meLabel('Local owner'), 'You');
    assert.equal(meLabel(''), 'You');
  });
});

describe('office: floor plans (layout engine)', () => {
  type Status = 'idle' | 'off';
  const people = (prefix: string, on: number, off = 0) => [
    ...Array.from({ length: on }, (_, i) => ({ id: `${prefix}-${i}`, name: `${prefix} ${i}`, status: 'idle' as Status, enabled: true })),
    ...Array.from({ length: off }, (_, i) => ({ id: `${prefix}-off-${i}`, name: `${prefix} off ${i}`, status: 'off' as Status, enabled: false })),
  ];
  const roster = (teams: [string, number, number?][], horus = true) => [
    { id: 'leadership', name: 'Leadership', agents: [{ id: 'chief-of-staff', name: 'Horus', status: (horus ? 'idle' : 'off') as Status, enabled: horus }] },
    ...teams.map(([id, on, off]) => ({ id, name: id[0]!.toUpperCase() + id.slice(1), agents: people(id, on, off ?? 0) })),
  ];
  const size = (r: { r: number[] }) => [r.r[2]! - r.r[0]!, r.r[3]! - r.r[1]!].map((v) => +v.toFixed(6)).join('x');

  it('desk grids: one row up to 3 people, two up to 6, then three; rooms grow with the grid', () => {
    assert.deepEqual([1, 3, 4, 6, 7, 9, 12].map((n) => { const g = deskGrid(n); return `${g.rows}x${g.cols}`; }), ['1x1', '1x3', '2x2', '2x3', '3x3', '3x3', '3x4']);
    assert.deepEqual([1, 2, 3].map((cols) => roomSize({ rows: 1, cols }).w), [5, 6.5, 10]);
  });

  it('your office stands alone at the top centre, the largest room; Leadership (Horus) is smaller, directly below on the same axis; then the grid', () => {
    const p = planFromRoster(roster([['product', 2], ['design', 2], ['engineering', 9], ['marketing', 1], ['operations', 0, 2]]), 'You');
    const you = p.rooms.find((r) => r.id === 'you')!, lead = p.rooms.find((r) => r.id === 'leadership')!;
    const w = (r: { r: number[] }) => r.r[2]! - r.r[0]!, d = (r: { r: number[] }) => r.r[3]! - r.r[1]!;
    assert.ok(p.rooms.filter((r) => r !== you).every((r) => w(r) < w(you) && d(r) < d(you)), 'your office is wider and deeper than every other room');
    assert.ok(p.rooms.every((r) => r === you || r.r[1] >= you.r[3]), 'nothing else is in the top row');
    const mid = (p.bounds[0] + p.bounds[2]) / 2, axis = (r: { r: number[] }) => (r.r[0]! + r.r[2]!) / 2;
    assert.ok(Math.abs(axis(you) - mid) < 1e-9, 'your office is centred');
    assert.ok(Math.abs(axis(lead) - axis(you)) < 1e-9, 'Leadership is on the same axis');
    assert.equal(lead.r[1] - you.r[3], 3, 'Leadership is right below, across the top corridor');
    assert.equal(lead.side, 'n', "Leadership's door faces yours");
    assert.equal(p.agents.find((a) => a.id === 'chief-of-staff')!.dept, 'leadership');
    const teams = p.rooms.filter((r) => r.kind === 'team');
    const row1 = teams.filter((r) => r.side === 's'), row2 = teams.filter((r) => r.side === 'n');
    assert.deepEqual([row1.length, row2.length], [3, 2]);
    assert.ok(row1.every((r) => r.r[1] > lead.r[3]) && row2.every((r) => r.r[1] > row1[0]!.r[3]), 'rows under Leadership, row 2 under row 1');
    for (const row of [row1, row2]) assert.ok(Math.abs((row[0]!.r[0] + row[row.length - 1]!.r[2]) / 2 - mid) < 1e-9, 'each row is centred');
    assert.equal(new Set(teams.map(size)).size, 1, 'every team room has the same size');
    assert.deepEqual(p.corridors.map((c) => c.id), ['top', 'main', 'west', 'east']);
  });

  it('rooms grow with the people on, and the floor keeps its spacing and alignment', () => {
    const at = (n: number) => planFromRoster(roster([['product', 2], ['design', 2], ['engineering', n], ['marketing', 1]]), 'You');
    const small = at(2), big = at(9);
    const w = (p: typeof small, id: string) => { const r = p.rooms.find((x) => x.id === id)!; return [r.r[2] - r.r[0], r.r[3] - r.r[1]]; };
    for (const id of ['engineering', 'product', 'you']) {
      const [a, b] = [w(small, id), w(big, id)];
      assert.ok(b[0]! >= a[0]! && b[1]! >= a[1]! && (b[0]! > a[0]! || b[1]! > a[1]!), `${id} grows`);
    }
    for (const p of [small, big]) {
      const mid = (p.bounds[0] + p.bounds[2]) / 2;
      for (const side of ['s', 'n'] as const) {
        const row = p.rooms.filter((r) => r.kind === 'team' && r.side === side).sort((a, b) => a.r[0] - b.r[0]);
        row.slice(1).forEach((r, i) => assert.equal(r.r[0] - row[i]!.r[2], 2, 'even gaps'));
        assert.ok(Math.abs((row[0]!.r[0] + row[row.length - 1]!.r[2]) / 2 - mid) < 1e-9, 'row centred');
        assert.equal(new Set(row.map((r) => r.r[1])).size, 1, 'row aligned');
      }
    }
  });

  it('a team that is off keeps the same room size, closed and labelled Off, with nobody inside', () => {
    const p = planFromRoster(roster([['engineering', 3], ['marketing', 0, 7]]));
    const off = p.rooms.find((r) => r.id === 'marketing')!;
    assert.equal(off.closed, true);
    assert.equal(off.name, 'Marketing · Off');
    assert.equal(size(off), size(p.rooms.find((r) => r.id === 'engineering')!));
    assert.ok(!p.agents.some((a) => a.dept === 'marketing'));
  });

  it('a desk only for each agent on; each row of desks centred in its room, evenly spaced, for any count', () => {
    for (let n = 1; n <= 9; n++) {
      const p = planFromRoster(roster([['engineering', n, 9 - n]]));
      const room = p.rooms.find((r) => r.id === 'engineering')!, cx = (room.r[0] + room.r[2]) / 2;
      const mine = p.agents.filter((a) => a.dept === 'engineering');
      assert.equal(mine.length, n);
      const rows = [...new Set(mine.map((a) => a.seat.y))];
      for (const y of rows) {
        const xs = mine.filter((a) => a.seat.y === y).map((a) => a.seat.x).sort((a, b) => a - b);
        assert.ok(Math.abs((xs[0]! + xs[xs.length - 1]!) / 2 - cx) < 1e-9, `${n} people: a row is not centred`);
        for (let i = 2; i < xs.length; i++) assert.ok(Math.abs(xs[i]! - xs[i - 1]! - (xs[1]! - xs[0]!)) < 1e-9, `${n} people: uneven spacing`);
      }
      // the desk rows sit in the middle of the room's seating band (2.4 from the far wall, 2.0 from the door wall)
      const band = (room.r[1] + 2.4 + room.r[3] - 2.0) / 2, rowMid = (Math.min(...rows) + Math.max(...rows)) / 2;
      assert.ok(Math.abs(rowMid - band) < 1e-9, `${n} people: the rows are not centred in the room`);
    }
  });

  it('Horus off: Leadership is a closed room below yours; no Leadership in the company: your office alone at the top', () => {
    const off = planFromRoster(roster([['engineering', 2]], false));
    assert.equal(off.rooms.find((r) => r.id === 'leadership')!.closed, true);
    assert.ok(!off.agents.some((a) => a.id === 'chief-of-staff'));
    const none = layoutOffice({ meName: 'You', lead: null, teams: [{ id: 'engineering', name: 'Engineering', agents: [{ id: 'x', name: 'X', role: 'x', status: 'idle', on: true }] }] });
    assert.deepEqual(none.rooms.map((r) => r.kind), ['owner', 'team']);
  });

  it('a new department or agent is data only: it gets a room, a colour and a desk', () => {
    const p = planFromRoster(roster([['engineering', 2], ['legal', 1]]));
    const legal = p.rooms.find((r) => r.id === 'legal')!;
    assert.ok(legal.c[0] && legal.c[1]);
    assert.deepEqual(p.agents.filter((a) => a.dept === 'legal').map((a) => a.id), ['legal-0']);
  });
});

describe('office: a session is a context, not a person', () => {
  const card = (over: Partial<HoldCard>): HoldCard => ({ id: 's1', kind: 'horus', role: 'chief-of-staff', title: 'Horus', status: 'working', live: true, last_at: at, ...over });
  const depts = [
    { id: 'leadership', name: 'Leadership', agents: [{ id: 'chief-of-staff', name: 'Horus', status: 'idle' as const }] },
    { id: 'engineering', name: 'Engineering', agents: [{ id: 'backend-builder', name: 'Ptah', status: 'idle' as const }, { id: 'code-reviewer', name: 'Maat', status: 'idle' as const }] },
  ];

  it('no desk is made for a session: the floor has the roster, whatever sessions are open', () => {
    const plan = planFromRoster(depts);
    assert.deepEqual(plan.agents.map((a) => a.id).sort(), ['backend-builder', 'chief-of-staff', 'code-reviewer']);
    assert.ok(plan.agents.every((a) => !a.id.startsWith('session') && !a.name.startsWith('Session')));
  });

  it("a session's workers: its main role while it is at work, and each sub-agent running in it", () => {
    assert.deepEqual(sessionWorkers(card({ running: ['code-reviewer'] })), ['chief-of-staff', 'code-reviewer']);
    assert.deepEqual(sessionWorkers(card({ kind: 'direct', role: 'backend-builder', status: 'waiting', live: false })), ['backend-builder'], 'waiting on you counts');
    assert.deepEqual(sessionWorkers(card({ status: 'idle', live: false, running: ['code-reviewer'] })), ['code-reviewer'], 'a quiet session with a sub-agent still running');
    assert.deepEqual(sessionWorkers(card({ status: 'review' })), []);
    assert.deepEqual(sessionWorkers(card({ live: false })), []);
    assert.deepEqual(sessionWorkers(card({ running: ['chief-of-staff'] })), ['chief-of-staff'], 'once each');
  });

  it("a session's events move the agents at their own desks; a sub-agent's task comes from the session's main role", () => {
    const m = eventToOffice({ at, type: 'file.write', actor: 'chief-of-staff', session: 's2', data: { file: 'spec.md' } }, roster);
    assert.equal((only(m.actions) as { who: string }).who, 'chief-of-staff');
    assert.equal(m.feed?.from, 'Horus');
    const mains = new Map([['s1', 'chief-of-staff'], ['s4', 'backend-builder']]);
    const start = eventToOffice({ at, type: 'agent.started', actor: 'code-reviewer', session: 's1', feature: 'contact-form', data: { agent_id: 'a1' } }, roster, mains);
    assert.deepEqual(only(start.actions), { t: 'msg', from: 'chief-of-staff', to: 'code-reviewer', text: 'New task: contact-form', kind: 'task', after: 'working', toAfter: 'working', quiet: true });
    assert.deepEqual([start.feed?.from, start.feed?.to], ['Horus', 'Maat']);
    assert.equal((only(eventToOffice({ at, type: 'agent.started', actor: 'code-reviewer', session: 's4' }, roster, mains).actions) as { from: string }).from, 'backend-builder', 'a direct session as Ptah: Ptah hands it over');
    const stop = eventToOffice({ at, type: 'agent.stopped', actor: 'code-reviewer', session: 's1' }, roster, mains);
    assert.deepEqual(only(stop.actions), { t: 'msg', from: 'code-reviewer', to: 'chief-of-staff', text: 'Done, over to you', kind: 'chat', after: 'done', quiet: true });
    // an unknown session: Horus hands it over; a sub-agent type with no role on the floor moves nobody
    assert.equal((only(eventToOffice({ at, type: 'agent.started', actor: 'qa-tester', session: 'zz' }, roster, mains).actions) as { from: string }).from, 'chief-of-staff');
    assert.deepEqual(eventToOffice({ at, type: 'agent.started', actor: 'someone-new', session: 's1' }, roster, mains).actions, []);
    assert.equal(eventToOffice({ at, type: 'session.named', session: 's1', data: { name: 'x' } }, roster).feed, null);
  });
});

describe('office: all sessions, one of each agent with its session tags', () => {
  const card = (over: Partial<HoldCard>): HoldCard => ({ id: 's1', kind: 'horus', role: 'chief-of-staff', title: 'Horus', status: 'working', live: true, last_at: at, ...over });
  const nw = card({ id: 'nw', name: 'NW · Northwind API', running: ['code-reviewer'] });
  const ws = card({ id: 'ws', name: 'WS · Willow Studio web' });
  const ops = card({ id: 'ops', name: 'OPS Release 1.3' });
  const quiet = card({ id: 'q', name: 'Quiet one', status: 'idle', live: false });

  it('one entry per agent, with the sessions it works in, in the tabs order', () => {
    const by = agentSessions([nw, ws, quiet]);
    assert.deepEqual([...by.keys()].sort(), ['chief-of-staff', 'code-reviewer']);
    assert.deepEqual(by.get('chief-of-staff')!.map((c) => c.id), ['nw', 'ws']);
    assert.deepEqual(by.get('code-reviewer')!.map((c) => c.id), ['nw']);
  });

  it('tags: the short names of the first two sessions, then "+N"; full names for the tooltip', () => {
    assert.equal(MAX_TAGS, 2);
    assert.deepEqual(sessionTags([nw, ws]), [{ id: 'nw', text: 'NW', full: 'NW · Northwind API' }, { id: 'ws', text: 'WS', full: 'WS · Willow Studio web' }]);
    const four = sessionTags([nw, ws, ops, card({ id: 'x', feature: 'contact-form' })]);
    assert.deepEqual(four.map((x) => x.text), ['NW', 'WS', '+2']);
    assert.deepEqual(four[2], { id: '', text: '+2', full: 'OPS Release 1.3, contact-form' });
  });

  it('live sessions keep their workers busy at their own desks: Horus once for two sessions, the reviewer for its run', () => {
    const holds = sessionHolds([nw, ws, card({ id: 'w', kind: 'work', role: 'backend-builder', title: 'Contact form', feature: 'contact-form', running: ['qa-tester'] })], roster);
    assert.deepEqual(holds, { 'chief-of-staff': 'In a session with you', 'code-reviewer': 'On a task', 'backend-builder': 'Working on Contact form', 'qa-tester': 'Working on Contact form' });
  });

  it('idle, waiting, in review or not live sessions hold nobody, and roles off the floor are left out', () => {
    const holds = sessionHolds([
      card({ id: 's1', status: 'idle', live: false }),
      card({ id: 's2', status: 'waiting' }),
      card({ id: 's3', status: 'review' }),
      card({ id: 's4', live: false }),
      card({ id: 's5', role: 'someone-new' }),
    ], roster);
    assert.deepEqual(holds, {});
  });
});
