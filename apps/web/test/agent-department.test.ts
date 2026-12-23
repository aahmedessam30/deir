// The department picker of "Add an agent" reads and writes the department line of the agent file's text.
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { departmentOf, withDepartment } from '../src/components/agents/agent-file-text.js';

const file = (dep: string) => `---\nrole: data-analyst\n${dep}tier: sonnet\n---\nYou are {{name}}.\n\ndepartment: this line is text\n`;

it('reads the department of an agent file, and changes, adds or takes out that line only', () => {
  const cases: [text: string, was: string, to: string, now: string][] = [
    [file('department: product\n'), 'product', 'design', file('department: design\n')],
    [file('department: "product"   # why\n'), 'product', 'custom', file('')],
    [file(''), 'custom', 'design', '---\nrole: data-analyst\ntier: sonnet\ndepartment: design\n---\nYou are {{name}}.\n\ndepartment: this line is text\n'],
    ['no settings', 'custom', 'design', 'no settings'],
  ];
  for (const [text, was, to, now] of cases) {
    assert.equal(departmentOf(text), was);
    assert.equal(withDepartment(text, to), now);
  }
});
