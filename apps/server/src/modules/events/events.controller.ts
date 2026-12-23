// GET /api/events: a Server-Sent Events stream of every new event of the projects the person can read.
// "ready" first (with how many projects are watched), then one "deir" event per event store entry, with
// its organization and project. The stores are read every pollMs; the projects are listed again each time,
// so a project added while the stream is open shows up. On a server, the events linked laptops sync come
// too, for the synced projects the person can read.
import type { ServerResponse } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { Controller, Get, Inject, Res } from '@nestjs/common';
import { allProjectRoots, allScopes, canProject, eventStore, findProjectEntry, homeDb, listCompanies, loadContext, orgOf, type Principal, type ProjectContext } from '@deir/core';
import { parseSyncKey } from '../sync/down-queue.js';
import { User } from '../../common/http/request.js';
import { SERVER_OPTIONS, type ServerOptions } from '../../server-options.js';

@Controller('api')
export class EventsController {
  constructor(@Inject(SERVER_OPTIONS) private readonly options: ServerOptions) {}

  @Get('events')
  async events(@User() user: Principal, @Res() res: ServerResponse): Promise<void> {
    const { home, pollMs } = this.options;
    const readable = (): ProjectContext[] =>
      allProjectRoots(home, allScopes(home, listCompanies(home)))
        .map(({ entry }) => loadContext(entry.local_path ?? entry.path, home))
        .filter((ctx) => canProject(user, 'read', orgOf(ctx.company), ctx.project.id));
    let open = true;
    res.on('close', () => {
      open = false;
    });
    res.statusCode = 200;
    res.setHeader('content-type', 'text/event-stream');
    res.setHeader('connection', 'keep-alive');
    res.flushHeaders();
    const write = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    const offsets = new Map<string, number>();
    for (const ctx of readable()) offsets.set(ctx.project.root, eventStore(ctx.project.root, home).cursor());
    write('ready', { projects: offsets.size });
    const server = this.options.mode === 'server';
    const db = homeDb(home);
    let syncedAfter = server ? Number(db.get<{ n: number | null }>('SELECT MAX(id) AS n FROM events WHERE device_id IS NOT NULL')?.n ?? 0) : 0;
    while (open) {
      await sleep(pollMs);
      if (!open) break;
      if (server) {
        type SyncedRow = { id: number; project: string; at: string; type: string; actor: string | null; feature: string | null; session: string | null };
        const rows = db.all<SyncedRow & Record<string, never>>('SELECT id, project, at, type, actor, feature, session FROM events WHERE device_id IS NOT NULL AND id > ? ORDER BY id LIMIT 500', syncedAfter) as unknown as SyncedRow[];
        for (const r of rows) {
          syncedAfter = r.id;
          const p = parseSyncKey(r.project);
          if (!findProjectEntry(p.org, p.id, home) || !canProject(user, 'read', p.org, p.id)) continue;
          write('deir', { company: p.org, project: p.id, at: r.at, type: r.type, ...(r.actor ? { actor: r.actor } : {}), ...(r.feature ? { feature: r.feature } : {}), ...(r.session ? { session: r.session } : {}) });
        }
      }
      for (const ctx of readable()) {
        const root = ctx.project.root;
        const store = eventStore(root, home);
        const { events, cursor } = store.after(offsets.get(root) ?? store.cursor());
        offsets.set(root, cursor);
        for (const e of events) write('deir', { company: orgOf(ctx.company), project: ctx.project.id, ...e });
      }
    }
    res.end();
  }
}
