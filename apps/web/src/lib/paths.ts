// URL builders for the app's routes (the routes themselves are in src/routes.tsx). Use these instead of
// writing paths by hand so a route can move in one place.

const e = encodeURIComponent;

export const paths = {
  home: () => '/',
  approvals: () => '/approvals',
  /** The Work page, filtered to a kind, an organization or a project (a standalone project has org null). */
  work: (filter: { kind?: string; org?: string | null; project?: string } = {}) => {
    const q = new URLSearchParams();
    if (filter.kind) q.set('kind', filter.kind);
    if (filter.org !== undefined) q.set('org', filter.org ?? '-');
    if (filter.project) q.set('project', `${filter.org ?? '-'}/${filter.project}`);
    const s = q.toString();
    return s ? `/work?${s}` : '/work';
  },
  /** One item on the Work page: /work/<org>/<project>/<slug>, or /work/<project>/<slug> standalone. */
  workItem: (org: string | null, project: string, item: string) => (org ? `/work/${e(org)}/${e(project)}/${e(item)}` : `/work/${e(project)}/${e(item)}`),
  communications: (thread?: string) => (thread ? `/communications/${e(thread)}` : '/communications'),
  office: () => '/office',
  budget: () => '/budget',
  skills: () => '/skills',
  updates: () => '/updates',
  team: (org?: string) => (org ? `/team?org=${e(org)}` : '/team'),
  members: (org?: string) => (org ? `/members?org=${e(org)}` : '/members'),
  settings: () => '/settings',
  profile: () => '/profile',
  addOrganization: () => '/orgs/new',
  addProject: (org?: string) => (org ? `/projects/new?org=${e(org)}` : '/projects/new'),
  org: (org: string) => `/orgs/${e(org)}`,
  /** An organization's Work tab: the Work list with the organization fixed. */
  orgWork: (org: string) => `/orgs/${e(org)}/work`,
  /** A project of an organization, or a standalone project (org null). */
  project: (org: string | null, project: string) => (org ? `/orgs/${e(org)}/projects/${e(project)}` : `/projects/${e(project)}`),
  feature: (org: string | null, project: string, feature: string) => `${paths.project(org, project)}/features/${e(feature)}`,
  login: () => '/login',
  setup: () => '/setup',
  forgot: () => '/forgot',
  reset: () => '/reset',
  join: () => '/join',
};
