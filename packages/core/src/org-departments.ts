// Reads an organization's own departments (departments.yaml in its folder); see departments.ts for changing them.
import path from 'node:path';
import { DEPARTMENT_COLOURS, DEPARTMENT_ICONS, type Department } from './types.js';
import { asArray, asRecord, asString } from './util/coerce.js';
import { readYaml } from './util/fs.js';

export type OrgDepartment = Required<Pick<Department, 'id' | 'name' | 'name_ar' | 'colour' | 'icon'>>;

/** The departments a scope's folder adds, in file order. After a hand edit: no id, no entry; an unknown colour or icon is the first one. */
export function readOrgDepartments(dir: string): OrgDepartment[] {
  const out: OrgDepartment[] = [];
  for (const v of asArray(asRecord(readYaml(path.join(dir, 'departments.yaml'), {})).departments)) {
    const d = asRecord(v);
    const id = asString(d.id);
    if (!/^[a-z][a-z0-9-]{1,39}$/.test(id) || out.some((x) => x.id === id)) continue;
    const name = asString(d.name, id);
    out.push({
      id,
      name,
      name_ar: asString(d.name_ar, name),
      colour: DEPARTMENT_COLOURS.find((c) => c === d.colour) ?? DEPARTMENT_COLOURS[0],
      icon: DEPARTMENT_ICONS.find((i) => i === d.icon) ?? DEPARTMENT_ICONS[0],
    });
  }
  return out;
}
