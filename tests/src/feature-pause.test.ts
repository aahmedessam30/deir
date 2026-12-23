// A feature that waits on purpose: at a gate the human approves (G1 after the spec), or after a step the human
// asked to stop at. The Stop hook says what it waits for in one line, not the whole Definition of Done, and no
// handoff goes past a pause until the human resumes it or approves that step's gate.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { checkCommand, listApprovals, loadFeature } from '@deir/core';
import { deir, hook, initProject, sandbox, type Sandbox } from './helpers.js';

const SLUG = 'contact-form';

describe('a feature that waits for the human', () => {
  let sb: Sandbox;
  let repo: string;
  const stopMessage = () => {
    const r = hook(sb, 'stop', {}, repo);
    assert.equal(r.status, 0, r.stderr);
    return String((JSON.parse(r.stdout) as { systemMessage: string }).systemMessage);
  };
  const run = (args: string[], env: Record<string, string> = {}) => deir(sb, args, { cwd: repo, env });
  before(() => {
    sb = sandbox();
    repo = initProject(sb);
    assert.equal(run(['feature', 'new', 'Contact form', '--size', 'large']).status, 0);
    assert.equal(run(['handoff', '--feature', SLUG, '--from', 'horus', '--to', 'thoth']).status, 0);
    assert.equal(run(['handoff', '--feature', SLUG, '--from', 'thoth', '--to', 'isis', '--files', 'research.md']).status, 0);
  });
  after(() => sb.cleanup());

  it('lists the Definition of Done while work is under way', () => {
    assert.match(stopMessage(), /still misses/);
  });

  it('names the gate to request once the spec is written, and nothing else', () => {
    fs.writeFileSync(path.join(repo, '.deir', 'features', SLUG, 'spec.md'), '# Spec\n');
    const msg = stopMessage();
    assert.match(msg, /spec is written and waits for G1, which is not requested yet/);
    assert.match(msg, /deir approval request --kind G1 --feature contact-form/);
    assert.doesNotMatch(msg, /still misses/);
  });

  it('says it waits for the approval on G1 in one line once G1 is requested', () => {
    assert.equal(run(['approval', 'request', '--kind', 'G1', '--feature', SLUG, '--title', 'Spec for Contact form']).status, 0);
    const msg = stopMessage();
    assert.match(msg, /contact-form waits for the human's approval on G1 \(spec\)/);
    assert.doesNotMatch(msg, /still misses|review\.md|qa\.md/);
  });

  it('records a pause after a step, and refuses a handoff past it', () => {
    const r = run(['feature', 'pause', '--after', 'spec', '--feature', SLUG], { CLAUDECODE: '1' });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(loadFeature(repo, SLUG).pause_after, 'spec');
    assert.match(run(['feature', 'status', SLUG]).stdout, /paused after: spec/);
    assert.equal(run(['feature', 'pause', '--after', 'nowhere', '--feature', SLUG]).status === 0, false, 'an unknown step is refused');
  });

  it('ends the pause when the human approves the gate of that step', () => {
    const id = listApprovals(repo, { status: 'pending' }).find((a) => a.kind === 'G1')!.id;
    assert.equal(run(['approval', 'decide', id, 'approve']).status, 0);
    assert.equal(loadFeature(repo, SLUG).pause_after, undefined, 'approving the paused step\'s gate is the go-ahead');
  });

  it('stops after a step with no gate, says so, and only the human resumes it', () => {
    assert.equal(run(['feature', 'pause', '--after', 'design', '--feature', SLUG]).status, 0);
    assert.equal(run(['handoff', '--feature', SLUG, '--from', 'isis', '--to', 'ui-designer', '--files', 'spec.md']).status, 0, 'the design step itself may start');
    fs.writeFileSync(path.join(repo, '.deir', 'features', SLUG, 'design.md'), '# Design\n');
    assert.match(stopMessage(), /contact-form is paused after design, as the human asked: waiting for them/);
    const past = run(['handoff', '--feature', SLUG, '--from', 'ui-designer', '--to', 'design-critic', '--files', 'design.md']);
    assert.notEqual(past.status, 0);
    assert.match(past.stderr, /paused after design/);
    assert.ok(checkCommand('deir feature resume'), 'the guard blocks an agent resuming it');
    assert.equal(run(['feature', 'resume', '--feature', SLUG], { CLAUDECODE: '1' }).status, 3);
    assert.equal(run(['feature', 'resume', '--feature', SLUG]).status, 0);
    assert.equal(loadFeature(repo, SLUG).pause_after, undefined);
  });
});
