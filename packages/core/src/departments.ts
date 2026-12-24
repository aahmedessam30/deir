// The departments an organization adds to its template's: DEIR_HOME/companies/<org>/departments.yaml. Each has
// an English and an Arabic name, a colour (its office room's too) and an icon. Only people add, change or
// remove one (the Team page); custom agents join it through the department line of their file.
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { CUSTOM_DEPARTMENT } from './agent-file.js';
import { companyExists, loadCompany } from './company.js';
import { type OrgDepartment, readOrgDepartments } from './org-departments.js';
import { homePaths } from './paths.js';
import { DEPARTMENT_COLOURS, DEPARTMENT_ICONS, type Department } from './types.js';
import { readText, writeText } from './util/fs.js';

/** What the Team page's form sends. No id: a new department. */
export interface DepartmentInput {
  id?: string;
  name: string;
  name_ar: string;
  colour: string;
  icon: string;
}

/** Ids a new department cannot take: the group of agents with no department, and the office's lead rooms. */
const RESERVED = [CUSTOM_DEPARTMENT, 'leadership', 'lead', 'you'];

function idFrom(name: string): string {
  return name.toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '');
}

function oneLine(value: string, what: string): string {
  const s = value.trim();
  if (!s) throw new Error(`the ${what} is required`);
  if (s.length > 40 || /[\r\n]/.test(s)) throw new Error(`the ${what} must be one line of at most 40 characters`);
  return s;
}

function save(org: string, home: string, change: (list: OrgDepartment[]) => OrgDepartment[]): void {
  const dir = homePaths(home).company(org);
  const file = path.join(dir, 'departments.yaml');
  const doc = YAML.parseDocument(fs.existsSync(file) ? readText(file) : '');
  doc.set('departments', doc.createNode(change(readOrgDepartments(dir))));
  writeText(file, doc.toString({ lineWidth: 0 }));
}

/** Add a department to an organization, or change one it added. Returns it as saved. */
export function saveDepartment(org: string, input: DepartmentInput, home: string): OrgDepartment {
  if (!companyExists(org, home)) throw new Error(`unknown organization "${org}"`);
  const name = oneLine(input.name, 'English name');
  const name_ar = oneLine(input.name_ar, 'Arabic name');
  const colour = DEPARTMENT_COLOURS.find((c) => c === input.colour);
  const icon = DEPARTMENT_ICONS.find((i) => i === input.icon);
  if (!colour) throw new Error(`the colour must be one of ${DEPARTMENT_COLOURS.join(', ')}`);
  if (!icon) throw new Error(`the icon must be one of ${DEPARTMENT_ICONS.join(', ')}`);
  const all = loadCompany(org, home).departments;
  const id = input.id ?? idFrom(name);
  if (input.id && !all.some((d) => d.id === id && d.custom)) throw new Error(`no department "${id}" that this organization added`);
  if (!/^[a-z][a-z0-9-]{1,39}$/.test(id)) throw new Error('the English name must start with a letter (A-Z) and have at least two');
  if (!input.id && (RESERVED.includes(id) || all.some((d) => d.id === id))) throw new Error(`there is already a department "${id}"`);
  const same = (a: string, b: string | undefined) => a.toLowerCase() === b?.toLowerCase();
  const taken = all.find((d) => d.id !== id && (same(name, d.name) || same(name_ar, d.name_ar)));
  if (taken) throw new Error(`there is already a department named "${taken.name}"`);
  const saved: OrgDepartment = { id, name, name_ar, colour, icon };
  save(org, home, (list) => (input.id ? list.map((d) => (d.id === id ? saved : d)) : [...list, saved]));
  return saved;
}

/** Remove a department the organization added, once no agent is in it. */
export function removeDepartment(org: string, id: string, home: string): void {
  if (!companyExists(org, home)) throw new Error(`unknown organization "${org}"`);
  const dep = loadCompany(org, home).departments.find((d) => d.id === id && d.custom);
  if (!dep) throw new Error(`no department "${id}" that this organization added`);
  if (dep.agents.length) throw new Error(`"${dep.name}" still has agents (${dep.agents.map((a) => a.name).join(', ')}): move or remove them first`);
  save(org, home, (list) => list.filter((d) => d.id !== id));
}

/** A department's own fields, as the dashboard draws it. */
export function departmentView(d: Department): Omit<Department, 'agents'> {
  const { agents: _, ...view } = d;
  return view;
}
