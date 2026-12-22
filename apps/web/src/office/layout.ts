// The office layout engine: places rooms, desks, agents, corridors and decor from a floor config (FloorConfig:
// the departments in order, the people in each, who is on). Pure functions, no DOM; the renderer (engine.ts)
// draws exactly what this returns, in 2D and 3D.
//
//                         ┌─────────────────────┐
//                         │     Your office     │          top: your office alone, centred, the largest room
//                         └──────────┬──────────┘
//   ┌────────────────────── top corridor ───────────────────────────┐
//   │                         [ Leadership ]                         │   right outside your door: Horus
//   │ west   [ team ] [ team ] [ team ] [ team ]   east              │   row 1: doors down
//   └──────────────────────── main corridor ────────────────────────┘
//            [ team ] [ team ] [ team ] [ team ]                       row 2: doors up
//
// Your office is the head of the floor: centred at the top, the largest and most decorated room, and every
// other room is laid out on its axis. Leadership (Horus, the chief of staff) is a smaller room directly below,
// its door facing yours across the top corridor. Below them the departments fill two even rows. Every team room
// has the same size (the largest staffed team's desk grid); your office and Leadership grow with it, so a room
// that gains people grows and the spacing and alignment stay even. Inside a
// room the desks of each row are centred and evenly spaced; people walk behind the chairs, down a side aisle
// and along the doorway aisle, so any number of desks keeps a clear path.
import { DEPARTMENT_STYLES, OWNER_STYLE, ROTATION, SIZES, type RoomStyle } from './floor-config.js';
import type { Corridor, FigureAttr, OfficePlan, OfficeStatus, OwnerPlace, PlanAgent, PlanDecor, PlanRoom, Point } from './types.js';

/** One person in the config. */
export interface AgentConfig {
  id: string;
  name: string;
  role: string;
  status: OfficeStatus;
  /** On for this project: gets a desk. */
  on: boolean;
  attr?: FigureAttr | null;
}

/** One department in the config: a room. */
export interface DepartmentConfig {
  id: string;
  name: string;
  agents: AgentConfig[];
  /** Colour and floor; default: DEPARTMENT_STYLES[id], else the next of ROTATION. */
  style?: RoomStyle;
}

export interface FloorConfig {
  /** The owner's label on the floor. */
  meName: string;
  /** Leadership (Horus's room), at the top beside your office; null when the company has none. */
  lead: DepartmentConfig | null;
  /** The other departments, in the order their rooms fill the grid (row 1 left to right, then row 2). */
  teams: DepartmentConfig[];
}

/** The label suffix of a closed room ("Marketing · Off"); the renderer translates the whole label. */
export const OFF_SUFFIX = ' · Off';

const DOOR_AISLE = 1.1; // the doorway aisle, this far inside the door wall
const BEHIND = 0.65; // the walk behind a row of chairs
const SIDE_AISLE = 0.7; // the walk along a side wall

/** Desk grid of a room for n people: rows (up to SIZES.maxRows) and columns. */
export function deskGrid(n: number): { rows: number; cols: number } {
  const rows = n <= 3 ? 1 : n <= 6 ? 2 : SIZES.maxRows;
  return { rows: Math.min(rows, Math.max(1, n)), cols: Math.max(1, Math.ceil(n / rows)) };
}

/** Room size for a desk grid. */
export function roomSize(grid: { rows: number; cols: number }): { w: number; d: number } {
  const w = grid.cols <= 1 ? 5 : grid.cols === 2 ? 6.5 : (grid.cols - 1) * SIZES.pitch + 2 * SIZES.sideMargin;
  return { w, d: SIZES.front + SIZES.back + (grid.rows - 1) * SIZES.rowStep };
}

/** How n people sit in a room whose grid is `room`: rows of near-equal size, the larger rows first. */
export function rowCounts(n: number, room: { rows: number; cols: number }): number[] {
  if (!n) return [];
  const rows = Math.max(deskGrid(n).rows, Math.ceil(n / room.cols));
  const base = Math.floor(n / rows), extra = n % rows;
  return Array.from({ length: rows }, (_, i) => base + (i < extra ? 1 : 0));
}

/** Seats, desks and walks out for the people of one room, each row centred, all rows centred in the room. */
function seatRoom(room: PlanRoom, people: AgentConfig[], grid: { rows: number; cols: number }): PlanAgent[] {
  const [x0, y0, x1, y1] = room.r, cx = (x0 + x1) / 2;
  const f = room.side === 's' ? -1 : 1; // desks face away from the door wall
  const inY = room.side === 's' ? y1 - DOOR_AISLE : y0 + DOOR_AISLE;
  const counts = rowCounts(people.length, grid);
  const start = y0 + SIZES.front + ((grid.rows - counts.length) * SIZES.rowStep) / 2;
  const out: PlanAgent[] = [];
  let k = 0;
  counts.forEach((m, j) => {
    const sy = start + j * SIZES.rowStep, ay = sy - f * BEHIND;
    for (let i = 0; i < m; i++) {
      const a = people[k++]!, sx = cx + (i - (m - 1) / 2) * SIZES.pitch;
      // The row nearest the door walks straight to the doorway aisle; the others go round by the side aisle.
      const side = sx <= cx ? x0 + SIDE_AISLE : x1 - SIDE_AISLE, nearest = j === (f < 0 ? counts.length - 1 : 0);
      out.push({ id: a.id, name: a.name, role: a.role, dept: room.id, status: a.status, attr: a.attr ?? null,
        seat: { x: sx, y: sy }, desk: { x: sx, y: sy + f * 0.8, fx: 0, fy: f }, out: nearest ? [[sx, ay], [sx, inY]] : [[sx, ay], [side, ay], [side, inY]] });
    }
  });
  return out;
}

/** Your desk, facing the door, with three spots in front for visitors. */
function ownerPlace(room: PlanRoom): OwnerPlace {
  const [x0, y0, x1, y1] = room.r, cx = (x0 + x1) / 2;
  const sy = y0 + Math.max(1.2, (y1 - y0) / 2 - 1), desk = { x: cx, y: sy + 0.8, fx: 0, fy: 1 };
  return { seat: { x: cx, y: sy }, desk, slots: [-1.1, 0, 1.1].map((o) => [cx + o, desk.y + 1.1] as Point) };
}

/**
 * Where a walk between two corridor points turns: nothing on the same corridor, else down the side corridor
 * nearer to both ends.
 */
export function corridorTurns(plan: Pick<OfficePlan, 'corridors'>, a: Point, b: Point): Point[] {
  if (Math.abs(a[1] - b[1]) < 1e-6) return [];
  const sides = plan.corridors.filter((c) => c.axis === 'y').map((c) => c.at);
  if (!sides.length) return [];
  const cost = (x: number) => Math.abs(a[0] - x) + Math.abs(b[0] - x);
  const s = sides.reduce((best, x) => (cost(x) < cost(best) ? x : best));
  return [[s, a[1]], [s, b[1]]];
}

/** Lay out the floor. */
export function layoutOffice(cfg: FloorConfig): OfficePlan {
  const { corridor: CW, roomGap: GAP } = SIZES;
  const onOf = (d: DepartmentConfig) => d.agents.filter((a) => a.on);
  const teams = cfg.teams;
  // Sizes: team rooms from the largest staffed team; Leadership from its own people; your office the largest.
  const grid = deskGrid(Math.max(1, ...teams.map((d) => onOf(d).length)));
  const { w: W, d: D } = roomSize(grid);
  const leadGrid = deskGrid(Math.max(1, cfg.lead ? onOf(cfg.lead).length : 1));
  const L = roomSize(leadGrid);
  const OW = Math.max(W, L.w) * SIZES.ownerScale, OD = Math.max(D, L.d) + SIZES.ownerExtraDepth;

  // Rows: the first holds the larger half; everything is centred on your office's axis.
  const row1 = teams.slice(0, Math.ceil(teams.length / 2)), row2 = teams.slice(row1.length);
  const span = (n: number) => n * W + Math.max(0, n - 1) * GAP;
  const inner = Math.max(span(row1.length), cfg.lead ? L.w : 0); // what the side corridors enclose
  const cx = Math.max(inner / 2 + (teams.length ? CW : 0), OW / 2);

  const yTopCor = OD, yLead = OD + CW;
  const yRow1 = yLead + (cfg.lead ? L.d + GAP : 0), yMain = yRow1 + D, yRow2 = yMain + CW;
  let rotation = 0;
  const styleOf = (d: DepartmentConfig) => d.style ?? DEPARTMENT_STYLES[d.id.toLowerCase()] ?? ROTATION[rotation++ % ROTATION.length]!;
  const rooms: PlanRoom[] = [];
  const agents: PlanAgent[] = [];
  const used = new Set<string>(['you']);
  const room = (d: DepartmentConfig | null, x0: number, y0: number, side: 's' | 'n', kind: PlanRoom['kind'],
    size = { w: W, d: D }, g = grid): PlanRoom => {
    let id = d ? d.id || `dept-${rooms.length}` : 'you';
    if (d) { while (used.has(id)) id = `${id}-${rooms.length}`; used.add(id); }
    const closed = !!d && !d.agents.some((a) => a.on);
    const style = d ? styleOf(d) : OWNER_STYLE;
    const r: PlanRoom = { id, kind, name: d ? (closed ? d.name + OFF_SUFFIX : d.name) : 'Your office', c: style.c, r: [x0, y0, x0 + size.w, y0 + size.d],
      side, d: x0 + size.w / 2, cols: g.cols, floor: style.floor, ...(closed ? { dim: true, closed: true } : {}) };
    rooms.push(r);
    if (d && !closed) agents.push(...seatRoom(r, onOf(d), g));
    return r;
  };

  // Your office at the top; Leadership right outside its door, across the top corridor; then the grid.
  const you = room(null, cx - OW / 2, 0, 's', 'owner', { w: OW, d: OD });
  const lead = cfg.lead ? room(cfg.lead, cx - L.w / 2, yLead, 'n', 'lead', L, leadGrid) : null;
  row1.forEach((d, i) => room(d, cx - span(row1.length) / 2 + i * (W + GAP), yRow1, 's', 'team'));
  row2.forEach((d, i) => room(d, cx - span(row2.length) / 2 + i * (W + GAP), yRow2, 'n', 'team'));

  // Corridors: the top one under your office, the main one between the rows, one on each side joining them.
  const corridors: Corridor[] = [];
  const west = cx - inner / 2 - CW, east = cx + inner / 2;
  const topX0 = Math.min(cx - OW / 2, teams.length ? west : Infinity), topX1 = Math.max(cx + OW / 2, teams.length ? east + CW : -Infinity);
  corridors.push({ id: 'top', r: [topX0, yTopCor, topX1, yTopCor + CW], axis: 'x', at: yTopCor + CW / 2 });
  if (teams.length) {
    corridors.push(
      { id: 'main', r: [west, yMain, east + CW, yMain + CW], axis: 'x', at: yMain + CW / 2 },
      { id: 'west', r: [west, yTopCor, west + CW, yMain + CW], axis: 'y', at: west + CW / 2 },
      { id: 'east', r: [east, yTopCor, east + CW, yMain + CW], axis: 'y', at: east + CW / 2 },
    );
  }

  // Decor, symmetric and clear of every walk. Your office: an entrance of columns, palms in the far corners,
  // lotus pools on the side walls, papyrus in the near corners and obelisks flanking the door (its rug is painted
  // on the floor). Leadership: columns at its door, papyrus on both sides. The grid: papyrus in the gaps of row 1,
  // lotus pools in the gaps of row 2, papyrus in the corridor corners.
  const [x0, y0, x1, y1] = you.r, my = (y0 + y1) / 2;
  const decor: PlanDecor[] = [
    { t: 'column', x: you.d - 1.4, y: yTopCor + 0.45 }, { t: 'column', x: you.d + 1.4, y: yTopCor + 0.45 },
    { t: 'palm', x: x0 + 0.6, y: y0 + 0.6 }, { t: 'palm', x: x1 - 0.6, y: y0 + 0.6 },
    { t: 'lotus', x: x0 + 0.9, y: my }, { t: 'lotus', x: x1 - 0.9, y: my },
    { t: 'papyrus', x: x0 + 0.55, y: y1 - 0.55 }, { t: 'papyrus', x: x1 - 0.55, y: y1 - 0.55 },
    { t: 'obelisk', x: you.d - 2.3, y: y1 - 0.6 }, { t: 'obelisk', x: you.d + 2.3, y: y1 - 0.6 },
  ];
  if (lead) {
    const ly = (lead.r[1] + lead.r[3]) / 2;
    decor.push({ t: 'column', x: lead.d - 1.05, y: yTopCor + CW - 0.45 }, { t: 'column', x: lead.d + 1.05, y: yTopCor + CW - 0.45 },
      { t: 'papyrus', x: lead.r[0] - 1, y: ly }, { t: 'papyrus', x: lead.r[2] + 1, y: ly });
  }
  const gaps = (rs: PlanRoom[]) => rs.slice(1).map((r, i) => (rs[i]!.r[2] + r.r[0]) / 2);
  for (const gx of gaps(rooms.filter((r) => r.kind === 'team' && r.side === 's'))) decor.push({ t: 'papyrus', x: gx, y: yMain + 0.45 });
  for (const gx of gaps(rooms.filter((r) => r.kind === 'team' && r.side === 'n'))) decor.push({ t: 'lotus', x: gx, y: yMain + CW - 0.45 });
  const [tc] = corridors;
  decor.push({ t: 'papyrus', x: tc!.r[0] + 0.5, y: tc!.r[1] + 0.45 }, { t: 'papyrus', x: tc!.r[2] - 0.5, y: tc!.r[1] + 0.45 });
  if (teams.length) decor.push({ t: 'papyrus', x: west + 0.5, y: yMain + CW - 0.45 }, { t: 'papyrus', x: east + CW - 0.5, y: yMain + CW - 0.45 });

  const xs = [...rooms.map((r) => r.r[0]), ...corridors.map((c) => c.r[0])], xe = [...rooms.map((r) => r.r[2]), ...corridors.map((c) => c.r[2])];
  const ye = [...rooms.map((r) => r.r[3]), ...corridors.map((c) => c.r[3])];
  return { rooms, agents, corridors, me: ownerPlace(you), decor, meName: cfg.meName, bounds: [Math.min(...xs), 0, Math.max(...xe), Math.max(...ye)] };
}
