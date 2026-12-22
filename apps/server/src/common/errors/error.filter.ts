// The one place errors become HTTP answers: { "error": { "code", "message", "details"? } }.
// AppError (HttpError too): its status, code and details, and Retry-After for a rate limit.
// Nest's own HttpException: its status. Anything else: 500 internal_error with a request id in details;
// the stack goes to the log, never to the client.
import crypto from 'node:crypto';
import type { ServerResponse } from 'node:http';
import { Catch, HttpException, type ArgumentsHost, type ExceptionFilter } from '@nestjs/common';
import { AppError } from './app-error.js';
import { codeOf, HttpError } from './http-error.js';

/** The JSON body of an error answer. */
export interface ErrorBody {
  error: {
    /** snake_case, noun then problem (not_found, wrong_credentials); the dashboard keys its text by it. */
    code: string;
    message: string;
    /** More about the case; a 500 has its request_id here (the id of the log line with the cause). */
    details?: Record<string, unknown>;
  };
}

/** An error body. */
export function errorBody(code: string, message: string, details?: Record<string, unknown>): ErrorBody {
  return { error: { code, message, ...(details ? { details } : {}) } };
}

@Catch()
export class ErrorFilter implements ExceptionFilter {
  constructor(private readonly log: (line: string) => void = (line) => console.error(line)) {}

  catch(e: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<ServerResponse>();
    const [status, body] = this.toAnswer(e);
    if (res.headersSent) {
      res.end();
      return;
    }
    res.statusCode = status;
    if (e instanceof HttpError && e.retryAfter) res.setHeader('retry-after', String(e.retryAfter));
    res.setHeader('content-type', 'application/json; charset=utf-8');
    res.end(JSON.stringify(body));
  }

  toAnswer(e: unknown): [number, ErrorBody] {
    if (e instanceof AppError) return [e.status, errorBody(e.code, e.message, e.details)];
    if (e instanceof HttpException) {
      const status = e.getStatus();
      return [status, errorBody(codeOf(status), status === 404 ? 'not found' : e.message)];
    }
    const requestId = crypto.randomUUID();
    this.log(`deir server: internal error ${requestId}: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
    return [500, errorBody('internal_error', 'something went wrong on the server', { request_id: requestId })];
  }
}
