// The header search: organizations, projects, features, sessions and agents whose name matches the query,
// grouped by kind and only among what the person may read. A project shared with someone through a project
// role is found (with its features and sessions), but its organization and the organization's agents are not.
// Sessions are the open ones the office shows as tabs, found by their name or their project's, most recent
// first.
import { Controller, Get, Inject, Query } from '@nestjs/common';
import {
  allScopes, can, canProject, hitRateLimit, listCompanies, listFeatures, listProjects, listSessions, LIVE_MS, loadCompany, loadFeature,
  OPEN_WINDOW_MS, rankSearch, SEARCH_ALL_MAX, SEARCH_KINDS, SEARCH_MAX_QUERY, sessionNames, type Principal, type SearchCandidate, type SearchKind,
} from '@deir/core';
import { AppError, RateLimitedError } from '../../common/errors/app-error.js';
import { contextOf, isSynced } from '../../common/views.js';
import { User } from '../../common/http/request.js';
import { SERVER_OPTIONS, type ServerOptions } from '../../server-options.js';

/** Searches allowed per person in the window (a person typing sends one every few keystrokes). */
export const SEARCH_LIMIT = { max: 240, windowMs: 60 * 1000 };

/** One result: what it is, its name, and where it lives (enough for the dashboard to link to it). */
export interface SearchHit {
  kind: SearchKind;
  id: string;
  name: string;
  org: string | null;
  org_name: string | null;
  project?: string;
  project_name?: string;
  feature?: string;
  department?: string;
  /** For an agent: a project of its organization the person may read, where the office shows it. */
  office_project?: string;
  /** For a session: whether it has a name in Claude Code (else `name` is its project's), when it started, and how it is now. */
  named?: boolean;
  started_at?: string;
  status?: 'working' | 'idle';
}

@Controller('api')
export class SearchController {
  constructor(@Inject(SERVER_OPTIONS) private readonly options: ServerOptions) {}

  @Get('search')
  search(@User() user: Principal, @Query('q') raw?: string | string[], @Query('kind') only?: string | string[]): unknown {
    const q = typeof raw === 'string' ? raw.trim() : '';
    if (q.length > SEARCH_MAX_QUERY) throw new AppError(400, 'query_too_long', `the search text is at most ${SEARCH_MAX_QUERY} characters`, { max: SEARCH_MAX_QUERY });
    const kind = SEARCH_KINDS.find((k) => k === only);
    if (only !== undefined && !kind) throw new AppError(400, 'validation_failed', `kind must be one of ${SEARCH_KINDS.join(', ')}`);
    if (!q) return { query: '', groups: [] };
    if (hitRateLimit(`search:${user.id}`, SEARCH_LIMIT.max, SEARCH_LIMIT.windowMs, this.options.home)) throw new RateLimitedError('too many searches; try again in a minute');
    // One kind: its whole list ("Show all"), else the best few of each.
    const groups = kind ? rankSearch(this.candidates(user), q, SEARCH_ALL_MAX).filter((g) => g.kind === kind) : rankSearch(this.candidates(user), q);
    return { query: q, groups };
  }

  /** Everything the person may read, lazily, organization by organization. */
  private *candidates(user: Principal): Generator<SearchCandidate<SearchHit>> {
    const home = this.options.home;
    const orgs = listCompanies(home);
    const now = Date.now();
    const sessions: { at: number; c: SearchCandidate<SearchHit> }[] = [];
    for (const org of allScopes(home, orgs)) {
      const member = org !== null && can(user, 'read', org);
      const projects = listProjects(org, home).filter((p) => canProject(user, 'read', org, p.id));
      if (!member && !projects.length) continue;
      const co = org ? loadCompany(org, home) : null;
      const orgName = co?.name ?? null;
      if (member && co) {
        yield { kind: 'org', texts: [co.name, org], item: { kind: 'org', id: org!, name: co.name, org, org_name: co.name } };
        const where = projects[0]?.id;
        for (const d of co.departments) {
          for (const a of d.agents) {
            yield {
              kind: 'agent',
              texts: [a.name, a.role, d.name, ...(d.name_ar ? [d.name_ar] : [])],
              item: { kind: 'agent', id: a.role, name: a.name, org, org_name: co.name, department: d.name, ...(where ? { office_project: where } : {}) },
            };
          }
        }
      }
      for (const p of projects) {
        yield { kind: 'project', texts: [p.name, p.id], item: { kind: 'project', id: p.id, name: p.name, org, org_name: orgName, project: p.id, project_name: p.name } };
        const root = isSynced(home, org, p, this.options.mode === 'server') ? undefined : contextOf(home, p)?.project.root;
        if (!root) continue;
        for (const slug of listFeatures(root)) {
          let title = slug;
          try {
            title = loadFeature(root, slug).title || slug;
          } catch {
            // an unreadable feature file is still found by its slug
          }
          yield {
            kind: 'feature',
            texts: [title, slug],
            item: { kind: 'feature', id: slug, name: title, org, org_name: orgName, project: p.id, project_name: p.name, feature: slug },
          };
        }
        const named = sessionNames(root);
        for (const s of listSessions(root)) {
          const at = Date.parse(s.last_at) || 0;
          if (s.ended_at || now - at > OPEN_WINDOW_MS) continue;
          const name = named.get(s.id);
          sessions.push({
            at,
            c: {
              kind: 'session',
              // A match on the project ranks all its sessions alike, so the most recent comes first.
              texts: [name ?? '', p.name, p.id],
              item: {
                kind: 'session', id: s.id, name: name ?? p.name, org, org_name: orgName, project: p.id, project_name: p.name,
                named: !!name, started_at: s.started_at, status: now - at < LIVE_MS ? 'working' : 'idle',
              },
            },
          });
        }
      }
    }
    // Most recently active first, across projects (rankSearch keeps this order among equal matches).
    yield* sessions.sort((a, b) => b.at - a.at).map((x) => x.c);
  }
}
