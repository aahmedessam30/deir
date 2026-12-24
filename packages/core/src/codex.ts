// Codex as a tool Deir runs agents on: "codex exec", its non-interactive mode, one run per task.
//   the command and its flags   https://learn.chatgpt.com/docs/non-interactive-mode, .../docs/developer-commands
//   the permission profile      https://learn.chatgpt.com/docs/permissions
//   the settings (-c)           https://learn.chatgpt.com/docs/config-file/config-reference
//   the output (--json)         codex-rs/exec/src/exec_events.rs of https://github.com/openai/codex
//   the prices                  https://developers.openai.com/api/docs/pricing
import type { AgentTool, AnswerReader, ToolJob, ToolUsage } from './agent-tools.js';
import { asNumber, asRecord, asString } from './util/coerce.js';

/** USD per million tokens (standard, up to 272,000 input tokens a request). A model without a price has no cost. */
const PRICES: Record<string, { input: number; cached: number; write: number; output: number }> = {
  'gpt-6.3-astra': { input: 8, cached: 0.4, write: 10, output: 40 },
  'gpt-6.2-sol': { input: 2, cached: 0.1, write: 2.5, output: 10 },
  'gpt-6.1-terra': { input: 1, cached: 0.05, write: 1.25, output: 5 },
  'gpt-6-luna': { input: 0.1, cached: 0.01, write: 0.125, output: 0.5 },
};

/** Longer requests cost more, and a run reports only its total: Codex shortens the conversation before this. */
const CONTEXT = 272_000;

/** A TOML string. Single quotes where possible: a double quote cannot pass through a .cmd on Windows. */
const str = (s: string) => (s.includes("'") ? JSON.stringify(s) : `'${s}'`);
const table = (rows: [string, string][]) => `{${rows.map(([k, v]) => `${str(k)}=${str(v)}`).join(',')}}`;

/** What the agent's commands and edits may reach. A denied path wins over everything; a longer path over a shorter one. */
function filesystem(job: ToolJob): string {
  const inside: [string, string][] = [
    ['.', job.write ? 'write' : 'read'],
    // Git's own files, and the settings that decide what runs later outside the sandbox: hooks, agents, Deir's state.
    ...['.git', '.claude', '.codex', '.agents', '.deir', '.mcp.json'].map((p): [string, string] => [p, 'read']),
    ['**/.env', 'deny'],
    ['**/.env.*', 'deny'],
    ['**/*.env', 'deny'],
  ];
  const outside = [...(job.write ? job.writable.map((p): [string, string] => [p, 'write']) : []), ...job.secret.map((p): [string, string] => [p, 'deny'])];
  return `{glob_scan_max_depth=4,${str(':workspace_roots')}=${table(inside)}${outside.map(([p, v]) => `,${str(p)}=${str(v)}`).join('')}}`;
}

function args(job: ToolJob, platform: NodeJS.Platform = process.platform): string[] {
  const settings = [
    // Nobody is there to answer: what the sandbox does not allow fails.
    "approval_policy='never'",
    "default_permissions='deir'",
    `permissions.deir.extends=${str(job.write ? ':workspace' : ':read-only')}`,
    `permissions.deir.filesystem=${filesystem(job)}`,
    'permissions.deir.network.enabled=false',
    // "cached" answers from OpenAI's index: no page is fetched for the agent.
    `web_search=${str(job.web ? 'cached' : 'disabled')}`,
    // No agents of its own, and none of the person's connected apps: both work outside the sandbox.
    'features.multi_agent=false',
    'features.apps=false',
    ...(job.commands ? [] : ['features.shell_tool=false']),
    // Its commands do not see variables named like a key, a secret or a token.
    'shell_environment_policy.ignore_default_excludes=false',
    `model_context_window=${CONTEXT}`,
    ...(job.effort ? [`model_reasoning_effort=${str(job.effort)}`] : []),
    // The person's own settings are not read (below), so the Windows sandbox is named here. The weaker
    // "unelevated" one cannot keep files from being read.
    ...(platform === 'win32' ? ['features.prefer_mxc=true', "windows.sandbox='elevated'"] : []),
  ];
  return [
    'exec', '--json', '--color', 'never', '--ephemeral',
    // The person's MCP servers and command rules can act outside the sandbox: neither is loaded.
    '--ignore-user-config', '--ignore-rules',
    ...(job.git ? [] : ['--skip-git-repo-check']),
    '--model', job.model,
    ...settings.flatMap((s) => ['-c', s]),
    '-',
  ];
}

function reader(): AnswerReader {
  let text = '';
  let usage: ToolUsage | null = null;
  let failed = '';
  let done = false;
  return {
    line(line) {
      let e: Record<string, unknown>;
      try {
        e = asRecord(JSON.parse(line));
      } catch {
        return; // not an event, or one cut off in the middle
      }
      const item = asRecord(e.item);
      if (e.type === 'item.completed' && item.type === 'agent_message') text = asString(item.text);
      else if (e.type === 'error') failed = asString(e.message);
      else if (e.type === 'turn.failed') {
        failed = asString(asRecord(e.error).message, failed || 'the run failed');
        done = false;
      } else if (e.type === 'turn.completed') {
        done = true;
        const u = asRecord(e.usage);
        usage = {
          input_tokens: (usage?.input_tokens ?? 0) + asNumber(u.input_tokens),
          cached_tokens: (usage?.cached_tokens ?? 0) + asNumber(u.cached_input_tokens),
          cache_write_tokens: (usage?.cache_write_tokens ?? 0) + asNumber(u.cache_write_input_tokens),
          output_tokens: (usage?.output_tokens ?? 0) + asNumber(u.output_tokens),
        };
      }
    },
    // An "error" before a finished turn was one Codex got over (it retries a lost connection).
    answer: () => ({ text, usage, ...(done ? {} : { failed }) }),
  };
}

function usd(model: string, u: ToolUsage): number | null {
  const p = Object.hasOwn(PRICES, model) ? PRICES[model] : undefined;
  if (!p) return null;
  // input_tokens counts everything that went in; output_tokens already includes the reasoning.
  const plain = Math.max(0, u.input_tokens - u.cached_tokens - u.cache_write_tokens);
  return (plain * p.input + u.cached_tokens * p.cached + u.cache_write_tokens * p.write + u.output_tokens * p.output) / 1_000_000;
}

export const codex: AgentTool = {
  id: 'codex',
  name: 'Codex',
  source: 'codex-exec',
  signIn: 'codex login',
  env: ['CODEX_HOME', 'CODEX_API_KEY'],
  args,
  reader,
  usd,
  signedOut: (error) => /not logged in|codex login|log in again|sign in again|\b401\b|unauthorized/i.test(error),
};
