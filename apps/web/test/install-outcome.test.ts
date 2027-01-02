// What an install from the dashboard comes to: the message never says "installed" when the work was not saved.
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { installOutcome } from '../src/lib/install-outcome.js';

const job = { mode: 'branch' as const, status: 'done' as const, installed: ['ponytail'], branch: 'deir/skills-1', pushed: true, pr_url: null, compare_url: null };

it('an install is a success only when its skills were saved where the person chose', () => {
  assert.equal(installOutcome({ ...job, pr_url: 'https://github.example/pull/7' }), 'pull-request');
  assert.equal(installOutcome({ ...job, compare_url: 'https://github.example/compare' }), 'pushed');
  assert.equal(installOutcome(job), 'pushed', 'a host with no compare page');
  assert.equal(installOutcome({ ...job, pushed: false }), 'not-pushed');
  assert.equal(installOutcome({ ...job, branch: null, pushed: false }), 'nothing-new');
  assert.equal(installOutcome({ ...job, mode: 'local', branch: null, pushed: false }), 'installed');
  for (const mode of ['branch', 'local'] as const) assert.equal(installOutcome({ ...job, mode, status: 'failed' }), 'failed', 'also when the downloads worked');
});
