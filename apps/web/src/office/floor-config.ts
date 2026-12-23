// The office floor's settings: sizes, room colours, which department sits at the top beside your office,
// and each role's figure attribute. Data only: the layout engine (layout.ts) reads it. A new department or
// agent needs no change here (it gets the next colour in the rotation and a plain figure); add an entry only
// to give it its own colour or attribute.
import type { FigureAttr, FloorKind } from './types.js';

/** Sizes in world units. */
export const SIZES = {
  /** Desk column spacing; a person walks between neighbouring desks' chairs. */
  pitch: 2.9,
  /** Desk row spacing. */
  rowStep: 2.1,
  /** From a side wall to the centre of the nearest desk column. */
  sideMargin: 2.1,
  /** From the far wall to the first desk row's seats, and from the last row's seats to the door wall. */
  front: 2.4,
  back: 2.0,
  /** Width of every corridor. */
  corridor: 3,
  /** Between neighbouring rooms in a row (room for a plant). */
  roomGap: 2,
  /** Desk rows a room may have before it grows wider instead (1 to 3 people: one row; 4 to 6: two; then three). */
  maxRows: 3,
  /** Your office: this many times as wide as the widest other room, and this much deeper than the deepest. */
  ownerScale: 1.5,
  ownerExtraDepth: 2,
} as const;

/** The department that sits at the top, beside your office (Horus's). The first id found wins. */
export const LEAD_DEPARTMENTS = ['leadership', 'lead'];

export interface RoomStyle {
  /** Light and dark theme colour. */
  c: [string, string];
  floor: FloorKind;
}

/** Colours and floors of the known departments; any other takes the next of ROTATION. */
export const DEPARTMENT_STYLES: Record<string, RoomStyle> = {
  leadership: { c: ['#1F3F95', '#8AA4F0'], floor: 'slab' },
  lead: { c: ['#1F3F95', '#8AA4F0'], floor: 'slab' },
  product: { c: ['#6B4C9A', '#B59BE0'], floor: 'plank' },
  design: { c: ['#A8456C', '#E59BB8'], floor: 'plank' },
  marketing: { c: ['#B0602A', '#E8A06A'], floor: 'plank' },
  engineering: { c: ['#2F6FA8', '#7DB3E6'], floor: 'tile' },
  quality: { c: ['#5E7A2A', '#A9C46A'], floor: 'tile' },
  qa: { c: ['#5E7A2A', '#A9C46A'], floor: 'tile' },
  security: { c: ['#5E7A2A', '#A9C46A'], floor: 'tile' },
  operations: { c: ['#6B6F78', '#8E949E'], floor: 'tile' },
};
export const ROTATION: RoomStyle[] = [
  { c: ['#2A7F7A', '#6FCBC3'], floor: 'plank' },
  { c: ['#7A5A2E', '#D2AD72'], floor: 'tile' },
  { c: ['#8A3B5C', '#D98AAE'], floor: 'plank' },
  { c: ['#3E5C8A', '#9DB7E0'], floor: 'tile' },
];
/** The colours a department of the organization's own can have (core: DEPARTMENT_COLOURS), with its room's floor. */
export const DEPARTMENT_PALETTE: Record<string, RoomStyle> = {
  teal: { c: ['#2A7F7A', '#6FCBC3'], floor: 'plank' },
  sand: { c: ['#7A5A2E', '#D2AD72'], floor: 'tile' },
  raspberry: { c: ['#8A3B5C', '#D98AAE'], floor: 'plank' },
  steel: { c: ['#3E5C8A', '#9DB7E0'], floor: 'tile' },
  green: { c: ['#2E7D4F', '#7CCB9B'], floor: 'plank' },
  red: { c: ['#A63D2F', '#EE9C8E'], floor: 'tile' },
  violet: { c: ['#7A3E9D', '#CB9BE8'], floor: 'plank' },
  indigo: { c: ['#4B4FA6', '#A5A8F0'], floor: 'tile' },
  cyan: { c: ['#0E7490', '#67C7DE'], floor: 'tile' },
  blue: { c: ['#2563B8', '#86B4F2'], floor: 'plank' },
  pink: { c: ['#B83280', '#F09AC9'], floor: 'tile' },
  orange: { c: ['#B4511C', '#F0A37A'], floor: 'plank' },
  amber: { c: ['#8F6400', '#E3BC5A'], floor: 'tile' },
  olive: { c: ['#66701F', '#BCC76A'], floor: 'plank' },
  mint: { c: ['#0F7A5C', '#63D1AC'], floor: 'tile' },
  slate: { c: ['#55606E', '#A9B4C2'], floor: 'plank' },
};
/** Your office. */
export const OWNER_STYLE: RoomStyle = { c: ['#8A6514', '#E0B252'], floor: 'stone' };

/** Each role's attribute, as in the prototype (Horus a falcon, Thoth a scroll, Imhotep plans, Maat a feather, ...). */
export const ROLE_ATTR: Record<string, FigureAttr> = {
  'chief-of-staff': 'falcon',
  researcher: 'scroll',
  architect: 'plans',
  'code-reviewer': 'feather',
  'qa-tester': 'darkNemes',
  'security-reviewer': 'sunDisk',
};
