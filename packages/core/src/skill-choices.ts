// What a person chose about skills: per area whose skills to use, and per role the skills it starts with. An
// organization keeps its defaults in company.yaml, a project its own in project.yaml; the project's wins.
import { asRecord, asString, asStringList } from './util/coerce.js';
import { AREA_SKILLS, type AgentDef, type Company, type Project, type AreaSkills } from './types.js';

type Choices = Pick<Project, 'skill_sources' | 'agent_skills'>;

/** Read the choices of a company.yaml or project.yaml. */
export function parseSkillChoices(cfg: Record<string, unknown>): Choices {
  const sources = Object.entries(asRecord(cfg.skill_sources)).filter(([, v]) => (AREA_SKILLS as readonly string[]).includes(asString(v)));
  const agents = Object.entries(asRecord(cfg.agent_skills)).map(([role, v]) => [role, asStringList(v).map((n) => n.trim()).filter(Boolean)] as const).filter(([, v]) => v.length);
  return {
    ...(sources.length ? { skill_sources: Object.fromEntries(sources) as Record<string, AreaSkills> } : {}),
    ...(agents.length ? { agent_skills: Object.fromEntries(agents) } : {}),
  };
}

/** Whose skills an area uses where the project has its own: the project's choice, the organization's, else both. */
export function skillSource(project: Pick<Project, 'skill_sources'>, company: Pick<Company, 'skill_sources'> | null, area: string): AreaSkills {
  return project.skill_sources?.[area] ?? company?.skill_sources?.[area] ?? 'both';
}

/** The areas this project set to Deir's skills only. */
export function catalogOnly(project: Pick<Project, 'skill_sources'>): string[] {
  return Object.entries(project.skill_sources ?? {}).filter(([, v]) => v === 'catalog').map(([area]) => area).sort();
}

/** Read the project's skills and Deir's again in those areas; "both" is written where the organization says otherwise. */
export function backToBoth(project: Pick<Project, 'skill_sources'>, company: Pick<Company, 'skill_sources'>): void {
  const sources = { ...project.skill_sources };
  for (const area of catalogOnly(project)) {
    if ((company.skill_sources?.[area] ?? 'both') === 'both') delete sources[area];
    else sources[area] = 'both';
  }
  if (Object.keys(sources).length) project.skill_sources = sources;
  else delete project.skill_sources;
}

/** The skills a person chose for an agent to start with: for this project, for the organization, or in the agent's own file. */
export function chosenSkills(agent: Pick<AgentDef, 'role' | 'startSkills'>, project: Pick<Project, 'agent_skills'>, company: Pick<Company, 'agent_skills'>): string[] {
  return project.agent_skills?.[agent.role] ?? company.agent_skills?.[agent.role] ?? agent.startSkills ?? [];
}
