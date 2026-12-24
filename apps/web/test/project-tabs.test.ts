// The project page's tabs (src/components/project/project-tabs.ts): each tab's address, old links and unknown
// tabs landing on Overview, and the signs on the tabs.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { projectTabOf, projectTabPath, tabSigns } from '../src/components/project/project-tabs.js';

describe('project tabs', () => {
  it('Overview keeps the project address; Team and Settings add a segment; anything else is Overview', () => {
    assert.equal(projectTabPath('northwind', 'willow-studio', 'overview'), '/orgs/northwind/projects/willow-studio');
    assert.equal(projectTabPath('northwind', 'willow-studio', 'team'), '/orgs/northwind/projects/willow-studio/team');
    assert.equal(projectTabPath(null, 'willow-studio', 'settings'), '/projects/willow-studio/settings');
    const cases: [string | undefined, string][] = [
      [undefined, 'overview'],
      ['team', 'team'],
      ['settings', 'settings'],
      ['budget', 'overview'],
      ['Settings', 'overview'],
    ];
    for (const [segment, tab] of cases) assert.equal(projectTabOf(segment), tab, String(segment));
  });

  it('counts every waiting approval with the budget raises, the agents on, and a dot when a choice waits in Settings', () => {
    const base = {
      approvals: [{ status: 'pending', kind: 'G1' }, { status: 'pending', kind: 'budget' }, { status: 'approved', kind: 'G2' }],
      agents: [{ enabled: true }, { enabled: false }, { enabled: true }],
      repo_skills: { flows: [{ decided: true }] },
      config: { stack_pending: false },
    };
    assert.deepEqual(tabSigns(base), { waiting: 2, agentsOn: 2, settingsWaits: false });
    assert.equal(tabSigns({ ...base, repo_skills: { flows: [{ decided: true }, { decided: false }] } }).settingsWaits, true, 'a flow not chosen yet');
    assert.equal(tabSigns({ ...base, config: { stack_pending: true } }).settingsWaits, true, 'a stack proposal');
    assert.equal(tabSigns({ ...base, repo_skills: null, config: null }).settingsWaits, false, 'no repo flows and no config');
  });
});
