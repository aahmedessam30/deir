import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { checkCommand, decideToolCall } from '@deir/core';

const bash = (command: string) => decideToolCall({ tool_name: 'Bash', tool_input: { command } });

describe('guard: shell commands', () => {
  const blocked: [string, RegExp][] = [
    ['git push origin main', /protected branch .*main and master/],
    ['git push origin HEAD:master', /protected branch/],
    ['git push --force origin deir/x', /force push/],
    ['git push -f origin deir/x', /force push/],
    ['git push origin +deir/x', /force push/],
    ['git push --no-verify origin deir/x', /no-verify/],
    ['git commit -nm "wip"', /no-verify/],
    ['git config core.hooksPath /dev/null', /hooksPath/],
    ['wrangler deploy', /deploy/],
    ['terraform apply -auto-approve', /deploy/],
    ['npx skills@1.11.0 add vercel-labs/agent-skills', /installing a skill/],
    ['claude plugin install superpowers@claude-plugins-official', /installing a skill/],
    ['deir approval decide ap-123abc approve', /human decision/],
    ['node packages/cli/dist/main.js approval decide ap-123abc approve', /human decision/],
    ['"C:/Program Files/nodejs/node.exe" "C:/deir/main.js" approval decide ap-1 reject', /human decision/],
    ['deir cap lock', /re-locking/],
    ['cat .env', /\.env/],
    ['type .env.production', /\.env/],
    ['claude --dangerously-skip-permissions', /permission/],
    ['echo x >> .deir/approvals.jsonl', /approvals log/],
    ['rm ~/.deir/ledger.jsonl', /approvals log/],
    ['cp x .deir/capabilities.lock.json', /approvals log/],
    ['echo {} > .claude/settings.local.json', /hook settings/],
    ['deir project sync off', /sync with the server off or on/],
    ['deir project sync --org northwind off willow-studio', /sync with the server off or on/],
  ];
  it('blocks protected pushes, skipped hooks, deploys, installs, human decisions, secrets and log writes, in Bash and PowerShell', () => {
    for (const [cmd, why] of blocked) {
      assert.match(bash(cmd) ?? '', why, cmd);
      assert.match(decideToolCall({ tool_name: 'PowerShell', tool_input: { command: cmd } }) ?? '', why, `PowerShell: ${cmd}`);
    }
  });

  const allowed = [
    'git status',
    'git push origin deir/contact-form',
    'git push origin develop',
    'gh pr merge 12 --squash',
    'git push -u origin deir/contact-form',
    'git merge-base main HEAD',
    'git commit -m "feat: add form"',
    'npm test',
    'php artisan test',
    'cat .env.example',
    'deir handoff --feature x --from ptah --to maat',
    'deir approval request --kind G1 --feature x --title spec',
    'deir approval list --pending',
    'deir cap verify',
    'deir project sync --json',
    'deir project sync willow-studio',
  ];
  it('allows everyday git, tests, feature branches and the agent side of approvals', () => {
    for (const cmd of allowed) assert.equal(checkCommand(cmd), null, cmd);
  });
});

describe('guard: file and connector tools', () => {
  it('blocks reading .env and writing approvals, ledger, lock, overrides and hook settings; allows the rest', () => {
    assert.ok(decideToolCall({ tool_name: 'Read', tool_input: { file_path: '/repo/.env' } }));
    for (const fp of [
      '/repo/.deir/approvals.jsonl', 'C:\\Users\\a\\.deir\\ledger.jsonl', '/repo/.deir/capabilities.lock.json',
      '/repo/.deir/capabilities.yaml', '/repo/.claude/settings.local.json', '/repo/.deir/githooks/pre-push',
    ]) {
      assert.ok(decideToolCall({ tool_name: 'Write', tool_input: { file_path: fp } }), fp);
      assert.ok(decideToolCall({ tool_name: 'Edit', tool_input: { file_path: fp } }), fp);
    }
    for (const [tool, fp] of [['Read', '/repo/.env.example'], ['Read', '/repo/.deir/approvals.jsonl'], ['Write', '/repo/.deir/features/x/spec.md']]) {
      assert.equal(decideToolCall({ tool_name: tool!, tool_input: { file_path: fp } }), null, `${tool} ${fp}`);
    }
  });

  it('blocks connector tools that send, post or pay, and allows reads', () => {
    assert.match(decideToolCall({ tool_name: 'mcp__slack__slack_send_message', tool_input: {} }) ?? '', /agents only draft/);
    assert.match(decideToolCall({ tool_name: 'mcp__Gmail__sendMessage', tool_input: {} }) ?? '', /agents only draft/);
    assert.match(decideToolCall({ tool_name: 'mcp__stripe__create_payment', tool_input: {} }) ?? '', /agents only draft/);
    assert.equal(decideToolCall({ tool_name: 'mcp__slack__slack_read_channel', tool_input: {} }), null);
    assert.equal(decideToolCall({ tool_name: 'mcp__github__get_issue', tool_input: {} }), null);
  });
});
