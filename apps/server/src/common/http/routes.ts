// Every API route, as "METHOD /path" patterns (":name" is one path segment): the shell reads which ones are
// open or public from here, and the route tests check that this list and the controllers agree and that
// every route has a test. A new route is added here and in its controller.

/** Routes that need no session or token: the health check (every mode). */
export const OPEN_ROUTES: readonly string[] = ['GET /api/health'];

/** Server mode: routes that work before signing in (the shell checks the Origin of writes, not a session). */
export const PUBLIC_ROUTES: readonly string[] = [
  'GET /api/auth/status',
  'POST /api/auth/setup',
  'POST /api/auth/login',
  'POST /api/auth/logout',
  'POST /api/auth/forgot',
  'POST /api/auth/reset',
  'POST /api/auth/invite',
  'POST /api/auth/join',
];

/**
 * Server mode: the routes a linked laptop calls with its device token (Authorization: Bearer deir_dt_...).
 * No session cookie is accepted on them and no Origin is checked; a device token is refused everywhere else.
 */
export const DEVICE_ROUTES: readonly string[] = [
  'POST /api/devices/rotate',
  'POST /api/devices/unlink',
  'POST /api/devices/heartbeat',
  'GET /api/sync/projects',
  'POST /api/sync/push',
  'GET /api/sync/pull',
  'GET /api/sync/stream',
];

/** Server mode: trading a one-time link code for a device token (the code is the credential, in the body). */
export const LINK_CODE_ROUTES: readonly string[] = ['POST /api/devices/link'];

/** Every API route. */
export const API_ROUTES: readonly string[] = [
  ...OPEN_ROUTES,
  ...PUBLIC_ROUTES,
  ...DEVICE_ROUTES,
  ...LINK_CODE_ROUTES,
  // The HTTP shell, settings and profile
  'GET /api/auth/me',
  'GET /api/preferences',
  'POST /api/preferences',
  'POST /api/preferences/language',
  'GET /api/profile/name',
  'POST /api/profile/name',
  'GET /api/settings',
  'GET /api/settings/runtimes',
  'GET /api/templates',
  // A project's staff (the project page's Add and department switches)
  'POST /api/companies/:org/projects/:project/staff',
  'POST /api/projects/:project/staff',
  // An organization's own departments and custom agents (the Team page)
  'POST /api/companies/:org/departments',
  'DELETE /api/companies/:org/departments/:id',
  'GET /api/companies/:org/agents',
  'POST /api/companies/:org/agents',
  'POST /api/companies/:org/agents/write',
  'GET /api/companies/:org/agents/:role/file',
  'PUT /api/companies/:org/agents/:role/ai',
  'DELETE /api/companies/:org/agents/:role',
  'POST /api/companies/:org/staff',
  // Projects whose agent files or skills are behind (the Updates page)
  'GET /api/updates',
  'POST /api/updates/apply',
  'POST /api/updates/both',
  // Organizations, projects and adding a project
  'GET /api/stacks',
  'GET /api/projects',
  'POST /api/projects',
  'GET /api/workspace',
  'GET /api/companies',
  'GET /api/companies/:org',
  'POST /api/companies',
  'GET /api/project-setup/options',
  'POST /api/projects/validate-path',
  'GET /api/stacks/detect',
  'GET /api/project-setup/staff',
  'GET /api/project-setup/id-taken',
  // The screens' views and one project's routes (both scopes)
  'GET /api/home',
  'GET /api/activity',
  'GET /api/companies/:org/overview',
  'GET /api/companies/:org/projects/:project',
  'GET /api/projects/:project',
  'GET /api/companies/:org/projects/:project/overview',
  'GET /api/projects/:project/overview',
  'GET /api/companies/:org/projects/:project/features/:feature/graph',
  'GET /api/projects/:project/features/:feature/graph',
  'POST /api/companies/:org/projects/:project/flows',
  'POST /api/projects/:project/flows',
  'POST /api/companies/:org/projects/:project/features/:feature/preview',
  'POST /api/projects/:project/features/:feature/preview',
  // The Features page: every item, one item, its one approval of criteria and plan, a criterion, more rounds
  'GET /api/features',
  'GET /api/companies/:org/projects/:project/features/:feature',
  'GET /api/projects/:project/features/:feature',
  'POST /api/companies/:org/projects/:project/features/:feature/approve',
  'POST /api/projects/:project/features/:feature/approve',
  'POST /api/companies/:org/projects/:project/features/:feature/criteria',
  'POST /api/projects/:project/features/:feature/criteria',
  'POST /api/companies/:org/projects/:project/features/:feature/resume',
  'POST /api/projects/:project/features/:feature/resume',
  'POST /api/companies/:org/projects/:project/features/:feature/kind',
  'POST /api/projects/:project/features/:feature/kind',
  // Approvals and notices
  'GET /api/approvals',
  'GET /api/notices',
  'POST /api/approvals/:id/decide',
  // Budgets
  'GET /api/budget',
  'GET /api/budget/overview',
  'PUT /api/companies/:org/budget',
  'PUT /api/companies/:org/projects/:project/budget',
  'PUT /api/projects/:project/budget',
  'DELETE /api/companies/:org/projects/:project/budget',
  'DELETE /api/projects/:project/budget',
  'GET /api/companies/:org/projects/:project/features/:feature/cost',
  'GET /api/projects/:project/features/:feature/cost',
  'PUT /api/companies/:org/projects/:project/features/:feature/budget',
  'PUT /api/projects/:project/features/:feature/budget',
  // Skills and capabilities
  'GET /api/skills',
  'GET /api/skills/discovery',
  'POST /api/skills/discover',
  'POST /api/skills/proposals/:id/accept',
  'POST /api/skills/proposals/:id/reject',
  'POST /api/skills/sources',
  'DELETE /api/skills/sources',
  'GET /api/companies/:org/projects/:project/capabilities',
  'GET /api/projects/:project/capabilities',
  'POST /api/companies/:org/projects/:project/capabilities/:cap/swap',
  'POST /api/projects/:project/capabilities/:cap/swap',
  'POST /api/companies/:org/projects/:project/capabilities/:cap/skills',
  'POST /api/projects/:project/capabilities/:cap/skills',
  'GET /api/companies/:org/projects/:project/skills',
  'GET /api/projects/:project/skills',
  'POST /api/companies/:org/projects/:project/skills/install',
  'POST /api/projects/:project/skills/install',
  'GET /api/companies/:org/projects/:project/skills/install/:job',
  'GET /api/projects/:project/skills/install/:job',
  'POST /api/companies/:org/projects/:project/skills/decline',
  'POST /api/projects/:project/skills/decline',
  'POST /api/companies/:org/projects/:project/optional-skills/:cap',
  'POST /api/projects/:project/optional-skills/:cap',
  // The Office screen, the sessions board and the heavy lock
  'GET /api/office',
  'GET /api/companies/:org/projects/:project/sessions',
  'GET /api/projects/:project/sessions',
  'POST /api/companies/:org/projects/:project/sessions/:feature/cleanup',
  'POST /api/projects/:project/sessions/:feature/cleanup',
  'POST /api/companies/:org/projects/:project/heavy/release',
  'POST /api/projects/:project/heavy/release',
  // Communications
  'GET /api/communications',
  'GET /api/communications/threads/:id',
  // The signed-in person's account, and members
  'GET /api/me/profile',
  'PATCH /api/me/profile',
  'POST /api/me/password',
  'GET /api/me/sessions',
  'DELETE /api/me/sessions/:id',
  'DELETE /api/me/sessions',
  'GET /api/companies/:org/members',
  'POST /api/companies/:org/members',
  'DELETE /api/companies/:org/members/:userId',
  'GET /api/companies/:org/projects/:project/members',
  'GET /api/projects/:project/members',
  'POST /api/companies/:org/projects/:project/members',
  'POST /api/projects/:project/members',
  'DELETE /api/companies/:org/projects/:project/members/:userId',
  'DELETE /api/projects/:project/members/:userId',
  // Invites (server mode) and reset links made by the workspace owner
  'GET /api/companies/:org/invites',
  'POST /api/companies/:org/invites',
  'DELETE /api/companies/:org/invites/:id',
  'POST /api/users/:userId/reset-link',
  // Linked laptops: on the server, link codes and the Devices list; on the laptop, its own link
  'POST /api/devices/link-codes',
  'GET /api/devices',
  'DELETE /api/devices/:id',
  'GET /api/server-link',
  'POST /api/server-link',
  'DELETE /api/server-link',
  'GET /api/devices/online',
  // Push notifications (server mode): this person's subscriptions and a test
  'GET /api/push',
  'POST /api/push/subscriptions',
  'POST /api/push/unsubscribe',
  'POST /api/push/test',
  // Opening the office on a phone: the owner's /share page, and pairing on the share listener
  'GET /api/share',
  'POST /api/share/pairing-code',
  'POST /api/share/stop',
  'DELETE /api/share/phones/:id',
  'POST /api/share/phones/:id/test',
  'POST /api/share/pair',
  'GET /api/sync/status',
  'POST /api/companies/:org/projects/:project/sync',
  'POST /api/projects/:project/sync',
  // The header search
  'GET /api/search',
  // The event stream (the pages and /assets/ are answered by pages.ts, before any route)
  'GET /api/events',
];

interface Compiled {
  method: string;
  re: RegExp;
  literal: boolean;
}

function compile(route: string): Compiled {
  const [method = 'GET', path = '/'] = route.split(' ');
  const re = new RegExp(`^${path.split('/').map((seg) => (seg.startsWith(':') ? '[^/]+' : seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('/')}$`);
  return { method, re, literal: !path.includes(':') };
}

/** A set of route patterns that answers whether a request is one of them. */
export class RouteSet {
  readonly #routes: Compiled[];
  constructor(routes: readonly string[]) {
    this.#routes = routes.map(compile);
  }

  has(method: string | undefined, url: string | undefined): boolean {
    const m = (method ?? 'GET').toUpperCase();
    const pathname = (url ?? '/').split('?')[0] ?? '/';
    // HEAD is answered like GET (Express does the same).
    return this.#routes.some((r) => (r.method === m || (m === 'HEAD' && r.method === 'GET')) && r.re.test(pathname));
  }
}

export const API = new RouteSet(API_ROUTES);
export const OPEN = new RouteSet(OPEN_ROUTES);
export const PUBLIC = new RouteSet(PUBLIC_ROUTES);
export const DEVICE = new RouteSet(DEVICE_ROUTES);
export const LINK_CODE = new RouteSet(LINK_CODE_ROUTES);

/** True when this request is one of the API routes. */
export function isApiRoute(method: string | undefined, url: string | undefined): boolean {
  return API.has(method, url);
}
