// Numbered acceptance criteria (AC-1, AC-2, ...) and the test evidence rows tagged with them.
// The criteria live in the feature's spec.md (the fix lane, which has no spec, keeps them in plan.md), one per
// list line: "- AC-1: <text>". QA and the builders tag each row of the "## Test evidence" table in qa.md with the
// criteria it proves (an "ac" column). The Definition of Done then asks for a PASS row for every criterion.
// Everything here reads or writes files only.
import fs from 'node:fs';
import path from 'node:path';
import { projectPaths } from './paths.js';
import { readText, writeText } from './util/fs.js';
import type { Lane, Project } from './types.js';

/** One acceptance criterion: "AC-3" is { id: 'AC-3', n: 3 }. `line` is 1-based in its file. */
export interface AcceptanceCriterion {
  id: string;
  n: number;
  text: string;
  line: number;
}

/** The criteria found in a text, and what is wrong with their format (empty when the format is right). */
export interface AcceptanceParse {
  criteria: AcceptanceCriterion[];
  problems: string[];
}

const DEFINITION = /^AC-(\d+):\s*(.*)$/;
const NEAR_MISS = /^ac[\s_-]*\d+/i;

/** The text of a line once list, heading and bold markers are taken off, and which marker it had. */
function stripMarkers(line: string): { rest: string; marker: 'bullet' | 'other' | 'none' } {
  const bullet = line.match(/^\s*[-*+]\s+(.*)$/);
  const other = bullet ? null : line.match(/^\s*(?:\d+[.)]|#{1,6})\s+(.*)$/);
  const raw = (bullet?.[1] ?? other?.[1] ?? line.trim()).trim();
  // "**AC-1**: text" and "**AC-1:** text" are the same criterion as "AC-1: text".
  const rest = raw.replace(/^(\*\*|__)(AC-\d+:?)\1/i, '$2');
  return { rest, marker: bullet ? 'bullet' : other ? 'other' : 'none' };
}

/**
 * Parse the acceptance criteria of a spec or plan. A criterion is a list line "- AC-<n>: <text>" (a "*" or "+"
 * bullet and bold around the id are accepted). Lines in fenced code blocks are skipped. The numbers must run
 * from AC-1 with no gaps and no duplicates; a line that looks like a criterion but is not written this way
 * (AC1, ac-1, "1. AC-1:", "AC-1 text" without the colon, AC-01) is reported, as is a criterion with no text.
 */
export function parseAcceptanceCriteria(text: string): AcceptanceParse {
  const criteria: AcceptanceCriterion[] = [];
  const problems: string[] = [];
  let fenced = false;
  text.split(/\r?\n/).forEach((line, i) => {
    const lineNo = i + 1;
    if (/^\s*(```|~~~)/.test(line)) {
      fenced = !fenced;
      return;
    }
    if (fenced) return;
    const { rest, marker } = stripMarkers(line);
    const m = marker === 'bullet' ? rest.match(DEFINITION) : null;
    if (m?.[1] !== undefined && String(Number(m[1])) === m[1] && Number(m[1]) > 0) {
      const n = Number(m[1]);
      const body = (m[2] ?? '').trim();
      if (!body) problems.push(`line ${lineNo}: AC-${n} has no text`);
      criteria.push({ id: `AC-${n}`, n, text: body, line: lineNo });
      return;
    }
    if (NEAR_MISS.test(rest)) problems.push(`line ${lineNo}: "${line.trim()}" looks like an acceptance criterion; write it as "- AC-<n>: <text>", numbered from AC-1`);
  });
  const seen = new Map<number, number>();
  for (const c of criteria) {
    const first = seen.get(c.n);
    if (first !== undefined) problems.push(`line ${c.line}: ${c.id} is used twice (first on line ${first})`);
    else seen.set(c.n, c.line);
  }
  const max = criteria.reduce((m, c) => Math.max(m, c.n), 0);
  for (let n = 1; n <= max; n++) if (!seen.has(n)) problems.push(`AC-${n} is missing: the numbers must run from AC-1 with no gaps`);
  return { criteria, problems };
}

/** Normalise a list of AC tags ("AC-1, ac-2 AC-3"): the ids, and the tokens that are not AC ids. */
export function parseAcTags(value: string): { ids: string[]; bad: string[] } {
  const ids: string[] = [];
  const bad: string[] = [];
  for (const token of value.split(/[\s,;]+/).map((t) => t.trim()).filter((t) => t && t !== '-')) {
    const m = token.match(/^AC-(\d+)$/i);
    if (m?.[1] && String(Number(m[1])) === m[1] && Number(m[1]) > 0) {
      const id = `AC-${Number(m[1])}`;
      if (!ids.includes(id)) ids.push(id);
    } else bad.push(token);
  }
  return { ids, bad };
}

/** How the result cell of a test evidence row reads: PASS..., N/A..., or anything else (a failure). */
export type EvidenceStatus = 'pass' | 'na' | 'fail';

/** One row of the "## Test evidence" table. `acs` comes from the optional fourth column, "ac". */
export interface EvidenceRow {
  suite: string;
  command: string;
  result: string;
  acs: string[];
  status: EvidenceStatus;
}

export function evidenceStatus(result: string): EvidenceStatus {
  if (/^PASS\b/i.test(result)) return 'pass';
  if (/^N\/A\b/i.test(result)) return 'na';
  return 'fail';
}

/** Split a markdown table row into its cells; "\|" is a literal pipe inside a cell. */
function cells(line: string): string[] {
  const parts = line.split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));
  if (parts[0] === '') parts.shift();
  if (parts[parts.length - 1] === '') parts.pop();
  return parts;
}

/** The "## Test evidence" section of a qa.md: line indexes of its heading and of its last table row. */
function evidenceSection(lines: string[]): { heading: number; lastRow: number; header: number } | null {
  const heading = lines.findIndex((l) => /^#+\s*Test evidence\s*$/i.test(l.trim()));
  if (heading < 0) return null;
  let lastRow = -1;
  let header = -1;
  for (let i = heading + 1; i < lines.length; i++) {
    const l = lines[i] ?? '';
    if (/^#+\s/.test(l.trim())) break;
    if (!l.includes('|')) continue;
    if (header < 0 && (cells(l)[0] ?? '').toLowerCase() === 'suite') header = i;
    lastRow = i;
  }
  return { heading, lastRow, header };
}

/** Every row of the "## Test evidence" table, in order (a suite may have several rows). */
export function testEvidenceRows(text: string): EvidenceRow[] {
  const lines = text.split(/\r?\n/);
  const section = evidenceSection(lines);
  if (!section) return [];
  const rows: EvidenceRow[] = [];
  for (const line of lines.slice(section.heading + 1, section.lastRow + 1)) {
    if (!line.includes('|')) continue;
    const [suite, command, result, ac] = cells(line);
    if (!suite || command === undefined || result === undefined || /^:?-+:?$/.test(suite) || suite.toLowerCase() === 'suite') continue;
    rows.push({ suite: suite.toLowerCase(), command, result, acs: parseAcTags(ac ?? '').ids, status: evidenceStatus(result) });
  }
  return rows;
}

/** A row to record with addTestEvidence. */
export interface NewEvidenceRow {
  suite: string;
  command: string;
  result: string;
  acs?: string[];
}

const escapeCell = (v: string) => v.replace(/\r?\n/g, ' ').replace(/\|/g, '\\|').trim();

/**
 * Add a row to the "## Test evidence" table of a feature's qa.md, with its AC tags in the "ac" column.
 * A row with the same suite and command is replaced (a re-run). qa.md and the section are created when missing,
 * a three-column table gets the "ac" column, and a closing "Verdict:" line stays last. Returns the qa.md path.
 */
export function addTestEvidence(project: Project, slug: string, row: NewEvidenceRow): string {
  const file = path.join(projectPaths(project.root).feature(slug), 'qa.md');
  const acs = (row.acs ?? []).join(',');
  const line = `| ${escapeCell(row.suite.toLowerCase())} | ${escapeCell(row.command)} | ${escapeCell(row.result)} | ${acs || '-'} |`;
  const table = ['## Test evidence', '| suite | command | result | ac |', '| --- | --- | --- | --- |', line];
  if (!fs.existsSync(file)) {
    writeText(file, ['# QA', '', ...table, ''].join('\n'));
    return file;
  }
  const lines = readText(file).replace(/\r\n/g, '\n').split('\n');
  const section = evidenceSection(lines);
  if (section && section.lastRow < 0) {
    // The heading is there but no table yet: the table goes right under it.
    lines.splice(section.heading + 1, 0, ...table.slice(1));
    writeText(file, lines.join('\n'));
    return file;
  }
  if (!section) {
    // No section yet: put it before a closing "Verdict:" line, or at the end.
    let end = lines.length;
    while (end > 0 && (lines[end - 1] ?? '').trim() === '') end--;
    const at = end > 0 && /^Verdict:/i.test((lines[end - 1] ?? '').trim()) ? end - 1 : end;
    lines.splice(at, 0, ...(at > 0 && (lines[at - 1] ?? '').trim() !== '' ? [''] : []), ...table, '');
    writeText(file, lines.join('\n'));
    return file;
  }
  if (section.header >= 0 && cells(lines[section.header] ?? '').length === 3) {
    lines[section.header] = `${(lines[section.header] ?? '').replace(/\s*\|?\s*$/, '')} | ac |`;
    const sep = section.header + 1;
    if (/^\s*\|?\s*:?-+/.test(lines[sep] ?? '')) lines[sep] = `${(lines[sep] ?? '').replace(/\s*\|?\s*$/, '')} | --- |`;
  }
  const key = (l: string) => {
    const c = cells(l);
    return `${(c[0] ?? '').toLowerCase()}\u0000${c[1] ?? ''}`;
  };
  const wanted = `${row.suite.toLowerCase()}\u0000${escapeCell(row.command).replace(/\\\|/g, '|')}`;
  for (let i = section.heading + 1; i <= section.lastRow; i++) {
    if ((lines[i] ?? '').includes('|') && key(lines[i] ?? '') === wanted) {
      lines[i] = line;
      writeText(file, lines.join('\n'));
      return file;
    }
  }
  lines.splice(section.lastRow + 1, 0, line);
  writeText(file, lines.join('\n'));
  return file;
}

/** Where a feature's criteria are: spec.md when it exists, else plan.md (the fix lane has no spec). */
export function acceptanceFile(project: Project, slug: string): { file: 'spec.md' | 'plan.md' | null; path: string | null } {
  const dir = projectPaths(project.root).feature(slug);
  for (const f of ['spec.md', 'plan.md'] as const) {
    const p = path.join(dir, f);
    if (fs.existsSync(p)) return { file: f, path: p };
  }
  return { file: null, path: null };
}

/** The criteria of a feature, read from acceptanceFile. */
export function featureAcceptance(project: Project, slug: string): AcceptanceParse & { file: 'spec.md' | 'plan.md' | null } {
  const src = acceptanceFile(project, slug);
  if (!src.path) return { file: null, criteria: [], problems: [] };
  return { file: src.file, ...parseAcceptanceCriteria(readText(src.path)) };
}

/**
 * What a lane asks of the criteria in the Definition of Done. auto: when the spec (or plan) has criteria, each
 * needs a passing test row; required: the same, and a spec with no criteria fails; none: not checked.
 * Default: auto, or none for a lane that asks for no tests.
 */
export function acceptanceMode(lane: Lane): 'auto' | 'required' | 'none' {
  return lane.dod?.acceptance ?? (lane.dod?.tests === 'none' ? 'none' : 'auto');
}

/**
 * The message for an item on a lane that requires criteria and has none (an item already in progress included):
 * what to add and where. Null when it has some, or the lane does not require them.
 */
export function missingCriteria(project: Project, slug: string, lane: Lane): string | null {
  if (acceptanceMode(lane) !== 'required') return null;
  const { criteria } = featureAcceptance(project, slug);
  if (criteria.length) return null;
  const file = lane.steps.some((s) => s.writes.includes('spec.md')) ? 'spec.md' : 'plan.md';
  return `no acceptance criteria in ${file}: the ${lane.name} lane requires them; add "- AC-1: <text>" lines to ${file}, numbered from AC-1, and run "deir ac check --feature ${slug}"`;
}

/** Whether a command or its output shows a password: the clear forms only, not one read from the environment. */
export function namesPassword(text: string): boolean {
  const value = String.raw`["']?(?!(?:true|false|null|none|\d)\b)(?![-$%{<*\["'\s])\S`;
  return [
    new RegExp(String.raw`(?:^|\s)--?(?:password|passwd|pwd)(?:=|\s+)${value}`, 'i'),
    new RegExp(String.raw`(?:^|[\s"'&?;])\w*passw(?:or)?d=${value}`, 'i'),
    /:\/\/[^\s/:@]+:[^\s/:@$%{<*[]+@/,
  ].some((re) => re.test(text));
}

/** Where qa.md and the text files in evidence/ show a password: "file:line". */
export function passwordsIn(dir: string): string[] {
  const evidence = path.join(dir, 'evidence');
  const files = fs.existsSync(evidence)
    ? fs.readdirSync(evidence, { recursive: true, withFileTypes: true })
        .filter((e) => e.isFile() && /\.(?:txt|log|md|json|ya?ml|csv|html?|xml|sh)$/i.test(e.name))
        .map((e) => path.join(e.parentPath, e.name))
    : [];
  return [path.join(dir, 'qa.md'), ...files.sort()]
    .filter((f) => fs.existsSync(f))
    .flatMap((f) => readText(f).split('\n').flatMap((l, i) => (namesPassword(l) ? [`${path.relative(dir, f).split(path.sep).join('/')}:${i + 1}`] : [])));
}

/** One criterion and the test evidence for it. pass: a PASS row tagged with it and no failing one. */
export interface AcceptanceCoverage {
  id: string;
  text: string;
  status: 'pass' | 'fail' | 'missing';
  rows: EvidenceRow[];
}

/** The criteria of a feature checked against its test evidence. */
export interface AcceptanceStatus {
  file: 'spec.md' | 'plan.md' | null;
  criteria: AcceptanceCriterion[];
  /** Format problems of the criteria (see parseAcceptanceCriteria). */
  problems: string[];
  coverage: AcceptanceCoverage[];
  /** Tags in qa.md that name no criterion of the spec. */
  unknown: string[];
  /** Every criterion has a passing test, the format is right and no tag is unknown (true when there are none). */
  ok: boolean;
}

/** Check each acceptance criterion of a feature against the AC-tagged rows of its qa.md. Reads files only. */
export function acceptanceStatus(project: Project, slug: string): AcceptanceStatus {
  const parsed = featureAcceptance(project, slug);
  const qa = path.join(projectPaths(project.root).feature(slug), 'qa.md');
  const rows = fs.existsSync(qa) ? testEvidenceRows(readText(qa)) : [];
  const known = new Set(parsed.criteria.map((c) => c.id));
  const coverage: AcceptanceCoverage[] = [];
  for (const c of parsed.criteria) {
    if (coverage.some((x) => x.id === c.id)) continue;
    const tagged = rows.filter((r) => r.acs.includes(c.id));
    const status = tagged.some((r) => r.status === 'fail') ? 'fail' : tagged.some((r) => r.status === 'pass') ? 'pass' : 'missing';
    coverage.push({ id: c.id, text: c.text, status, rows: tagged });
  }
  const unknown = [...new Set(rows.flatMap((r) => r.acs).filter((id) => !known.has(id)))];
  const ok = parsed.problems.length === 0 && unknown.length === 0 && coverage.every((c) => c.status === 'pass');
  return { file: parsed.file, criteria: parsed.criteria, problems: parsed.problems, coverage, unknown, ok };
}
