// Fails when the repository holds files that do not belong in a public package: plans, design notes,
// decision records, handoffs and reviews, agent working folders, screenshots taken while working, or local
// files. Those are kept outside the repository. Run by CI and by "npm test".
import { execFileSync } from 'node:child_process';

const files = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean);
const rules = [
  [/(^|\/)(plans?|planning|roadmaps?-internal|decisions?|adr|adrs|handoffs?|reviews?|design-notes?|notes|scratch|internal)(\/|$)/i, 'a planning, decision, review or notes folder'],
  [/(^|\/)[^/]*(plan-v\d|handoff|decision-record|decisions|adr-\d|design-note|server-link)[^/]*\.(md|txt)$|(^|[-_/])review\.(md|txt)$/i, 'a plan, handoff, decision, review or design note'],
  [/(^|\/)\.(claude|shots|deir-local|codex|cursor)(\/|$)/i, 'an agent or local working folder'],
  [/(^|\/)[^/]*\.local\.(json|ya?ml|md)$/i, 'a local settings file'],
];
// The sample project in the test fixtures has its own .deir/ folder on purpose, and .claude/skills holds the
// shared skills agents use in this repo (see docs/testing.md).
const allowed = [/^tests\/fixtures\//, /^\.claude\/skills\//];
const bad = [];
for (const f of files) {
  if (allowed.some((a) => a.test(f))) continue;
  const hit = rules.find(([re]) => re.test(f));
  if (hit) bad.push(`${f}: ${hit[1]}`);
}
if (bad.length) {
  console.error('These files must not be in the repository (keep them outside it):\n' + bad.map((b) => `  ${b}`).join('\n'));
  process.exit(1);
}
console.log(`public tree check: ${files.length} files, nothing internal`);
