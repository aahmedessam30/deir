// The office's typed facade. The engine itself (engine.ts) is the approved prototype ported with as few
// changes as possible, so it stays untyped JavaScript; this file is the contract the screen uses.
import { createOfficeEngine as create } from './engine.js';
import type { OfficeAction } from './live.js';
import type { OfficePlan, OfficeStatus } from './plan.js';

export type OfficeView = '3d' | '2d';
export type OfficeTheme = 'light' | 'dark';

/** What the engine reports to the screen (toolbar state, legend, the note shown when 3D is unavailable). */
export interface OfficeState {
  view: OfficeView;
  ready3: boolean;
  failed3: boolean;
  note: string;
  paused: boolean;
  speed: 1 | 2;
  counts: Record<OfficeStatus, number>;
  demo: boolean;
}

/** One ask waiting at your desk (Demo uses these for Needs you; live uses the approvals API). */
export interface OfficeNeed {
  id: string;
  agentId: string;
  name: string;
  role: string;
  text: string;
}

export interface OfficeFeedItem {
  id: string;
  at: string;
  from: string;
  to: string | null;
  text: string;
  kind: 'msg' | 'ask' | 'blocked' | 'you' | 'done';
  /** The Claude Code session and feature the line came from, for the Office's session filter. */
  session?: string;
  feature?: string;
}

/** Browser objects the engine uses; tests pass stubs. */
/** A closed room on screen: its department id and the centre of its floor. */
export interface OfficeClosedRoom {
  id: string;
  x: number;
  y: number;
  /** The room's width on screen: the button shrinks to an icon when the room is small. */
  w: number;
}

/** The agent whose card is open: its id and where its head is on screen (CSS px of the host; -1 off screen). */
export interface OfficeSelection {
  id: string;
  x: number;
  y: number;
}

/** Where one agent's row of session tags goes on screen: centred on x, its top at y, w wide. */
export interface OfficeTagRow {
  id: string;
  x: number;
  y: number;
  w: number;
}

export interface OfficeEnv {
  document: Document;
  window?: { devicePixelRatio?: number; WebGLRenderingContext?: unknown };
  performance?: { now(): number };
  requestAnimationFrame(cb: (t: number) => void): number;
  cancelAnimationFrame?(id: number): void;
  ResizeObserver?: new (cb: () => void) => { observe(el: Element): void; disconnect(): void };
  console?: { error(...a: unknown[]): void };
}

export interface OfficeOptions {
  /** The scene element: the engine adds its canvases here and follows its size. */
  host: HTMLElement;
  /** The floor; leave out for the prototype's own floor. */
  plan?: OfficePlan | null;
  /** Run the prototype's simulated script (the Demo toggle). Default: true without a plan. */
  demo?: boolean;
  theme: OfficeTheme;
  reduced: boolean;
  view?: OfficeView;
  /** Loads three.js r128 (a lazy chunk in the app). */
  loadThree?: () => Promise<unknown>;
  env?: OfficeEnv;
  on?: {
    state?: (s: OfficeState) => void;
    needs?: (list: OfficeNeed[]) => void;
    feed?: (item: OfficeFeedItem) => void;
    /** Where each closed room (a department off for the project) is on screen, in CSS pixels of the host. */
    closed?: (rooms: OfficeClosedRoom[]) => void;
    /** A click on an agent opens its card (null: closed). Called again when the agent moves on screen. */
    select?: (s: OfficeSelection | null) => void;
    /** A click on the orange mark over someone waiting on you: the approval (or Demo ask) id. */
    approval?: (id: string) => void;
    /** Where each agent's session tags go (setTags): the row's centre x, its top and width, in CSS pixels of the host. */
    tags?: (rows: OfficeTagRow[]) => void;
  };
}

export interface OfficeEngine {
  apply(action: OfficeAction): void;
  setTheme(t: OfficeTheme): void;
  setReduced(v: boolean): void;
  setView(v: OfficeView): void;
  setPaused(v: boolean): void;
  setSpeed(v: 1 | 2): void;
  /** Follow one session: agents not in `ids` are drawn faded and keep working. null or [] shows everyone. */
  setFocus(ids: string[] | null): void;
  /** The heavy lock: the holding session's agents glow in `color`, the waiting sessions' agents are dimmed. */
  setHeavy(o: { holder: string[]; color: string; waiting: string[] } | null): void;
  /** Live sessions: agent id -> what its session works on. These agents stay busy while their session is live. */
  setHeld(o: Record<string, string> | null): void;
  /** Session tags under agents' names: agent id -> the tags' texts (on.tags reports where they go). null: none. */
  setTags(o: Record<string, string[]> | null): void;
  /** Open an agent's card (null closes it). */
  select(id: string | null): void;
  /** An agent's status now and what it does (its speech bubble), for its card. */
  agentInfo(id: string): { status: OfficeStatus; act: string | null; state: string } | null;
  /** Reset view (fit false: the default angle; on a phone a readable zoom) or Fit (the whole floor). */
  resetView(fit: boolean): void;
  resize(): void;
  /** Answer a Demo ask (Approve or a reply). */
  finish(id: string, reply?: string): boolean;
  readonly state: OfficeState;
  needs(): OfficeNeed[];
  /** Stops the loop, removes listeners and canvases, and frees the WebGL resources. */
  destroy(): void;
  /** Internals for the headless tests. */
  readonly test: Record<string, any>;
}

export function createOfficeEngine(opts: OfficeOptions): OfficeEngine {
  return create(opts) as OfficeEngine;
}

export { DEMO_PLAN, meLabel, planFromRoster, type OfficePlan, type OfficeStatus, type RosterDepartment } from './plan.js';
export { agentSessions, eventToOffice, pendingAsks, roleWords, sessionHolds, sessionTags, sessionWorkers, type FeedLine, type OfficeAction, type OfficeEvent, type Roster } from './live.js';
