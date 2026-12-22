// Light and dark theme. The choice is "system" (default: follow the operating system), "light" or "dark",
// remembered in localStorage. The resolved theme is set as data-theme="light|dark" on <html>; the CSS
// tokens in styles/index.css switch on it (and on prefers-color-scheme before this script runs).

export type ThemeChoice = 'system' | 'light' | 'dark';
export type Theme = 'light' | 'dark';

const KEY = 'deir.theme';
const listeners = new Set<() => void>();
let choice: ThemeChoice = 'system';
let media: MediaQueryList | null = null;

function readChoice(): ThemeChoice {
  try {
    const v = window.localStorage.getItem(KEY);
    return v === 'light' || v === 'dark' ? v : 'system';
  } catch {
    return 'system';
  }
}

/** The theme on screen now. */
export function resolvedTheme(): Theme {
  if (choice !== 'system') return choice;
  return media?.matches ? 'dark' : 'light';
}

function apply(): void {
  const theme = resolvedTheme();
  const root = document.documentElement;
  root.dataset.theme = theme;
  root.style.colorScheme = theme;
  for (const l of listeners) l();
}

/** Call once before the first render. */
export function initTheme(): void {
  choice = readChoice();
  media = window.matchMedia('(prefers-color-scheme: dark)');
  media.addEventListener('change', () => {
    if (choice === 'system') apply();
  });
  apply();
}

export function themeChoice(): ThemeChoice {
  return choice;
}

export function setThemeChoice(next: ThemeChoice): void {
  choice = next;
  try {
    if (next === 'system') window.localStorage.removeItem(KEY);
    else window.localStorage.setItem(KEY, next);
  } catch {
    // not remembered when storage is disabled
  }
  apply();
}

export function subscribeTheme(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}
