# @deir/web: the Deir dashboard

A Vite + React + TypeScript single-page app, styled with Tailwind CSS v4. `npm run build` (at the repo
root) builds it into `apps/server/web-dist/`, and `deir office` serves it. The approved design is in the
`deir-design` mockups (`screens/*.dc.html`, `look.html`).

```sh
npm run build          # TypeScript packages, then this app (vite build)
npm run dev:web        # Vite on http://127.0.0.1:5173, /api forwarded to an office on 127.0.0.1:4417
                       # (DEIR_OFFICE_URL=http://127.0.0.1:<port> for another one)
npm test               # also type-checks this app and runs its pure-logic tests (test/*.test.ts)
```

In local mode open the dev server with the office's token: `http://127.0.0.1:5173/?token=<token>`.

## Conventions for the next milestones

**One screen, one file.** Each screen is `src/screens/<Name>.tsx` with a default export, self-contained
(its own data loading and layout, built from the shared components). A milestone replaces only its screen
file. Routes and the sidebar are in one place, `src/routes.tsx` (`NAV` and `createRouter()`); URL builders
are in `src/lib/paths.ts` (`paths.project(org, id)`, `paths.feature(...)`, ...). Use them for links.

| Route | Screen |
| --- | --- |
| `/` | Home |
| `/orgs/:org`, `/orgs/:org/work` (its Work tab) | Organization |
| `/orgs/:org/projects/:project`, `/projects/:project` (standalone) | Project |
| `.../features/:feature` (both forms) | FeatureFlow |
| `/work` (`?kind=&org=&project=&show=&q=`); `/features...` redirects here | Work |
| `/work/:org/:project/:feature`, `/work/:project/:feature` | FeaturePage |
| `/orgs/new`, `/projects/new?org=` | AddOrganization, AddProject |
| `/approvals`, `/communications`, `/communications/:thread`, `/office`, `/budget`, `/skills`, `/settings` | one file each |
| `/team?org=`, `/profile` | Team, Profile |
| `/login`, `/setup`, `/forgot`, `/reset` | sign-in screens (server mode only) |

**Design tokens** are CSS variables in `src/styles/index.css`, switched by `<html data-theme="light|dark">`
(the system theme until the person picks one; `src/lib/theme.ts`, `useTheme()`). Tailwind's default
palette is switched off: use the token utilities only, never raw hex values.

| Meaning | Utilities |
| --- | --- |
| Ground, sidebar, cards, inputs | `bg-bg`, `bg-side`, `bg-surface`, `bg-subtle` (table heads, info panels), `bg-band` (chips, bars), `bg-active` (current nav item) |
| Text | `text-ink`, `text-ink-2` (labels), `text-muted`, `text-faint` (placeholders) |
| Lines | `border-line`, `border-line-strong` (inputs, secondary buttons) |
| Actions | `bg-lapis text-on-lapis`, `hover:bg-lapis-hover`, `bg-lapis-bg text-lapis-ink` |
| Waiting on the human | `bg-gold text-on-gold` (counts, avatars), `text-gold-ink` (text, the mark), `bg-gold-bg` |
| Live work | `text-faience`, `bg-faience-bg`, the `live-dot` class (pulses unless reduced motion) |
| Success, danger | `text-malachite`, `bg-malachite-bg`, `text-ochre`, `bg-ochre-bg` |
| Fonts | `font-display` (Marcellus, headings), `font-sans` (Inter), `font-mono` (JetBrains Mono), `font-arabic` (IBM Plex Sans Arabic) |
| Shape | `rounded-btn` (9px), `rounded-card` (14px), `shadow-card` (none in dark) |

One colour, one meaning: do not use gold for decoration of actions, nor lapis for warnings. The fonts are
bundled from `@fontsource/*`; nothing loads from a CDN, because the office's Content-Security-Policy allows
only its own origin (no inline scripts, no inline `<style>`; React `style={...}` props are fine).

**Components** (`src/components`):

- `ui/button.tsx`: `Button` and `ButtonLink` (variants `primary`, `secondary`, `danger`, `ghost`; sizes
  `sm`, `md`, `lg`, `icon`), `buttonVariants` for anything else that should look like a button.
- `ui/card.tsx`: `Card`, `CardHeader({ title, note, action })`.
- `ui/badge.tsx`: `Badge({ tone: neutral | waiting | live | done | danger | action, dot })`, `CountBubble`.
- `ui/input.tsx`: `Input`, `Select`, `Label`, `Field({ label, hint, error, aside })` (render prop gives
  `id`, `describedBy`, `invalid`), `FormMessage({ kind: error | success | info })`.
- `ui/dialog.tsx`: `Dialog`, `ConfirmDialog` (native `<dialog>`).
- `PageHeader({ title, description, crumbs, actions })`, `ComingNext` (placeholder body).
- `brand.tsx`: `DeirMark`, `DeirLogo`, `LotusFrieze`, `TempleDrawing`; `icons.tsx`: `Icon({ name })` with the
  mockups' nav icons (other icons from `lucide-react`).
- `AppShell` (sidebar with the organization tree, live status, account menu; top bar with search
  placeholder and `ThemeToggle`), `AuthLayout` (sign-in screens), `UserMenu`.
- `src/lib/cn.ts`: `cn(...)` (clsx + tailwind-merge that knows the token colours).

**API client** (`src/lib/api.ts`): `api<T>(path, { method, body, signal })` returns parsed JSON or throws
`ApiError(status, message)`; `errorMessage(e)` for display. It sends the local-mode token as
`x-deir-token` (read once from `?token=` by `initToken()`, kept in sessionStorage, removed from the address
bar; `/setup` and `/reset` keep their own `?token=`) and the session cookie in server mode. A 401 fires
`UNAUTHORIZED_EVENT`, and the app goes to sign-in. Typed groups: `auth`, `account`, `org`, `workspace`; add
new groups next to them. `useApi(loader, deps)` (`src/hooks/useApi.ts`) gives `{ data, error, loading, reload }`.

**Auth** (`src/auth`): `useAuth()` gives `{ phase, mode, needsSetup, user, refresh, signOut }`; `useUser()`
inside the shell. Local mode has no sign-in screens and no password items.

**Live events** (`src/lib/events.ts`, `src/hooks/useEvents.ts`): one shared EventSource on `/api/events`
with reconnect and backoff.

```ts
const { status, last } = useEvents((e) => { if (e.project === id) reload(); });
// e: { company: string | null, project, at, type, actor?, feature?, data? }
// status: 'idle' | 'connecting' | 'open' | 'reconnecting'
```

**three.js** is a dependency at exactly `0.128.0` for the Office screen (it relies on r128 behaviour).
Import it only from the Office screen (ideally with a dynamic `import('three')`), so other screens do not
load it.
