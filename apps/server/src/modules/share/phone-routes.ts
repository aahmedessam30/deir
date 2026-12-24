// What a paired phone may reach on the share listener ("deir share"): the dashboard's screens (their reads,
// the header search, member lists, the runtimes, and the event stream), deciding an approval (also the one
// approval of a feature's criteria and plan, which decides the same approvals), switching the
// dashboard's language, installing a project's skills on a branch with a pull request (never in place: the
// route refuses that from a phone), and turning push notifications on and off for itself. Everything else is refused,
// including every route added later until it is listed here: changing what the office runs (skills, staff,
// flows, budgets, sessions, members), the rest of the settings and preferences, reading paths on this
// computer, linking to a server, accounts, and managing the share itself.
import { RouteSet } from '../../common/http/routes.js';

/** The route a phone pairs with: the one-time code is in its body. */
export const PAIR_ROUTES: readonly string[] = ['POST /api/share/pair'];

/** The owner's routes for sharing (the dashboard's /share page on this computer). Never from a phone. */
export const SHARE_OWNER_ROUTES: readonly string[] = ['GET /api/share', 'POST /api/share/pairing-code', 'POST /api/share/stop', 'DELETE /api/share/phones/:id', 'POST /api/share/phones/:id/test'];

/** A phone's own push notifications: its subscription and a test. */
export const PHONE_PUSH_ROUTES: readonly string[] = ['GET /api/push', 'POST /api/push/subscriptions', 'POST /api/push/unsubscribe', 'POST /api/push/test'];

export const PHONE_ROUTES: readonly string[] = [
  'GET /api/auth/status',
  'GET /api/auth/me',
  'GET /api/preferences',
  'POST /api/preferences/language',
  'GET /api/settings/runtimes',
  'GET /api/profile/name',
  'GET /api/templates',
  'GET /api/stacks',
  'GET /api/projects',
  'GET /api/workspace',
  'GET /api/companies',
  'GET /api/companies/:org',
  'GET /api/home',
  'GET /api/activity',
  'GET /api/updates',
  'GET /api/companies/:org/overview',
  'GET /api/companies/:org/projects/:project',
  'GET /api/projects/:project',
  'GET /api/companies/:org/projects/:project/overview',
  'GET /api/projects/:project/overview',
  'GET /api/companies/:org/projects/:project/features/:feature/graph',
  'GET /api/projects/:project/features/:feature/graph',
  'GET /api/approvals',
  'GET /api/notices',
  'POST /api/approvals/:id/decide',
  'GET /api/features',
  'GET /api/companies/:org/projects/:project/features/:feature',
  'GET /api/projects/:project/features/:feature',
  'POST /api/companies/:org/projects/:project/features/:feature/approve',
  'POST /api/projects/:project/features/:feature/approve',
  'GET /api/budget',
  'GET /api/budget/overview',
  'GET /api/companies/:org/projects/:project/features/:feature/cost',
  'GET /api/projects/:project/features/:feature/cost',
  'GET /api/skills',
  'GET /api/companies/:org/projects/:project/capabilities',
  'GET /api/projects/:project/capabilities',
  'GET /api/companies/:org/projects/:project/skills',
  'GET /api/projects/:project/skills',
  'POST /api/companies/:org/projects/:project/skills/install',
  'POST /api/projects/:project/skills/install',
  'GET /api/companies/:org/projects/:project/skills/install/:job',
  'GET /api/projects/:project/skills/install/:job',
  'GET /api/office',
  'GET /api/companies/:org/projects/:project/sessions',
  'GET /api/projects/:project/sessions',
  'GET /api/communications',
  'GET /api/communications/threads/:id',
  'GET /api/search',
  'GET /api/companies/:org/members',
  'GET /api/companies/:org/projects/:project/members',
  'GET /api/projects/:project/members',
  'GET /api/events',
  ...PHONE_PUSH_ROUTES,
];

export const PHONE = new RouteSet(PHONE_ROUTES);
export const PAIR = new RouteSet(PAIR_ROUTES);
