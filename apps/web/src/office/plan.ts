// The office floor plan from a project's roster: the departments and agents the office API returns become a
// floor config (layout.ts: FloorConfig), and the layout engine places the rooms, desks and corridors.
//   planFromRoster  the floor of a real project;
//   DEMO_PLAN       the prototype's people (deir-design/office-page) on a floor built the same way, for Demo.
// Room names, roles and the owner's label stay in English here; the renderer translates them where it draws.
import { t } from '../lib/i18n.js';
import { departmentName } from '../lib/department-name.js';
import { DEPARTMENT_PALETTE, LEAD_DEPARTMENTS, ROLE_ATTR } from './floor-config.js';
import { layoutOffice, type DepartmentConfig, type FloorConfig } from './layout.js';
import type { FigureAttr, OfficePlan, OfficeStatus } from './types.js';

export type { Corridor, Desk, FigureAttr, FloorKind, OfficePlan, OfficeStatus, OwnerPlace, PlanAgent, PlanDecor, PlanRoom, Point } from './types.js';
export { OFF_SUFFIX, deskGrid, layoutOffice, roomSize, rowCounts, type AgentConfig, type DepartmentConfig, type FloorConfig } from './layout.js';
export { ROLE_ATTR } from './floor-config.js';

/** One department as the office API gives it. */
export interface RosterDepartment {
  id: string;
  name: string;
  /** A department the organization added: its Arabic name and its room's colour. */
  name_ar?: string;
  colour?: string;
  custom?: boolean;
  agents: { id: string; name: string; role?: string; status: OfficeStatus; enabled?: boolean; attr?: FigureAttr | null }[];
}

/**
 * The floor config of a roster: Leadership at the top beside your office, every other department in the
 * company's order in the grid; each agent on for the project (the API's flag, else anyone not off) gets a
 * desk; a department with nobody on is a closed room; a built-in department with nobody at all is left out (the
 * organization's own keeps its closed room until its first agent).
 */
export function configFromRoster(departments: RosterDepartment[], meName = 'You'): FloorConfig {
  const depts: DepartmentConfig[] = departments
    .filter((d) => d.agents.length || d.custom)
    .map((d) => ({
      id: d.id,
      name: d.name_ar ? departmentName(d) : d.name,
      ...(d.colour && DEPARTMENT_PALETTE[d.colour] ? { style: DEPARTMENT_PALETTE[d.colour]! } : {}),
      agents: d.agents.map((a) => ({ id: a.id, name: a.name, role: a.role ?? a.id, status: a.status, on: a.enabled ?? a.status !== 'off', attr: a.attr ?? ROLE_ATTR[a.id] ?? null })),
    }));
  const lead = LEAD_DEPARTMENTS.map((id) => depts.find((d) => d.id.toLowerCase() === id)).find(Boolean) ?? null;
  return { meName, lead, teams: depts.filter((d) => d !== lead) };
}

/** A floor for a project's departments (see configFromRoster and layoutOffice). */
export function planFromRoster(departments: RosterDepartment[], meName = 'You'): OfficePlan {
  return layoutOffice(configFromRoster(departments, meName));
}

/** The Demo floor: the prototype's people and statuses (Operations off), on a floor built like a real one. */
export const DEMO_PLAN: OfficePlan = planFromRoster(
  ([
    ['leadership', 'Leadership', [['horus', 'Horus', 'Chief of staff', 'working', 'falcon']]],
    ['product', 'Product', [['thoth', 'Thoth', 'Researcher', 'working', 'scroll'], ['isis', 'Isis', 'Product', 'working']]],
    ['design', 'Design', [['khepri', 'Khepri', 'UI designer', 'working'], ['bastet', 'Bastet', 'Design critic', 'idle']]],
    ['engineering', 'Engineering', [['imhotep', 'Imhotep', 'Architect', 'working', 'plans'], ['ptah', 'Ptah', 'Backend', 'working'],
      ['neith', 'Neith', 'Frontend', 'working'], ['khnum', 'Khnum', 'Mobile', 'idle'], ['maat', 'Maat', 'Reviewer', 'idle', 'feather'], ['seshat', 'Seshat', 'Docs', 'idle']]],
    ['quality', 'Quality & Operations', [['anubis', 'Anubis', 'QA', 'idle', 'darkNemes'],
      ['sekhmet', 'Sekhmet', 'Security', 'working', 'sunDisk'], ['shu', 'Shu', 'DevOps', 'working']]],
    ['marketing', 'Marketing', [['hapi', 'Hapi', 'Marketing, per release', 'idle']]],
    ['operations', 'Operations', [['khonsu', 'Khonsu', 'Finance', 'off'], ['bes', 'Bes', 'HR', 'off']]],
  ] as [string, string, [string, string, string, OfficeStatus, FigureAttr?][]][]).map(([id, name, people]) => ({
    id, name, agents: people.map(([pid, pname, role, status, attr]) => ({ id: pid, name: pname, role, status, attr: attr ?? null })),
  })),
  'Sam (you)',
);

/** The owner's label: "Sam (you)" from "Sam Carter"; "You" when there is no real name (local mode). In the current language. */
export function meLabel(name: string | null | undefined): string {
  const first = (name ?? '').trim().split(/\s+/)[0] ?? '';
  return first && !/^local$/i.test(first) ? t('{name} (you)', { name: first }) : t('You');
}
