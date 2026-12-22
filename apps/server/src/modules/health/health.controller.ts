// GET /api/health: for Docker and uptime checks. No data beyond "up", the mode and the schema version, and
// no login, so a health check needs no token.
import { Controller, Get, Header, Inject } from '@nestjs/common';
import { Database } from '@deir/core';
import { SERVER_OPTIONS, type ServerOptions } from '../../server-options.js';

@Controller('api/health')
export class HealthController {
  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(SERVER_OPTIONS) private readonly options: ServerOptions,
  ) {}

  @Get()
  @Header('cache-control', 'no-store')
  health(): { status: 'ok'; mode: string; schema: number } {
    const row = this.db.get<{ v: number | null }>('SELECT MAX(version) AS v FROM schema_migrations');
    return { status: 'ok', mode: this.options.mode, schema: Number(row?.v ?? 0) };
  }
}
