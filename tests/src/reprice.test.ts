// The one-time correction of costs recorded before the price fix: older rows are priced again from their
// transcripts, newer rows and rows with no transcript stay, and it runs once, from a person's terminal.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { homeDb, readLedger } from '@deir/core';
import { deir, sandbox, type Sandbox } from './helpers.js';

const M = 1_000_000;
const line = (id: string, usage: Record<string, number>) => `${JSON.stringify({ type: 'assistant', message: { id, model: 'claude-opus-5-6', usage } })}\n`;

describe('correcting the costs recorded at the old prices', () => {
  let sb: Sandbox;
  const usd = () => readLedger(sb.deirHome).map((e) => [e.agent, e.usd]);

  before(() => {
    sb = sandbox();
    const db = homeDb(sb.deirHome);
    const fixed = db.get<{ applied_at: string }>('SELECT applied_at FROM schema_migrations WHERE version = 10')!.applied_at;
    const earlier = new Date(Date.parse(fixed) - 3_600_000).toISOString();
    const later = new Date(Date.parse(fixed) + 60_000).toISOString();
    // Horus's transcript: two messages at $24 each, the first recorded before the fix and the second after it.
    const dir = path.join(sb.dir, 'transcripts');
    const subagents = path.join(dir, 'sess-1', 'subagents');
    fs.mkdirSync(subagents, { recursive: true });
    const main = path.join(dir, 'sess-1.jsonl');
    fs.writeFileSync(main, line('m1', { input_tokens: M, output_tokens: M }) + line('m2', { input_tokens: M, output_tokens: M }));
    // A reviewer's transcript: $4.
    const reviewer = path.join(subagents, 'agent-a1.jsonl');
    fs.writeFileSync(reviewer, line('r1', { input_tokens: M }));
    fs.writeFileSync(path.join(subagents, 'agent-a1.meta.json'), JSON.stringify({ agentType: 'code-reviewer' }));
    const add = (at: string, agent: string, cost: number, session = 'sess-1') =>
      db.run('INSERT INTO ledger_entries (day, at, company, project, agent, usd, input_tokens, output_tokens, source, session) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', at.slice(0, 10), at, 'northwind', 'shop', agent, cost, 2 * M, 2 * M, 'claude-code-transcript', session);
    add(earlier, 'chief-of-staff', 40); // m1 is $24, recorded as $40
    add(later, 'chief-of-staff', 24); // m2, already right
    add(earlier, 'code-reviewer', 9); // $4, recorded as $9
    add(earlier, 'code-reviewer', 7, 'sess-gone'); // its transcript is gone
    db.run('INSERT INTO transcript_cursors (key, transcript, lines, updated_at) VALUES (?, ?, ?, ?), (?, ?, ?, ?)', 'k1', main, 2, later, 'k2', reviewer, 1, later);
  });
  after(() => sb.cleanup());

  it('shows the change first, makes it only from a person\'s terminal, and once', () => {
    const dry = deir(sb, ['budget', 'reprice', '--dry-run'], { cwd: sb.dir });
    assert.equal(dry.status, 0, dry.stderr);
    assert.match(dry.stdout, /would correct 2 costs[\s\S]*\$80\.00 before, \$59\.00 after[\s\S]*1 kept as recorded \(\$7\.00\)/);
    assert.deepEqual(usd(), [['chief-of-staff', 40], ['chief-of-staff', 24], ['code-reviewer', 9], ['code-reviewer', 7]], 'a dry run changes nothing');

    const agent = deir(sb, ['budget', 'reprice'], { cwd: sb.dir, env: { CLAUDECODE: '1' } });
    assert.equal(agent.status, 3);
    assert.match(agent.stderr, /your own terminal/);

    assert.equal(deir(sb, ['budget', 'reprice'], { cwd: sb.dir }).status, 0);
    assert.deepEqual(usd(), [['chief-of-staff', 24], ['chief-of-staff', 24], ['code-reviewer', 4], ['code-reviewer', 7]]);
    assert.match(deir(sb, ['budget', 'reprice'], { cwd: sb.dir }).stdout, /already corrected/);
    assert.deepEqual(usd(), [['chief-of-staff', 24], ['chief-of-staff', 24], ['code-reviewer', 4], ['code-reviewer', 7]]);
  });
});
