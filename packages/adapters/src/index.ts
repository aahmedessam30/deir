// @deir/adapters: render a company's agents for Claude Code, Codex and AGENTS.md tools.
import fs from 'node:fs';
import path from 'node:path';
import type { RuntimeId } from '@deir/core';
import { applyWrites, mergeHookSettingsFile, removeStale, type FileChange, type WriteClash } from './apply.js';
import { claudeCodeAdapter } from './claude-code.js';
import { codexAdapter, genericAdapter } from './agents-md.js';
import type { Adapter, FileWrite, RenderContext } from './types.js';

export * from './types.js';
export * from './apply.js';
export * from './content.js';
export { agentFile, claudeCodeAdapter, CLAUDE_HOOK_EVENTS } from './claude-code.js';
export { codexAdapter, genericAdapter } from './agents-md.js';

/** Every adapter, by runtime id. */
export const ADAPTERS: Record<RuntimeId, Adapter> = {
  'claude-code': claudeCodeAdapter,
  codex: codexAdapter,
  generic: genericAdapter,
};

/** What a render wrote. */
export interface RenderReport {
  written: string[];
  removed: string[];
  /** Files the repo already had under Deir's names: Deir wrote "deir-<name>" instead (or nothing). */
  clashes: WriteClash[];
  settings?: string;
}

const SETTINGS = '.claude/settings.local.json';

/** What renderRuntimes would change in the repo now, without writing anything. */
export function planRuntimes(ctx: RenderContext, runtimes: RuntimeId[]): FileChange[] {
  const root = ctx.project.root;
  const changes: FileChange[] = [];
  const kept = applyWrites(root, runtimes.flatMap((id) => ADAPTERS[id].render(ctx)), [], changes);
  changes.push(...removeStale(root, kept, true).map((p) => ({ path: p, kind: 'remove' as const })));
  const settings = runtimes.includes('claude-code') ? ADAPTERS['claude-code'].hookSettings?.(ctx) : undefined;
  const file = path.join(root, SETTINGS);
  const exists = fs.existsSync(file);
  if (settings && mergeHookSettingsFile(file, settings, true)) changes.push({ path: SETTINGS, kind: exists ? 'update' : 'add' });
  return changes;
}

/**
 * Render the chosen runtimes into the repo: write files, merge Claude Code hooks into
 * .claude/settings.local.json (user settings kept), and remove stale generated files.
 */
export function renderRuntimes(ctx: RenderContext, runtimes: RuntimeId[]): RenderReport {
  const root = ctx.project.root;
  const writes: FileWrite[] = [];
  for (const id of runtimes) writes.push(...ADAPTERS[id].render(ctx));
  const clashes: WriteClash[] = [];
  const written = applyWrites(root, writes, clashes);
  const report: RenderReport = { written, removed: removeStale(root, written), clashes };
  for (const id of runtimes) {
    const settings = ADAPTERS[id].hookSettings?.(ctx);
    if (settings && id === 'claude-code') {
      const file = path.join(root, SETTINGS);
      mergeHookSettingsFile(file, settings);
      report.settings = SETTINGS;
    }
  }
  return report;
}
