// @ts-nocheck
// The office engine: the approved prototype (deir-design/office-page/index.html) ported to a module with
// as few changes as possible. One shared simulation drives a 2D isometric canvas and a 3D view (three.js
// r128, passed in by the caller). Changes from the prototype:
//   - a factory (createOfficeEngine) instead of a page script, with destroy() for React unmounts;
//   - the floor comes from a plan (plan.ts): the prototype's own floor for Demo, or the project's rooms;
//   - the demo script runs only in Demo; real events come in through apply() (see live.ts);
//   - the side panels (Needs you, feed, legend, notes) are callbacks, drawn by the React screen;
//   - three.js is loaded by the caller (a lazy chunk, no CDN) and the WebGL resources are disposed;
//   - two more statuses (done: malachite, failed: red ochre) and approval ids on asks;
//   - live activity: live sessions keep the agents working in them busy at their own desks (setHeld), each
//     agent can carry small session tags under its name (setTags; the screen draws them where on.tags says),
//     a working agent says what it does in a
//     short bubble; a new task is carried by hand (the sender walks to the receiver's desk, says the task
//     in a bubble, walks back, then the receiver works); a short message or question is a chat: nobody
//     walks, a chat bubble over the sender and a message icon on the receiver's desk; rooms light up while
//     someone inside works (a department that is off is dark), a pulsing orange mark over anyone waiting on
//     you (a click opens that approval), and a click on an agent opens its card (on.select).
// Typed facade: index.ts. This file is checked by the tests in apps/web/test/office-*.test.ts.
import { t as tr, tp as trp } from '../lib/i18n.js';
import { DEMO_PLAN } from './plan.js';
import { corridorTurns } from './layout.js';

// Labels are translated where they are drawn (tr/trp), so a language switch shows on the next frame.
const OFF_SUFFIX = ' · Off'; // plan.ts: a closed room's label
function roomName(r) {
  return r.name.endsWith(OFF_SUFFIX) ? tr('{room} · Off', { room: tr(r.name.slice(0, -OFF_SUFFIX.length)) }) : tr(r.name);
}

export function createOfficeEngine(opts) {
  const env = opts.env || globalThis;
  const doc = env.document, win = env.window || env, perf = env.performance || globalThis.performance;
  const host = opts.host, on = opts.on || {};
  const plan = opts.plan || DEMO_PLAN, demo = opts.demo !== undefined ? !!opts.demo : !opts.plan;
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  let theme = opts.theme === 'dark' ? 'dark' : 'light', reduced = !!opts.reduced;
  let paused = false, speed = 1, view = opts.view === '2d' ? '2d' : '3d', simT = 0, nextAt = 1, scriptIdx = 0, destroyed = false;
  const hover = { id: null, until: 0 };
  const S = { W: 1, H: 1, dpr: 1 }; // scene size in CSS px, shared by both views
  const cleanups = [];
  const listen = (target, type, fn, o) => { target.addEventListener(type, fn, o); cleanups.push(() => target.removeEventListener(type, fn, o)); };

  // ---------- palette ----------
  const PAL = {
    // One design in two shades: light mirrors dark key for key (the same tile grid, plank and tile room floors
    // tinted by their department, gold corridor edging, calm neutral walls, colour in the labels), only the
    // values are light. The view's box is a very light gray; rooms that are off fade back with dashed walls.
    light: { bg: '#EEF1F4', slab: '#E4E6EA', floor: '#FAFAFB', wall: '#C9CED6', wallSide: '#B4BAC4', wallTop: '#7D8796',
      text: '#1A1D23', muted: '#5B6170', surface: '#FFFFFF', border: '#D9DCE2', desk: ['#ECE6D8', '#D8CEB8', '#C4B89E'],
      off: ['#E8E3DA', '#D6CFC3', '#C6BEB1'], screen: '#2B2F38', kilt: '#F7F3EA', lapis: '#1F3F95', gold: '#C9993A',
      goldInk: '#8A6514', goldSoft: '#FBF5E8', plant: '#4E7F52', pot: '#C9B48A', shadow: 'rgba(20,24,32,0.14)', tint: 0.12,
      st: { working: '#0F7373', done: '#1F7A4D', idle: '#8A8F98', waiting: '#C9993A', blocked: '#B13A26', failed: '#B13A26', off: '#B5BAC2' },
      sky: '#F4F4F4', ground: '#D6DAE0', hemi: 0.85, sun: 0.58, glass: 0.3, glassC: '#8FA2C0', desk3: '#FFFFFF', deskOff3: '#D8D1C5',
      leg: '#A5ABB5', monitor: '#2A2F38', glow: '#BFE3DF', glowOff: '#9EA4AD', glowDim: '#8EC2BC',
      deskEdge: '#E4D8C0', chair: '#CDB991', stone: '#E8DDC4', plant2: '#86AE6E', trunk: '#8C6C48', water: '#86C6C0', runner: '#E7E8EA',
      rugA: '#EEF1F8', rugB: '#1F3F95', friezeBg: '#F1E9D6', rim: '#FFF2DE', rimI: 0.26, warmI: 0.45, shadowA: 0.3,
      floor3: '#B8B8B8', ink: '#3B4252', ao: 'rgba(20,24,32,', aoA: 0.1, dots: 0.42, edge: 0.6, offDash: true, patA: 2.2 }, // floor3: the 3D floor's tint, warm and a little dark so rooms and desks stand out under the bright lights
    dark: { bg: '#0F1115', slab: '#13161C', floor: '#1A1D25', wall: '#2C323D', wallSide: '#242933', wallTop: '#5E6878',
      text: '#E8EAEE', muted: '#9AA1AD', surface: '#171A21', border: '#2E333D', desk: ['#2C313C', '#232731', '#1C2029'],
      off: ['#1F2229', '#1A1D23', '#16181D'], screen: '#0B0D11', kilt: '#D9D3C5', lapis: '#8AA4F0', gold: '#E0B252',
      goldInk: '#E0B252', goldSoft: '#221D14', plant: '#6FA874', pot: '#8C7A57', shadow: 'rgba(0,0,0,0.35)', tint: 0.12,
      st: { working: '#4FC6BC', done: '#5FC48F', idle: '#6B7280', waiting: '#E0B252', blocked: '#E07A62', failed: '#E07A62', off: '#4A505B' },
      sky: '#AEBBD8', ground: '#0F1115', hemi: 0.68, sun: 0.66, glass: 0.36, glassC: '#5B6B88', desk3: '#262B36', deskOff3: '#1B1F27',
      leg: '#3A404C', monitor: '#0A0C10', glow: '#2F7C76', glowOff: '#262A32', glowDim: '#22504C',
      deskEdge: '#3B3628', chair: '#4D4335', stone: '#4A4437', plant2: '#88BB80', trunk: '#6B5339', water: '#2F6F6A', runner: '#181B22',
      rugA: '#1A2036', rugB: '#E0B252', friezeBg: '#2B271F', rim: '#86D9CF', rimI: 0.4, warmI: 0.85, shadowA: 0.45,
      ink: '#FFFFFF', ao: 'rgba(0,0,0,', aoA: 0.22, dots: 0.42, edge: 0.6, offDash: false, patA: 1 }
  };
  const dc = (r) => r.c[theme === 'dark' ? 1 : 0];

  // ---------- floor plan (world units, x to the right, y towards the viewer) ----------
  // Two rows of rooms on either side of one corridor (y 6.5..9.5); your office closes the corridor on the right.
  // side = wall holding the door (s: y1, n: y0, w: x0); d = door position along that wall.
  const ROOMS = plan.rooms.map((r) => Object.assign({}, r, { c: r.c.slice(), r: r.r.slice() }));
  const DOOR = 1.4, WALL_T = 0.2, DESK_W = 1.6, DESK_D = 0.8;
  const R = {};
  ROOMS.forEach((r) => {
    R[r.id] = r;
    const [, y0, , y1] = r.r, n = r.side === 's' ? [0, 1] : [0, -1];
    const x = r.d, y = r.side === 's' ? y1 : y0;
    // in: just inside the doorway (the room's aisle); out: on the corridor centre line
    r.door = { x, y, nx: n[0], ny: n[1], inX: x - n[0] * 1.1, inY: y - n[1] * 1.1, outX: x + n[0] * 1.5, outY: y + n[1] * 1.5 };
    // 2D floor nameplate: on the corridor floor beside the doorway (inside your office, whose door wall faces away)
    // 2D floor nameplate: on the corridor beside the doorway, nearer its own door than the door across the corridor
    r.sign = r.side === 's' ? [x + 1.2, y + 0.9] : [x - 1.2, y - 0.9];
  });
  const PLAN = [plan.bounds[0] - 0.6, plan.bounds[1] - 0.6, plan.bounds[2] + 0.6, plan.bounds[3] + 0.6];
  const CX = (PLAN[0] + PLAN[2]) / 2, CZ = (PLAN[1] + PLAN[3]) / 2 + 0.2;
  // A wall along a corridor carries the frieze (both views).
  const CORRS = plan.corridors || [];
  const onCorridor = (ax, ay, bx, by) => CORRS.some(({ r: [x0, y0, x1, y1] }) => (ay === by
    ? (ay === y0 || ay === y1) && Math.max(ax, bx) > x0 && Math.min(ax, bx) < x1
    : (ax === x0 || ax === x1) && Math.max(ay, by) > y0 && Math.min(ay, by) < y1));
  const WALLS = []; // [ax, ay, bx, by], the door wall split around its doorway
  ROOMS.forEach((r) => {
    const [x0, y0, x1, y1] = r.r, h = DOOR / 2;
    const edges = { n: [x0, y0, x1, y0], e: [x1, y0, x1, y1], s: [x0, y1, x1, y1], w: [x0, y0, x0, y1] };
    for (const k in edges) {
      const [ax, ay, bx, by] = edges[k];
      if (k !== r.side || r.closed) WALLS.push([ax, ay, bx, by, r]); // a closed room's door is shut: a whole wall
      else if (ax === bx) WALLS.push([ax, ay, ax, r.d - h, r], [ax, r.d + h, ax, by, r]);
      else WALLS.push([ax, ay, r.d - h, ay, r], [r.d + h, ay, bx, ay, r]);
    }
  });

  const SKIN = ['#C68B59', '#A86F45', '#B97A4E', '#8E5B3A', '#D1A074', '#7A4A2E', '#E0B48A'];
  const SCRIPT = [
    { t: 'msg', from: 'imhotep', to: 'ptah', text: 'Plan v2 for G2' },
    { t: 'ask', from: 'isis', text: 'Approve scope: contact form plus map embed?' },
    { t: 'msg', from: 'isis', to: 'khepri', text: 'Spec ready: contact form', after: 'working' },
    { t: 'msg', from: 'khepri', to: 'bastet', text: 'Mock-up v1: contact form' },
    { t: 'msg', from: 'bastet', to: 'khepri', text: 'Critique: tighten spacing, raise contrast', kind: 'chat' },
    { t: 'msg', from: 'ptah', to: 'maat', text: 'PR #41 ready: leads API', after: 'working' },
    { t: 'msg', from: 'thoth', to: 'isis', text: 'Research: 3 competitor contact flows', kind: 'chat' },
    { t: 'msg', from: 'maat', to: 'ptah', text: 'Review: missing validation on phone field', kind: 'chat' },
    { t: 'block', who: 'shu', text: 'Blocked: staging DNS needs access' },
    { t: 'msg', from: 'khepri', to: 'neith', text: 'Design final: contact form' },
    { t: 'ask', from: 'shu', text: 'Grant DNS access for the staging domain?', after: 'working' },
    { t: 'msg', from: 'ptah', to: 'anubis', text: 'Fix ready for QA' },
    { t: 'msg', from: 'khnum', to: 'neith', text: 'Mobile breakpoints checked', kind: 'chat' },
    { t: 'msg', from: 'anubis', to: 'sekhmet', text: 'QA passed: contact form' },
    { t: 'msg', from: 'sekhmet', to: 'maat', text: 'Security: rate limit added on submit', kind: 'chat' },
    { t: 'msg', from: 'seshat', to: 'neith', text: 'Docs updated: forms API', kind: 'chat' },
    { t: 'ask', from: 'horus', text: 'Ship release 1.3 to production?' },
    { t: 'msg', from: 'horus', to: 'hapi', text: 'Release 1.3 notes for the launch post' },
    { t: 'ask', from: 'hapi', text: 'Post the 1.3 launch note on LinkedIn?' },
    { t: 'msg', from: 'neith', to: 'anubis', text: 'Contact form on staging' }
  ];

  // Demo: what each busy agent of the sample floor does at the start (its speech bubble).
  const DEMO_ACTS = { horus: 'Planning release 1.3', thoth: 'Reading competitor sites', isis: 'Writing the spec', khepri: 'Drawing the contact form',
    imhotep: 'Planning the leads API', ptah: 'Writing tests', neith: 'Building the form', shu: 'Running the build', sekhmet: 'Checking the rate limits' };
  const ORANGE = { light: '#D9661F', dark: '#F08A3C' };
  const clip = (s, n) => (s.length > n ? s.slice(0, n - 1).trimEnd() + '\u2026' : s);

  // Agents sit at the desks the layout gave them (layout.ts), facing their desk.
  const agents = plan.agents.filter((a) => R[a.dept]).map((p, i) => ({ id: p.id, name: p.name, role: p.role, dept: p.dept, status: p.status, attr: p.attr || null,
    x: p.seat.x, y: p.seat.y, seat: { x: p.seat.x, y: p.seat.y }, desk: Object.assign({}, p.desk), out: p.out.map((q) => q.slice()), look: Math.atan2(p.desk.fx, p.desk.fy),
    skin: SKIN[i % SKIN.length], path: [], state: 'seat', bubble: null, ask: null, slot: -1, busy: false, flash: 0, onArrive: null, sit: 1, walkK: 0, phase: i * 0.7,
    statusAt: 0, pending: null, act: demo && p.status === 'working' ? DEMO_ACTS[p.id] || null : null, actAt: 0, newsAt: -1e9, seed: i * 1.7 }));
  agents.forEach((a) => { a.spot = seatSpot(a); });
  const A = Object.fromEntries(agents.map((a) => [a.id, a]));
  const OWN = plan.me;
  const ME = { id: 'me', name: plan.meName || 'You', x: OWN.seat.x, y: OWN.seat.y, look: Math.atan2(OWN.desk.fx, OWN.desk.fy), skin: SKIN[2], sit: 1, desk: Object.assign({}, OWN.desk) };
  const SLOTS = OWN.slots.map((q) => q.slice()), slotUsed = SLOTS.map(() => false);
  const deskRect = (d) => (d.fy ? [d.x - DESK_W / 2, d.y - DESK_D / 2, d.x + DESK_W / 2, d.y + DESK_D / 2]
    : [d.x - DESK_D / 2, d.y - DESK_W / 2, d.x + DESK_D / 2, d.y + DESK_W / 2]);
  let links = [], timers = [], queue = [], askSeq = 0;

  // ---------- routing: seat -> behind the chairs -> side aisle -> doorway aisle -> doorway -> corridors -> ... ----------
  function seatSpot(a) { return { x: a.seat.x, y: a.seat.y, room: a.dept, via: a.out }; }
  function visitSpot(b) { return { x: b.out[0][0], y: b.out[0][1], room: b.dept, via: b.out.slice(1) }; } // just behind b's chair
  function slotSpot(s) { return { x: SLOTS[s][0], y: SLOTS[s][1], room: 'you', via: [] }; }
  function route(from, to) {
    const pts = from.via.slice();
    if (from.room !== to.room) {
      const a = R[from.room].door, b = R[to.room].door;
      pts.push([a.inX, a.inY], [a.outX, a.outY], ...corridorTurns(plan, [a.outX, a.outY], [b.outX, b.outY]), [b.outX, b.outY], [b.inX, b.inY]);
    }
    return pts.concat(to.via.slice().reverse(), [[to.x, to.y]]);
  }

  // ---------- simulation (one loop for both views) ----------
  const later = (sec, fn) => timers.push({ at: simT + sec, fn });
  const free = (a) => a.state === 'seat' && a.status !== 'off' && !a.busy;
  // A session tab follows one session: agents outside it stay on the floor and keep working, drawn faded
  // and without speech bubbles (the tab is a view filter; nothing stops). null: everyone in full.
  let focus = null;
  // The heavy lock: the holding session's agents glow in its color, the waiting sessions' agents are dimmed.
  let heavy = null;
  // Live sessions: agent id -> what its session works on. A held agent stays busy while its session is live.
  let held = new Map();
  // The agent whose card is open (on.select) and the approval marks drawn last frame.
  let selected = null;
  const marks = [];
  function setHeld(o) {
    const next = new Map(o ? Object.entries(o) : []);
    for (const a of agents) if (held.has(a.id) && !next.has(a.id) && a.status === 'working' && a.state === 'seat' && simT - a.newsAt > 30) setStatus(a, 'idle');
    held = next;
  }
  // What a working agent does now: its latest news, else its live session's line.
  function actOf(a) {
    if (a.status !== 'working') return null;
    if (a.act && (simT - a.actAt < 120 || !held.has(a.id))) return a.act;
    return held.get(a.id) || a.act || null;
  }
  const glowOf = (a) => (heavy && heavy.glow.has(a.id) ? heavy.color : null);
  const dimmed = (a) => (!!focus && !focus.has(a.id)) || (!!heavy && heavy.wait.has(a.id) && !heavy.glow.has(a.id));
  function setFocus(ids) { focus = ids && ids.length ? new Set(ids) : null; }
  // Session tags: agent id -> the texts of the small tags under its name. The engine keeps room for them
  // right under the name and reports where (on.tags); the screen draws them as buttons there.
  let tags = new Map();
  function setTags(o) { tags = new Map(o ? Object.entries(o).filter(([id, v]) => A[id] && v && v.length) : []); }
  function setHeavy(o) {
    heavy = o && ((o.holder && o.holder.length) || (o.waiting && o.waiting.length))
      ? { glow: new Set(o.holder || []), color: o.color || '#C9A227', wait: new Set(o.waiting || []) } : null;
  }
  const hold = (sec) => (reduced ? sec * speed : sec); // reduced motion: keep things on screen in real seconds
  const faceDesk = (a) => { a.look = Math.atan2(a.desk.fx, a.desk.fy); };
  function say(a, text, kind, sec) { a.bubble = { text, kind, until: sec ? simT + sec : 0 }; }
  function walkTo(a, spot, cb) {
    a.dest = spot; a.onArrive = cb || null;
    if (reduced) { a.x = spot.x; a.y = spot.y; a.path = []; a.spot = spot; a.onArrive = null; if (cb) cb(); return; }
    a.path = route(a.spot, spot);
  }
  function goHome(a, status) {
    a.state = 'return';
    if (a.slot >= 0) { slotUsed[a.slot] = false; a.slot = -1; }
    walkTo(a, seatSpot(a), () => { a.state = 'seat'; faceDesk(a); const next = a.pending || status; a.pending = null; setStatus(a, next); });
  }
  function runEvent(e) {
    if (e.t === 'block') {
      const a = A[e.who]; if (!a || !free(a)) return false;
      setStatus(a, e.status || 'blocked'); say(a, e.text, 'msg', hold(3)); if (!e.quiet) addFeed(a.name, null, tr(e.text), 'blocked'); return true;
    }
    if (e.t === 'msg' && e.to === 'me') { // live only: hand something to you (no approval), then go back
      const a = A[e.from]; if (!a || !free(a)) return false;
      const after = () => (a.status === 'blocked' || a.status === 'failed' ? a.status : e.after || 'done');
      const s = slotUsed.indexOf(false);
      if (reduced || s < 0) {
        links.push({ a, b: null, kind: 'msg', until: simT + hold(3.5) }); say(a, e.text, 'msg', hold(3.5)); if (!e.quiet) addFeed(a.name, tr(ME.name), tr(e.text), 'msg');
        setStatus(a, after()); return true;
      }
      a.state = 'walk'; a.slot = s; slotUsed[s] = true; if (a.status !== 'blocked') setStatus(a, 'working');
      walkTo(a, slotSpot(s), () => {
        a.state = 'visit'; a.look = Math.atan2(ME.x - a.x, ME.y - a.y); say(a, e.text, 'msg', 2.6); if (!e.quiet) addFeed(a.name, tr(ME.name), tr(e.text), 'msg');
        later(2.6, () => goHome(a, after()));
      });
      return true;
    }
    if (e.t === 'msg' && e.kind === 'chat') { // a short message: nobody walks; a chat bubble and a message icon on the desk
      const a = A[e.from], b = A[e.to]; if (!a || !b || a === b || a.state !== 'seat' || a.ask) return false;
      a.newsAt = simT; say(a, e.text, 'chat', hold(3.5));
      if (e.after) setStatus(a, a.status === 'blocked' && e.after !== 'blocked' ? 'blocked' : e.after);
      b.mail = { until: simT + hold(8), from: a.name };
      if (!e.quiet) addFeed(a.name, b.name, tr(e.text), 'msg');
      b.flash = 1; b.newsAt = simT;
      if (e.toAfter) { b.act = e.text; b.actAt = simT; if (b.state === 'seat' && !b.ask) setStatus(b, e.toAfter); else b.pending = e.toAfter; }
      return true;
    }
    if (e.t === 'msg') { // a new task: the sender carries it to the receiver's desk, says it, and walks back
      const a = A[e.from], b = A[e.to]; if (!a || !b || a === b || !free(a) || !free(b)) return false;
      const after = () => (a.status === 'blocked' ? 'blocked' : e.after || 'idle');
      if (a.status !== 'blocked') setStatus(a, 'working');
      a.newsAt = simT;
      b.busy = true;
      if (reduced) {
        links.push({ a, b, kind: 'msg', until: simT + hold(3.5) });
        say(a, e.text, 'task', hold(3.5)); deliver(a, b, e);
        later(hold(3.5), () => { b.busy = false; if (a.status === 'working' && a.state === 'seat') setStatus(a, after()); });
        return true;
      }
      a.state = 'walk'; a.mail = null;
      walkTo(a, visitSpot(b), () => {
        a.state = 'visit'; a.look = Math.atan2(b.x - a.x, b.y - a.y); say(a, e.text, 'task', 2.8);
        later(2.8, () => { b.busy = false; deliver(a, b, e); goHome(a, after()); });
      });
      return true;
    }
    if (e.t === 'ask') {
      const a = A[e.from]; if (!a || !free(a)) return false;
      const full = agents.filter((x) => x.ask && x.slot >= 0).length >= 3 || slotUsed.indexOf(false) < 0;
      if (full && !e.live) return false; // the demo waits for a free spot at your desk
      e.id = e.id || 'ask-' + (++askSeq);
      a.ask = e; a.state = 'walk';
      const arrive = () => { a.state = 'waiting'; a.look = Math.atan2(ME.x - a.x, ME.y - a.y); setStatus(a, 'waiting'); say(a, e.text, 'ask'); addNeed(a, e); };
      if (reduced || full) { a.state = 'waiting'; setStatus(a, 'waiting'); say(a, e.text, 'ask'); links.push({ a, b: null, kind: 'ask' }); addNeed(a, e); return true; }
      a.slot = slotUsed.indexOf(false); slotUsed[a.slot] = true;
      if (e.instant) { const sp = slotSpot(a.slot); a.x = sp.x; a.y = sp.y; a.path = []; a.spot = sp; arrive(); return true; }
      walkTo(a, slotSpot(a.slot), arrive);
      return true;
    }
    if (e.t === 'status') { // live: busy, finished, failed; no walking
      const a = A[e.who]; if (!a || a.status === 'off') return true;
      if (e.ifStatus && !e.ifStatus.includes(a.pending || a.status)) return true;
      a.newsAt = simT; if (e.act) { a.act = e.act; a.actAt = simT; }
      if (a.state === 'seat' && !a.ask) setStatus(a, e.status); else a.pending = e.status; // walking or waiting at your desk: on return
      if (e.flash) a.flash = 1;
      if (e.text && a.state === 'seat' && !a.ask) say(a, e.text, 'msg', hold(3));
      return true;
    }
    return false;
  }
  function deliver(a, b, e) {
    if (!e.quiet) addFeed(a.name, b.name, tr(e.text), 'msg'); b.flash = 1; b.act = e.text; b.actAt = simT; b.newsAt = simT; if (e.toAfter) setStatus(b, e.toAfter); else if (b.status === 'idle' || b.status === 'done') setStatus(b, 'working'); }
  function resolve(a, reply, decision) {
    const e = a.ask; if (!e) return;
    a.ask = null; a.bubble = null; links = links.filter((l) => l.a !== a);
    if (!e.quiet) addFeed(tr('You'), a.name, reply || tr(decision === 'rejected' ? 'Rejected: {text}' : 'Approved: {text}', { text: tr(e.text) }), 'you');
    const status = decision === 'rejected' ? 'idle' : e.after || 'working';
    if (a.spot.room === 'you' || a.path.length) goHome(a, status);
    else { a.state = 'seat'; setStatus(a, status); }
  }
  function update(dt) {
    for (const r of ROOMS) r.want = 0;
    for (const a of agents) {
      // a live session keeps its agent busy (a finished turn shows done for a few seconds first)
      if (held.has(a.id) && a.state === 'seat' && !a.ask && !a.busy && (a.status === 'idle' || (a.status === 'done' && simT - a.statusAt > 8))) setStatus(a, 'working');
      if (a.status === 'working' && a.state === 'seat') R[a.dept].want = 1;
      if (a.path.length) {
        let step = 2.8 * dt;
        while (step > 0 && a.path.length) {
          const [tx, ty] = a.path[0], dx = tx - a.x, dy = ty - a.y, d = Math.hypot(dx, dy);
          if (d <= step) { a.x = tx; a.y = ty; a.path.shift(); step -= d; }
          else { a.x += dx / d * step; a.y += dy / d * step; a.look = Math.atan2(dx, dy); step = 0; }
        }
        if (!a.path.length) { a.spot = a.dest; const cb = a.onArrive; a.onArrive = null; if (cb) cb(); }
      }
      if (a.bubble && a.bubble.until && simT > a.bubble.until) a.bubble = null;
      if (a.mail && simT > a.mail.until) a.mail = null;
      a.flash = Math.max(0, a.flash - dt * 1.4);
      // eased pose inputs shared by both views: seated at the desk, walking blend and stride phase
      const sitT = a.state === 'seat' && !a.path.length ? 1 : 0, moving = a.path.length > 0 && !reduced;
      a.sit = reduced ? sitT : a.sit + (sitT - a.sit) * Math.min(1, dt * 7);
      a.walkK = reduced ? 0 : a.walkK + ((moving ? 1 : 0) - a.walkK) * Math.min(1, dt * 9);
      if (moving) a.phase += dt * 11;
      // live: a finished agent settles back to idle, and so does one with no news for five minutes
      if (!demo && a.state === 'seat' && !a.busy && !held.has(a.id) && ((a.status === 'done' && simT - a.statusAt > 40) || (a.status === 'working' && simT - a.statusAt > 300))) setStatus(a, 'idle');
    }
    for (const r of ROOMS) r.lit = reduced ? r.want : (r.lit || 0) + (r.want - (r.lit || 0)) * Math.min(1, dt * 3);
    links = links.filter((l) => !l.until || simT <= l.until);
    const due = timers.filter((t) => simT >= t.at);
    timers = timers.filter((t) => simT < t.at);
    due.forEach((t) => t.fn());
    if (demo && simT >= nextAt) {
      for (let k = 0; k < SCRIPT.length; k++) { const e = Object.assign({}, SCRIPT[scriptIdx]); scriptIdx = (scriptIdx + 1) % SCRIPT.length; if (runEvent(e)) break; }
      nextAt = simT + (reduced ? 4.5 * speed : 2 + Math.random() * 2);
    }
    if (queue.length) drainQueue();
  }
  // live events wait until the people involved are free; a walk that cannot start within 25 s plays at once
  // (status and feed only), so a busy floor never builds a backlog. Asks always wait for their agent.
  function drainQueue() {
    const keep = [];
    for (const e of queue) {
      if (runEvent(e)) continue;
      if (e.t !== 'ask' && simT - e.queuedAt > 25) { instant(e); continue; }
      keep.push(e);
    }
    queue = keep;
  }
  function instant(e) {
    if (e.t === 'msg') {
      const a = A[e.from], b = e.to === 'me' ? null : A[e.to];
      if (a) { if (a.state === 'seat') setStatus(a, e.after || (e.to === 'me' ? 'done' : 'idle')); else a.pending = e.after || 'idle'; }
      if (b) { b.flash = 1; b.act = e.text; b.actAt = simT; if (e.toAfter) { if (b.state === 'seat') setStatus(b, e.toAfter); else b.pending = e.toAfter; } }
    } else if (e.t === 'block') { const a = A[e.who]; if (a) { if (a.state === 'seat') setStatus(a, e.status || 'blocked'); else a.pending = e.status || 'blocked'; } }
  }
  function snapWalkers() { // reduced motion switched on mid-walk: everyone arrives at once
    agents.forEach((a) => {
      if (!a.path.length) return;
      const [x, y] = a.path[a.path.length - 1]; a.x = x; a.y = y; a.path = []; a.spot = a.dest;
      const cb = a.onArrive; a.onArrive = null; if (cb) cb();
    });
  }

  // ---------- side panel (drawn by the screen; the engine reports) ----------
  const needs = new Map(); // ask id -> { id, agent, text }
  let feedSeq = 0;
  function addFeed(from, to, text, kind) {
    if (on.feed) on.feed({ id: 'f' + (++feedSeq), at: new Date().toISOString(), from, to, text, kind });
  }
  function setStatus(a, s) { if (a.status === 'off') return; a.status = s; a.statusAt = simT; updateLegend(); }
  function counts() { const n = { working: 0, done: 0, idle: 0, waiting: 0, blocked: 0, failed: 0, off: 0 }; agents.forEach((a) => n[a.status]++); return n; }
  function updateLegend() { emitState(); }
  function needList() { return [...needs.values()].map((n) => ({ id: n.id, agentId: n.agent.id, name: n.agent.name, role: n.agent.role, text: n.text })); }
  function refreshNeeds() { if (on.needs) on.needs(needList()); }
  function addNeed(a, e) {
    if (!e.quiet) addFeed(a.name, tr('You'), tr('Needs your approval: {text}', { text: tr(e.text) }), 'ask');
    needs.set(e.id, { id: e.id, agent: a, text: e.text }); refreshNeeds();
  }
  function finish(id, reply, decision) { // the owner answered an ask (Approve, Reject or a reply)
    const n = needs.get(id);
    if (!n) { queue = queue.filter((q) => !(q.t === 'ask' && q.id === id)); return false; }
    needs.delete(id);
    if (n.agent.ask && n.agent.ask.id === id) resolve(n.agent, reply, decision);
    refreshNeeds(); return true;
  }
  let note = '', failed3 = false;
  function emitState() {
    if (on.state) on.state({ view, ready3, failed3, note, paused, speed, counts: counts(), demo });
  }

  // ---------- labels, signs and bubbles: screen space, shared by both views ----------
  const TAG = { font: '600 11px Inter, system-ui, sans-serif', pad: 14, gap: 4, h: 18, top: 3 }; // the screen's tags match these
  const tagsWidth = (list) => list.reduce((s, x) => s + tw(TAG.font, x) + TAG.pad, 0) + TAG.gap * (list.length - 1);
  const FONT = { name: '600 12px Inter, system-ui, sans-serif', bubble: '500 12px Inter, system-ui, sans-serif', act: '500 11px Inter, system-ui, sans-serif', sign: '15px Marcellus, Georgia, serif', signSmall: '12px Marcellus, Georgia, serif' };
  const mctx = doc.createElement('canvas').getContext('2d'), mcache = new Map();
  function tw(font, s) { const k = font + '|' + s; if (!mcache.has(k)) { mctx.font = font; mcache.set(k, mctx.measureText(s).width); } return mcache.get(k); }
  if (doc.fonts && doc.fonts.addEventListener) listen(doc.fonts, 'loadingdone', () => mcache.clear());
  function wrap(text, max) {
    const lines = []; let line = '';
    for (const w of text.split(' ')) { const t = line ? line + ' ' + w : w; if (line && tw(FONT.bubble, t) > max) { lines.push(line); line = w; } else line = t; }
    lines.push(line); return lines.slice(0, 3);
  }
  // V: { proj(x, y, h) -> { x, y, ok }, ppu() pixels per world unit, signAt(room) }
  function buildItems(V) {
    const p = PAL[theme], items = [], ppu = V.ppu();
    const near = (q) => q.ok && q.x > -40 && q.x < S.W + 40 && q.y > -40 && q.y < S.H + 40;
    for (const r of ROOMS) {
      const q = V.signAt(r), door = V.doorAt(r); if (!near(q)) continue;
      const name = roomName(r), small = ppu < 15, font = small ? FONT.signSmall : FONT.sign, w = tw(font, name) + (small ? 22 : 28), h = small ? 24 : 30;
      // zoomed far out (whole floor on a phone) a sign that cannot find free space is left out rather than overlap
      items.push({ kind: 'sign', text: name, font, color: dc(r), x: q.x - w / 2, y: q.y - h / 2, w, h, ax: door.x, ay: door.y, pri: 100, must: !small });
    }
    for (const a of agents) {
      const head = V.proj(a.x, a.y, 2.05 - 0.42 * a.sit), feet = V.proj(a.x, a.y, 0);
      if (a.bubble && near(head) && !dimmed(a)) {
        const ask = a.bubble.kind === 'ask', chat = a.bubble.kind === 'chat', task = a.bubble.kind === 'task', lines = wrap(tr(a.bubble.text), 184), iw = ask || chat ? 22 : 0;
        const w = Math.max(...lines.map((l) => tw(FONT.bubble, l))) + 22 + iw, h = lines.length * 16 + 12;
        items.push({ kind: 'bubble', ask, chat, task, lines, iw, x: head.x - w / 2, y: head.y - h - 10, w, h, ax: head.x, ay: head.y, pri: ask ? 92 : task ? 88 : 85, must: ask || task });
      } else if (!a.bubble && a.state === 'seat' && ppu >= 9 && near(head) && !dimmed(a)) { // a working agent's current action, one short line
        const act = actOf(a);
        if (act) {
          const text = clip(tr(act), 30), w = tw(FONT.act, text) + 22;
          items.push({ kind: 'act', text, dot: p.st.working, x: head.x - w / 2, y: head.y - 30, w, h: 20, ax: head.x, ay: head.y, pri: 55 });
        }
      }
      if (!near(feet)) continue;
      const top = hover.id === a.id, off = a.status === 'off' || dimmed(a), tagged = !off && tags.has(a.id), followed = !!focus && focus.has(a.id);
      // a session's agents (tagged with all sessions shown, or in the session followed) keep their names when zoomed out
      const pri = top ? 97 : a.status === 'waiting' || a.status === 'blocked' || a.status === 'failed' ? 70 : a.bubble ? 68 : tagged || followed ? 66 : a.path.length ? 60 : off ? 30 : 50;
      if (pri <= 50 && ppu < 15) continue; // zoomed out: only names that carry news
      const text = top ? a.name : a.status === 'off' ? tr('{name} · off', { name: a.name }) : a.name, nameW = tw(FONT.name, text) + 28;
      // with session tags the label is two rows: the name, and the tags under it
      const tagW = tagged ? tagsWidth(tags.get(a.id)) : 0, w = Math.max(nameW, tagW), h = tagged ? 20 + TAG.top + TAG.h : 20;
      items.push({ kind: 'name', id: a.id, text, dot: p.st[a.status], ink: off ? p.muted : p.text, border: top ? p.lapis : p.border, top, nameW, tagW,
        x: feet.x - w / 2, y: feet.y + 6, w, h, ax: feet.x, ay: feet.y + 2, pri, must: top });
    }
    for (const a of agents) { // a message waiting on a desk: a small envelope over the screen
      if (!a.mail || dimmed(a)) continue;
      const q = V.proj(a.desk.x, a.desk.y, 1.35); if (!near(q)) continue;
      items.push({ kind: 'mail', x: q.x - 13, y: q.y - 22, w: 26, h: 20, ax: q.x, ay: q.y, pri: 80, must: true, seed: a.seed });
    }
    const mf = V.proj(ME.x, ME.y, 0);
    if (near(mf)) {
      const meName = tr(ME.name), w = tw(FONT.name, meName) + 28;
      items.push({ kind: 'name', text: meName, dot: p.gold, ink: p.goldInk, border: p.gold, x: mf.x - w / 2, y: mf.y + 6, w, h: 20, ax: mf.x, ay: mf.y + 2, pri: 75 });
    }
    return items;
  }
  // Asks whose people stand close together (agents queueing at your office): one row of bubbles side by side,
  // centred over them and wrapped when wider than the view, placed as one label so they never pile up.
  function askRows(items, W) {
    const asks = items.filter((i) => i.kind === 'bubble' && i.ask).sort((m, n) => m.ax - n.ax), rest = items.filter((i) => !(i.kind === 'bubble' && i.ask)), groups = [];
    for (const it of asks) {
      const g = groups.find((gr) => gr.some((q) => Math.abs(q.ax - it.ax) < 170 && Math.abs(q.ay - it.ay) < 90));
      if (g) g.push(it); else groups.push([it]);
    }
    for (const g of groups) {
      if (g.length === 1) { rest.push(g[0]); continue; }
      const gap = 8, maxW = Math.max(120, W - 8), rows = [[]];
      for (const it of g) { const row = rows[rows.length - 1], rw = row.reduce((s, q) => s + q.w + gap, 0); if (row.length && rw + it.w > maxW) rows.push([it]); else row.push(it); }
      const rowW = rows.map((r) => r.reduce((s, q) => s + q.w, 0) + gap * (r.length - 1)), rowH = rows.map((r) => Math.max(...r.map((q) => q.h)));
      const w = Math.max(...rowW), h = rowH.reduce((s, x) => s + x, 0) + gap * (rows.length - 1);
      const ax = g.reduce((s, q) => s + q.ax, 0) / g.length, ay = Math.min(...g.map((q) => q.ay));
      let y = 0;
      rows.forEach((r, k) => { let x = (w - rowW[k]) / 2; for (const q of r) { q.dx = x; q.dy = y + rowH[k] - q.h; x += q.w + gap; } y += rowH[k] + gap; });
      rest.push({ kind: 'askRow', members: g, x: ax - w / 2, y: ay - h - 10, w, h, ax, ay, pri: 92, must: true });
    }
    return rest;
  }
  // Highest priority first; each label tries a few nearby spots and is hidden (or, if it must show, kept) when all collide.
  function layoutLabels(items, W, H) {
    const placed = [];
    const hits = (r) => placed.some((q) => r.x < q.x + q.w + 4 && q.x < r.x + r.w + 4 && r.y < q.y + q.h + 4 && q.y < r.y + r.h + 4);
    items = askRows(items, W);
    items.sort((m, n) => n.pri - m.pri);
    for (const it of items) {
      const cands = it.kind === 'sign' ? [[0, 0], [0, -34], [0, 34], [0, -68], [0, 68], [it.w * 0.6, 0], [-it.w * 0.6, 0]]
        : it.kind === 'bubble' || it.kind === 'askRow' ? [[0, 0], [0, -1], [0, -2], [0.6, 0], [-0.6, 0], [0, -3], [0.6, -1], [-0.6, -1], [0, -4], [0.6, -2], [-0.6, -2], [0, -5]]
          .map(([u, v]) => [u * (it.w + 8), v * (it.h + 8)])
        : [[0, 0], [0, 24], [0, -24], [it.w / 2 + 20, -18], [-it.w / 2 - 20, -18], [0, 48], [it.w / 2 + 20, 8], [-it.w / 2 - 20, 8]];
      it.hidden = true;
      const fix = it.kind === 'sign'; // signs stay on their door, even half off-screen
      for (const [dx, dy] of cands) {
        const r = { x: fix ? it.x + dx : clamp(it.x + dx, 2, W - it.w - 2), y: fix ? it.y + dy : clamp(it.y + dy, 2, H - it.h - 2), w: it.w, h: it.h };
        if (!hits(r)) { it.rx = r.x; it.ry = r.y; it.hidden = false; break; }
      }
      if (it.hidden && it.must) { it.rx = fix ? it.x : clamp(it.x, 2, W - it.w - 2); it.ry = fix ? it.y : clamp(it.y, 2, H - it.h - 2); it.hidden = false; it.forced = true; }
      if (!it.hidden) placed.push({ x: it.rx, y: it.ry, w: it.w, h: it.h });
    }
    // a row of asks hands its place to its bubbles; each keeps its own person as the anchor of its leader line
    return items.filter((i) => !i.hidden).flatMap((i) => (i.kind !== 'askRow' ? [i] : i.members.map((m) => Object.assign(m, { rx: i.rx + m.dx, ry: i.ry + m.dy, hidden: false, forced: i.forced }))));
  }
  function rr(c, x, y, w, h, r) {
    c.beginPath(); c.moveTo(x + r, y); c.arcTo(x + w, y, x + w, y + h, r); c.arcTo(x + w, y + h, x, y + h, r);
    c.arcTo(x, y + h, x, y, r); c.arcTo(x, y, x + w, y, r); c.closePath();
  }
  function leader(c, it, color) { // a thin line back to the person when a label had to move away
    if (Math.abs(it.rx - it.x) < 3 && Math.abs(it.ry - it.y) < 3) return false;
    const ex = clamp(it.ax, it.rx + 6, it.rx + it.w - 6), ey = clamp(it.ay, it.ry, it.ry + it.h); // nearest edge point
    c.strokeStyle = color; c.lineWidth = 1.2; c.beginPath(); c.moveTo(ex, ey); c.lineTo(it.ax, it.ay); c.stroke();
    return true;
  }
  function drawLabels(c, list, p) {
    const order = { sign: 0, name: 1, act: 2, mail: 3, bubble: 4 };
    list.sort((m, n) => order[m.kind] - order[n.kind] || (m.top ? 1 : 0) - (n.top ? 1 : 0));
    c.textAlign = 'left'; c.textBaseline = 'middle';
    for (const it of list) {
      const x = it.rx, y = it.ry, w = it.w, h = it.h;
      if (it.kind === 'sign') { // a short line in the room colour ties the sign to its doorway
        const ex = clamp(it.ax, x, x + w), ey = clamp(it.ay, y, y + h);
        if (Math.hypot(it.ax - ex, it.ay - ey) > 6) {
          c.strokeStyle = it.color; c.lineWidth = 2; c.beginPath(); c.moveTo(ex, ey); c.lineTo(it.ax, it.ay); c.stroke();
          c.fillStyle = it.color; c.beginPath(); c.arc(it.ax, it.ay, 3, 0, 7); c.fill();
        }
        rr(c, x, y, w, h, 6); c.fillStyle = p.surface; c.globalAlpha = 0.97; c.fill(); c.globalAlpha = 1;
        c.strokeStyle = it.color; c.lineWidth = 1.4; c.stroke();
        rr(c, x + 7, y + 7, 4, h - 14, 2); c.fillStyle = it.color; c.fill();
        c.font = it.font; c.fillStyle = p.text; c.fillText(it.text, x + (h < 30 ? 15 : 17), y + h / 2 + 1);
      } else if (it.kind === 'name') {
        leader(c, it, p.border);
        const nw = it.nameW || w, nx = x + (w - nw) / 2, nh = 20; // the tags row under it is the screen's
        rr(c, nx, y, nw, nh, nh / 2); c.fillStyle = p.surface; c.globalAlpha = 0.95; c.fill(); c.globalAlpha = 1;
        c.strokeStyle = it.border; c.lineWidth = it.top ? 1.6 : 1; c.stroke();
        c.fillStyle = it.dot; c.beginPath(); c.arc(nx + 11, y + nh / 2, 3.5, 0, 7); c.fill();
        c.font = FONT.name; c.fillStyle = it.ink; c.fillText(it.text, nx + 19, y + nh / 2 + 0.5);
      } else if (it.kind === 'act') { // an action line, in the status colour
        const edge = it.dot;
        if (!leader(c, it, edge)) { c.beginPath(); c.moveTo(it.ax - 4, y + h - 1); c.lineTo(it.ax, y + h + 5); c.lineTo(it.ax + 4, y + h - 1); c.closePath(); c.fillStyle = edge; c.fill(); }
        rr(c, x, y, w, h, 7); c.fillStyle = p.surface; c.globalAlpha = 0.96; c.fill(); c.globalAlpha = 1;
        c.strokeStyle = edge; c.lineWidth = 1.2; c.stroke();
        c.fillStyle = edge; c.beginPath(); c.arc(x + 10, y + h / 2, 3, 0, 7); c.fill();
        c.font = FONT.act; c.fillStyle = p.text; c.fillText(it.text, x + 17, y + h / 2 + 0.5);
      } else if (it.kind === 'mail') { // an envelope on the desk with an unread dot, like a chat notification
        const k = reduced ? 1 : 0.75 + 0.25 * Math.sin(simT * 5 + it.seed);
        rr(c, x, y, w, h, 5); c.fillStyle = p.lapis; c.globalAlpha = k; c.fill(); c.globalAlpha = 1;
        c.strokeStyle = theme === 'dark' ? '#0F1115' : '#FFFFFF'; c.lineWidth = 1.4;
        c.beginPath(); c.rect(x + 6, y + 5, w - 12, h - 10); c.moveTo(x + 6, y + 5); c.lineTo(x + w / 2, y + h / 2 + 1); c.lineTo(x + w - 6, y + 5); c.stroke();
        c.fillStyle = ORANGE[theme]; c.beginPath(); c.arc(x + w - 2, y + 2, 4, 0, 7); c.fill();
      } else {
        const edge = it.ask ? p.gold : p.border;
        if (!leader(c, it, edge)) { // tail straight down to the head
          c.beginPath(); c.moveTo(it.ax - 5, y + h - 1); c.lineTo(it.ax, y + h + 7); c.lineTo(it.ax + 5, y + h - 1); c.closePath(); c.fillStyle = edge; c.fill();
        }
        rr(c, x, y, w, h, it.chat ? Math.min(14, h / 2) : 8); c.fillStyle = it.ask ? p.goldSoft : p.surface; c.fill();
        c.strokeStyle = it.task ? p.lapis : edge; c.lineWidth = it.ask || it.task ? 1.6 : 1; c.stroke();
        if (it.chat) { // a chat: a small speech mark with three dots
          c.fillStyle = p.lapis; c.beginPath(); c.arc(x + 17, y + h / 2, 8, 0, 7); c.fill();
          c.fillStyle = theme === 'dark' ? '#0F1115' : '#FFFFFF'; for (const dx of [-3.5, 0, 3.5]) { c.beginPath(); c.arc(x + 17 + dx, y + h / 2, 1.3, 0, 7); c.fill(); }
        } else if (!it.ask) { rr(c, x + 1, y + 1, 3, h - 2, 1.5); c.fillStyle = p.lapis; c.fill(); }
        else {
          c.fillStyle = p.gold; c.beginPath(); c.arc(x + 17, y + h / 2, 8, 0, 7); c.fill();
          c.fillStyle = '#1A1408'; c.font = '700 12px Inter, system-ui, sans-serif'; c.textAlign = 'center'; c.fillText('!', x + 17, y + h / 2 + 0.5); c.textAlign = 'left';
        }
        c.font = FONT.bubble; c.fillStyle = p.text;
        it.lines.forEach((l, i) => c.fillText(l, x + 11 + it.iw, y + 14 + i * 16));
      }
    }
  }
  function drawLinks(c, V, p) { // reduced motion: dashed lines instead of walking
    for (const l of links) {
      if (dimmed(l.a) && (!l.b || dimmed(l.b))) continue;
      const s = V.proj(l.a.x, l.a.y, 1.1), e = l.b ? V.proj(l.b.x, l.b.y, 1.1) : V.proj(ME.x, ME.y, 1.1);
      if (!s.ok || !e.ok) continue;
      c.strokeStyle = l.kind === 'ask' ? p.gold : p.lapis; c.lineWidth = 2; c.setLineDash([6, 5]);
      c.beginPath(); c.moveTo(s.x, s.y); c.lineTo(e.x, e.y); c.stroke(); c.setLineDash([]);
      c.fillStyle = c.strokeStyle; c.beginPath(); c.arc(e.x, e.y, 3.5, 0, 7); c.fill();
    }
  }
  let lastLabels = []; // the labels placed in the last frame (the closed rooms' buttons keep clear of them)
  // A pulsing orange mark beside anyone waiting on you; a click on it opens that approval (on.approval).
  function drawMarks(c, V, p) {
    let n = 0; const col = ORANGE[theme];
    for (const a of agents) {
      if (!a.ask || a.status !== 'waiting' || dimmed(a)) continue;
      const q = V.proj(a.x, a.y, 2.05 - 0.42 * a.sit); if (!q.ok) continue;
      const x = q.x + 15, y = q.y - 4, k = reduced ? 0.5 : 0.5 + 0.5 * Math.sin(simT * 4 + a.seed);
      c.globalAlpha = reduced ? 0.35 : 0.5 * (1 - k); c.strokeStyle = col; c.lineWidth = 2; c.beginPath(); c.arc(x, y, 9 + 7 * k, 0, 7); c.stroke(); c.globalAlpha = 1;
      c.fillStyle = col; c.beginPath(); c.arc(x, y, 8.5, 0, 7); c.fill(); c.strokeStyle = p.surface; c.lineWidth = 1.5; c.stroke();
      c.fillStyle = '#FFFFFF'; c.font = '700 11px Inter, system-ui, sans-serif'; c.textAlign = 'center'; c.fillText('!', x, y + 0.5); c.textAlign = 'left';
      const m = marks[n] || (marks[n] = { id: '', x: 0, y: 0 }); m.id = a.ask.id; m.x = x; m.y = y; n++;
    }
    marks.length = n;
  }
  function overlay(c, V) {
    const p = PAL[theme]; drawLinks(c, V, p); lastLabels = layoutLabels(buildItems(V), S.W, S.H); drawLabels(c, lastLabels, p); drawMarks(c, V, p);
  }
  const markAt = (pt) => marks.find((m) => Math.hypot(m.x - pt.x, m.y - pt.y) < 14) || null;
  // A click: an approval mark opens its approval; an agent opens (or closes) its card; anywhere else closes it.
  function click(V, pt) {
    const m = markAt(pt);
    if (m) { if (on.approval) on.approval(m.id); return; }
    pick(V, pt, 600);
    const id = hover.id;
    select(id && id !== selected ? id : null);
  }
  function select(id) { selected = id && A[id] ? id : null; selKey = ''; if (!selected && on.select) on.select(null); }
  function pick(V, pt, ms) {
    let best = null, bd = Math.max(18, V.ppu() * 0.9);
    for (const a of agents) { const q = V.proj(a.x, a.y, 1 - 0.3 * a.sit); if (!q.ok) continue; const d = Math.hypot(q.x - pt.x, q.y - pt.y); if (d < bd) { bd = d; best = a; } }
    hover.id = best ? best.id : null; hover.until = perf.now() + ms;
  }
  const narrow = () => S.W < 700;

  // ---------- shared art: colours, figure style, figure parts and poses (pure data, used by both views and the tests) ----------
  const GOLD = '#C9A14A', GOLD2 = '#E2C26E', LAPIS = '#24459A', TURQ = '#2A9D96', CARN = '#B4442E', LINEN = '#F3EEE2', KOHL = '#1B1410';
  const hexCache = new Map();
  function mixHex(a, b, t) {
    const k = a + b + t; if (hexCache.has(k)) return hexCache.get(k);
    const x = parseInt(a.slice(1), 16), y = parseInt(b.slice(1), 16);
    const ch = (s) => { const u = (x >> s) & 255, v = (y >> s) & 255; return Math.round(u + (v - u) * t).toString(16).padStart(2, '0'); };
    const r = '#' + ch(16) + ch(8) + ch(0); hexCache.set(k, r); return r;
  }
  const shade = (h, k) => mixHex(h, '#000000', k);
  const hash = (i, j) => { const s = Math.sin(i * 127.1 + j * 311.7) * 43758.5453; return s - Math.floor(s); };

  // Each role gets one cheap attribute: Thoth a scroll, Imhotep rolled plans, Maat a feather, Anubis a dark nemes,
  // Sekhmet a red sun disk and belt, Horus a gold falcon on the collar (plan.ts maps roles to attributes).
  function figureStyle(a) {
    if (a === ME) return { kind: 'me', skin: ME.skin, shirt: '#2A4A9E', trousers: '#2F333C', shoes: '#1D1F24', hair: '#231E1A', belt: '#3B2F22' };
    const dept = R[a.dept].c[0], s = { kind: 'agent', skin: a.skin, dept, nemesA: dept, nemesB: '#D9B458', collar: [GOLD, LAPIS, GOLD2, TURQ, GOLD, CARN, GOLD],
      kilt: LINEN, apron: '#EFE3C4', belt: GOLD, buckle: dept, attr: a.attr === 'darkNemes' ? null : a.attr || null };
    if (a.attr === 'darkNemes') { s.nemesA = '#1C1D23'; s.nemesB = '#B8913E'; }
    if (a.attr === 'sunDisk') { s.belt = '#B8321F'; s.buckle = GOLD; }
    return s;
  }
  // skeleton: name, parent index, bind position relative to the parent (the figure faces +z, its left is +x)
  const BONES = [['pelvis', -1, [0, 0.92, 0]], ['spine', 0, [0, 0.07, 0]], ['neck', 1, [0, 0.43, 0]],
    ['shoulderL', 1, [0.225, 0.34, 0]], ['elbowL', 3, [0, -0.29, 0]], ['shoulderR', 1, [-0.225, 0.34, 0]], ['elbowR', 5, [0, -0.29, 0]],
    ['hipL', 0, [0.1, 0, 0]], ['kneeL', 7, [0, -0.42, 0]], ['hipR', 0, [-0.1, 0, 0]], ['kneeR', 9, [0, -0.42, 0]]];
  const BI = Object.fromEntries(BONES.map((b, i) => [b[0], i]));
  const smooth = (e0, e1, x) => { const t = clamp((x - e0) / (e1 - e0), 0, 1); return t * t * (3 - 2 * t); };
  // the lower kilt follows the thighs (so it drapes over the lap when seated and swings when walking)
  const WEIGHTS = {
    kilt: (x, y) => { const w = clamp((0.88 - y) / 0.28, 0, 1) * 0.8, l = smooth(-0.07, 0.07, x); return [[BI.pelvis, 1 - w], [BI.hipL, w * l], [BI.hipR, w * (1 - l)]]; },
    apron: (x, y) => { const w = clamp((0.88 - y) / 0.28, 0, 1) * 0.8; return [[BI.pelvis, 1 - w], [BI.hipL, w / 2], [BI.hipR, w / 2]]; }
  };
  const PI = Math.PI;
  function figureParts(a) {
    const st = figureStyle(a), me = st.kind === 'me', out = [];
    const add = (n, bone, shape, dims, pos, o) => out.push(Object.assign({ n, bone, shape, dims, pos, rot: [0, 0, 0], scl: [1, 1, 1], tex: 'plain', color: '#FFFFFF' }, o || {}));
    const skin = { color: st.skin }, cloth = (c) => ({ color: c });
    for (const [sd, sx] of [['L', 1], ['R', -1]]) {
      add('foot' + sd, 'knee' + sd, 'box', [0.095, 0.06, 0.23], [sx * 0.1, 0.035, 0.045], me ? cloth(st.shoes) : skin);
      if (!me) add('sandal' + sd, 'knee' + sd, 'box', [0.11, 0.016, 0.255], [sx * 0.1, 0.008, 0.045], cloth('#7A5A36'));
      add('shin' + sd, 'knee' + sd, 'cyl', [me ? 0.07 : 0.062, me ? 0.062 : 0.048, 0.44, 10], [sx * 0.1, 0.28, 0], me ? cloth(st.trousers) : skin);
      add('knee' + sd, 'knee' + sd, 'sph', [me ? 0.072 : 0.064, 10, 8], [sx * 0.1, 0.5, 0], me ? cloth(st.trousers) : skin);
      add('thigh' + sd, 'hip' + sd, 'cyl', [me ? 0.092 : 0.086, me ? 0.074 : 0.066, 0.42, 10], [sx * 0.1, 0.71, 0], me ? cloth(st.trousers) : skin);
      add('shoulder' + sd, 'shoulder' + sd, 'sph', [0.066, 12, 8], [sx * 0.205, 1.33, 0], me ? cloth(st.shirt) : skin);
      add('upperArm' + sd, 'shoulder' + sd, 'cyl', [0.054, 0.046, 0.29, 10], [sx * 0.225, 1.185, 0], me ? cloth(st.shirt) : skin);
      add('elbow' + sd, 'elbow' + sd, 'sph', [0.047, 8, 6], [sx * 0.225, 1.04, 0], me ? cloth(st.shirt) : skin);
      add('forearm' + sd, 'elbow' + sd, 'cyl', [0.046, 0.037, 0.25, 10], [sx * 0.225, 0.915, 0], me ? cloth(st.shirt) : skin);
      add('hand' + sd, 'elbow' + sd, 'sph', [0.043, 10, 8], [sx * 0.225, 0.755, 0.008], Object.assign({ scl: [0.75, 1.2, 0.95] }, skin));
      if (!me) {
        add('armband' + sd, 'shoulder' + sd, 'cyl', [0.057, 0.055, 0.032, 12, true], [sx * 0.225, 1.25, 0], cloth(GOLD));
        add('bracelet' + sd, 'elbow' + sd, 'cyl', [0.043, 0.043, 0.03, 12, true], [sx * 0.225, 0.83, 0], cloth(GOLD));
        // nemes side panels flare from the temples down to the shoulders; lappets fall over the collar onto the chest
        add('nemesWing' + sd, 'neck', 'box', [0.03, 0.25, 0.16], [sx * 0.128, 1.55, -0.025], { rot: [0, 0, sx * 0.3], tex: 'nemes' });
        add('lappetTop' + sd, 'spine', 'box', [0.052, 0.209, 0.022], [sx * 0.112, 1.44, 0.1475], { rot: [-0.836, 0, 0], tex: 'nemes' });
        add('lappet' + sd, 'spine', 'box', [0.056, 0.166, 0.022], [sx * 0.112, 1.295, 0.19], { rot: [0.437, 0, 0], tex: 'nemes' });
      }
    }
    add('torso', 'spine', 'cyl', [0.17, 0.152, me ? 0.5 : 0.4, 16], [0, me ? 1.14 : 1.19, 0], { scl: [1, 1, 0.7], color: me ? st.shirt : st.skin });
    add('neck', 'neck', 'cyl', [0.052, 0.06, 0.13, 10], [0, 1.47, 0], skin);
    add('head', 'neck', 'sph', [0.118, 20, 16], [0, 1.62, 0.008], { scl: [0.92, 1.12, 1], tex: 'face', color: st.skin });
    add('nose', 'neck', 'box', [0.026, 0.05, 0.03], [0, 1.612, 0.122], { rot: [0.3, 0, 0], color: st.skin });
    if (me) {
      add('hips', 'pelvis', 'sph', [0.17, 14, 10], [0, 0.93, 0], { scl: [1.05, 0.6, 0.78], color: st.trousers });
      add('belt', 'pelvis', 'cyl', [0.158, 0.158, 0.04, 18, true], [0, 0.9, 0], { scl: [1, 1, 0.75], color: st.belt });
      add('shirtCollar', 'spine', 'cyl', [0.066, 0.1, 0.05, 14, true], [0, 1.41, 0], { scl: [1, 1, 0.8], color: '#E8ECF4' });
      add('hair', 'neck', 'sph', [0.128, 20, 10, 0, 2 * PI, 0, 0.46 * PI], [0, 1.665, -0.006], { scl: [0.95, 0.95, 1.05], color: st.hair });
      add('hairBack', 'neck', 'sph', [0.128, 16, 6, PI + 0.2, PI - 0.4, 0.46 * PI, 0.28 * PI], [0, 1.665, -0.006], { scl: [0.95, 0.95, 1.05], color: st.hair });
      return out;
    }
    add('kilt', 'pelvis', 'cyl', [0.19, 0.255, 0.38, 22, true], [0, 0.79, 0], { scl: [1, 1, 0.86], tex: 'kilt', weights: 'kilt' });
    add('apron', 'pelvis', 'box', [0.13, 0.3, 0.02], [0, 0.78, 0.205], { rot: [-0.14, 0, 0], tex: 'kilt', color: st.apron, weights: 'apron' });
    add('belt', 'pelvis', 'cyl', [0.196, 0.198, 0.06, 22, true], [0, 0.985, 0], { scl: [1, 1, 0.86], color: st.belt });
    add('buckle', 'pelvis', 'box', [0.07, 0.07, 0.02], [0, 0.985, 0.175], { color: st.buckle });
    add('collar', 'spine', 'cyl', [0.07, 0.29, 0.08, 32, true], [0, 1.41, 0], { scl: [1, 1, 0.78], tex: 'collar' });
    add('collarRim', 'spine', 'cyl', [0.292, 0.292, 0.022, 32, true], [0, 1.364, 0], { scl: [1, 1, 0.78], color: GOLD });
    add('nemesCap', 'neck', 'sph', [0.132, 22, 10, 0, 2 * PI, 0, PI / 2], [0, 1.66, -0.004], { scl: [1.02, 1, 1.1], tex: 'nemes' });
    add('nemesBack', 'neck', 'sph', [0.132, 16, 6, PI + 0.35, PI - 0.7, PI / 2, 0.32 * PI], [0, 1.66, -0.004], { scl: [1.02, 1, 1.1], tex: 'nemes' });
    add('nemesTail', 'neck', 'box', [0.2, 0.16, 0.03], [0, 1.49, -0.128], { rot: [0.2, 0, 0], tex: 'nemes' });
    add('nemesBand', 'neck', 'cyl', [0.137, 0.137, 0.024, 24, true, -1.25, 2.5], [0, 1.668, -0.004], { scl: [1.02, 1, 1.1], color: GOLD });
    add('uraeus', 'neck', 'cyl', [0.011, 0.017, 0.07, 6], [0, 1.705, 0.152], { rot: [0.35, 0, 0], color: GOLD });
    add('uraeusHood', 'neck', 'sph', [0.02, 8, 6], [0, 1.74, 0.162], { scl: [1, 1.2, 0.5], color: GOLD });
    const at = st.attr;
    if (at === 'scroll' || at === 'plans') {
      const body = at === 'scroll' ? '#E9DDB4' : '#CBD7EE', ends = at === 'scroll' ? '#8A6A3A' : LAPIS;
      add(at, 'elbowL', 'cyl', [0.03, 0.03, 0.2, 10], [0.225, 0.76, 0.06], { rot: [PI / 2, 0, 0], color: body });
      add(at + 'EndA', 'elbowL', 'cyl', [0.034, 0.034, 0.018, 10], [0.225, 0.76, 0.16], { rot: [PI / 2, 0, 0], color: ends });
      add(at + 'EndB', 'elbowL', 'cyl', [0.034, 0.034, 0.018, 10], [0.225, 0.76, -0.04], { rot: [PI / 2, 0, 0], color: ends });
    } else if (at === 'feather') {
      add('feather', 'neck', 'sph', [0.05, 10, 8], [0, 1.86, -0.06], { scl: [0.28, 2.4, 0.9], rot: [-0.12, 0, 0], color: '#F4EFE2' });
      add('featherQuill', 'neck', 'cyl', [0.004, 0.004, 0.22, 4], [0, 1.83, -0.05], { rot: [-0.12, 0, 0], color: '#B8A57A' });
    } else if (at === 'sunDisk') {
      add('sunDisk', 'neck', 'cyl', [0.085, 0.085, 0.018, 24], [0, 1.87, -0.03], { rot: [PI / 2, 0, 0], color: '#B8321F' });
      add('sunDiskRim', 'neck', 'cyl', [0.094, 0.094, 0.012, 24], [0, 1.87, -0.042], { rot: [PI / 2, 0, 0], color: GOLD });
    } else if (at === 'falcon') {
      add('falconBody', 'spine', 'box', [0.03, 0.06, 0.016], [0, 1.4, 0.172], { rot: [-0.9, 0, 0], color: GOLD2 });
      add('falconWingL', 'spine', 'box', [0.09, 0.026, 0.014], [0.05, 1.405, 0.17], { rot: [-0.9, 0, 0.35], color: GOLD2 });
      add('falconWingR', 'spine', 'box', [0.09, 0.026, 0.014], [-0.05, 1.405, 0.17], { rot: [-0.9, 0, -0.35], color: GOLD2 });
      add('falconHead', 'spine', 'sph', [0.016, 8, 6], [0, 1.43, 0.168], { color: GOLD2 });
    }
    return out;
  }
  // bone angles for one moment: walk swing, seated at the desk (typing or resting), talking, waiting, breathing
  function poseOf(f) {
    const ph = f.phase || 0, sw = Math.sin(ph), w = f.walk || 0, s = f.sit || 0, t = f.still ? 0 : f.t || 0, b = f.still ? 0 : Math.sin(t * 1.6);
    const P = { pelvisY: 0.92 + w * (0.5 - Math.abs(sw)) * 0.05, pelvisZ: 0, spineX: 0.01 * b, neckX: 0,
      hipL: w * sw * 0.45, hipR: -w * sw * 0.45, kneeL: 0.04 + w * Math.max(0, Math.sin(ph + 1.3)) * 0.7, kneeR: 0.04 + w * Math.max(0, -Math.sin(ph + 1.3)) * 0.7,
      shL: 0.04 - w * sw * 0.42 + 0.015 * b, shR: 0.04 + w * sw * 0.42 + 0.015 * b, shLz: 0.08, shRz: -0.08, elL: -0.14 - w * 0.2, elR: -0.14 - w * 0.2, breathe: 0.012 * b };
    if (f.wait && w < 0.5) Object.assign(P, { shL: -0.32, shR: -0.32, elL: -0.95, elR: -0.95, shLz: -0.12, shRz: 0.12 });
    if (f.talk && w < 0.5) Object.assign(P, { shR: -0.35, elR: -1.05 + 0.22 * Math.sin(t * 3.1), neckX: 0.05 * Math.sin(t * 2.3) });
    if (s > 0) {
      const typ = f.work && !f.still ? Math.sin(t * 13) * 0.05 : 0;
      const seat = { pelvisY: 0.56, pelvisZ: 0.07, spineX: f.work ? 0.1 : -0.04, neckX: f.block ? 0.24 : f.work ? 0.12 : 0, hipL: -1.52, hipR: -1.52, kneeL: 1.45, kneeR: 1.45,
        shL: f.work ? -0.36 + typ : -0.2, shR: f.work ? -0.36 - typ : -0.2, shLz: 0.1, shRz: -0.1, elL: f.work ? -1.48 : -1.0, elR: f.work ? -1.48 : -1.0 };
      for (const k in seat) P[k] += (seat[k] - P[k]) * s;
    }
    return P;
  }

  // ---------- shared textures: the floor (painted top-down, used by both views) and the corridor frieze ----------
  const FLOOR = doc.createElement('canvas'), FW = PLAN[2] - PLAN[0], FH = PLAN[3] - PLAN[1];
  FLOOR.width = 2048; FLOOR.height = FH / FW > 0.75 ? 2048 : 1024; // powers of two: the 3D view mipmaps it
  function paintFloor() {
    const p = PAL[theme], c = FLOOR.getContext('2d'), sx = FLOOR.width / FW, sy = FLOOR.height / FH, dark = theme === 'dark', ink = p.ink;
    const line = (x0, y0, x1, y1, col, a, w) => { c.globalAlpha = Math.min(1, a * (col === ink ? p.patA : 1)); c.strokeStyle = col; c.lineWidth = w; c.beginPath(); c.moveTo(x0, y0); c.lineTo(x1, y1); c.stroke(); c.globalAlpha = 1; };
    c.setTransform(1, 0, 0, 1, 0, 0); c.globalAlpha = 1; c.fillStyle = p.slab; c.fillRect(0, 0, FLOOR.width, FLOOR.height);
    c.setTransform(sx, 0, 0, sy, -PLAN[0] * sx, -PLAN[1] * sy);
    // corridor: large stone flags with a soft tone each
    for (let i = 0; i * 1.6 < FW; i++) for (let j = 0; j * 1.6 < FH; j++) {
      c.globalAlpha = (0.015 + hash(i, j) * 0.03) * p.patA; c.fillStyle = ink; c.fillRect(PLAN[0] + i * 1.6, PLAN[1] + j * 1.6, 1.6, 1.6);
    }
    c.globalAlpha = 1;
    for (let x = PLAN[0]; x < PLAN[2]; x += 1.6) line(x, PLAN[1], x, PLAN[3], ink, 0.07, 0.018);
    for (let y = PLAN[1]; y < PLAN[3]; y += 1.6) line(PLAN[0], y, PLAN[2], y, ink, 0.07, 0.018);
    // a runner down each corridor with gold edging and a row of small lotus diamonds
    for (const k of CORRS) {
      const hz = k.axis === 'x', a0 = hz ? k.r[0] : k.r[1], a1 = hz ? k.r[2] : k.r[3], m = k.at;
      const at = (u, v) => (hz ? [u, v] : [v, u]);
      c.fillStyle = p.runner; const [rx, ry] = at(a0, m - 0.85); c.fillRect(rx, ry, hz ? a1 - a0 : 1.7, hz ? 1.7 : a1 - a0);
      [m - 0.76, m + 0.76].forEach((v) => { const [x0, y0] = at(a0, v), [x1, y1] = at(a1, v); line(x0, y0, x1, y1, p.gold, p.edge, 0.03); });
      c.fillStyle = p.gold;
      for (let u = a0 + 0.4; u < a1; u += 0.8) for (const v of [m - 0.58, m + 0.58]) {
        const [x, y] = at(u, v);
        c.globalAlpha = p.dots; c.beginPath(); c.moveTo(x, y - 0.08); c.lineTo(x + 0.08, y); c.lineTo(x, y + 0.08); c.lineTo(x - 0.08, y); c.closePath(); c.fill();
      }
      c.globalAlpha = 1;
    }
    for (const r of ROOMS) {
      const [x0, y0, x1, y1] = r.r, kind = r.floor || 'tile', col = r.c[0];
      c.fillStyle = p.offDash && r.closed ? mixHex(p.floor, p.slab, 0.7) : mixHex(p.floor, kind === 'stone' ? p.gold : col, kind === 'stone' ? 0.1 : p.tint * (r.dim ? 0.6 : 1)); c.fillRect(x0, y0, x1 - x0, y1 - y0);
      c.save(); c.beginPath(); c.rect(x0, y0, x1 - x0, y1 - y0); c.clip();
      if (kind === 'slab') {
        for (let i = 0; x0 + i * 1.3 < x1; i++) for (let j = 0; y0 + j * 1.3 < y1; j++) { c.globalAlpha = (0.02 + hash(i + 40, j) * 0.035) * p.patA; c.fillStyle = ink; c.fillRect(x0 + i * 1.3, y0 + j * 1.3, 1.3, 1.3); }
        c.globalAlpha = 1;
        for (let x = x0; x < x1; x += 1.3) line(x, y0, x, y1, ink, 0.1, 0.02);
        for (let y = y0; y < y1; y += 1.3) line(x0, y, x1, y, ink, 0.1, 0.02);
      } else if (kind === 'plank') {
        for (let j = 0; y0 + j * 0.26 < y1; j++) {
          const y = y0 + j * 0.26; c.globalAlpha = (0.015 + hash(j, 7) * 0.03) * p.patA; c.fillStyle = ink; c.fillRect(x0, y, x1 - x0, 0.26); c.globalAlpha = 1;
          line(x0, y, x1, y, ink, 0.08, 0.012);
          for (let x = x0 + (j * 0.83) % 1.9; x < x1; x += 1.9) line(x, y, x, y + 0.26, ink, 0.09, 0.012);
        }
      } else if (kind === 'tile') {
        for (let x = x0; x < x1; x += 0.8) line(x, y0, x, y1, ink, 0.08, 0.016);
        for (let y = y0; y < y1; y += 0.8) line(x0, y, x1, y, ink, 0.08, 0.016);
      } else { // your office: warm stone, a gold inlay border and a rug under the desk
        for (let x = x0; x < x1; x += 1) line(x, y0, x, y1, ink, 0.07, 0.016);
        for (let y = y0; y < y1; y += 1) line(x0, y, x1, y, ink, 0.07, 0.016);
        c.globalAlpha = 0.7; c.strokeStyle = p.gold; c.lineWidth = 0.04; c.strokeRect(x0 + 0.35, y0 + 0.35, x1 - x0 - 0.7, y1 - y0 - 0.7); c.globalAlpha = 1;
        const rcx = (x0 + x1) / 2, rw = Math.min(3.2, (x1 - x0) / 2 - 1.6), rx0 = rcx - rw, rx1 = rcx + rw, ry0 = plan.me.seat.y - 1.3, ry1 = Math.min(y1 - 1.4, plan.me.slots[0][1] + 1); // the rug under your desk and the visitors' spots
        c.fillStyle = p.rugA; c.fillRect(rx0, ry0, rx1 - rx0, ry1 - ry0);
        c.strokeStyle = p.rugB; c.lineWidth = 0.07; c.strokeRect(rx0 + 0.12, ry0 + 0.12, rx1 - rx0 - 0.24, ry1 - ry0 - 0.24);
        c.strokeStyle = p.gold; c.lineWidth = 0.035; c.strokeRect(rx0 + 0.28, ry0 + 0.28, rx1 - rx0 - 0.56, ry1 - ry0 - 0.56);
        c.globalAlpha = 0.5; c.beginPath(); c.arc((rx0 + rx1) / 2, (ry0 + ry1) / 2, 0.7, 0, 7); c.stroke();
        for (let k = 0; k < 12; k++) { const an = k * Math.PI / 6, cx = (rx0 + rx1) / 2, cy = (ry0 + ry1) / 2; line(cx + Math.cos(an) * 0.8, cy + Math.sin(an) * 0.8, cx + Math.cos(an) * 1.15, cy + Math.sin(an) * 1.15, p.gold, 0.5, 0.035); }
        c.globalAlpha = 1;
      }
      // soft ambient occlusion along the walls
      const ao = p.aoA;
      [[x0, y0, x1, y0 + 0.45, 0, 1], [x0, y1 - 0.45, x1, y1, 0, -1], [x0, y0, x0 + 0.45, y1, 1, 0], [x1 - 0.45, y0, x1, y1, -1, 0]].forEach(([a0, b0, a1, b1, dx, dy]) => {
        const gr = c.createLinearGradient(dx > 0 ? a0 : dx < 0 ? a1 : 0, dy > 0 ? b0 : dy < 0 ? b1 : 0, dx > 0 ? a1 : dx < 0 ? a0 : 0, dy > 0 ? b1 : dy < 0 ? b0 : 0);
        gr.addColorStop(0, p.ao + ao + ')'); gr.addColorStop(1, p.ao + '0)'); c.fillStyle = gr; c.fillRect(a0, b0, a1 - a0, b1 - b0);
      });
      c.restore();
      const d = r.door; c.globalAlpha = r.closed ? 0 : 0.55; c.fillStyle = dc(r); // doorway threshold in the room colour (none at a shut door)
      if (d.ny) c.fillRect(d.x - 0.7, d.y - 0.3, 1.4, 0.6); else c.fillRect(d.x - 0.3, d.y - 0.7, 0.6, 1.4);
      c.globalAlpha = 1;
    }
  }
  const FRIEZE = doc.createElement('canvas'), FR_LEN = 2.08; // one 512 px tile spans 2.08 world units (8 square glyph slots)
  FRIEZE.width = 512; FRIEZE.height = 64;
  function paintFrieze() {
    const p = PAL[theme], c = FRIEZE.getContext('2d'), dark = theme === 'dark', inks = [LAPIS, CARN, TURQ, dark ? '#E0B252' : '#8A6514'];
    c.setTransform(1, 0, 0, 1, 0, 0); c.globalAlpha = 1; c.fillStyle = p.friezeBg; c.fillRect(0, 0, 512, 64);
    const blocks = [LAPIS, GOLD, TURQ, GOLD];
    for (let i = 0; i < 64; i++) { c.fillStyle = blocks[i % 4]; c.fillRect(i * 8, 0, 7, 6); c.fillRect(i * 8, 58, 7, 6); }
    c.fillStyle = dark ? '#E0B252' : '#8A6514'; c.fillRect(0, 6, 512, 1.5); c.fillRect(0, 56.5, 512, 1.5);
    c.lineCap = 'round'; c.lineJoin = 'round';
    for (let k = 0; k < 8; k++) {
      const cx = k * 64 + 32, ink = inks[k % 4]; c.strokeStyle = ink; c.fillStyle = ink; c.lineWidth = 3.2;
      c.beginPath();
      if (k === 0) { c.ellipse(cx, 20, 6, 8, 0, 0, 7); c.moveTo(cx, 28); c.lineTo(cx, 52); c.moveTo(cx - 10, 31); c.lineTo(cx + 10, 31); c.stroke(); } // ankh
      else if (k === 1) { c.moveTo(cx - 15, 28); c.quadraticCurveTo(cx, 16, cx + 14, 28); c.quadraticCurveTo(cx, 36, cx - 15, 28); c.moveTo(cx - 15, 19); c.quadraticCurveTo(cx, 12, cx + 15, 19); c.moveTo(cx - 2, 33); c.lineTo(cx - 4, 48); c.moveTo(cx + 4, 33); c.quadraticCurveTo(cx + 10, 46, cx + 15, 42); c.stroke(); c.beginPath(); c.arc(cx, 27, 3.6, 0, 7); c.fill(); } // eye
      else if (k === 2) { c.moveTo(cx, 52); c.lineTo(cx, 14); c.quadraticCurveTo(cx + 12, 18, cx + 3, 32); c.stroke(); } // reed
      else if (k === 3) { for (const y of [26, 38]) { c.moveTo(cx - 18, y); for (let i = 1; i <= 8; i++) c.lineTo(cx - 18 + i * 4.5, y + (i % 2 ? -4 : 0)); } c.stroke(); } // water
      else if (k === 4) { c.moveTo(cx, 52); c.lineTo(cx, 18); for (const y of [16, 22, 28, 34]) { c.moveTo(cx - 8, y); c.lineTo(cx + 8, y); } c.moveTo(cx - 6, 52); c.lineTo(cx + 6, 52); c.stroke(); } // djed
      else if (k === 5) { c.arc(cx, 30, 11, 0, 7); c.fill(); c.beginPath(); c.fillStyle = p.friezeBg; c.arc(cx, 30, 3.5, 0, 7); c.fill(); } // sun
      else if (k === 6) { c.ellipse(cx - 2, 33, 11, 6, -0.2, 0, 7); c.fill(); c.beginPath(); c.arc(cx + 9, 23, 4.5, 0, 7); c.fill(); c.beginPath(); c.moveTo(cx + 13, 22); c.lineTo(cx + 18, 24); c.moveTo(cx - 3, 38); c.lineTo(cx - 3, 50); c.moveTo(cx + 3, 38); c.lineTo(cx + 3, 50); c.moveTo(cx - 12, 33); c.lineTo(cx - 19, 40); c.stroke(); } // bird
      else { c.ellipse(cx, 36, 8, 11, 0, 0, 7); c.fill(); c.beginPath(); c.arc(cx, 16, 5, 0, 7); c.fill(); c.beginPath(); for (const s of [-1, 1]) for (const y of [30, 37, 44]) { c.moveTo(cx + s * 7, y); c.lineTo(cx + s * 14, y - 3); } c.stroke(); } // scarab
    }
  }

  // ---------- room decor (shared by both views; all clear of walking routes) ----------
  const DECOR = plan.decor.map((d) => Object.assign({}, d));
  const DECOR_R = { papyrus: 0.22, lotus: 0.35, column: 0.31, palm: 0.32, obelisk: 0.32 };
  const PLANTS = DECOR.filter((d) => d.t === 'papyrus' || d.t === 'lotus').map((d) => [d.x, d.y]);
  const CHAIRS = agents.map((a) => ({ x: a.seat.x + a.desk.fx * 0.02, y: a.seat.y + a.desk.fy * 0.02, fx: a.desk.fx, fy: a.desk.fy, cushion: R[a.dept].c[0], gold: false, a }))
    .concat([{ x: ME.x + ME.desk.fx * 0.02, y: ME.y + ME.desk.fy * 0.02, fx: ME.desk.fx, fy: ME.desk.fy, cushion: '#8A6514', gold: true, a: ME }]);

  // ---------- the scene's canvases (2D view and the label overlay of the 3D view) ----------
  const CANVAS_CLASS = 'absolute inset-0 block h-full w-full touch-none';
  // The canvases' descriptions, in the current language (set again on every view change).
  function floorLabel(is3) {
    const rooms = ROOMS.filter((r) => r.id !== 'you').map(roomName).join(tr(', '));
    return [
      tr(is3 ? '3D office floor: rooms for {rooms} along one corridor, plus your office at its end.' : '2D isometric office floor: rooms for {rooms} along one corridor, plus your office at its end.', { rooms }),
      trp(agents.length, '{n} AI agent walks through doorways to hand work over, and to your desk to ask for approval.', '{n} AI agents walk through doorways to hand work over, and to your desk to ask for approval.'),
      tr('Every message is also listed in the feed, and approvals in Needs you.'),
      tr(is3 ? 'Drag to orbit all the way round, right-drag or Shift-drag to pan, scroll or pinch to zoom. Arrow keys rotate, plus and minus zoom.' : 'Drag to pan, plus and minus to zoom.'),
    ].join(' ');
  }
  const c2 = doc.createElement('canvas'); c2.className = CANVAS_CLASS; c2.tabIndex = 0; c2.setAttribute('role', 'img'); c2.setAttribute('aria-label', floorLabel(false)); c2.hidden = true;
  const ov = doc.createElement('canvas'); ov.className = CANVAS_CLASS + ' pointer-events-none'; ov.setAttribute('aria-hidden', 'true');
  host.append(c2, ov);

  // ---------- 2D view: isometric canvas ----------
  const g = c2.getContext('2d'), K = 20, LIFT = 16;
  const iso = (x, y) => ({ x: (x - y) * K, y: (x + y) * K / 2 });
  const v2 = { z: 1, px: 0, py: 0, touched: false };
  let anim2 = null; // eased camera move after Reset view or Fit
  const B2 = { x0: (PLAN[0] - PLAN[3]) * K - 10, x1: (PLAN[2] - PLAN[1]) * K + 10, y0: (PLAN[0] + PLAN[1]) * K / 2 - 60, y1: (PLAN[2] + PLAN[3]) * K / 2 + 30 };
  const fit2 = () => Math.min((S.W - 16) / (B2.x1 - B2.x0), (S.H - 16) / (B2.y1 - B2.y0));
  function reset2(fit, animate) {
    let z, cx, cy;
    if (fit || !narrow()) { z = fit2(); cx = (B2.x0 + B2.x1) / 2; cy = (B2.y0 + B2.y1) / 2; }
    else { z = Math.max(fit2(), 1.05); const c = iso(ME.x, ME.y + 4); cx = c.x; cy = c.y; } // phone: readable around your office, then pan
    const t = { z, px: S.W / 2 - cx * z, py: S.H / 2 - cy * z };
    v2.touched = false;
    if (animate && !reduced) anim2 = t; else { anim2 = null; Object.assign(v2, t); }
  }
  function ease2(raw) {
    if (!anim2) return;
    const k = 1 - Math.exp(-raw * 9);
    v2.z += (anim2.z - v2.z) * k; v2.px += (anim2.px - v2.px) * k; v2.py += (anim2.py - v2.py) * k;
    if (Math.abs(anim2.z - v2.z) < 1e-3 && Math.hypot(anim2.px - v2.px, anim2.py - v2.py) < 0.3) { Object.assign(v2, anim2); anim2 = null; }
  }
  function clampPan2() {
    v2.px = clamp(v2.px, S.W * 0.4 - B2.x1 * v2.z, S.W * 0.6 - B2.x0 * v2.z);
    v2.py = clamp(v2.py, S.H * 0.4 - B2.y1 * v2.z, S.H * 0.6 - B2.y0 * v2.z);
  }
  function proj2(x, y, h) { const q = iso(x, y); return { x: q.x * v2.z + v2.px, y: (q.y - (h || 0) * LIFT) * v2.z + v2.py, ok: true }; }
  const V2 = { proj: proj2, ppu: () => 22 * v2.z, signAt: (r) => proj2(r.sign[0], r.sign[1], 0), doorAt: (r) => proj2(r.door.x, r.door.y, 0) };
  const H2 = { V: V2, pan(dx, dy) { anim2 = null; v2.px += dx; v2.py += dy; clampPan2(); v2.touched = true; },
    zoom(f, cx, cy) {
      anim2 = null; const nz = clamp(v2.z * f, fit2() * 0.8, 3);
      v2.px = cx - (cx - v2.px) * nz / v2.z; v2.py = cy - (cy - v2.py) * nz / v2.z; v2.z = nz; clampPan2(); v2.touched = true;
    } };

  function poly(pts, fill) { g.beginPath(); pts.forEach((q, i) => (i ? g.lineTo(q.x, q.y) : g.moveTo(q.x, q.y))); g.closePath(); g.fillStyle = fill; g.fill(); }
  const up = (q, h) => ({ x: q.x, y: q.y - h });
  function ell(x, y, rx, ry) { g.beginPath(); g.ellipse(x, y, Math.max(0.01, rx), Math.max(0.01, ry), 0, 0, Math.PI * 2); }
  const tri = (c) => [c, shade(c, 0.12), shade(c, 0.24)];
  function box(cx, cy, w, d, h, cols, z0) { // cols: [top, front (+y) face, side (+x) face]; z0 lifts the box off the floor
    const z = z0 || 0, a = iso(cx - w / 2, cy - d / 2), b = iso(cx + w / 2, cy - d / 2), c = iso(cx + w / 2, cy + d / 2), e = iso(cx - w / 2, cy + d / 2);
    poly([up(e, z), up(c, z), up(c, z + h), up(e, z + h)], cols[1]); poly([up(b, z), up(c, z), up(c, z + h), up(b, z + h)], cols[2]);
    poly([up(a, z + h), up(b, z + h), up(c, z + h), up(e, z + h)], cols[0]);
  }
  function taper(cx, cy, s0, s1, h0, h1, cols) { // square shaft narrowing upwards (obelisk)
    const q = (s, h) => [iso(cx - s, cy + s), iso(cx + s, cy + s), iso(cx + s, cy - s)].map((v) => up(v, h));
    const [e0, c0, b0] = q(s0, h0), [e1, c1, b1] = q(s1, h1);
    poly([e0, c0, c1, e1], cols[1]); poly([c0, b0, b1, c1], cols[2]);
  }
  const SH = doc.createElement('canvas'); SH.width = SH.height = 64;
  (function () {
    const x = SH.getContext('2d'), gr = x.createRadialGradient(32, 32, 0, 32, 32, 32);
    gr.addColorStop(0, 'rgba(0,0,0,0.9)'); gr.addColorStop(0.5, 'rgba(0,0,0,0.45)'); gr.addColorStop(1, 'rgba(0,0,0,0)'); x.fillStyle = gr; x.fillRect(0, 0, 64, 64);
  })();
  function soft(x, y, rx, ry, a) { g.globalAlpha = a * PAL[theme].shadowA; g.drawImage(SH, x - rx, y - ry, rx * 2, ry * 2); g.globalAlpha = 1; }
  function stripes2(path, top, bot, a, b, step) { // nemes stripes clipped to a shape
    g.save(); path(); g.clip();
    for (let y = top, i = 0; y < bot; y += step, i++) { g.fillStyle = i % 2 ? b : a; g.fillRect(-1e4, y, 2e4, step + 0.05); }
    g.restore();
  }
  const PIECES = []; // walls cut into short boxes so they depth-sort with people and desks; corridor-side pieces of the top rooms carry the frieze
  WALLS.forEach(([ax, ay, bx, by, room]) => {
    const len = Math.hypot(bx - ax, by - ay), n = Math.max(1, Math.ceil(len)), hz = ay === by;
    for (let i = 0; i < n; i++) PIECES.push({ cx: ax + (bx - ax) * (i + 0.5) / n, cy: ay + (by - ay) * (i + 0.5) / n, w: hz ? len / n : WALL_T, d: hz ? WALL_T : len / n, fr: onCorridor(ax, ay, bx, by), room, gap: i % 2 === 1 });
  });
  // light: a closed room's walls fade towards the floor (and are drawn dashed)
  function wallColsOf(w, p, base) {
    return p.offDash && w.room && w.room.closed ? base.map((c) => mixHex(c, p.slab, 0.45)) : base;
  }
  function drawWall(w, cols) {
    box(w.cx, w.cy, w.w, w.d, 13, cols);
    if (!w.fr) return;
    const x0 = w.cx - w.w / 2, o = iso(x0, w.cy + w.d / 2), ppu = 512 / FR_LEN;
    g.save(); g.translate(o.x, o.y - 11); g.transform(K / ppu, K / 2 / ppu, 0, 5 / 64, 0, 0);
    const sx = (((x0 % FR_LEN) + FR_LEN) % FR_LEN) * ppu, sw = w.w * ppu, first = Math.min(sw, 512 - sx);
    g.drawImage(FRIEZE, sx, 0, first, 64, 0, 0, first, 64);
    if (first < sw) g.drawImage(FRIEZE, 0, 0, sw - first, 64, first, 0, sw - first, 64);
    g.restore();
  }
  function drawDoor2(r, p) {
    const d = r.door, cols = tri(dc(r)), hz = d.ny !== 0, hf = DOOR / 2 + 0.07, stone = tri(p.stone);
    [-hf, hf].forEach((s) => box(d.x + (hz ? s : 0), d.y + (hz ? 0 : s), 0.14, 0.22, 30, cols));
    box(d.x, d.y, hz ? DOOR + 0.28 : 0.24, hz ? 0.24 : DOOR + 0.28, 4, cols, 27);
    box(d.x, d.y, hz ? DOOR + 0.5 : 0.34, hz ? 0.34 : DOOR + 0.5, 2.6, stone, 31);
  }
  function drawDesk(d, p, off, lit, gold) {
    const w = d.fy ? DESK_W : DESK_D, dd = d.fy ? DESK_D : DESK_W;
    box(d.x, d.y, w, dd, 11, off ? p.off : p.desk);
    if (gold) box(d.x - d.fx * 0.38, d.y - d.fy * 0.38, d.fy ? DESK_W : 0.05, d.fy ? 0.05 : DESK_W, 1.2, tri(p.gold), 10.6);
    const k = iso(d.x - d.fx * 0.12, d.y - d.fy * 0.12); // keyboard
    g.fillStyle = off ? p.off[2] : shade(p.desk[0], 0.25); g.fillRect(k.x - 4, k.y - 12, 8, 1.6);
    const pa = iso(d.x + (d.fy ? 0.5 : -d.fx * 0.05), d.y + (d.fy ? -d.fy * 0.05 : 0.5)); // a sheet of papyrus
    g.fillStyle = theme === 'dark' ? '#5C5444' : '#EFE6CF'; g.fillRect(pa.x - 3, pa.y - 12, 5, 2.2);
    const m = iso(d.x + d.fx * 0.22, d.y + d.fy * 0.22);
    g.fillStyle = shade(off ? p.off[2] : p.screen, 0); g.fillRect(m.x - 0.8, m.y - 15, 1.6, 4);
    g.fillStyle = off ? p.off[2] : p.screen; g.fillRect(m.x - 6.5, m.y - 22, 13, 9);
    if (!off) {
      if (lit) { // a working screen glows, and flickers softly
        const k = reduced ? 0.5 : 0.5 + 0.5 * Math.sin(simT * 5 + d.x * 1.3);
        g.globalAlpha = 0.18 + 0.14 * k; g.fillStyle = p.glow; g.fillRect(m.x - 8.5, m.y - 24, 17, 13); g.globalAlpha = 0.82 + 0.18 * k;
      }
      g.fillStyle = lit ? p.glow : p.glowDim; g.fillRect(m.x - 5.7, m.y - 21.2, 11.4, 7.4); g.globalAlpha = 1;
      if (lit) { g.fillStyle = p.st.working; g.fillRect(m.x - 5.7, m.y - 15.2, 11.4, 1.2); }
    }
  }
  function drawChairSeat(ch, p) {
    const wx = ch.fy ? 0.46 : 0.44, wy = ch.fy ? 0.44 : 0.46, wood = tri(p.chair);
    for (const [sx, sy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) box(ch.x + sx * (wx / 2 - 0.04), ch.y + sy * (wy / 2 - 0.04), 0.05, 0.05, 7, wood);
    box(ch.x, ch.y, wx, wy, 1.2, wood, 7); box(ch.x, ch.y, wx - 0.06, wy - 0.06, 0.9, tri(ch.cushion), 8.2);
  }
  function drawChairBack(ch, p) {
    const bx = ch.x - ch.fx * 0.24, by = ch.y - ch.fy * 0.24, wood = tri(p.chair);
    box(bx, by, ch.fy ? 0.46 : 0.05, ch.fy ? 0.05 : 0.46, 8, wood, 8.5);
    if (ch.gold) box(bx, by, ch.fy ? 0.5 : 0.07, ch.fy ? 0.07 : 0.5, 1, tri(p.gold), 16.5);
  }
  function drawDecor2(dd, p) {
    const b = iso(dd.x, dd.y), x = b.x, y = b.y, stone = tri(p.stone);
    if (dd.t === 'papyrus') {
      g.fillStyle = shade(p.pot, 0.14); g.beginPath(); g.moveTo(x - 4, y - 6.5); g.lineTo(x - 3, y); g.lineTo(x + 3, y); g.lineTo(x + 4, y - 6.5); g.closePath(); g.fill();
      g.fillStyle = p.pot; ell(x, y, 3, 1.4); g.fill(); ell(x, y - 6.5, 4.2, 1.9); g.fill(); g.fillStyle = '#4A3B2A'; ell(x, y - 6.5, 3.3, 1.4); g.fill();
      for (let i = 0; i < 7; i++) {
        const a = -0.78 + i * 0.26, h = 15 + ((i * 37) % 5) * 1.5, tx = x + Math.sin(a) * h * 0.55, ty = y - 7 - Math.cos(a) * h;
        g.strokeStyle = p.plant; g.lineWidth = 0.7; g.beginPath(); g.moveTo(x + Math.sin(a) * 1.2, y - 7.2); g.lineTo(tx, ty); g.stroke();
        g.fillStyle = i % 2 ? p.plant2 : p.plant; g.beginPath(); g.moveTo(tx, ty + 0.4); g.lineTo(tx - 2.7, ty - 2.2); g.quadraticCurveTo(tx, ty - 3.8, tx + 2.7, ty - 2.2); g.closePath(); g.fill();
      }
    } else if (dd.t === 'lotus') {
      g.fillStyle = stone[1]; g.beginPath(); g.ellipse(x, y - 3.5, 7.4, 3.6, 0, 0, Math.PI); g.lineTo(x - 5.4, y); g.ellipse(x, y, 5.4, 2.4, 0, Math.PI, 0, true); g.closePath(); g.fill();
      g.fillStyle = stone[0]; ell(x, y - 3.8, 7.4, 3.6); g.fill(); g.fillStyle = p.water; ell(x, y - 3.8, 6.4, 3); g.fill();
      g.strokeStyle = LAPIS; g.lineWidth = 0.7; g.beginPath(); g.ellipse(x, y - 2, 7.1, 3.3, 0, 0.15, Math.PI - 0.15); g.stroke();
      [[-3, -0.5], [2.5, 0.6], [0.5, -1.6]].forEach(([dx, dy]) => { g.fillStyle = p.plant; ell(x + dx, y - 3.8 + dy, 1.8, 0.8); g.fill(); });
      [[-1.5, 0.4], [3.3, -0.8]].forEach(([dx, dy]) => {
        const fx = x + dx, fy = y - 4 + dy; g.fillStyle = '#F2D6DF';
        for (const s of [-1, 0, 1]) { g.beginPath(); g.moveTo(fx + s * 0.9, fy); g.lineTo(fx + s * 1.8, fy - 2.4); g.lineTo(fx + s * 0.2, fy - 1); g.closePath(); g.fill(); }
        g.fillStyle = GOLD2; ell(fx, fy - 0.6, 0.6, 0.4); g.fill();
      });
    } else if (dd.t === 'palm') {
      box(dd.x, dd.y, 0.6, 0.6, 6.4, stone); box(dd.x, dd.y, 0.62, 0.62, 0.8, tri(GOLD), 5.2);
      for (let i = 0; i < 7; i++) {
        const y0 = y - 6.4 - i * 4.6, lean = i * 0.35, w = 3.4 - i * 0.18;
        g.fillStyle = i % 2 ? p.trunk : shade(p.trunk, 0.18); g.beginPath(); g.moveTo(x - w / 2 + lean, y0); g.lineTo(x + w / 2 + lean, y0); g.lineTo(x + w / 2 - 0.3 + lean + 0.35, y0 - 4.8); g.lineTo(x - w / 2 + 0.3 + lean + 0.35, y0 - 4.8); g.closePath(); g.fill();
      }
      const tx = x + 2.6, ty = y - 6.4 - 7 * 4.6;
      for (let i = 0; i < 9; i++) {
        const a = i * Math.PI * 2 / 9 + 0.3, ex = tx + Math.cos(a) * 15, ey = ty + Math.sin(a) * 6 + 6, mx = tx + Math.cos(a) * 8, my = ty + Math.sin(a) * 3.4 - 3;
        g.fillStyle = i % 2 ? p.plant : p.plant2; g.beginPath(); g.moveTo(tx, ty);
        g.quadraticCurveTo(mx - Math.sin(a) * 2.4, my - 1.6, ex, ey); g.quadraticCurveTo(mx + Math.sin(a) * 2.4, my + 1.2, tx, ty); g.fill();
      }
      g.fillStyle = '#6A4A2E'; [[-1, 1], [1.4, 1.6], [0.2, 2.4]].forEach(([dx, dy]) => { ell(tx + dx, ty + dy, 1.2, 1.2); g.fill(); });
    } else if (dd.t === 'column') {
      g.fillStyle = stone[1]; ell(x, y, 6.2, 3); g.fill(); g.fillRect(x - 6.2, y - 2, 12.4, 2); g.fillStyle = stone[0]; ell(x, y - 2, 6.2, 3); g.fill();
      g.fillStyle = stone[0]; g.fillRect(x - 3.8, y - 37, 3.8, 35); g.fillStyle = stone[2]; g.fillRect(x, y - 37, 3.8, 35);
      [[LAPIS, 33], [GOLD, 34.3], [TURQ, 35.6]].forEach(([col, h]) => { g.fillStyle = col; g.fillRect(x - 3.8, y - h - 1, 7.6, 1.1); });
      g.fillStyle = stone[1]; g.beginPath(); g.moveTo(x - 3.8, y - 37); g.lineTo(x - 6.6, y - 44); g.lineTo(x + 6.6, y - 44); g.lineTo(x + 3.8, y - 37); g.closePath(); g.fill();
      g.strokeStyle = LAPIS; g.lineWidth = 0.8; for (const s of [-3, 0, 3]) { g.beginPath(); g.moveTo(x + s * 0.9, y - 37.5); g.lineTo(x + s * 1.6, y - 43.5); g.stroke(); }
      box(dd.x, dd.y, 0.42, 0.42, 2.6, stone, 44);
    } else if (dd.t === 'obelisk') {
      box(dd.x, dd.y, 0.62, 0.62, 2.6, stone); box(dd.x, dd.y, 0.46, 0.46, 2, stone, 2.6);
      taper(dd.x, dd.y, 0.13, 0.08, 4.6, 34, stone); taper(dd.x, dd.y, 0.08, 0.001, 34, 37.5, tri(GOLD));
      g.fillStyle = theme === 'dark' ? GOLD : '#8A6514'; for (let i = 0; i < 6; i++) g.fillRect(x - 1.9, y - 10 - i * 3.8, 1.4, 1.4);
    }
  }
  function drawFig2(f, p) { // one Pharaonic figure (or the owner) at f.x, f.y; front or back view from its facing
    const st = f.st, me = st.kind === 'me', b = iso(f.x, f.y), L = LIFT;
    const lx = Math.sin(f.look), ly = Math.cos(f.look), front = lx + ly > -0.2, side = clamp((lx - ly) * 0.75, -1, 1);
    const s = f.sit, sw = f.walk * Math.sin(f.phase), drop = s * 0.36, bob = f.walk * (0.5 - Math.abs(Math.sin(f.phase))) * 0.05;
    const fw = (d) => ({ x: (lx - ly) * d * K, y: (lx + ly) * d * K / 2 });
    const po = fw(0.07 * s), X = b.x + po.x, Y = (h) => b.y + po.y - (h - drop + bob) * L, Ya = (h) => b.y + po.y - h * L;
    const skin = st.skin, skinD = shade(skin, 0.18), seated = s > 0.5;
    const base = f.off ? 0.5 : f.idle ? 0.72 : 1;
    g.save(); g.globalAlpha = base;
    const ring = 1 + (reduced ? 0 : f.flash * 0.5);
    if (f.hi) { g.strokeStyle = p.lapis; g.lineWidth = 2.6; ell(b.x, b.y, 15, 6.8); g.stroke(); }
    if (f.work && !f.off) { // working: a ring in the status colour pulses outwards (reduced motion: a still second ring)
      const k = reduced ? 0.4 : 0.5 + 0.5 * Math.sin(f.t * 3 + (f.seed || 0));
      g.globalAlpha = base * (reduced ? 0.45 : 0.65 * (1 - k)); g.strokeStyle = f.ring; g.lineWidth = 1.6; ell(b.x, b.y, 11 + 6 * k, 5 + 2.7 * k); g.stroke(); g.globalAlpha = base;
    }
    if (f.glow) { // holds the heavy lock: a soft halo in its session's color
      const pulse = reduced ? 1 : 0.75 + 0.25 * Math.sin(f.t * 3);
      g.save(); g.shadowColor = f.glow; g.shadowBlur = 16 * pulse; g.strokeStyle = f.glow; g.lineWidth = 3.4; g.globalAlpha = 0.55 + 0.45 * pulse;
      ell(b.x, b.y, 13.5, 6.2); g.stroke(); g.restore();
    }
    g.strokeStyle = f.glow || f.ring; g.lineWidth = f.glow ? 2.8 : 2.2; if (f.off) g.setLineDash([3, 3]); ell(b.x, b.y, 11 * ring, 5 * ring); g.stroke(); g.setLineDash([]);
    g.lineCap = 'round'; g.lineJoin = 'round';
    // legs
    for (const k of [-1, 1]) {
      const hx = X + k * 1.8, hy = Y(0.88); let knee, foot;
      if (seated) { const kn = fw(0.42); knee = { x: hx + kn.x, y: Ya(0.56) + kn.y }; foot = { x: knee.x + fw(0.03).x, y: b.y + po.y + kn.y - 0.04 * L }; }
      else { const fo = fw(k * sw * 0.2); knee = { x: hx + fo.x * 0.55, y: Y(0.5) + fo.y * 0.55 }; foot = { x: hx + fo.x, y: b.y + fo.y - 0.04 * L }; }
      g.strokeStyle = me ? st.trousers : skin; g.lineWidth = me ? 2.9 : 2.5; g.beginPath(); g.moveTo(hx, hy); g.lineTo(knee.x, knee.y); g.stroke();
      g.strokeStyle = me ? st.trousers : skinD; g.lineWidth = me ? 2.5 : 2; g.beginPath(); g.moveTo(knee.x, knee.y); g.lineTo(foot.x, foot.y); g.stroke();
      const tip = fw(0.09); g.fillStyle = me ? st.shoes : '#7A5A36'; ell(foot.x + tip.x, foot.y + 0.6 + tip.y, 1.7, 0.8); g.fill();
    }
    let handL = null;
    const arm = (k) => {
      const sh = { x: X + k * 4.3, y: Y(1.32) }; let el, hd;
      if (seated) {
        if (f.work) { const e = fw(0.1), h = fw(0.42), typ = reduced ? 0 : Math.sin(f.t * 13 + k) * 0.35; el = { x: sh.x + e.x, y: Y(1.05) + e.y }; hd = { x: sh.x + h.x - k * 0.7, y: Ya(0.8) + h.y + typ }; }
        else { const e = fw(0.08), h = fw(0.3); el = { x: sh.x + e.x + k * 0.4, y: Y(1.04) + e.y }; hd = { x: sh.x + h.x - k * 1.6, y: Y(0.92) + h.y }; }
      } else {
        const fo = fw(-k * sw * 0.18); el = { x: sh.x + k * 0.5 + fo.x * 0.5, y: Y(1.05) + fo.y * 0.5 }; hd = { x: sh.x + k * 0.6 + fo.x, y: Y(0.77) + fo.y };
        if (f.wait) { const q = fw(0.16); el = { x: sh.x + k * 0.3 + q.x * 0.5, y: Y(1.04) + q.y * 0.5 }; hd = { x: X + k * 0.9 + q.x, y: Y(0.93) + q.y }; }
        if (f.talk && k < 0) { const q = fw(0.2); el = { x: sh.x - 0.6, y: Y(1.05) }; hd = { x: sh.x - 1.8 + q.x, y: Y(1.12) + q.y + (reduced ? 0 : Math.sin(f.t * 3.1) * 1.1) }; }
      }
      g.strokeStyle = me ? st.shirt : skin; g.lineWidth = me ? 2.4 : 2.1; g.beginPath(); g.moveTo(sh.x, sh.y); g.lineTo(el.x, el.y); g.stroke();
      g.strokeStyle = me ? st.shirt : skinD; g.lineWidth = me ? 2.1 : 1.8; g.beginPath(); g.moveTo(el.x, el.y); g.lineTo(hd.x, hd.y); g.stroke();
      g.fillStyle = skin; ell(hd.x, hd.y, 1.05, 1.15); g.fill();
      if (!me) {
        g.fillStyle = GOLD; ell(sh.x + (el.x - sh.x) * 0.3, sh.y + (el.y - sh.y) * 0.3, 1.15, 0.6); g.fill();
        ell(el.x + (hd.x - el.x) * 0.8, el.y + (hd.y - el.y) * 0.8, 1, 0.55); g.fill();
      }
      if (k > 0) handL = hd;
    };
    if (!front) { arm(-1); arm(1); }
    if (me) {
      poly([{ x: X - 3.4, y: Y(0.9) }, { x: X + 3.4, y: Y(0.9) }, { x: X + 4.3, y: Y(1.38) }, { x: X - 4.3, y: Y(1.38) }], st.shirt);
      g.fillStyle = shade(st.shirt, 0.15); g.fillRect(X + 1.2, Y(1.36), 3, (1.36 - 0.92) * L);
      g.fillStyle = st.belt; g.fillRect(X - 3.5, Y(0.93), 7, 1.1);
    } else {
      const kTop = Y(0.985);
      if (!seated) {
        const kb = Y(0.6);
        poly([{ x: X - 3.5, y: kTop }, { x: X + 3.5, y: kTop }, { x: X + 4.8, y: kb }, { x: X - 4.8, y: kb }], st.kilt);
        g.strokeStyle = 'rgba(120,100,70,0.35)'; g.lineWidth = 0.35;
        for (let i = -3; i <= 3; i++) { g.beginPath(); g.moveTo(X + i * 1.0, kTop + 0.5); g.lineTo(X + i * 1.38, kb - 0.2); g.stroke(); }
        if (front) { poly([{ x: X - 1.1, y: kTop }, { x: X + 1.1, y: kTop }, { x: X + 1.7, y: kb + 0.4 }, { x: X - 1.7, y: kb + 0.4 }], st.apron); g.strokeStyle = GOLD; g.lineWidth = 0.4; g.stroke(); }
      } else {
        const kn = fw(0.4), lap = Ya(0.62);
        poly([{ x: X - 3.5, y: kTop }, { x: X + 3.5, y: kTop }, { x: X + 4.3 + kn.x, y: lap + kn.y }, { x: X - 4.3 + kn.x, y: lap + kn.y }], st.kilt);
        g.strokeStyle = 'rgba(120,100,70,0.35)'; g.lineWidth = 0.35;
        for (let i = -2; i <= 2; i++) { g.beginPath(); g.moveTo(X + i * 1.3, kTop + 0.5); g.lineTo(X + i * 1.5 + kn.x, lap + kn.y); g.stroke(); }
      }
      poly([{ x: X - 3.1, y: Y(0.99) }, { x: X + 3.1, y: Y(0.99) }, { x: X + 4.0, y: Y(1.37) }, { x: X - 4.0, y: Y(1.37) }], skin);
      g.fillStyle = shade(skin, 0.09); g.fillRect(X + 1.4, Y(1.36), 2.4, 0.36 * L);
      g.fillStyle = st.belt; g.fillRect(X - 3.7, Y(1.01), 7.4, 1.4);
      if (front) { g.fillStyle = st.buckle; g.fillRect(X - 0.8, Y(1.012), 1.6, 1.5); }
    }
    if (front) { arm(-1); arm(1); }
    const hx = X + side * 0.35, hy = Y(1.62);
    if (!me && (st.attr === 'feather' || st.attr === 'sunDisk')) { // behind the headdress
      if (st.attr === 'feather') { g.fillStyle = '#F4EFE2'; ell(hx - side * 0.4, Y(1.87), 0.85, 2.6); g.fill(); g.strokeStyle = '#B8A57A'; g.lineWidth = 0.3; g.stroke(); }
      else { g.fillStyle = '#B8321F'; ell(hx, Y(1.88), 2.3, 2.3); g.fill(); g.strokeStyle = GOLD; g.lineWidth = 0.6; g.stroke(); }
    }
    if (!me) stripes2(() => { g.beginPath(); g.moveTo(hx - 3, Y(1.7)); g.lineTo(hx + 3, Y(1.7)); g.lineTo(X + 4.5, Y(1.42)); g.lineTo(X - 4.5, Y(1.42)); g.closePath(); }, Y(1.72), Y(1.4), st.nemesA, st.nemesB, 1.25);
    g.fillStyle = skinD; g.fillRect(X - 1.15, Y(1.53), 2.3, 0.14 * L);
    if (me) { g.fillStyle = '#E8ECF4'; g.beginPath(); g.moveTo(X - 2, Y(1.4)); g.lineTo(X + 2, Y(1.4)); g.lineTo(X, Y(1.3)); g.closePath(); g.fill(); }
    else if (front) {
      const bands = st.collar, n = bands.length;
      for (let i = 0; i < n; i++) { const t = i / n; g.fillStyle = bands[n - 1 - i]; g.beginPath(); g.ellipse(X, Y(1.44), 6.1 - t * 3.7, 3.5 - t * 2.2, 0, 0, Math.PI); g.closePath(); g.fill(); }
      if (st.attr === 'falcon') {
        g.fillStyle = GOLD2; g.beginPath(); g.moveTo(X - 2.8, Y(1.43)); g.lineTo(X, Y(1.36)); g.lineTo(X + 2.8, Y(1.43)); g.lineTo(X, Y(1.4)); g.closePath(); g.fill();
        ell(X, Y(1.4), 0.6, 1.1); g.fill(); ell(X, Y(1.445), 0.55, 0.55); g.fill();
      }
    } else { g.fillStyle = st.collar[st.collar.length - 2]; g.beginPath(); g.ellipse(X, Y(1.42), 5.6, 1.7, 0, 0, Math.PI); g.closePath(); g.fill(); g.strokeStyle = GOLD; g.lineWidth = 0.5; g.stroke(); }
    g.fillStyle = skin; ell(hx, hy, 2.5, 3.0); g.fill();
    if (front) { // eyes with a kohl line
      for (const k of [-1, 1]) {
        if (Math.abs(side) > 0.6 && k === -Math.sign(side)) continue;
        const ex = hx + side * 1.1 + k * 1.05, ey = Y(1.635);
        g.fillStyle = KOHL; ell(ex, ey, 0.62, 0.3); g.fill();
        g.strokeStyle = KOHL; g.lineWidth = 0.32; g.beginPath(); g.moveTo(ex + k * 0.5, ey); g.lineTo(ex + k * 1.15, ey + 0.35); g.stroke();
      }
      g.strokeStyle = shade(skin, 0.3); g.lineWidth = 0.35; g.beginPath(); g.moveTo(hx + side * 1.6, Y(1.6)); g.lineTo(hx + side * 1.9, Y(1.585)); g.stroke();
    }
    if (me) {
      g.fillStyle = st.hair; g.beginPath(); g.ellipse(hx, Y(1.65), 2.7, 2.8, 0, Math.PI, 0); g.closePath(); g.fill();
      if (!front) { ell(hx, hy, 2.6, 3.0); g.fill(); }
    } else {
      stripes2(() => { g.beginPath(); g.ellipse(hx, Y(1.655), 3.1, 2.6, 0, Math.PI, 0); g.closePath(); }, Y(1.85), Y(1.66), st.nemesA, st.nemesB, 1.2);
      if (!front) stripes2(() => { g.beginPath(); g.moveTo(hx - 3, Y(1.66)); g.lineTo(hx + 3, Y(1.66)); g.lineTo(X + 2.3, Y(1.43)); g.lineTo(X - 2.3, Y(1.43)); g.closePath(); }, Y(1.68), Y(1.42), st.nemesA, st.nemesB, 1.25);
      g.strokeStyle = GOLD; g.lineWidth = 0.75; g.beginPath(); g.moveTo(hx - 3.05, Y(1.66)); g.lineTo(hx + 3.05, Y(1.66)); g.stroke();
      if (front) {
        for (const k of [-1, 1]) {
          const x0 = hx + k * 2.75, x1 = X + k * 3.15;
          stripes2(() => { g.beginPath(); g.moveTo(x0 - 0.75, Y(1.55)); g.lineTo(x0 + 0.75, Y(1.55)); g.lineTo(x1 + 0.8, Y(1.23)); g.lineTo(x1 - 0.8, Y(1.23)); g.closePath(); }, Y(1.56), Y(1.22), st.nemesA, st.nemesB, 1.25);
        }
        g.fillStyle = GOLD2; ell(hx + side * 1.1, Y(1.71), 0.7, 0.9); g.fill();
      }
    }
    if (!me && (st.attr === 'scroll' || st.attr === 'plans') && handL) {
      const q = fw(0.05); g.fillStyle = st.attr === 'scroll' ? '#E9DDB4' : '#CBD7EE'; ell(handL.x + q.x, handL.y + q.y, 1.9, 0.95); g.fill();
      g.fillStyle = st.attr === 'scroll' ? '#8A6A3A' : LAPIS; ell(handL.x + q.x - 1.8, handL.y + q.y, 0.45, 0.9); g.fill(); ell(handL.x + q.x + 1.8, handL.y + q.y, 0.45, 0.9); g.fill();
    }
    g.restore();
  }
  function figOf(a, p) {
    if (a === ME) return { x: ME.x, y: ME.y, look: ME.look, sit: 1, walk: 0, phase: 0, st: ME.style || (ME.style = figureStyle(ME)), off: false, flash: 0, ring: p.gold, work: true, t: simT };
    return { x: a.x, y: a.y, look: a.look, sit: a.sit, walk: a.walkK, phase: a.phase, st: a.style || (a.style = figureStyle(a)), off: a.status === 'off' || dimmed(a), flash: a.flash, glow: glowOf(a),
      ring: p.st[a.status], idle: a.status === 'idle', hi: hover.id === a.id || selected === a.id, seed: a.seed, work: a.status === 'working', talk: a.state === 'visit', wait: a.state === 'waiting', block: a.status === 'blocked' || a.status === 'failed', t: simT };
  }
  function draw2() {
    const p = PAL[theme], d = S.dpr;
    g.setTransform(d, 0, 0, d, 0, 0); g.fillStyle = p.bg; g.fillRect(0, 0, S.W, S.H);
    g.setTransform(d * v2.z, 0, 0, d * v2.z, d * v2.px, d * v2.py);
    g.save(); g.transform(K, K / 2, -K, K / 2, 0, 0); g.drawImage(FLOOR, PLAN[0], PLAN[1], FW, FH);
    // rooms: lit in their colour while someone inside works; a department that is off is dark
    for (const r of ROOMS) {
      const [x0, y0, x1, y1] = r.r;
      if (r.closed) { g.globalAlpha = theme === 'dark' ? 0.5 : 0.16; g.fillStyle = theme === 'dark' ? '#000000' : '#2A303A'; g.fillRect(x0, y0, x1 - x0, y1 - y0); }
      else if (r.lit > 0.01) {
        if (theme === 'dark') g.globalCompositeOperation = 'lighter';
        g.globalAlpha = r.lit * (theme === 'dark' ? 0.16 : 0.13); g.fillStyle = dc(r); g.fillRect(x0, y0, x1 - x0, y1 - y0); g.globalCompositeOperation = 'source-over';
      }
    }
    g.globalAlpha = 1; g.restore();
    // soft contact shadows on the floor
    agents.forEach((a) => { const q = iso(a.desk.x, a.desk.y); soft(q.x, q.y + 1, 24, 10, a.status === 'off' ? 0.5 : 1); });
    { const q = iso(ME.desk.x, ME.desk.y); soft(q.x, q.y + 1, 24, 10, 1); }
    DECOR.forEach((dd) => { const q = iso(dd.x, dd.y); soft(q.x, q.y + 1, DECOR_R[dd.t] * 40, DECOR_R[dd.t] * 18, 1); });
    agents.forEach((a) => { const q = iso(a.x, a.y); soft(q.x, q.y, 10, 4.6, a.status === 'off' ? 0.5 : 1); });
    { const q = iso(ME.x, ME.y); soft(q.x, q.y, 10, 4.6, 1); }
    const items = [], wallCols = [p.wallTop, p.wall, p.wallSide];
    PIECES.forEach((w) => { if (!(p.offDash && w.room && w.room.closed && w.gap)) items.push({ d: w.cx + w.cy, f: () => drawWall(w, wallColsOf(w, p, wallCols)) }); });
    ROOMS.forEach((r) => items.push({ d: r.door.x + r.door.y + 0.02, f: () => drawDoor2(r, p) }));
    CHAIRS.forEach((ch) => {
      items.push({ d: ch.x + ch.y - 0.3, f: () => drawChairSeat(ch, p) });
      items.push({ d: ch.x + ch.y - (ch.fx + ch.fy) * 0.24, f: () => drawChairBack(ch, p) });
    });
    agents.forEach((a) => {
      items.push({ d: a.desk.x + a.desk.y, f: () => drawDesk(a.desk, p, a.status === 'off', a.status === 'working' && a.state === 'seat') });
      items.push({ d: a.x + a.y + 0.01, f: () => drawFig2(figOf(a, p), p) });
    });
    items.push({ d: ME.desk.x + ME.desk.y, f: () => drawDesk(ME.desk, p, false, true, true) }, { d: ME.x + ME.y + 0.01, f: () => drawFig2(figOf(ME, p), p) });
    DECOR.forEach((dd) => items.push({ d: dd.x + dd.y, f: () => drawDecor2(dd, p) }));
    items.sort((m, n) => m.d - n.d).forEach((i) => i.f());
    g.setTransform(d, 0, 0, d, 0, 0);
    overlay(g, V2);
  }

  // ---------- 3D view: three.js r128, passed in by the caller after the page shows ----------
  // Camera: free 360° orbit (th, unbounded) around a target on the floor; ph is the angle from straight down, clamped so the
  // camera never dips under the floor and can reach near top-down. Input moves the goal G3; the camera o3 eases towards it.
  const FOV = 36, go = ov.getContext('2d'), DEF = { th: 0.12, ph: 0.6 }, ORBIT = { phMin: 0.06, phMax: 1.32, rMin: 5 };
  const o3 = { tx: CX, tz: CZ, r: 40, th: DEF.th, ph: DEF.ph, sway: 0, last: 0, fit: 40, touched: false };
  const G3 = { tx: CX, tz: CZ, r: 40, th: DEF.th, ph: DEF.ph };
  let T3 = null, ready3 = false, renderer, scene3, cam3, hemi, sun, rim, warm, gl = null, pr3 = null;
  let staticMG = null, screenMG = null, glassMat = null, floorTex = null, floorMat = null, friezeTex = null, ringMesh = null, R3 = null, litMesh = null, darkMesh = null;
  const A3 = {}, stats3 = { meshes: 0, shadow: 0 };
  function camPos(o) {
    const th = o.th + o.sway;
    return [o.tx + o.r * Math.sin(o.ph) * Math.sin(th), o.r * Math.cos(o.ph), o.tz + o.r * Math.sin(o.ph) * Math.cos(th)];
  }
  function projector(o, W, H) { // same maths as camera.lookAt + PerspectiveCamera, so labels match the render
    const [px, py, pz] = camPos(o);
    let fx = o.tx - px, fy = -py, fz = o.tz - pz; const fl = Math.hypot(fx, fy, fz); fx /= fl; fy /= fl; fz /= fl;
    let rx = -fz, rz = fx; const rl = Math.hypot(rx, rz); rx /= rl; rz /= rl;
    const ux = -rz * fy, uy = rz * fx - rx * fz, uz = rx * fy, tn = Math.tan(FOV * Math.PI / 360), asp = W / H;
    return (x, y, h) => {
      const dx = x - px, dy = h - py, dz = y - pz, zc = dx * fx + dy * fy + dz * fz;
      if (zc < 0.5) return { ok: false };
      const xc = dx * rx + dz * rz, yc = dx * ux + dy * uy + dz * uz;
      return { x: (xc / (zc * tn * asp) + 1) / 2 * W, y: (1 - yc / (zc * tn)) / 2 * H, ok: true };
    };
  }
  const CORNERS = [];
  [PLAN[0], PLAN[2]].forEach((x) => [PLAN[1], PLAN[3]].forEach((y) => [0, 2.9].forEach((h) => CORNERS.push([x, y, h]))));
  function fitR(o) {
    let lo = 6, hi = 400;
    for (let i = 0; i < 32; i++) {
      const mid = (lo + hi) / 2, pr = projector(Object.assign({}, o, { r: mid, sway: 0 }), S.W, S.H);
      const ok = CORNERS.every(([x, y, h]) => { const q = pr(x, y, h); return q.ok && q.x > 10 && q.x < S.W - 10 && q.y > 10 && q.y < S.H - 10; });
      if (ok) hi = mid; else lo = mid;
    }
    return hi;
  }
  function reset3(fit, animate) {
    const wide = fit || !narrow(), tw = 2 * Math.PI;
    const g3 = { tx: wide ? CX : CX - 3, tz: CZ, th: DEF.th, ph: DEF.ph };
    o3.fit = fitR(Object.assign({ sway: 0 }, g3, { tx: CX }));
    g3.r = wide ? o3.fit : Math.min(o3.fit, 25); // phone: readable, then pan
    const soft3 = animate && !reduced;
    if (soft3) g3.th = DEF.th + Math.round((o3.th - DEF.th) / tw) * tw; // nearest turn, so the camera never spins the long way round
    Object.assign(G3, g3); Object.assign(o3, { touched: false, last: perf.now() });
    if (!soft3) Object.assign(o3, g3, { sway: 0 });
  }
  function step3(raw) { // smooth damping towards the goal
    const k = reduced ? 1 : 1 - Math.exp(-raw * 9);
    for (const key of ['tx', 'tz', 'r', 'th', 'ph']) o3[key] += (G3[key] - o3[key]) * k;
  }
  const V3 = { proj: (x, y, h) => (pr3 ? pr3(x, y, h) : { ok: false }),
    ppu() { if (!pr3) return 0; const a = pr3(o3.tx, o3.tz, 0), b = pr3(o3.tx + 1, o3.tz, 0); return a.ok && b.ok ? Math.hypot(a.x - b.x, a.y - b.y) : 0; },
    // sign board standing on the cornice above each doorway; drawn in screen space, so it always faces the camera
    signAt: (r) => V3.proj(r.door.x, r.door.y, 2.6), doorAt: (r) => V3.proj(r.door.x, r.door.y, 2.4) };
  const H3 = { V: V3,
    pan(dx, dy) {
      const s = 2 * G3.r * Math.tan(FOV * Math.PI / 360) / S.H, k = 1 / Math.max(0.35, Math.cos(G3.ph)), th = G3.th + o3.sway;
      G3.tx = clamp(G3.tx - (Math.cos(th) * dx + Math.sin(th) * dy * k) * s, PLAN[0] - 1.4, PLAN[2] + 1.4);
      G3.tz = clamp(G3.tz - (-Math.sin(th) * dx + Math.cos(th) * dy * k) * s, PLAN[1] - 1.4, PLAN[3] + 1.4); o3.touched = true;
    },
    zoom(f) { G3.r = clamp(G3.r / f, ORBIT.rMin, o3.fit * 1.4); o3.touched = true; },
    rotate(dx, dy) { G3.th -= dx * 0.008; G3.ph = clamp(G3.ph - dy * 0.005, ORBIT.phMin, ORBIT.phMax); o3.touched = true; } };

  // geometry helpers: cached primitives, transforms, and one merge so static scenery and each figure cost one draw call
  const GC = new Map();
  function geom(shape, d, flat) {
    const k = shape + (flat ? 'f' : '') + d.join(',');
    if (!GC.has(k)) {
      const T = T3; let q;
      if (shape === 'box') q = new T.BoxGeometry(d[0], d[1], d[2]);
      else if (shape === 'cyl') q = new T.CylinderGeometry(d[0], d[1], d[2], d[3] || 12, 1, !!d[4], d[5] || 0, d[6] || Math.PI * 2);
      else if (shape === 'sph') q = new T.SphereGeometry(d[0], d[1] || 12, d[2] || 8, d[3] || 0, d[4] || Math.PI * 2, d[5] || 0, d[6] || Math.PI);
      else q = new T.PlaneGeometry(d[0], d[1]);
      if (flat) { q = q.toNonIndexed(); q.computeVertexNormals(); }
      GC.set(k, q);
    }
    return GC.get(k);
  }
  function mtx(pos, rot, scl, parent) {
    const T = T3, r = rot || [0, 0, 0], s = scl || [1, 1, 1];
    const m = new T.Matrix4().compose(new T.Vector3(pos[0], pos[1], pos[2]), new T.Quaternion().setFromEuler(new T.Euler(r[0], r[1], r[2])), new T.Vector3(s[0], s[1], s[2]));
    return parent ? new T.Matrix4().multiplyMatrices(parent, m) : m;
  }
  const colorOf = (spec, p) => (Array.isArray(spec) ? spec[theme === 'dark' ? 1 : 0] : spec[0] === '@' ? p[spec.slice(1)] : spec);
  function mergeParts(list) { // list: [{ geo, m, color, uv: 'plain' | [u0, v0, u1, v1] | undefined, uScale, skin: bone index | fn(x, y, z) }]
    const T = T3, gs = []; let nv = 0, ni = 0;
    for (const pt of list) {
      const q = pt.geo.clone(); q.applyMatrix4(pt.m);
      const c = q.attributes.position.count | 0, ic = q.index ? q.index.count | 0 : c; gs.push([q, c, ic]); nv += c; ni += ic;
    }
    const pos = new Float32Array(nv * 3), nor = new Float32Array(nv * 3), uv = new Float32Array(nv * 2), col = new Float32Array(nv * 3);
    const skinned = list.some((q) => q.skin != null), si = skinned ? new Uint16Array(nv * 4) : null, sw = skinned ? new Float32Array(nv * 4) : null;
    const idx = nv > 65535 ? new Uint32Array(ni) : new Uint16Array(ni), ranges = [];
    let ov3 = 0, oi = 0;
    list.forEach((pt, k) => {
      const [q, c, ic] = gs[k], P = q.attributes.position.array, N = q.attributes.normal.array, U = q.attributes.uv ? q.attributes.uv.array : null;
      for (let i = 0; i < c * 3; i++) { pos[ov3 * 3 + i] = P[i]; nor[ov3 * 3 + i] = N[i]; }
      for (let i = 0; i < c; i++) {
        let u = U ? U[i * 2] : 0, v = U ? U[i * 2 + 1] : 0;
        if (pt.uv === 'plain') { u = 0.0625; v = 0.0625; }
        else if (Array.isArray(pt.uv)) { u = pt.uv[0] + u * (pt.uv[2] - pt.uv[0]); v = pt.uv[1] + v * (pt.uv[3] - pt.uv[1]); }
        else if (pt.uScale) u = u * pt.uScale + (pt.uOff || 0);
        uv[(ov3 + i) * 2] = u; uv[(ov3 + i) * 2 + 1] = v;
        if (skinned) {
          const w = typeof pt.skin === 'function' ? pt.skin(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]) : [[pt.skin || 0, 1]];
          w.forEach(([bn, x], j) => { si[(ov3 + i) * 4 + j] = bn; sw[(ov3 + i) * 4 + j] = x; });
        }
      }
      if (q.index) { const I = q.index.array; for (let i = 0; i < ic; i++) idx[oi + i] = I[i] + ov3; } else for (let i = 0; i < ic; i++) idx[oi + i] = ov3 + i;
      ranges.push([ov3, c]); ov3 += c; oi += ic; q.dispose();
    });
    const geo = new T.BufferGeometry();
    geo.setAttribute('position', new T.BufferAttribute(pos, 3)); geo.setAttribute('normal', new T.BufferAttribute(nor, 3));
    geo.setAttribute('uv', new T.BufferAttribute(uv, 2)); geo.setAttribute('color', new T.BufferAttribute(col, 3));
    if (skinned) { geo.setAttribute('skinIndex', new T.Uint16BufferAttribute(si, 4)); geo.setAttribute('skinWeight', new T.Float32BufferAttribute(sw, 4)); }
    geo.setIndex(new T.BufferAttribute(idx, 1)); geo.computeBoundingSphere();
    const mg = { geo, ranges, list, col }; recolorMerged(mg); return mg;
  }
  function recolorPart(mg, k, c) {
    c.set(colorOf(mg.list[k].color, PAL[theme])); const [o, n] = mg.ranges[k];
    for (let i = o; i < o + n; i++) { mg.col[i * 3] = c.r; mg.col[i * 3 + 1] = c.g; mg.col[i * 3 + 2] = c.b; }
  }
  function recolorMerged(mg) { const c = new T3.Color(); mg.list.forEach((pt, k) => recolorPart(mg, k, c)); mg.geo.attributes.color.needsUpdate = true; }
  function addMesh(obj, cast) { scene3.add(obj); stats3.meshes++; if (cast) stats3.shadow++; return obj; }

  // texture atlas for a figure: nemes stripes, usekh collar bands, pleated linen, face (eyes with a kohl line); plain white for vertex colours
  const ATLAS = 512, REG = { plain: [0, 448, 64, 512], nemes: [0, 0, 192, 224], collar: [192, 0, 512, 224], kilt: [64, 224, 256, 512], face: [256, 224, 512, 512] };
  function regionUV(name) { const [x0, y0, x1, y1] = REG[name], pd = 4; return [(x0 + pd) / ATLAS, 1 - (y1 - pd) / ATLAS, (x1 - pd) / ATLAS, 1 - (y0 + pd) / ATLAS]; }
  function paintAtlas(st) {
    const cv = doc.createElement('canvas'); cv.width = cv.height = ATLAS; const x = cv.getContext('2d');
    x.fillStyle = '#FFFFFF'; x.fillRect(0, 0, ATLAS, ATLAS);
    if (st.kind === 'agent') {
      let [x0, y0, x1, y1] = REG.nemes; const n = 11, hh = (y1 - y0) / n;
      for (let i = 0; i < n; i++) { x.fillStyle = i % 2 ? st.nemesB : st.nemesA; x.fillRect(x0, y0 + i * hh, x1 - x0, hh + 0.5); }
      x.fillStyle = 'rgba(0,0,0,0.18)'; for (let i = 1; i < n; i++) x.fillRect(x0, y0 + i * hh - 0.75, x1 - x0, 1.5);
      [x0, y0, x1, y1] = REG.collar; const bands = st.collar, bh = (y1 - y0) / bands.length;
      bands.forEach((c, i) => { x.fillStyle = c; x.fillRect(x0, y0 + i * bh, x1 - x0, bh + 0.5); });
      x.fillStyle = 'rgba(0,0,0,0.25)'; for (let i = 1; i < bands.length; i++) x.fillRect(x0, y0 + i * bh - 1, x1 - x0, 2);
      x.fillStyle = 'rgba(255,255,255,0.22)'; for (let i = 0; i < bands.length; i++) for (let u = x0; u < x1; u += 8) x.fillRect(u, y0 + i * bh + 3, 1.5, bh - 6);
      x.fillStyle = 'rgba(0,0,0,0.25)'; for (let u = x0 + 4; u < x1; u += 10) { x.beginPath(); x.arc(u, y1 - bh / 2, 2.4, 0, 7); x.fill(); } // drop beads on the outer band
      [x0, y0, x1, y1] = REG.kilt; x.fillStyle = st.kilt; x.fillRect(x0, y0, x1 - x0, y1 - y0);
      for (let u = x0; u < x1; u += 6) { x.fillStyle = 'rgba(120,100,70,0.18)'; x.fillRect(u, y0, 1.6, y1 - y0); x.fillStyle = 'rgba(255,255,255,0.6)'; x.fillRect(u + 2.4, y0, 1, y1 - y0); }
      x.fillStyle = 'rgba(160,120,50,0.45)'; x.fillRect(x0, y1 - 16, x1 - x0, 4); x.fillRect(x0, y0 + 4, x1 - x0, 3);
    }
    const [x0, y0, x1, y1] = REG.face, fwd = x1 - x0, fh = y1 - y0; // sphere u = 0.25 is the front
    for (const s of [-1, 1]) {
      const cx = x0 + (0.25 + s * 0.048) * fwd, cy = y0 + 0.47 * fh;
      x.fillStyle = '#F4EFE6'; x.beginPath(); x.ellipse(cx, cy, 6.5, 3, 0, 0, 7); x.fill();
      x.fillStyle = '#2A1A10'; x.beginPath(); x.arc(cx, cy, 2.6, 0, 7); x.fill();
      x.strokeStyle = KOHL; x.lineWidth = 2.2; x.beginPath(); x.ellipse(cx, cy, 7, 3.2, 0, 0, 7); x.moveTo(cx + s * 7, cy); x.lineTo(cx + s * 15, cy + 2); x.stroke();
      x.strokeStyle = '#3A2A1E'; x.lineWidth = 2; x.beginPath(); x.moveTo(cx - 8, cy - 8); x.quadraticCurveTo(cx, cy - 12, cx + 8 + s * 3, cy - 8); x.stroke();
    }
    x.fillStyle = 'rgba(140,70,60,0.35)'; x.beginPath(); x.ellipse(x0 + 0.25 * fwd, y0 + 0.6 * fh, 6, 2.2, 0, 0, 7); x.fill();
    return cv;
  }
  const texCache = new Map();
  function atlasTex(st) {
    const k = st.kind + (st.nemesA || '') + (st.nemesB || '');
    if (!texCache.has(k)) { const t = new T3.CanvasTexture(paintAtlas(st)); t.anisotropy = 4; texCache.set(k, t); }
    return texCache.get(k);
  }
  function figure3(a) { // one skinned mesh per figure (one draw call), eleven bones
    const T = T3, st = figureStyle(a), parts = figureParts(a);
    const mg = mergeParts(parts.map((q) => ({ geo: geom(q.shape, q.dims), m: mtx(q.pos, q.rot, q.scl), color: q.color,
      uv: q.tex === 'plain' ? 'plain' : regionUV(q.tex), skin: q.weights ? WEIGHTS[q.weights] : BI[q.bone] })));
    const mtl = new T.MeshStandardMaterial({ map: atlasTex(st), vertexColors: true, skinning: true, roughness: 0.58, metalness: 0.04 });
    if (a.status === 'off') mtl.color.set('#9CA1A9');
    const mesh = new T.SkinnedMesh(mg.geo, mtl), bones = BONES.map(() => new T.Bone());
    BONES.forEach(([n, par, pos], i) => { bones[i].name = n; bones[i].position.set(pos[0], pos[1], pos[2]); if (par >= 0) bones[par].add(bones[i]); });
    mesh.add(bones[0]); mesh.bind(new T.Skeleton(bones));
    mesh.castShadow = true; mesh.frustumCulled = false;
    const group = new T.Group(); group.add(mesh); addMesh(group, true);
    return { group, mesh, bones, parts: parts.map((q) => q.n), facing: a.look };
  }
  function applyPose(s, P) {
    const B = s.bones;
    B[0].position.set(0, P.pelvisY, P.pelvisZ);
    B[1].rotation.x = P.spineX; B[1].scale.set(1 + P.breathe, 1 + P.breathe * 0.5, 1 + P.breathe * 1.2);
    B[2].rotation.x = P.neckX;
    B[3].rotation.set(P.shL, 0, P.shLz); B[4].rotation.x = P.elL; B[5].rotation.set(P.shR, 0, P.shRz); B[6].rotation.x = P.elR;
    B[7].rotation.x = P.hipL; B[8].rotation.x = P.kneeL; B[9].rotation.x = P.hipR; B[10].rotation.x = P.kneeR;
  }

  // static scenery, collected as parts and merged: desks, chairs, wall rails, door frames, plants, columns, obelisk
  let ST = [], GL = [], SCR = [], FRZ = [];
  const sAdd = (shape, d, pos, color, o) => ST.push({ geo: geom(shape, d, o && o.flat), m: mtx(pos, o && o.rot, o && o.scl, o && o.parent), color });
  function desk3(dk, gold) {
    const P = mtx([dk.x, 0, dk.y], [0, Math.atan2(dk.fx, dk.fy), 0]), o = { parent: P };
    sAdd('box', [DESK_W, 0.06, DESK_D], [0, 0.76, 0], '@desk3', o);
    sAdd('box', [DESK_W, 0.025, 0.03], [0, 0.745, -0.39], gold ? GOLD : '@deskEdge', o);
    sAdd('box', [0.05, 0.74, 0.7], [-0.76, 0.37, 0], '@leg', o); sAdd('box', [0.05, 0.74, 0.7], [0.76, 0.37, 0], '@leg', o);
    sAdd('box', [1.45, 0.36, 0.03], [0, 0.52, 0.3], '@leg', o);
    sAdd('box', [0.9, 0.52, 0.04], [0, 1.16, 0.22], '@monitor', o); sAdd('box', [0.06, 0.3, 0.06], [0, 0.93, 0.25], '@monitor', o);
    sAdd('box', [0.26, 0.02, 0.16], [0, 0.8, 0.26], '@leg', o); sAdd('box', [0.5, 0.02, 0.16], [0, 0.8, -0.12], '@leg', o);
    sAdd('box', [0.22, 0.01, 0.3], [0.52, 0.795, -0.05], ['#EFE6CF', '#5C5444'], { parent: P, rot: [0, 0.2, 0] });
    sAdd('cyl', [0.035, 0.03, 0.09, 10], [-0.55, 0.835, 0.05], '@stone', o);
    SCR.push({ geo: geom('plane', [0.82, 0.44]), m: mtx([0, 1.16, 0.195], [0, Math.PI, 0], null, P), color: '@glow' });
  }
  function chair3(ch) {
    const P = mtx([ch.x, 0, ch.y], [0, Math.atan2(ch.fx, ch.fy), 0]), o = { parent: P };
    sAdd('box', [0.46, 0.05, 0.44], [0, 0.45, 0], '@chair', o); sAdd('box', [0.42, 0.035, 0.4], [0, 0.49, 0.005], [ch.cushion, ch.cushion], o);
    for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) sAdd('box', [0.045, 0.43, 0.045], [sx * 0.19, 0.215, sz * 0.18], '@chair', o);
    sAdd('box', [0.46, 0.46, 0.04], [0, 0.73, -0.235], '@chair', { parent: P, rot: [-0.12, 0, 0] });
    if (ch.gold) sAdd('box', [0.5, 0.05, 0.06], [0, 0.97, -0.265], GOLD, { parent: P, rot: [-0.12, 0, 0] });
  }
  function decor3(dd) {
    const { x, y } = dd;
    if (dd.t === 'papyrus') {
      sAdd('cyl', [0.2, 0.15, 0.38, 12], [x, 0.19, y], '@pot'); sAdd('cyl', [0.215, 0.215, 0.04, 12], [x, 0.38, y], '@stone'); sAdd('cyl', [0.19, 0.19, 0.01, 12], [x, 0.395, y], '#4A3B2A');
      for (let i = 0; i < 7; i++) {
        const a = i * 2 * Math.PI / 7 + hash(x, i) * 0.6, t = 0.12 + 0.07 * (i % 3), h = 0.95 + 0.3 * ((i * 37) % 5) / 5, P = mtx([x, 0.39, y], [0, a, 0]);
        sAdd('cyl', [0.012, 0.016, h, 5], [Math.sin(t) * h / 2, Math.cos(t) * h / 2, 0], '@plant', { parent: P, rot: [0, 0, -t] });
        sAdd('cyl', [0.1, 0.008, 0.12, 7], [Math.sin(t) * (h + 0.05), Math.cos(t) * (h + 0.05), 0], i % 2 ? '@plant2' : '@plant', { parent: P, rot: [0, 0, -t] });
      }
    } else if (dd.t === 'lotus') {
      sAdd('cyl', [0.34, 0.24, 0.24, 18], [x, 0.12, y], '@stone'); sAdd('cyl', [0.345, 0.345, 0.03, 18, true], [x, 0.2, y], LAPIS);
      sAdd('cyl', [0.31, 0.31, 0.01, 18], [x, 0.235, y], '@water');
      [[-0.12, 0.05], [0.13, -0.08], [0.02, 0.16]].forEach(([dx, dz]) => sAdd('cyl', [0.09, 0.09, 0.008, 10], [x + dx, 0.243, y + dz], '@plant'));
      [[-0.06, -0.1], [0.15, 0.08]].forEach(([dx, dz]) => { sAdd('cyl', [0.065, 0.02, 0.07, 7], [x + dx, 0.28, y + dz], ['#F2D6DF', '#D9AFC0']); sAdd('sph', [0.022, 6, 4], [x + dx, 0.3, y + dz], GOLD2); });
      sAdd('cyl', [0.008, 0.008, 0.26, 4], [x - 0.15, 0.36, y + 0.12], '@plant'); sAdd('cyl', [0.03, 0.005, 0.07, 6], [x - 0.15, 0.5, y + 0.12], ['#F2D6DF', '#D9AFC0'], { rot: [Math.PI, 0, 0] });
    } else if (dd.t === 'palm') {
      sAdd('box', [0.6, 0.4, 0.6], [x, 0.2, y], '@stone'); sAdd('box', [0.62, 0.04, 0.62], [x, 0.34, y], GOLD);
      for (let i = 0; i < 7; i++) sAdd('cyl', [0.1 - i * 0.005, 0.115 - i * 0.005, 0.3, 8], [x - i * 0.02, 0.55 + i * 0.29, y], i % 2 ? '@trunk' : ['#7A5C3C', '#5A4430']);
      const cx = x - 0.14, cy = 0.4 + 7 * 0.29 + 0.05;
      for (let i = 0; i < 9; i++) {
        const P = mtx([cx, cy, y], [0, i * 2 * Math.PI / 9 + 0.3, 0]), col = i % 2 ? '@plant' : '@plant2';
        sAdd('box', [0.7, 0.012, 0.17], [Math.cos(0.35) * 0.35, Math.sin(0.35) * 0.35, 0], col, { parent: P, rot: [0.15, 0, 0.35] });
        sAdd('box', [0.62, 0.012, 0.13], [0.66 + Math.cos(0.5) * 0.3, 0.24 - Math.sin(0.5) * 0.3, 0], col, { parent: P, rot: [0.15, 0, -0.5] });
      }
      [[0.06, 0], [-0.05, 0.05], [0, -0.06]].forEach(([dx, dz]) => sAdd('sph', [0.06, 8, 6], [cx + dx, cy - 0.08, y + dz], '#6A4A2E'));
    } else if (dd.t === 'column') {
      sAdd('cyl', [0.29, 0.31, 0.12, 18], [x, 0.06, y], '@stone'); sAdd('cyl', [0.17, 0.2, 2.2, 18], [x, 1.22, y], '@stone');
      [[LAPIS, 2.05], [GOLD, 2.12], [TURQ, 2.19]].forEach(([c, h]) => sAdd('cyl', [0.178, 0.178, 0.05, 18, true], [x, h, y], c));
      sAdd('cyl', [0.33, 0.18, 0.42, 18], [x, 2.53, y], '@stone'); sAdd('cyl', [0.335, 0.335, 0.04, 18, true], [x, 2.72, y], LAPIS);
      sAdd('box', [0.42, 0.12, 0.42], [x, 2.8, y], '@stone');
    } else if (dd.t === 'obelisk') {
      sAdd('box', [0.62, 0.16, 0.62], [x, 0.08, y], '@stone'); sAdd('box', [0.46, 0.12, 0.46], [x, 0.22, y], '@stone');
      sAdd('cyl', [0.11, 0.18, 1.9, 4], [x, 1.23, y], '@stone', { flat: true, rot: [0, Math.PI / 4, 0] });
      sAdd('cyl', [0.001, 0.11, 0.22, 4], [x, 2.29, y], GOLD, { flat: true, rot: [0, Math.PI / 4, 0] });
    }
  }
  const owned3 = []; // merged geometries and materials made here, disposed on destroy
  function own(x) { owned3.push(x); return x; }
  function build3() {
    const T = T3, WH = 1.2; ST = []; GL = []; SCR = []; FRZ = [];
    floorTex = own(new T.CanvasTexture(FLOOR)); floorTex.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy() || 1);
    floorMat = own(new T.MeshStandardMaterial({ map: floorTex, color: PAL[theme].floor3 || '#FFFFFF', roughness: 0.92, metalness: 0 }));
    const floor = new T.Mesh(own(new T.PlaneGeometry(FW, FH)), floorMat);
    floor.rotation.x = -Math.PI / 2; floor.position.set((PLAN[0] + PLAN[2]) / 2, 0, (PLAN[1] + PLAN[3]) / 2); floor.receiveShadow = true; addMesh(floor, false);
    WALLS.forEach(([ax, ay, bx, by, room]) => { // see-through low walls with a plinth, a solid top rail and, on the corridor side, a frieze
      const hz = ay === by, len = Math.hypot(bx - ax, by - ay), cx = (ax + bx) / 2, cz = (ay + by) / 2;
      GL.push({ geo: geom('box', [hz ? len : WALL_T * 0.6, WH, hz ? WALL_T * 0.6 : len]), m: mtx([cx, WH / 2, cz]), color: '#FFFFFF' });
      // light: a closed room's rails in dashes (the gaps take the floor's colour); dark: as before
      const L = PAL.light, railL = L.wallTop;
      if (room && room.closed) {
        const n = Math.max(1, Math.ceil(len / 0.5));
        for (let i = 0; i < n; i++) {
          const t = (i + 0.5) / n, px = ax + (bx - ax) * t, pz = ay + (by - ay) * t, seg = len / n;
          const colour = [i % 2 ? L.slab : mixHex(railL, L.slab, 0.4), PAL.dark.wallTop];
          sAdd('box', [hz ? seg : WALL_T, 0.08, hz ? WALL_T : seg], [px, WH, pz], colour);
          sAdd('box', [hz ? seg : WALL_T, 0.08, hz ? WALL_T : seg], [px, 0.04, pz], colour);
        }
      } else {
        sAdd('box', [hz ? len + 0.06 : WALL_T, 0.08, hz ? WALL_T : len + 0.06], [cx, WH, cz], '@wallTop');
        sAdd('box', [hz ? len : WALL_T, 0.08, hz ? WALL_T : len], [cx, 0.04, cz], '@wallTop');
      }
      if (onCorridor(ax, ay, bx, by)) {
        for (const s of [-1, 1]) {
          const off = s * 0.066, rotY = hz ? (s > 0 ? 0 : Math.PI) : (s > 0 ? Math.PI / 2 : -Math.PI / 2);
          FRZ.push({ geo: geom('plane', [len, 0.26]), m: mtx([cx + (hz ? 0 : off), 0.98, cz + (hz ? off : 0)], [0, rotY, 0]), color: '#FFFFFF', uScale: len / FR_LEN, uOff: (hz ? ax : ay) / FR_LEN });
        }
      }
    });
    ROOMS.forEach((r) => { // doorway: posts and header in the room colour under a sandstone cornice; the sign sits above it
      const d = r.door, hz = d.ny !== 0, half = DOOR / 2 + 0.07, col = [r.c[0], r.c[0]];
      [-half, half].forEach((s) => sAdd('box', [0.14, 2.4, 0.22], [d.x + (hz ? s : 0), 1.2, d.y + (hz ? 0 : s)], col, hz ? null : { rot: [0, Math.PI / 2, 0] }));
      sAdd('box', [hz ? DOOR + 0.28 : 0.24, 0.22, hz ? 0.24 : DOOR + 0.28], [d.x, 2.4, d.y], col);
      sAdd('box', [hz ? DOOR + 0.5 : 0.36, 0.1, hz ? 0.36 : DOOR + 0.5], [d.x, 2.56, d.y], '@stone');
      sAdd('box', [hz ? DOOR + 0.52 : 0.37, 0.025, hz ? 0.37 : DOOR + 0.52], [d.x, 2.5, d.y], GOLD);
    });
    agents.forEach((a) => desk3(a.desk, false)); desk3(ME.desk, true);
    CHAIRS.forEach(chair3); DECOR.forEach(decor3);
    staticMG = mergeParts(ST); own(staticMG.geo);
    const stat = new T.Mesh(staticMG.geo, own(new T.MeshStandardMaterial({ vertexColors: true, roughness: 0.74, metalness: 0.03 })));
    stat.castShadow = stat.receiveShadow = true; addMesh(stat, true);
    glassMat = own(new T.MeshStandardMaterial({ color: PAL[theme].glassC, transparent: true, opacity: PAL[theme].glass, depthWrite: false, side: T.DoubleSide, roughness: 0.15, metalness: 0.1 }));
    addMesh(new T.Mesh(own(mergeParts(GL).geo), glassMat), false);
    screenMG = mergeParts(SCR); own(screenMG.geo); addMesh(new T.Mesh(screenMG.geo, own(new T.MeshBasicMaterial({ vertexColors: true }))), false);
    friezeTex = own(new T.CanvasTexture(FRIEZE)); friezeTex.wrapS = T.RepeatWrapping; friezeTex.anisotropy = 4;
    const fr = new T.Mesh(own(mergeParts(FRZ).geo), own(new T.MeshStandardMaterial({ map: friezeTex, vertexColors: true, roughness: 0.7 }))); fr.receiveShadow = true; addMesh(fr, false);
    agents.forEach((a) => { A3[a.id] = figure3(a); own(A3[a.id].mesh.geometry); own(A3[a.id].mesh.material); }); A3.me = figure3(ME); own(A3.me.mesh.geometry); own(A3.me.mesh.material);
    // status rings: one instanced draw for all figures (the owner's ring is gold)
    ringMesh = new T.InstancedMesh(own(new T.RingGeometry(0.44, 0.55, 40)), own(new T.MeshBasicMaterial({ transparent: true, opacity: 0.9, depthWrite: false })), agents.length + 1);
    R3 = { m: new T.Matrix4(), q: new T.Quaternion().setFromEuler(new T.Euler(-Math.PI / 2, 0, 0)), v: new T.Vector3(), s: new T.Vector3(), c: new T.Color(), bg: new T.Color() };
    for (let i = 0; i <= agents.length; i++) { ringMesh.setColorAt(i, R3.c.set(GOLD)); ringMesh.setMatrixAt(i, R3.m); }
    addMesh(ringMesh, false);
    R3.w = new T.Color('#FFFFFF'); R3.q0 = new T.Quaternion();
    // rooms: an additive quad per room lights it while someone inside works; closed rooms get a dark quad
    const quad = own(new T.PlaneGeometry(1, 1)); quad.rotateX(-Math.PI / 2);
    const place = (mesh, i, r) => { const [x0, y0, x1, y1] = r.r; R3.v.set((x0 + x1) / 2, 0.012, (y0 + y1) / 2); R3.s.set(x1 - x0, 1, y1 - y0); R3.m.compose(R3.v, R3.q0, R3.s); mesh.setMatrixAt(i, R3.m); };
    litMesh = new T.InstancedMesh(quad, own(new T.MeshBasicMaterial({ transparent: true, blending: T.AdditiveBlending, depthWrite: false })), ROOMS.length);
    ROOMS.forEach((r, i) => { place(litMesh, i, r); litMesh.setColorAt(i, R3.c.set('#000000')); r.lit3 = -1; });
    addMesh(litMesh, false);
    const shut = ROOMS.filter((r) => r.closed);
    if (shut.length) {
      darkMesh = new T.InstancedMesh(quad, own(new T.MeshBasicMaterial({ color: '#000000', transparent: true, opacity: 0.4, depthWrite: false })), shut.length);
      shut.forEach((r, i) => place(darkMesh, i, r)); addMesh(darkMesh, false);
    }
    R3.s.setScalar(1);
  }
  function applyTheme3() {
    const p = PAL[theme];
    scene3.background.set(p.bg);
    recolorMerged(staticMG); recolorMerged(screenMG);
    glassMat.color.set(p.glassC); glassMat.opacity = p.glass;
    floorTex.needsUpdate = true; friezeTex.needsUpdate = true; floorMat.color.set(p.floor3 || '#FFFFFF');
    hemi.color.set(p.sky); hemi.groundColor.set(p.ground); hemi.intensity = p.hemi; sun.intensity = p.sun;
    rim.color.set(p.rim); rim.intensity = p.rimI; warm.intensity = p.warmI;
    if (darkMesh) darkMesh.material.opacity = theme === 'dark' ? 0.5 : 0.16;
    ROOMS.forEach((r) => { r.lit3 = -1; });
  }
  function init3(THREE) {
    const T = T3 = THREE, p = PAL[theme];
    renderer = new T.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    renderer.setPixelRatio(Math.min(win.devicePixelRatio || 1, 2));
    renderer.shadowMap.enabled = true; renderer.shadowMap.type = T.PCFSoftShadowMap;
    gl = renderer.domElement; gl.tabIndex = 0; gl.setAttribute('role', 'img'); gl.className = CANVAS_CLASS;
    gl.setAttribute('aria-label', floorLabel(true));
    host.insertBefore(gl, ov);
    scene3 = new T.Scene(); scene3.background = new T.Color(p.bg);
    cam3 = new T.PerspectiveCamera(FOV, S.W / S.H, 0.3, 400);
    hemi = new T.HemisphereLight(p.sky, p.ground, p.hemi); scene3.add(hemi);
    sun = new T.DirectionalLight(0xffffff, p.sun); sun.position.set(CX + 13.5, 28, 22); sun.target.position.set(CX, 0, 8);
    sun.castShadow = true; const ms = narrow() ? 1024 : 2048; sun.shadow.mapSize.set(ms, ms); sun.shadow.bias = -0.0006; sun.shadow.normalBias = 0.02;
    const ext = Math.max(28, FW * 0.76);
    Object.assign(sun.shadow.camera, { left: -ext, right: ext, top: 22, bottom: -22, near: 1, far: 90 + Math.max(0, FW - 38) }); sun.shadow.camera.updateProjectionMatrix();
    rim = new T.DirectionalLight(p.rim, p.rimI); // gentle rim light, kept behind the figures as seen from the camera
    warm = new T.PointLight(0xffb866, p.warmI, 10, 1.6); warm.position.set(ME.desk.x, 2.7, ME.desk.y); // warm accent in your office
    scene3.add(sun, sun.target, rim, rim.target, warm);
    build3(); unbind3 = bindGestures(gl, H3);
    ready3 = true; applyTheme3(); resize(); setView(view);
  }
  function render3(raw) {
    const p = PAL[theme], idle = perf.now() - o3.last > 5000 && !reduced && !paused;
    step3(raw);
    o3.sway += ((idle ? Math.sin(simT * 0.12) * 0.06 : 0) - o3.sway) * 0.02; if (reduced) o3.sway = 0;
    const [x, y, z] = camPos(o3); cam3.position.set(x, y, z); cam3.lookAt(o3.tx, 0, o3.tz);
    const dx = o3.tx - x, dz = o3.tz - z, dl = Math.hypot(dx, dz) || 1;
    rim.position.set(o3.tx + dx / dl * 30, 12, o3.tz + dz / dl * 30); rim.target.position.set(o3.tx, 0, o3.tz);
    pr3 = projector(o3, S.W, S.H);
    R3.bg.set(p.bg);
    let scrDirty = false;
    agents.forEach((a, i) => {
      const s = A3[a.id];
      let dd = a.look - s.facing; dd = Math.atan2(Math.sin(dd), Math.cos(dd));
      s.facing += reduced ? dd : dd * Math.min(1, raw * 8);
      s.group.position.set(a.x, 0, a.y); s.group.rotation.y = s.facing;
      applyPose(s, poseOf({ walk: a.walkK, phase: a.phase, sit: a.sit, work: a.status === 'working', talk: a.state === 'visit', wait: a.state === 'waiting',
        block: a.status === 'blocked' || a.status === 'failed', t: simT + a.seed, still: reduced || (a.status === 'idle' && a.state === 'seat') }));
      const key = a.status === 'off' ? '@glowOff' : a.status === 'working' ? '@glow' : '@glowDim', flicker = key === '@glow' && !reduced;
      if (flicker) { // a working screen flickers softly towards white
        R3.c.set(p.glow).lerp(R3.w, 0.1 + 0.12 * Math.sin(simT * 5 + a.desk.x * 1.3)); SCR[i].color = key;
        const [o, n] = screenMG.ranges[i]; for (let j = o; j < o + n; j++) { screenMG.col[j * 3] = R3.c.r; screenMG.col[j * 3 + 1] = R3.c.g; screenMG.col[j * 3 + 2] = R3.c.b; }
        scrDirty = true;
      } else if (SCR[i].color !== key || s.flicker) { SCR[i].color = key; recolorPart(screenMG, i, R3.c); scrDirty = true; }
      s.flicker = flicker;
      const pulse = !reduced && (a.status === 'working' || a.status === 'waiting');
      R3.c.set(p.st[a.status]); if (pulse) R3.c.lerp(R3.bg, 0.3 * (0.5 - 0.5 * Math.sin(simT * 2.4 + i))); if (a.status === 'off') R3.c.lerp(R3.bg, 0.45);
      const dim = dimmed(a), tone = dim ? 2 : a.status === 'off' ? 1 : a.status === 'idle' ? 3 : 0; // idle figures are a little dimmer
      if (s.tone !== tone) {
        const tr0 = s.mesh.material.transparent; s.tone = tone; s.mesh.material.color.set(tone === 1 || tone === 2 ? '#9CA1A9' : tone === 3 ? '#C4C8CF' : '#FFFFFF');
        s.mesh.material.transparent = dim; s.mesh.material.opacity = dim ? 0.38 : 1; if (tr0 !== dim) s.mesh.material.needsUpdate = true;
      }
      if (dim) R3.c.lerp(R3.bg, 0.6); else if (tone === 3) R3.c.lerp(R3.bg, 0.35);
      const glow = glowOf(a), hi = hover.id === a.id || selected === a.id;
      if (glow) R3.c.set(glow);
      if (hi) R3.c.set(p.lapis);
      ringMesh.setColorAt(i, R3.c);
      const beat = a.status === 'working' && !dim && !reduced ? 1 + 0.1 * Math.sin(simT * 3 + a.seed) : 1;
      R3.v.set(a.x, 0.03, a.y); R3.s.setScalar(hi ? 1.35 : glow ? (reduced ? 1.3 : 1.25 + 0.12 * Math.sin(simT * 3)) : reduced ? 1 : (1 + a.flash * 0.5) * beat); R3.m.compose(R3.v, R3.q, R3.s); ringMesh.setMatrixAt(i, R3.m);
    });
    if (scrDirty) screenMG.geo.attributes.color.needsUpdate = true;
    let litDirty = false;
    ROOMS.forEach((r, i) => {
      const v = r.closed ? 0 : Math.round((r.lit || 0) * 40) / 40;
      if (v === r.lit3) return;
      r.lit3 = v; R3.c.set(dc(r)).multiplyScalar(v * (theme === 'dark' ? 0.22 : 0.12)); litMesh.setColorAt(i, R3.c); litDirty = true;
    });
    if (litDirty && litMesh.instanceColor) litMesh.instanceColor.needsUpdate = true;
    const me = A3.me; me.group.position.set(ME.x, 0, ME.y); me.group.rotation.y = ME.look;
    applyPose(me, poseOf({ sit: 1, work: true, t: simT + 1.3, still: reduced }));
    ringMesh.setColorAt(agents.length, R3.c.set(p.gold)); R3.v.set(ME.x, 0.03, ME.y); R3.s.setScalar(1.12); R3.m.compose(R3.v, R3.q, R3.s); ringMesh.setMatrixAt(agents.length, R3.m);
    ringMesh.instanceMatrix.needsUpdate = true; if (ringMesh.instanceColor) ringMesh.instanceColor.needsUpdate = true;
    renderer.render(scene3, cam3);
    go.setTransform(S.dpr, 0, 0, S.dpr, 0, 0); go.clearRect(0, 0, S.W, S.H);
    overlay(go, V3);
  }
  function fallback(msg) {
    if (failed3 || destroyed) return;
    failed3 = true; note = tr(msg) + ' ' + tr('The 2D floor shows the same live data.');
    setView('2d');
  }
  function hasWebGL() {
    try {
      const c = doc.createElement('canvas');
      const gl = win.WebGLRenderingContext && (c.getContext('webgl') || c.getContext('experimental-webgl'));
      // Give the probe's context back: browsers keep about 16, and each project switch probes again.
      gl?.getExtension?.('WEBGL_lose_context')?.loseContext();
      return !!gl;
    }
    catch (e) { return false; }
  }
  let unbind3 = null;
  function load3() {
    if (!hasWebGL()) { fallback('3D needs WebGL, which this browser has turned off.'); return; }
    if (!opts.loadThree) { fallback('The 3D library could not load.'); return; }
    let done = false;
    const timer = setTimeout(() => { if (!done) { done = true; fallback('The 3D library took too long to load.'); } }, 15000);
    Promise.resolve().then(() => opts.loadThree()).then((THREE) => {
      if (done || destroyed) return; done = true; clearTimeout(timer);
      if (!THREE || !THREE.WebGLRenderer) { fallback('The 3D library could not load.'); return; }
      try { init3(THREE); } catch (err) { if (env.console) env.console.error(err); fallback('The 3D floor could not start in this browser.'); }
    }, () => { if (done) return; done = true; clearTimeout(timer); fallback('The 3D library could not load.'); });
  }

  // ---------- gestures ----------
  // 2D: drag pans. 3D: drag orbits (all the way round); right-drag, Shift-drag or two fingers pan; wheel or pinch zooms; two-finger twist rotates.
  function bindGestures(target, h) {
    const pts = new Map(); let moved = 0, two = null; const offs = [];
    const add = (t, f, o) => { target.addEventListener(t, f, o); offs.push(() => target.removeEventListener(t, f, o)); };
    const local = (e) => { const b = target.getBoundingClientRect(); return { x: e.clientX - b.left, y: e.clientY - b.top }; };
    add('pointerdown', (e) => {
      if (target.setPointerCapture) target.setPointerCapture(e.pointerId);
      pts.set(e.pointerId, local(e)); moved = pts.size > 1 ? 99 : 0; two = null; o3.last = perf.now();
    });
    add('pointermove', (e) => {
      const cur = local(e), prev = pts.get(e.pointerId);
      if (!prev) { if (e.pointerType === 'mouse') { pick(h.V, cur, 600); if (target.style) target.style.cursor = hover.id || markAt(cur) ? 'pointer' : ''; } return; }
      pts.set(e.pointerId, cur); o3.last = perf.now();
      if (pts.size === 1) {
        const dx = cur.x - prev.x, dy = cur.y - prev.y; moved += Math.abs(dx) + Math.abs(dy);
        const panMode = !h.rotate || e.shiftKey || e.ctrlKey || e.metaKey || (e.buttons & 2) || (e.buttons & 4);
        if (panMode) h.pan(dx, dy); else h.rotate(dx, dy);
      } else if (pts.size === 2) {
        const [p, q] = [...pts.values()], d = Math.hypot(p.x - q.x, p.y - q.y), mx = (p.x + q.x) / 2, my = (p.y + q.y) / 2, ang = Math.atan2(q.y - p.y, q.x - p.x);
        if (two && two.d > 0) {
          h.zoom(d / two.d, mx, my); h.pan(mx - two.mx, my - two.my);
          if (h.rotate) { const da = ang - two.a; h.rotate(Math.atan2(Math.sin(da), Math.cos(da)) * 125, 0); }
        }
        two = { d, mx, my, a: ang };
      }
    });
    add('pointerup', (e) => { const q = pts.get(e.pointerId); if (q && pts.size === 1 && moved < 8) click(h.V, q); pts.delete(e.pointerId); two = null; });
    add('pointercancel', (e) => { pts.delete(e.pointerId); two = null; });
    add('pointerleave', (e) => { if (e.pointerType === 'mouse' && !pts.size) hover.id = null; });
    add('wheel', (e) => { e.preventDefault(); const c = local(e); h.zoom(Math.exp(-clamp(e.deltaY, -100, 100) * 0.0015), c.x, c.y); }, { passive: false });
    add('contextmenu', (e) => e.preventDefault());
    add('keydown', (e) => {
      const k = e.key, orbit = h.rotate && !e.shiftKey;
      if (k === 'ArrowLeft') orbit ? h.rotate(-20, 0) : h.pan(40, 0); else if (k === 'ArrowRight') orbit ? h.rotate(20, 0) : h.pan(-40, 0);
      else if (k === 'ArrowUp') orbit ? h.rotate(0, 16) : h.pan(0, 40); else if (k === 'ArrowDown') orbit ? h.rotate(0, -16) : h.pan(0, -40);
      else if (k === '+' || k === '=') h.zoom(1.15, S.W / 2, S.H / 2); else if (k === '-' || k === '_') h.zoom(1 / 1.15, S.W / 2, S.H / 2);
      else if (h.rotate && (k === 'q' || k === 'e')) h.rotate(k === 'q' ? -20 : 20, 0);
      else return;
      e.preventDefault(); o3.last = perf.now();
    });
    return () => offs.forEach((f) => f());
  }
  cleanups.push(bindGestures(c2, H2));

  // ---------- controls (the screen's toolbar calls these) ----------
  function setPaused(v) { paused = !!v; emitState(); }
  function setSpeed(v) { speed = v === 2 ? 2 : 1; emitState(); }
  function setView(v) {
    if (v === '3d' && failed3) v = '2d';
    view = v;
    c2.hidden = v !== '2d'; ov.hidden = v !== '3d' || !ready3; if (gl) gl.hidden = v !== '3d';
    c2.setAttribute('aria-label', floorLabel(false)); if (gl) gl.setAttribute('aria-label', floorLabel(true));
    emitState();
  }
  const resetView = (fit) => (view === '2d' ? reset2(fit, true) : reset3(fit, true));
  function applyTheme(t) {
    theme = t === 'dark' ? 'dark' : 'light';
    paintFloor(); paintFrieze(); updateLegend(); if (ready3) applyTheme3();
  }
  function setReduced(v) { reduced = !!v; if (reduced) snapWalkers(); }

  function resize() {
    const W = Math.max(1, host.clientWidth), H = Math.max(1, host.clientHeight), d = win.devicePixelRatio || 1;
    Object.assign(S, { W, H, dpr: d });
    [c2, ov].forEach((cv) => { cv.width = Math.round(W * d); cv.height = Math.round(H * d); });
    if (renderer) { renderer.setSize(W, H, false); cam3.aspect = W / H; cam3.updateProjectionMatrix(); }
    if (!v2.touched) reset2(); else clampPan2();
    if (!o3.touched) reset3(); else o3.fit = fitR(G3);
  }
  let ro = null;
  if (env.ResizeObserver) { ro = new env.ResizeObserver(() => { if (!destroyed) resize(); }); ro.observe(host); }

  // ---------- live events (see live.ts for how project events become these) ----------
  function apply(e) {
    if (destroyed) return;
    if (e.t === 'resolve') { finish(e.id, e.reply || null, e.decision || 'approved'); return; }
    if (e.t === 'ask' && e.id && (needs.has(e.id) || queue.some((q) => q.t === 'ask' && q.id === e.id))) return; // already on the floor
    const ev = Object.assign({ live: true }, e, { queuedAt: simT });
    if (!runEvent(ev)) queue.push(ev);
  }

  applyTheme(theme); resize(); refreshNeeds(); setView(view);
  if (demo) {
    const live = trp(agents.filter((a) => a.status !== 'off').length, 'Floor is live: {n} agent on shift', 'Floor is live: {n} agents on shift');
    const offRooms = ROOMS.filter((r) => r.closed).map((r) => tr(r.name.replace(OFF_SUFFIX, ''))).join(tr(', '));
    addFeed(agents[0] ? agents[0].name : 'Deir', null, offRooms ? tr('{live}, {rooms} off today', { live, rooms: offRooms }) : live, 'msg');
  }
  // Closed rooms (departments off for the project): where each one's floor centre is on screen, for the
  // screen's "Enable" button; reported only when it moves, empty while the view has no picture yet.
  let closedKey = '';
  function reportClosed() {
    if (!on.closed) return;
    const V = view === '2d' ? V2 : V3, list = [];
    // A spot in the room, away from its door first, where the button (about 160 x 40, an icon when the room is
    // small on screen) covers no label; else the spot it overlaps least.
    const overlap = (x, y, w, h) => lastLabels.reduce((s, l) => s + Math.max(0, Math.min(x + w / 2, l.rx + l.w + 4) - Math.max(x - w / 2, l.rx - 4))
      * Math.max(0, Math.min(y + h / 2, l.ry + l.h + 4) - Math.max(y - h / 2, l.ry - 4)), 0);
    if (view === '2d' || ready3) for (const r of ROOMS) {
      if (!r.closed) continue;
      const [x0, y0, x1, y1] = r.r, far = (k) => y0 + (y1 - y0) * (r.side === 's' ? k : 1 - k);
      const a = V.proj(x0, far(0.35), 0), b = V.proj(x1, far(0.35), 0), w = a.ok && b.ok ? Math.round(Math.hypot(b.x - a.x, b.y - a.y)) : 0, bw = w < 110 ? 40 : 160;
      let best = null;
      for (const ky of [0.35, 0.2, 0.5, 0.65, 0.8]) for (const kx of [0.5, 0.3, 0.7, 0.2, 0.8]) {
        const q = V.proj(x0 + (x1 - x0) * kx, far(ky), 0);
        if (!q.ok || q.x < bw / 2 || q.y < 20 || q.x > S.W - bw / 2 || q.y > S.H - 20) continue;
        const o = overlap(q.x, q.y, bw, 40);
        if (!best || o < best.o) best = { q, o };
        if (!o) break;
      }
      if (best) list.push({ id: r.id, x: Math.round(best.q.x), y: Math.round(best.q.y), w });
    }
    const k = JSON.stringify(list); if (k !== closedKey) { closedKey = k; on.closed(list); }
  }
  // Session tags: where each tagged agent's row of tags goes on screen (its centre and top, its width),
  // reported when it moves; an agent whose name is hidden (zoomed out, crowded) has no tags then.
  let tagsKey = '';
  function reportTags() {
    if (!on.tags) return;
    const list = view === '2d' || ready3 ? lastLabels.filter((l) => l.kind === 'name' && l.tagW).map((l) => ({ id: l.id, x: Math.round(l.rx + l.w / 2), y: Math.round(l.ry + 20 + TAG.top), w: Math.ceil(l.tagW) })) : [];
    const k = JSON.stringify(list); if (k !== tagsKey) { tagsKey = k; on.tags(list); }
  }
  // The open card's agent: where its head is on screen, reported when it moves (the card grows from there).
  let selKey = '';
  function reportSelect() {
    if (!selected || !on.select) return;
    const a = A[selected], V = view === '2d' ? V2 : V3, q = V.proj(a.x, a.y, 2.05 - 0.42 * a.sit);
    const x = q.ok ? Math.round(q.x) : -1, y = q.ok ? Math.round(q.y) : -1, k = selected + ',' + x + ',' + y;
    if (k !== selKey) { selKey = k; on.select({ id: selected, x, y }); }
  }
  let lastNow = perf.now(), rafId = 0;
  function frame(now) {
    if (destroyed) return;
    const raw = Math.min(0.1, Math.max(0, (now - lastNow) / 1000)); lastNow = now;
    if (!paused) { const dt = raw * speed; simT += dt; update(dt); }
    if (hover.id && now > hover.until) hover.id = null;
    if (view === '2d') { ease2(raw); draw2(); } else if (ready3) render3(raw);
    reportClosed(); reportSelect(); reportTags();
    rafId = env.requestAnimationFrame(frame);
  }
  rafId = env.requestAnimationFrame(frame);
  load3();

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    if (env.cancelAnimationFrame) env.cancelAnimationFrame(rafId);
    if (ro) ro.disconnect();
    cleanups.forEach((f) => f()); if (unbind3) unbind3();
    if (scene3) scene3.clear && scene3.clear();
    owned3.forEach((x) => x && x.dispose && x.dispose());
    GC.forEach((q) => q.dispose && q.dispose()); GC.clear();
    texCache.forEach((t) => t.dispose && t.dispose()); texCache.clear();
    if (renderer) { renderer.dispose(); if (renderer.forceContextLoss) renderer.forceContextLoss(); }
    [c2, ov, gl].forEach((n) => { if (n && n.parentNode) n.parentNode.removeChild(n); });
    needs.clear(); queue = []; timers = []; links = []; held = new Map();
  }

  const test = { ROOMS, R, WALLS, agents, A, ME, SLOTS, PLANTS, PLAN, deskRect, route, seatSpot, visitSpot, slotSpot, layoutLabels, buildItems,
    V2, V3, S, v2, o3, G3, H3, ORBIT, DEF, camPos, step3, reset2, reset3, projector, setView, resize, update, frame, snapWalkers, finish, needs, DESK_W, WALL_T,
    DECOR, DECOR_R, CHAIRS, BONES, PAL, bindGestures, figureStyle, figureParts, poseOf, A3, stats3, draw2, c2, ov,
    get anim2() { return anim2; }, get links() { return links; }, get queue() { return queue; },
    get view() { return view; }, get ready3() { return ready3; }, get failed3() { return failed3; }, get note() { return note; }, get simT() { return simT; },
    get gl() { return gl; }, get renderer() { return renderer; }, get scene3() { return scene3; },
    setReduced, setFocus, setHeavy, setTags, TAG, reportTags, dimmed, glowOf, setPr3(o) { pr3 = projector(o, S.W, S.H); },
    marks, click, actOf, get held() { return held; }, get selected() { return selected; } };

  return {
    apply, setTheme: applyTheme, setReduced, setView, setPaused, setSpeed, resetView, resize, destroy, setFocus, setHeavy, setHeld, setTags, select,
    agentInfo: (id) => { const a = A[id]; return a ? { status: a.status, act: actOf(a), state: a.state } : null; },
    finish: (id, reply) => finish(id, reply || null, 'approved'),
    get state() { return { view, ready3, failed3, note, paused, speed, counts: counts(), demo }; },
    needs: needList, test,
  };
}
