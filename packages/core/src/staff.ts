// Who works on a project: the staffed roles (project.yaml agents) and departments switched on or off for
// it (project.yaml departments). Changed by "deir staff", the project page's Staffing card, or the human
// saying so in chat ("شغّل الماركتنج على المشروع ده"): all human decisions, never an agent's.
import { loadProject, saveProject } from './project.js';
import { allAgents } from './company.js';
import { eventStore } from './events.js';
import type { Company, Project } from './types.js';

/** Switch a department on (true), off (false) or back to the default (null) for one project. */
export function setProjectDepartment(root: string, department: string, on: boolean | null, actor = 'human'): Project {
  const p = loadProject(root);
  const deps = { ...(p.departments ?? {}) };
  if (on === null) delete deps[department];
  else deps[department] = on;
  const next = { ...p, departments: deps };
  if (!Object.keys(deps).length) delete (next as Partial<Project>).departments;
  saveProject(next);
  eventStore(root).append({ type: 'project.staff_changed', actor, data: { department, on } });
  return loadProject(root);
}

/** Staff or unstaff one role on a project (the project then has an explicit agents list). */
/** The chief of staff leads every project: it is never taken off one. */
export const LEAD_ROLE = 'chief-of-staff';

/**
 * Core agents every project relies on (research, QA, docs). Taking one off a project disables it there; the
 * dashboard says Disable and Restore for them, Remove and Add for the others. Either way the agent stays in the
 * roster and can come back.
 */
export const CORE_ROLES: readonly string[] = ['researcher', 'qa-tester', 'tech-writer'];

export function setProjectRole(root: string, company: Company, role: string, on: boolean, actor = 'human'): Project {
  const p = loadProject(root);
  if (!allAgents(company).some((a) => a.role === role)) throw new Error(`no role "${role}" in the roster`);
  if (!on && role === LEAD_ROLE) throw new Error('the chief of staff leads every project and cannot be removed');
  const current = new Set(p.agents ?? allAgents(company).filter((a) => a.enabled && !a.perRelease).map((a) => a.role));
  if (on) current.add(role);
  else current.delete(role);
  saveProject({ ...p, agents: [...current] });
  eventStore(root).append({ type: 'project.staff_changed', actor, data: { role, on } });
  return loadProject(root);
}

/** Department ids and the words people use for them (English and Egyptian Arabic). */
const DEPARTMENT_WORDS: Record<string, string[]> = {
  marketing: ['marketing', 'ماركتنج', 'الماركتنج', 'ماركيتنج', 'الماركيتنج', 'تسويق', 'التسويق'],
  design: ['design team', 'الديزاين', 'التصميم'],
  // Before operations, whose word its name holds.
  quality: ['quality & operations', 'quality and operations', 'الجودة والتشغيل'],
  operations: ['operations', 'العمليات', 'الأوبريشنز'],
  product: ['product team', 'البرودكت'],
};

const ON_WORDS = /(?:^|\s)(?:enable|turn on|switch on|start|activate|شغّل|شغل|شغلي|فعّل|فعل|ابدأ|دخّل|دخل|ضيف|ضيّف)(?:\s|$)/i;
const OFF_WORDS = /(?:^|\s)(?:disable|turn off|switch off|stop|deactivate|اقفل|قفّل|قفل|وقّف|وقف|شيل|الغي|ألغي)(?:\s|$)/i;

/**
 * A request to switch a department on or off for this project, in the human's own words: "شغّل
 * الماركتنج على المشروع ده", "enable marketing", "اقفل الماركتنج". Null when the message asks no such thing.
 * Questions ("should we enable marketing?", "نشغل الماركتنج؟") are not requests.
 */
export function parseStaffIntent(text: string): { department: string; on: boolean } | null {
  const t = ` ${text.replace(/[،,.!]/g, ' ').replace(/\s+/g, ' ').trim()} `;
  if (/[?؟]/.test(text) || t.length > 160) return null;
  for (const [dep, words] of Object.entries(DEPARTMENT_WORDS)) {
    if (!words.some((w) => t.toLowerCase().includes(` ${w.toLowerCase()} `) || t.toLowerCase().includes(` ${w.toLowerCase()}`))) continue;
    const on = ON_WORDS.test(t);
    const off = OFF_WORDS.test(t);
    if (on === off) return null;
    return { department: dep, on };
  }
  return null;
}
