// Step by step of "Add an agent": the answers made into an agent file, and what a file allows in plain words.
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { agentFileFromDraft, allowed, answersKey, readable, roleFromName, templateInstructions, withAiChoice, withInstructions, type Draft } from '../src/components/agents/agent-file-text.js';

const draft: Draft = {
  job: 'Write our "weekly"\nnewsletter', kind: 'writes', name: 'Willow Post', department: 'marketing', reads: 'the news', gives: '', never: 'invent numbers',
  may: { write: true, web: false, commands: false }, tool: 'claude-code', model: 'haiku',
};

it('takes what the agent may do from the ticks only, whatever the instructions say', () => {
  const file = agentFileFromDraft(draft, '---\ntools: [Bash]\n---\nYou are {{name}}.', ['content-writing', 'research']);
  assert.equal(
    file,
    '---\nrole: "willow-post"\nname: "Willow Post"\ndescription: "Write our \\"weekly\\" newsletter"\ndepartment: marketing\ntier: haiku\n' +
      'tools: ["Read", "Grep", "Glob", "Edit", "Write"]\ncapabilities: ["content-writing"]\n---\n---\ntools: [Bash]\n---\nYou are {{name}}.\n',
  );
  assert.ok(!agentFileFromDraft(draft, 'x', []).includes('capabilities'), 'a capability this organization lacks is left out');
});

it('names the tool in the file when it is not Claude Code', () => {
  assert.match(agentFileFromDraft({ ...draft, tool: 'codex', model: 'm-1' }, 'x', []), /\nruntime: codex\ntier: m-1\n/);
});

it('makes instructions without AI from the answers that were given', () => {
  const text = templateInstructions(draft);
  for (const part of ['{{name}}', 'Write our "weekly"\nnewsletter', '## Read this first\n\nthe news', '## Never do this\n\ninvent numbers']) assert.ok(text.includes(part), part);
  assert.ok(!text.includes('What you give back'), 'an empty answer has no part');
});

it('says what a file allows in plain words', () => {
  const cases: [tools: string[], never: string[], mode: string, may: string[], not: string[]][] = [
    [['Read', 'Edit'], [], 'default', ['read files', 'write files'], ['search the web', 'run commands']],
    [['Read', 'Bash(git status:*)', 'mcp__x__y'], [], 'default', ['read files', 'run commands', 'use mcp__x__y'], ['write files', 'search the web']],
    [[], ['Bash', 'PowerShell'], 'default', ['read files', 'write files', 'search the web', 'use every other tool'], ['run commands']],
    [['Read', 'Write'], [], 'plan', ['read files and plan'], ['change anything']],
  ];
  for (const [tools, disallowedTools, permissionMode, may, not] of cases) assert.deepEqual(allowed({ tools, disallowedTools, permissionMode }), { may, not }, tools.join());
});

it('changes the AI tool, the model, the effort or the instructions of a file and nothing else', () => {
  const file = '---\nrole: a-b\ntier: opus # why\n---\nOld text\ntier: this line is text\n';
  assert.equal(withAiChoice(file, 'claude-code', 'haiku'), '---\nrole: a-b\ntier: haiku\n---\nOld text\ntier: this line is text\n');
  assert.equal(withAiChoice('---\nrole: a-b\n---\nx\n', 'claude-code', 'haiku'), '---\nrole: a-b\ntier: haiku\n---\nx\n');
  const codex = withAiChoice(file, 'codex', 'm-1');
  assert.equal(codex, '---\nrole: a-b\nruntime: codex\ntier: m-1\n---\nOld text\ntier: this line is text\n');
  assert.equal(withAiChoice(codex, 'claude-code', 'opus'), '---\nrole: a-b\ntier: opus\n---\nOld text\ntier: this line is text\n', 'no tool line: Claude Code');
  const pinned = withAiChoice(codex, 'claude-code', 'claude-opus-5-6', 'high');
  assert.equal(pinned, '---\nrole: a-b\ntier: claude-opus-5-6\neffort: high\n---\nOld text\ntier: this line is text\n');
  assert.equal(withAiChoice(pinned, 'claude-code', 'opus'), '---\nrole: a-b\ntier: opus\n---\nOld text\ntier: this line is text\n', 'no effort line: the tool decides');
  assert.equal(withInstructions(file, ' New\n'), '---\nrole: a-b\ntier: opus # why\n---\nNew\n');
});

it('shows instructions as a person reads them', () => {
  assert.equal(readable('You are {{name}} of {{company}}, on {{project}}.\n\n## Your job\nIssue #4', 'Willow', 'Northwind'), 'You are Willow of Northwind, on the project.\n\nYour job\nIssue #4');
});

it('makes a role id from a name, or none when it has no English letters', () => {
  for (const [name, id] of [['Data Analyst', 'data-analyst'], ['3D Artist', 'agent-3d-artist'], ['X', 'agent-x'], ['ليلى', '']] as const) assert.equal(roleFromName(name), id, name);
});

it('knows when the instructions no longer match the answers; the name and the model do not matter', () => {
  assert.equal(answersKey({ ...draft, name: 'Heron', model: 'opus' }), answersKey(draft));
  assert.notEqual(answersKey({ ...draft, may: { ...draft.may, web: true } }), answersKey(draft));
});
