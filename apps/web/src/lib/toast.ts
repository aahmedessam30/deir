// What an action answered, shown on top of the page wherever it is scrolled: toast(...) from anywhere,
// drawn by <Toaster /> (components/ui/toaster.tsx). A form keeps the problem beside its field or its button;
// everything else a person presses says how it went here.

export interface ToastInput {
  kind: 'success' | 'error';
  text: string;
  link?: { href: string; label: string };
}
export interface Toast extends ToastInput {
  id: number;
}

/** How long a toast stays. An error stays longer: it says what to do next. */
export const TOAST_MS = { success: 6000, error: 12000 } as const;
/** The newest ones only: a phone has room for no more. */
export const MAX_TOASTS = 3;

let list: readonly Toast[] = [];
let nextId = 1;
const timers = new Map<number, ReturnType<typeof setTimeout>>();
const listeners = new Set<() => void>();

function set(next: readonly Toast[]): void {
  list = next;
  for (const [id, timer] of timers) {
    if (next.some((x) => x.id === id)) continue;
    clearTimeout(timer);
    timers.delete(id);
  }
  for (const l of listeners) l();
}

function arm(t: Toast): void {
  clearTimeout(timers.get(t.id));
  timers.set(t.id, setTimeout(() => dismissToast(t.id), TOAST_MS[t.kind]));
}

/** Show a message. The same message again takes the place of the first, so a second tap is seen too. */
export function toast(input: ToastInput): number {
  const t: Toast = { ...input, id: nextId++ };
  set([...list.filter((x) => x.kind !== t.kind || x.text !== t.text), t].slice(-MAX_TOASTS));
  arm(t);
  return t.id;
}

export function dismissToast(id: number): void {
  if (list.some((x) => x.id === id)) set(list.filter((x) => x.id !== id));
}

/** Someone is reading (pointer or focus on a toast): keep them all, until resumeToasts(). */
export function holdToasts(): void {
  for (const timer of timers.values()) clearTimeout(timer);
}
export function resumeToasts(): void {
  for (const t of list) arm(t);
}

export function currentToasts(): readonly Toast[] {
  return list;
}
export function subscribeToasts(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
