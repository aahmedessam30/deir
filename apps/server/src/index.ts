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
export { OFFICE_RECENT, OFFICE_WINDOWS, officeStatuses, sessionBusyRoles, statusesOf, type OfficeAgentStatus } from './modules/office/office-status.js';
export { BACKOFF_FIRST_MS, BACKOFF_MAX_MS, CYCLE_MS, startSyncRunner, SyncRunner, syncState, type CycleResult, type RunnerOptions, type SyncState } from './modules/sync/sync.runner.js';
export { CALL_TIMEOUT_MS, HttpSyncTransport, TransportError, type SyncTransport } from './modules/sync/transport.js';
export { MAX_PUSH_ITEMS, syncProjectKey } from './modules/sync/ingest.js';
export { cleanDown } from './modules/sync/down-queue.js';
export { SYNC_LIMIT } from './modules/sync/sync.controller.js';
