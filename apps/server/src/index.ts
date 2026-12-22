// @deir/server: the Deir server (NestJS on SQLite): the dashboard's API, its pages and the event stream.
export { createServerApp, startServer, type ServerApp, type ServerAppOptions } from './server.js';
export { Database, databaseFile, homeDb, migrate, MIGRATIONS, type Migration, type Row } from '@deir/core';
export { AppError, ConflictError, ForbiddenError, NotFoundError, RateLimitedError, UnauthorizedError, ValidationError } from './common/errors/app-error.js';
export { ErrorFilter, type ErrorBody } from './common/errors/error.filter.js';
export { API, API_ROUTES, DEVICE_ROUTES, isApiRoute, LINK_CODE_ROUTES, PUBLIC_ROUTES, RouteSet } from './common/http/routes.js';
export { startLinkRotation } from './modules/devices/link-rotation.js';
export { LINK_LIMIT } from './modules/devices/devices.controller.js';
export { defaultWebDir, SPA_CSP } from './common/http/pages.js';
export { localToken, newToken, type OfficeMode, type RunningOffice, type StartOptions } from './start-options.js';
export { HttpError } from './common/errors/http-error.js';
export { OFFICE_RECENT, OFFICE_WINDOWS, officeStatuses, statusesOf, SUBAGENT_MAX_MS, subagentBusyRoles, type OfficeAgentStatus } from './modules/office/office-status.js';
