// The office floor as data: the pieces the layout engine (layout.ts) places and the renderer (engine.ts) draws
// in 2D and 3D. Pure types, no DOM. World units: x to the right, y towards the viewer, 1 unit ~ 1 metre.

/** Agent status on the floor. Colours: working faience, done malachite, waiting gold, blocked/failed ochre. */
export type OfficeStatus = 'working' | 'done' | 'idle' | 'waiting' | 'blocked' | 'failed' | 'off';

/** A role's one Pharaonic attribute (3D and 2D figures). */
export type FigureAttr = 'scroll' | 'plans' | 'feather' | 'darkNemes' | 'sunDisk' | 'falcon';

export type FloorKind = 'slab' | 'plank' | 'tile' | 'stone';

export type Point = [number, number];

/** Desk: its centre and the way its sitter faces (fx, fy: a unit step along x or y). */
export interface Desk {
  x: number;
  y: number;
  fx: number;
  fy: number;
}

/** Agent: one person at one desk. */
export interface PlanAgent {
  /** Stable id: the role in real data ("backend-builder"), the name in the demo ("ptah"). */
  id: string;
  name: string;
  /** Short role line shown on hover. */
  role: string;
  /** Room id. */
  dept: string;
  status: OfficeStatus;
  attr?: FigureAttr | null;
  /** Where the agent sits, the desk in front, and the walk out: behind the chair, along the side aisle, to the doorway aisle. */
  seat: { x: number; y: number };
  desk: Desk;
  out: Point[];
}

/** Room: a department (or your office) with walls and one door. */
export interface PlanRoom {
  id: string;
  name: string;
  /** owner: your office; lead: Leadership, beside it; team: a department in the grid. */
  kind: 'owner' | 'lead' | 'team';
  /** Room colour, light and dark theme. */
  c: [string, string];
  /** x0, y0, x1, y1. */
  r: [number, number, number, number];
  /** Wall that holds the door: s (y1, facing down) or n (y0, facing up). */
  side: 's' | 'n';
  /** Door position along that wall (the room's centre). */
  d: number;
  /** Desk columns of the room's grid. */
  cols: number;
  floor: FloorKind;
  /** A quieter floor tint (a department that is off). */
  dim?: boolean;
  /** Door shut, nobody inside: the department is off for this project. Same size as the others. */
  closed?: boolean;
}

/** Corridor: a strip of floor people walk along its centre line (`at`: y for an x corridor, x for a y corridor). */
export interface Corridor {
  id: 'top' | 'main' | 'west' | 'east';
  r: [number, number, number, number];
  axis: 'x' | 'y';
  at: number;
}

export interface PlanDecor {
  t: 'papyrus' | 'lotus' | 'column' | 'palm' | 'obelisk';
  x: number;
  y: number;
}

/** Your desk and the three spots in front of it where agents stand to ask or tell you something. */
export interface OwnerPlace {
  seat: { x: number; y: number };
  desk: Desk;
  slots: Point[];
}

export interface OfficePlan {
  rooms: PlanRoom[];
  agents: PlanAgent[];
  corridors: Corridor[];
  me: OwnerPlace;
  decor: PlanDecor[];
  /** The owner's label on the floor, e.g. "Sam (you)". */
  meName: string;
  /** Everything on the floor: rooms and corridors. */
  bounds: [number, number, number, number];
}
