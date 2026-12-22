// deir prefs [--json] | language <en|ar> | persona <on|off> | name ["<your name>"]   how the agents talk to you
// Read at session start: Horus's lane line, briefs, questions and reports follow the language; the persona
// makes him introduce himself once and sign what other agents say ("Ptah · Backend builder:").
import { createInterface } from 'node:readline/promises';
import { deirHome, gitUserName, osDisplayName, readPreferences, writePreferences } from '@deir/core';
import { isAgentSession, out, outJson, parse, UsageError } from '../args.js';

export async function prefsCommand(argv: string[]): Promise<number> {
  const a = parse(argv, { json: { type: 'boolean' } });
  const [what, value] = a.positionals;
  const home = deirHome();
  if (!what || what === 'list') {
    const p = readPreferences(home);
    if (a.bool('json')) outJson(p);
    else out(`language: ${p.language === 'ar' ? 'ar (Arabic)' : 'en (English)'}`, `persona:  ${p.persona ? 'on' : 'off'}`, `name:     ${p.name || '(none given: git name, else the OS account name, else "Boss")'}`, '', 'New sessions follow these; a running session at its next start.');
    return 0;
  }
  if (isAgentSession()) throw new UsageError("how the agents talk to you is the human's choice: run it in your own terminal or use the dashboard");
  if (what === 'language') {
    if (value !== 'en' && value !== 'ar') throw new UsageError('usage: deir prefs language <en|ar>');
    writePreferences(home, { language: value });
    out(value === 'ar' ? 'The agents talk to you in Arabic from the next session.' : 'The agents talk to you in English from the next session.');
    return 0;
  }
  if (what === 'persona') {
    if (value !== 'on' && value !== 'off') throw new UsageError('usage: deir prefs persona <on|off>');
    writePreferences(home, { persona: value === 'on' });
    out(value === 'on' ? 'Persona on: Horus introduces himself once and signs what other agents say.' : 'Persona off: plain messages, no names.');
    return 0;
  }
  if (what === 'name') {
    const name = a.positionals.slice(1).join(' ');
    const p = writePreferences(home, { name, name_asked: true });
    out(p.name ? `The office and Horus call you ${p.name}.` : 'No name given: Deir uses your git name, else your computer account\'s name, else "Boss" ("مدير" in Arabic).');
    return 0;
  }
  throw new UsageError('usage: deir prefs [--json] | language <en|ar> | persona <on|off> | name ["<your name>"]');
}

/**
 * Install and first run: ask the human once what to call them, in their own terminal. Enter keeps the
 * suggestion (git's user.name, else the OS account's name); empty leaves it to those, then "Boss".
 */
export async function askNameOnce(home = deirHome()): Promise<void> {
  if (isAgentSession() || !process.stdin.isTTY || !process.stdout.isTTY) return;
  if (readPreferences(home).name_asked) return;
  const suggestion = gitUserName() || osDisplayName();
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = (await rl.question(`What should Deir call you?${suggestion ? ` [${suggestion}]` : ''} `)).trim();
    const p = writePreferences(home, { name: answer || suggestion, name_asked: true });
    out(p.name ? `Hello, ${p.name.split(' ')[0]}. Change it any time in Profile or with: deir prefs name "<name>"` : 'No name: the office greets you as "Boss". Set one in Profile or with: deir prefs name "<name>"');
  } catch {
    // closed input: ask again next time
  } finally {
    rl.close();
  }
}
