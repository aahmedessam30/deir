// deir workspace import <file.yaml>: create or update organizations and projects in DEIR_HOME from a
// workspace file. Keep a real workspace file outside any public repo (see docs/workspace.example.yaml).
import { deirHome, importWorkspace, loadWorkspaceFile } from '@deir/core';
import { out, outJson, parse, UsageError } from '../args.js';

/** deir workspace import <file> [--json] */
export function workspaceCommand(argv: string[]): number {
  const [sub, ...rest] = argv;
  if (sub !== 'import') throw new UsageError('usage: deir workspace import <file.yaml> [--json]');
  const a = parse(rest, { json: { type: 'boolean' } });
  const file = a.positionals[0];
  if (!file) throw new UsageError('usage: deir workspace import <file.yaml> [--json]');
  const report = importWorkspace(loadWorkspaceFile(file), deirHome());
  if (a.bool('json')) {
    outJson(report);
    return 0;
  }
  for (const o of report.organizations) {
    out(`${o.id}: ${o.change}`);
    for (const p of report.projects.filter((x) => x.org === o.id)) out(`  ${p.id} (${p.status}): ${p.change}, ${p.state}`);
  }
  const standalone = report.projects.filter((x) => x.org === null);
  if (standalone.length) {
    out('standalone projects (no organization):');
    for (const p of standalone) out(`  ${p.id} (${p.status}): ${p.change}, ${p.state}`);
  }
  const notCloned = report.projects.filter((p) => p.state === 'not cloned yet' || p.state === 'path not found').length;
  const notInit = report.projects.filter((p) => p.state === 'cloned, not initialized').length;
  if (notCloned) out(`${notCloned} project(s) have no local clone yet; clone them, set repo.path, and import again.`);
  if (notInit) out(`${notInit} project(s) are cloned but not set up; run "deir init --company <org> --project <id>" in each (no --company for a standalone one).`);
  return 0;
}
