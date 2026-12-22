// The dashboard as an installable app, added at build time: the web app manifest (/manifest.webmanifest), the
// icons (/assets/icons/, rendered from the Deir mark), the service worker (/sw.js, from src/pwa/sw.js with the
// build's files to keep), and the tags in index.html that point at them (iOS reads its own).
import crypto from 'node:crypto';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Plugin } from 'vite';

const ICONS = ['deir-192.png', 'deir-512.png', 'deir-maskable-512.png', 'apple-touch-icon.png'];
const iconDir = fileURLToPath(new URL('./src/assets/icons/', import.meta.url));
const swSource = fileURLToPath(new URL('./src/pwa/sw.js', import.meta.url));

export const MANIFEST = {
  name: 'Deir',
  short_name: 'Deir',
  description: 'Your AI company: agents at work, approvals that wait on you.',
  id: '/',
  start_url: '/',
  scope: '/',
  display: 'standalone',
  background_color: '#ffffff',
  theme_color: '#ffffff',
  icons: [
    { src: '/assets/icons/deir-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
    { src: '/assets/icons/deir-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
    { src: '/assets/icons/deir-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
  ],
};

const HEAD_TAGS = [
  '<link rel="manifest" href="/manifest.webmanifest" />',
  '<meta name="theme-color" content="#ffffff" media="(prefers-color-scheme: light)" />',
  '<meta name="theme-color" content="#0f1115" media="(prefers-color-scheme: dark)" />',
  '<link rel="apple-touch-icon" href="/assets/icons/apple-touch-icon.png" />',
  '<meta name="mobile-web-app-capable" content="yes" />',
  '<meta name="apple-mobile-web-app-capable" content="yes" />',
  '<meta name="apple-mobile-web-app-title" content="Deir" />',
  '<meta name="apple-mobile-web-app-status-bar-style" content="default" />',
];

export function pwa(): Plugin {
  return {
    name: 'deir-pwa',
    apply: 'build',
    transformIndexHtml: (html) => html.replace('</head>', `    ${HEAD_TAGS.join('\n    ')}\n  </head>`),
    generateBundle(_options, bundle) {
      for (const name of ICONS) {
        this.emitFile({ type: 'asset', fileName: `assets/icons/${name}`, source: fs.readFileSync(iconDir + name) });
      }
      this.emitFile({ type: 'asset', fileName: 'manifest.webmanifest', source: `${JSON.stringify(MANIFEST, null, 2)}\n` });
      // The scripts and styles of this build, kept at install; fonts and the rest are kept on first use.
      const files = Object.keys(bundle).filter((f) => f.startsWith('assets/') && /\.(js|css)$/.test(f)).sort();
      const precache = ['/assets/icons/deir-192.png', ...files.map((f) => `/${f}`)];
      const version = crypto.createHash('sha256').update(files.join('\n')).digest('hex').slice(0, 12);
      const sw = fs.readFileSync(swSource, 'utf8').replace("'__VERSION__'", JSON.stringify(version)).replace('__PRECACHE__', JSON.stringify(precache));
      this.emitFile({ type: 'asset', fileName: 'sw.js', source: sw });
    },
  };
}
