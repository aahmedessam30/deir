// deir budget, deir githooks install, deir githook <name> (run by git), deir office.
import { askNameOnce } from './prefs.js';
import {
  budgetProblems, budgetReport, builtPagesSpend, checkBudget, companyExists, deirHome, describeBudget, ensureLocalCert, featureLimit, findAgent, findProjectEntry, hasFeature, installGitHooks, loadCompany, portInUse,
  loadContext, orgOf, parseBudgetPolicy, privacyCheck, privacyLines, prePushCheck, preMergeCommitCheck, projectBudget, repriceOldSpend, RepriceError, scopesOfProject, setCompanyBudget, setFeatureBudget, setProjectBudget, spendByFeature, tryLoadContext, workingFeature,
  type BudgetPolicy, type FeatureSpend, type ProjectContext, type ScopeStatus,
} from '@deir/core';
import { localToken } from '@deir/server';
import { activeDomain, openBrowser, readOfficeConfig } from './service.js';
import { err, isAgentSession, out, outJson, parse, readStdin, UsageError } from '../args.js';
import { cliInvocation, deirInstallDir, planSync, renderInto, syncProject, updateProject } from '../render.js';

function scopeLine(name: string, st: ScopeStatus): string {
  const caps = [st.monthlyLimitUsd !== null ? `$${st.monthlyLimitUsd}/month` : '', st.dailyLimitUsd !== null ? `$${st.dailyLimitUsd}/day` : ''].filter(Boolean);
  return `${name}: $${st.spentTodayUsd.toFixed(2)} today, $${st.spentMonthUsd.toFixed(2)} this month; budget ${caps.length ? `limited (${caps.join(', ')} with approved raises)` : describeBudget(st.policy)}`;
}

/** A budget from flags: "unlimited", or --monthly <usd> [--daily <usd>]; --agent-daily/--agent-monthly add per-agent caps. */
function policyFromFlags(a: { positionals: string[]; str(n: string): string | undefined }): BudgetPolicy {
  const raw: Record<string, unknown> = {};
  const word = a.positionals[1];
  if (word === 'unlimited') raw.mode = 'unlimited';
  else if (word === 'limited' || a.str('monthly')) {
    raw.mode = 'limited';
    raw.monthly_usd = a.str('monthly');
    if (a.str('daily')) raw.daily_usd = a.str('daily');
  } else throw new UsageError('usage: deir budget set unlimited | limited --monthly <usd> [--daily <usd>]  (--org <id> [--project <id>]) [--agent-daily <usd>] [--agent-monthly <usd>]');
  const perAgent: Record<string, unknown> = {};
  if (a.str('agent-daily')) perAgent.daily_usd = a.str('agent-daily');
  if (a.str('agent-monthly')) perAgent.monthly_usd = a.str('agent-monthly');
  if (Object.keys(perAgent).length) raw.per_agent = perAgent;
  const problems = budgetProblems(raw);
  if (problems.length) throw new UsageError(problems.join('; '));
  return parseBudgetPolicy(raw).policy;
}

/** "feature checkout: $4.10 in all; limit $10 with approved raises". */
function featureLine(root: string, slug: string, spend: FeatureSpend | undefined): string {
  const limit = featureLimit(root, slug);
  return `feature ${slug}: $${(spend?.usd ?? 0).toFixed(2)} in all; ${limit ? `limit $${limit.limitUsd} with approved raises` : 'unlimited'}`;
}

/** deir budget --feature <slug> [--json]: one feature's cost in all, by agent and by day. */
function featureReport(ctx: ProjectContext, slug: string, json: boolean): number {
  const { root } = ctx.project;
  if (!hasFeature(root, slug)) throw new UsageError(`no feature "${slug}"`);
  const spend = spendByFeature(ctx.home, ctx.company.id, ctx.project.id).features.get(slug);
  const pages = builtPagesSpend(ctx.home, ctx.company.id, ctx.project, slug);
  if (json) {
    outJson({ feature: slug, usd: 0, input_tokens: 0, output_tokens: 0, agents: [], days: [], ...spend, limit_usd: featureLimit(root, slug)?.limitUsd ?? null, built_pages: pages });
    return 0;
  }
  out(featureLine(root, slug, spend));
  for (const a of spend?.agents ?? []) out(`  ${findAgent(ctx.company, a.agent)?.name ?? a.agent}: $${a.usd.toFixed(2)}`);
  if (pages) out(`  built pages against the design (the critic, after the build started): $${pages.usd.toFixed(4)}, ${pages.input_tokens} tokens in, ${pages.output_tokens} out`);
  for (const d of spend?.days ?? []) out(`  ${d.day}: $${d.usd.toFixed(2)}`);
  return 0;
}

/** deir budget reprice [--dry-run] [--json]: correct, once, the spend recorded at the old prices (a human at a terminal only, but for a dry run). */
function repriceCommand(home: string, dryRun: boolean, json: boolean): number {
  if (!dryRun && isAgentSession()) {
    err('deir budget reprice changes recorded costs; run it from your own terminal (an agent may run it with --dry-run).');
    return 3;
  }
  let r;
  try {
    r = repriceOldSpend(home, { dryRun });
  } catch (e) {
    if (!(e instanceof RepriceError)) throw e;
    err(`deir budget reprice: ${e.message}`);
    return 1;
  }
  if (json) {
    outJson({ dry_run: dryRun, ...r });
    return 0;
  }
  if (r.done_before) {
    out(`the old costs were already corrected on ${r.done_before.slice(0, 10)}; nothing to do`);
    return 0;
  }
  out(`${dryRun ? 'would correct' : 'corrected'} ${r.rows_changed} costs recorded before ${r.since?.slice(0, 16).replace('T', ' ') ?? 'the price fix'}`);
  out(`in all: $${r.before_usd.toFixed(2)} before, $${r.after_usd.toFixed(2)} after`);
  if (r.rows_kept) out(`${r.rows_kept} kept as recorded ($${r.kept_usd.toFixed(2)}): their transcripts are gone or do not match`);
  if (dryRun) out('nothing was changed; run it again without --dry-run to correct them');
  return 0;
}

/**
 * deir budget [--json]: today's and this month's spend, and the budgets ("unlimited" unless capped).
 * deir budget --feature <slug>: what one feature of this project cost.
 * deir budget set ...: set an organization's, a project's or a feature's budget (a human at a terminal only).
 */
export function budgetCommand(argv: string[]): number {
  const a = parse(argv, {
    json: { type: 'boolean' }, org: { type: 'string' }, project: { type: 'string' }, monthly: { type: 'string' }, daily: { type: 'string' },
    'agent-daily': { type: 'string' }, 'agent-monthly': { type: 'string' }, clear: { type: 'boolean' },
    feature: { type: 'string' }, max: { type: 'string' }, 'dry-run': { type: 'boolean' },
  });
  const home = deirHome();
  if (a.positionals[0] === 'reprice') return repriceCommand(home, a.bool('dry-run'), a.bool('json'));
  if (a.positionals[0] === 'set') {
    if (isAgentSession()) {
      err('deir budget set is the human\'s decision; run it from your own terminal.');
      return 3;
    }
    const ctx = tryLoadContext();
    const feature = a.str('feature');
    if (feature) {
      if (!ctx) throw new UsageError('run deir budget set --feature inside the project');
      if (!hasFeature(ctx.project.root, feature)) throw new UsageError(`no feature "${feature}"`);
      const word = a.positionals[1];
      const max = Number(a.str('max'));
      if (word !== 'unlimited' && !(word === 'limited' && Number.isFinite(max) && max > 0)) throw new UsageError('usage: deir budget set --feature <slug> unlimited | limited --max <usd>');
      setFeatureBudget(ctx.project.root, feature, word === 'limited' ? max : undefined);
      out(`feature ${feature}: ${word === 'limited' ? `limit $${max} in all` : 'unlimited'}`);
      return 0;
    }
    const projectId = a.str('project');
    // The scope: --org; else the current project's (null when it is standalone); else, for --project,
    // wherever that project is registered.
    let org: string | null | undefined = a.str('org') ?? (ctx ? orgOf(ctx.company) : undefined);
    if (org === undefined && projectId) {
      const scopes = scopesOfProject(projectId, home);
      if (scopes.length > 1) throw new UsageError(`${projectId} is registered in several places (${scopes.map((s) => s ?? 'standalone').join(', ')}); add --org <id>`);
      if (scopes.length === 1) org = scopes[0] ?? null;
    }
    if (org === undefined || (org !== null && !companyExists(org, home))) throw new UsageError('--org <id> is required outside a project');
    if (projectId) {
      const label = org ? `${org}/${projectId}` : `${projectId} (standalone)`;
      if (!findProjectEntry(org, projectId, home)) throw new UsageError(`no project ${label}`);
      if (a.bool('clear')) {
        setProjectBudget(org, projectId, undefined, home);
        out(`${label}: budget cleared from the registry (project.yaml's budget applies, else unlimited)`);
        return 0;
      }
      const policy = policyFromFlags(a);
      setProjectBudget(org, projectId, policy, home);
      out(`${label}: budget ${describeBudget(policy)}`);
      return 0;
    }
    if (org === null) throw new UsageError('a standalone project has no organization budget; set its own with --project <id>');
    const policy = policyFromFlags(a);
    setCompanyBudget(org, policy, home);
    out(`${org}: budget ${describeBudget(policy)}`);
    return 0;
  }
  if (a.positionals.length) throw new UsageError('usage: deir budget [--feature <slug>] [--json] | deir budget set ... | deir budget reprice [--dry-run]');
  const rows = budgetReport(home);
  const ctx = tryLoadContext();
  const slug = a.str('feature');
  if (slug) {
    if (!ctx) throw new UsageError('run deir budget --feature inside the project');
    return featureReport(ctx, slug, a.bool('json'));
  }
  const active = ctx ? workingFeature(ctx.project.root, process.cwd()) : undefined;
  const check = ctx ? checkBudget(home, ctx.company, ctx.project, undefined, active) : null;
  const byFeature = ctx ? spendByFeature(home, ctx.company.id, ctx.project.id) : null;
  if (a.bool('json')) {
    outJson({
      today: rows,
      ...(byFeature ? { features: Object.fromEntries(byFeature.features), unlinked_usd: byFeature.unlinked_usd } : {}),
      ...(ctx && check ? { organization: ctx.company.standalone ? null : { id: ctx.company.id, budget: ctx.company.budget }, project: { id: ctx.project.id, budget: projectBudget(home, ctx.company, ctx.project) }, check } : {}),
    });
    return check && !check.ok ? 1 : 0;
  }
  out(...(rows.length ? rows.map((r) => `${r.company || '(standalone)'}/${r.project}/${r.agent}: $${r.usd.toFixed(2)}, ${r.tokens} tokens`) : ['no spend recorded today']));
  if (ctx && check) {
    if (ctx.company.standalone) out('standalone project: no organization budget', scopeLine(`project ${ctx.project.id}`, check.project));
    else out(scopeLine(`organization ${ctx.company.id}`, check.organization), scopeLine(`project ${ctx.project.id}`, check.project));
    if (active) out(featureLine(ctx.project.root, active, byFeature?.features.get(active)));
    if (byFeature && byFeature.unlinked_usd >= 0.005) out(`not linked to a feature: $${byFeature.unlinked_usd.toFixed(2)} in all`);
    const caps = { ...(ctx.company.budget.per_agent ?? {}), ...(projectBudget(home, ctx.company, ctx.project).per_agent ?? {}) };
    if (caps.daily_usd !== undefined || caps.monthly_usd !== undefined) out(`per agent: ${describeBudget({ mode: 'unlimited', per_agent: caps }).replace(/^unlimited; /, '')}`);
    if (ctx.company.budgetLegacy || ctx.project.budgetLegacy) {
      out('note: old per_*_daily_* budget keys were found and are no longer read; budgets are unlimited unless set with mode: limited.');
    }
    if (!check.ok) out(`HARD STOP: ${check.reason}. Approve the pending "budget" raise in the conversation.`);
  } else if (!ctx) {
    const orgs = new Set(rows.map((r) => r.company));
    for (const org of orgs) if (org && companyExists(org, home)) out(`organization ${org}: budget ${describeBudget(loadCompany(org, home).budget)}`);
  }
  return check && !check.ok ? 1 : 0;
}

/** deir githooks install [--force] */
export function githooksCommand(argv: string[]): number {
  const a = parse(argv, { force: { type: 'boolean' } });
  if (a.positionals[0] !== 'install') throw new UsageError('usage: deir githooks install [--force]');
  const r = installGitHooks(loadContext().project.root, cliInvocation(), { force: a.bool('force') });
  out(r.message);
  return r.installed ? 0 : 1;
}

const DEIR_PATHS = () => [{ label: 'the Deir install on this machine', dir: deirInstallDir() }];

/** deir privacy check [--all] [--json]: what a commit would put in git that belongs to this machine only. */
export function privacyCommand(argv: string[]): number {
  const a = parse(argv, { all: { type: 'boolean' }, json: { type: 'boolean' } });
  if (a.positionals[0] !== 'check') throw new UsageError('usage: deir privacy check [--all] [--json]');
  const found = privacyCheck(loadContext().project.root, { all: a.bool('all'), extraPaths: DEIR_PATHS() });
  if (a.bool('json')) outJson({ ok: !found.length, findings: found });
  else if (!found.length) out(`nothing of this machine in the ${a.bool('all') ? 'tracked' : 'staged'} files`);
  else out(...privacyLines(found));
  return found.length ? 1 : 0;
}

/** deir githook pre-commit|pre-push|pre-merge-commit: called by git through .deir/githooks. */
export async function githookCommand(argv: string[]): Promise<number> {
  const hook = argv[0];
  const ctx = tryLoadContext();
  if (!ctx) return 0;
  if (hook === 'pre-commit') {
    const found = privacyCheck(ctx.project.root, { extraPaths: DEIR_PATHS() });
    if (!found.length) return 0;
    err(
      ...privacyLines(found),
      'deir: commit refused. These belong to this machine only.',
    );
    return 1;
  }
  let r;
  if (hook === 'pre-push') r = prePushCheck(ctx.project, await readStdin());
  else if (hook === 'pre-merge-commit') r = preMergeCommitCheck(ctx.project);
  else throw new UsageError('usage: deir githook pre-commit|pre-push|pre-merge-commit');
  if (r.lines.length) err(...r.lines);
  if (!r.ok) err('deir: refused. Finish the Definition of Done ("deir gate --feature <slug>" shows what is missing).');
  return r.ok ? 0 : 1;
}

/**
 * deir office [--mode local|server] [--host <addr>] [--port <n>] [--trust-proxy] [--origin <url>] [--no-open] [--localhost]:
 * serve until interrupted. In local mode, when the background office ("deir service install") already
 * answers on the port, it only opens the browser there.
 */
export async function officeCommand(argv: string[]): Promise<number> {
  const a = parse(argv, {
    port: { type: 'string' }, mode: { type: 'string' }, host: { type: 'string' }, 'trust-proxy': { type: 'boolean' }, origin: { type: 'string' },
    service: { type: 'boolean' }, 'no-open': { type: 'boolean' }, open: { type: 'boolean' }, 'fresh-token': { type: 'boolean' },
    localhost: { type: 'boolean' },
  });
  const home = deirHome();
  if (!a.bool('service') && (a.str('mode') ?? 'local') === 'local') await askNameOnce(home);
  const config = readOfficeConfig(home);
  const port = a.str('port') ? Number(a.str('port')) : process.env.DEIR_OFFICE_PORT ? Number(process.env.DEIR_OFFICE_PORT) : (config.port ?? 4417);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new UsageError('--port must be a number from 0 to 65535');
  const mode = a.str('mode') ?? process.env.DEIR_OFFICE_MODE ?? 'local';
  if (mode !== 'local' && mode !== 'server') throw new UsageError('--mode must be local or server');
  const host = a.str('host') ?? process.env.DEIR_OFFICE_HOST ?? '127.0.0.1';
  const origins = [...a.list('origin'), ...(process.env.DEIR_OFFICE_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean)];
  const service = a.bool('service');
  // Open the browser when a person runs it (not under the service, not with --no-open, not in CI or an agent).
  const wantOpen = !service && !a.bool('no-open') && (a.bool('open') || (process.stdout.isTTY === true && !isAgentSession()));
  const domain = activeDomain(config);
  if (config.domain && !domain && !service) err(`deir: ${config.domain} is set but the hosts file does not send it to this machine yet ("deir service domain" shows the line); using deir.localhost.`);
  if (mode === 'local' && !service && port !== 0 && (await portInUse(port))) {
    const token = localToken(home);
    // --localhost: the plain http link even when a domain is set (each host name signs in on its own).
    const secure = domain && !a.bool('localhost') ? `https://${domain}${(config.https_port ?? 4418) === 443 ? '' : `:${config.https_port ?? 4418}`}/` : null;
    const base = secure ?? `http://deir.localhost:${port}/`;
    out(`The office already runs on 127.0.0.1:${port}${a.str('port') ? '' : ' (the background office, or another "deir office")'}.`, `Open (signs this browser in once): ${base}?token=${token}`, `Bookmark: ${base}`);
    if (wantOpen) openBrowser(`${base}?token=${token}`);
    return 0;
  }
  let httpsOpt: { port: number; key: string; cert: string } | undefined;
  if (mode === 'local' && config.domain) {
    // https is served as soon as a domain is set; the links use it once the hosts entry exists.
    try {
      const cert = ensureLocalCert(home, config.domain);
      httpsOpt = { port: config.https_port ?? 4418, key: cert.key, cert: cert.cert };
    } catch (e) {
      err(`deir: not serving https://${config.domain}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  // Loaded here, not at the top: the hooks run this CLI too and must not load the server.
  const { startServer } = await import('@deir/server');
  const office = await startServer({
    home,
    port,
    host,
    mode,
    trustProxy: a.bool('trust-proxy') || process.env.DEIR_TRUST_PROXY === '1',
    ...(origins.length ? { allowedOrigins: origins } : {}),
    ...(a.bool('fresh-token') ? { freshToken: true } : {}),
    ...(domain && mode === 'local' ? { publicHost: domain } : {}),
    ...(config.domain && mode === 'local' ? { extraHosts: [config.domain] } : {}),
    ...(httpsOpt ? { https: httpsOpt } : {}),
    log: (line) => out(line),
    projectUpdates: { plan: (ctx, o) => planSync(ctx, o), apply: (root, o) => updateProject(root, home, o), renderInto },
    onProjectChanged: (root) => {
      try {
        syncProject(loadContext(root, home), { githooks: false });
      } catch (e) {
        err(`deir: could not render the agents of ${root}: ${e instanceof Error ? e.message : String(e)}`);
      }
    },
  });
  if (office.mode === 'local') {
    out(
      `Deir office (local mode) on 127.0.0.1:${office.port}${office.httpsUrl ? ` and ${office.httpsUrl}` : ''}`,
      `Open once in each browser (signs it in, then the token leaves the address bar): ${office.browserUrl ?? office.url}`,
      `Bookmark: ${office.homeUrl ?? ''}${office.httpsUrl ? `   (also http://deir.localhost:${office.port}/)` : ''}`,
      service ? 'Running as the background office.' : 'Press Ctrl+C to stop. To keep it running in the background: deir service install',
    );
    if (wantOpen) openBrowser(office.browserUrl ?? office.url);
  } else {
    out(`Deir office (server mode) on ${host}:${office.port}: ${office.url}`);
    if (office.setupUrl) out('No account exists yet. Open this one-time link to create the owner account:', office.setupUrl);
    if (host !== '127.0.0.1' && host !== 'localhost' && host !== '::1') out('Serve it behind https (a reverse proxy with --trust-proxy) so the session cookie is marked Secure.');
    out('Press Ctrl+C to stop.');
  }
  await new Promise<void>((resolve) => {
    const stop = () => {
      void office.close().then(resolve);
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  });
  return 0;
}
