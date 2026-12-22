import { useSyncExternalStore } from 'react';
import { resolvedTheme, setThemeChoice, subscribeTheme, themeChoice, type Theme, type ThemeChoice } from '../lib/theme';

/** The theme choice (system, light, dark), the theme on screen, and a setter. */
export function useTheme(): { choice: ThemeChoice; theme: Theme; setChoice: (c: ThemeChoice) => void } {
  const choice = useSyncExternalStore(subscribeTheme, themeChoice, themeChoice);
  const theme = useSyncExternalStore(subscribeTheme, resolvedTheme, resolvedTheme);
  return { choice, theme, setChoice: setThemeChoice };
}
