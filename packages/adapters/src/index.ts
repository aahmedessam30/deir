// @deir/adapters: render a company's agents for Claude Code, Codex and AGENTS.md tools.
import path from 'node:path';
import type { RuntimeId } from '@deir/core';
import { applyWrites, mergeHookSettingsFile, removeStale, type WriteClash } from './apply.js';
import { claudeCodeAdapter } from './claude-code.js';
import { codexAdapter, genericAdapter } from './agents-md.js';
import type { Adapter, FileWrite, RenderContext } from './types.js';

export * from './types.js';
export * from './apply.js';
export * from './content.js';
export { claudeCodeAdapter, CLAUDE_HOOK_EVENTS } from './claude-code.js';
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
      const file = path.join(root, '.claude', 'settings.local.json');
      mergeHookSettingsFile(file, settings);
      report.settings = '.claude/settings.local.json';
    }
  }
  return report;
}
