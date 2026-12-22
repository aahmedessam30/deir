import { AppError } from './app-error.js';

const CODES: Record<number, string> = { 400: 'bad_request', 401: 'not_signed_in', 403: 'forbidden', 404: 'not_found', 409: 'conflict', 429: 'rate_limited' };

/**
 * An error with a status and a message. `code` defaults to the status's (bad_request, forbidden, not_found
 * ...); pass one where the dashboard tells the case apart. `details`: more about it (stacks/detect sends
 * the path check). `retryAfter`: the seconds of a rate limit (the Retry-After header).
 */
export class HttpError extends AppError {
  constructor(status: 400 | 401 | 403 | 404 | 409 | 429, message: string, readonly retryAfter?: number, details?: Record<string, unknown>, code?: string) {
    super(status, code ?? codeOf(status), message, details);
  }
}

/** The code of an error that has none of its own. */
export function codeOf(status: number): string {
  return CODES[status] ?? (status >= 500 ? 'internal_error' : 'http_error');
}

/** The message of anything thrown. */
export function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
