// Small helpers around node:util parseArgs, and output helpers.
import { parseArgs, type ParseArgsConfig } from 'node:util';

/** Options a command accepts: name -> string or boolean. */
export type OptionSpec = Record<string, { type: 'string' | 'boolean'; short?: string }>;

/** Parsed arguments. */
export interface Parsed {
  positionals: string[];
  str(name: string): string | undefined;
  need(name: string): string;
  bool(name: string): boolean;
  list(name: string): string[];
}

/** Thrown for wrong usage; main prints it and exits with code 64. */
export class UsageError extends Error {}

/** Parse argv strictly against `options`. */
export function parse(argv: string[], options: OptionSpec): Parsed {
  let values: Record<string, string | boolean | undefined>;
  let positionals: string[];
  try {
    const config: ParseArgsConfig = { args: argv, options, allowPositionals: true, strict: true };
    const r = parseArgs(config);
    values = r.values as Record<string, string | boolean | undefined>;
    positionals = r.positionals;
  } catch (e) {
    throw new UsageError(e instanceof Error ? e.message : String(e));
  }
  const str = (name: string) => {
    const v = values[name];
    return typeof v === 'string' ? v : undefined;
  };
  return {
    positionals,
    str,
    need(name) {
      const v = str(name);
      if (!v) throw new UsageError(`--${name} is required`);
      return v;
    },
    bool: (name) => values[name] === true,
    list: (name) => (str(name) ?? '').split(',').map((s) => s.trim()).filter(Boolean),
  };
}

/** Print lines to stdout. */
export function out(...lines: string[]): void {
  process.stdout.write(lines.join('\n') + '\n');
}

/** Print lines to stderr. */
export function err(...lines: string[]): void {
  process.stderr.write(lines.join('\n') + '\n');
}

/** Print a value as JSON. */
export function outJson(value: unknown): void {
  process.stdout.write(JSON.stringify(value, null, 2) + '\n');
}

/** Read all of stdin as text. */
export async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) return '';
  let raw = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) raw += String(chunk);
  return raw;
}

/** True inside an agent session (Claude Code, Codex, or a tool that sets DEIR_AGENT). */
export function isAgentSession(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.CLAUDECODE || env.DEIR_AGENT || env.CODEX_SANDBOX);
}

/** Ask for a secret on the terminal without echoing it. */
export function promptHidden(question: string): Promise<string> {
  const stdin = process.stdin;
  process.stderr.write(question);
  return new Promise((resolve, reject) => {
    let value = '';
    const cleanup = () => {
      stdin.removeListener('data', onData);
      if (stdin.isTTY) stdin.setRawMode(false);
      stdin.pause();
      process.stderr.write('\n');
    };
    const onData = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') {
          cleanup();
          resolve(value);
          return;
        }
        if (ch === '\u0003') {
          cleanup();
          reject(new Error('cancelled'));
          return;
        }
        if (ch === '\u007f' || ch === '\b') value = value.slice(0, -1);
        else value += ch;
      }
    };
    if (stdin.isTTY) stdin.setRawMode(true);
    stdin.setEncoding('utf8');
    stdin.on('data', onData);
    stdin.resume();
  });
}

/** A new password: typed twice on a terminal, or the first line of stdin when it is piped. */
export async function readNewPassword(): Promise<string> {
  if (!process.stdin.isTTY) return (await readStdin()).split(/\r?\n/)[0] ?? '';
  const first = await promptHidden('Password: ');
  const second = await promptHidden('Password again: ');
  if (first !== second) throw new UsageError('the two passwords differ');
  return first;
}
