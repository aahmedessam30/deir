import { useEffect, useState } from 'react';
import { searchWithoutToken, tokenFromSearch } from '../lib/session-token';

/**
 * The page's own ?token= (setup link, password reset link): read once, then taken out of the address
 * bar and history so it does not linger on screen or in the back button.
 */
export function usePageToken(): string {
  const [token] = useState(() => tokenFromSearch(window.location.search));
  useEffect(() => {
    if (!token) return;
    const { pathname, search, hash } = window.location;
    window.history.replaceState(window.history.state, '', `${pathname}${searchWithoutToken(search)}${hash}`);
  }, [token]);
  return token;
}
