// URL builders for the app's routes (the routes themselves are in src/routes.tsx). Use these instead of
// writing paths by hand so a route can move in one place.

const e = encodeURIComponent;

export const paths = {
  home: () => '/',
  approvals: () => '/approvals',
  features: () => '/features',
  /** One item on the Features page: /features/<org>/<project>/<slug>, or /features/<project>/<slug> standalone. */
  featurePage: (org: string | null, project: string, feature: string) => (org ? `/features/${e(org)}/${e(project)}/${e(feature)}` : `/features/${e(project)}/${e(feature)}`),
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
  /** A project of an organization, or a standalone project (org null). */
  project: (org: string | null, project: string) => (org ? `/orgs/${e(org)}/projects/${e(project)}` : `/projects/${e(project)}`),
  feature: (org: string | null, project: string, feature: string) => `${paths.project(org, project)}/features/${e(feature)}`,
  login: () => '/login',
  setup: () => '/setup',
  forgot: () => '/forgot',
  reset: () => '/reset',
  join: () => '/join',
};
