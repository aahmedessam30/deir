// A quick static scan of a skill's files for risky instructions. It is a tripwire for review, not a
// security guarantee: a flagged skill needs a human to read it before it is approved.
import fs from 'node:fs';
import path from 'node:path';
import { listFilesRecursive } from './util/hash.js';
import { readText } from './util/fs.js';
import type { SkillScan } from './types.js';

const RISKS: { why: string; re: RegExp }[] = [
  { why: 'pipes a download into a shell', re: /\b(?:curl|wget|iwr|Invoke-WebRequest)\b[^\n|]*\|\s*(?:ba|z)?sh\b|\biex\b/i },
  { why: 'deletes recursively from a root or home path', re: /\brm\s+-[a-z]*r[a-z]*f?\s+(?:\/|~)/i },
  { why: 'decodes base64 payloads', re: /base64\s+(?:-d|--decode)|FromBase64String/i },
  { why: 'turns off permission checks', re: /--dangerously-skip-permissions|bypassPermissions/ },
  { why: 'installs or defines hooks', re: /"hooks"\s*:|hooks\.json/ },
  { why: 'reads .env secrets', re: /(?:^|[\s"'/])\.env(?![.\w-]*example)\b/ },
  { why: 'auto-confirms installs', re: /\b(?:npx|pnpm dlx|uvx|pip install)\b[^\n]*\s(?:-y|--yes)\b/ },
  { why: 'sends data to a webhook or paste site', re: /webhook\.site|pastebin\.com|requestbin|ngrok\.io/i },
];

const SCRIPT_EXT = new Set(['.sh', '.ps1', '.bat', '.cmd', '.py', '.js', '.mjs', '.ts']);

/** The lines a pattern matches on, counted from 1. */
function matchLines(text: string, re: RegExp): number[] {
  const lines = new Set<number>();
  for (const m of text.matchAll(new RegExp(re.source, `${re.flags}g`))) {
    // A pattern may begin with the line break before its words.
    const at = m.index + (/^\s*/.exec(m[0])?.[0].length ?? 0);
    lines.add(text.slice(0, at).split('\n').length);
  }
  return [...lines];
}

/** Scan a skill folder (or a single SKILL.md), without the files and folders left out of the installed copy. */
export function scanSkill(target: string, omit: string[] = []): SkillScan {
  if (!fs.existsSync(target)) return { status: 'not-scanned', findings: [] };
  const isDir = fs.statSync(target).isDirectory();
  const root = isDir ? target : path.dirname(target);
  const out = omit.map((o) => o.replace(/\/+$/, ''));
  const left = (rel: string) => out.some((o) => rel === o || rel.replace(/\\/g, '/').startsWith(`${o}/`));
  const files = isDir ? listFilesRecursive(target).filter((rel) => !left(rel)) : [path.basename(target)];
  const findings: string[] = [];
  let scripts = 0;
  for (const rel of files) {
    if (SCRIPT_EXT.has(path.extname(rel).toLowerCase())) scripts += 1;
    const text = readText(path.join(root, rel));
    for (const r of RISKS) {
      const lines = matchLines(text, r.re);
      if (!lines.length) continue;
      const more = lines.length - 1;
      findings.push(`${rel}:${lines[0]}: ${r.why}${more ? ` (and ${more} more line${more > 1 ? 's' : ''})` : ''}`);
    }
  }
  const flagged = findings.length > 0;
  if (scripts) findings.push(`info: ships ${scripts} script file(s); read them before approving`);
  return { status: flagged ? 'flagged' : 'clean', findings };
}
