import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { RouterProvider } from 'react-router';
import { initToken } from './lib/api';
import { initLocale } from './lib/i18n';
import { initTheme } from './lib/theme';
import { initPwa } from './pwa/register';
import { createRouter } from './routes';
import './styles/index.css';

// Before anything renders: take the local-mode token out of the address bar, set the theme and the language.
initToken();
initTheme();
initLocale();
initPwa();

const router = createRouter();


const root = document.getElementById('root');
if (!root) throw new Error('missing #root');
createRoot(root).render(
  <StrictMode>
    <RouterProvider router={router} />
  </StrictMode>,
);
