// The department line of an agent file's text, for the picker of the "Add an agent" dialog.

/** The settings between the --- lines of an agent file, and the rest of it. */
function split(text: string): { head: string; rest: string } {
  const m = /^(\s*---[^\n]*\n[\s\S]*?)(\n---[\s\S]*)$/.exec(text);
  return m ? { head: m[1]!, rest: m[2]! } : { head: '', rest: text };
}

/** The department id an agent file names; "custom" when it names none (one saved before departments were asked for). */
export function departmentOf(text: string): string {
  return /^department:[ \t]*["']?([^"'#\s]+)/m.exec(split(text).head)?.[1] ?? 'custom';
}

/** The agent file with another department; "custom" takes the line out. A text with no settings stays as it is. */
export function withDepartment(text: string, department: string): string {
  const { head, rest } = split(text);
  if (!head) return text;
  const line = department === 'custom' ? '' : `\ndepartment: ${department}`;
  if (/^department:.*$/m.test(head)) return head.replace(/\r?\ndepartment:.*$/m, () => line) + rest;
  return head + line + rest;
}
