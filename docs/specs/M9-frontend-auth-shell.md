# M9 Specification: Encore Frontend SPA Shell, Landing Page, Authentication & Routing

## 1. Objective

Implement the M9 **Encore** React + TypeScript (strict, zero `any`) + Tailwind CSS single-page application in `frontend/` combining:

1. The **Encore** visual design system from `Encore_ ticket journey landing page.html` and `Encore_ log in or sign up.html` (dark theatre palette `#120d1c` / `#1d1630`, warm paper ticket `#f6ecd9`, amber `#ffb547` accent, `Fraunces` display serif + `Bricolage Grotesque` UI sans typography).
2. Clean layered frontend architecture (`api/`, `auth/`, `config/`, `context/`, `hooks/`, `validation/`, `components/`, `routes/`, `pages/`) built on top of M0's Vite + TypeScript + Tailwind + ESLint + Jest foundation and M2/M3's backend authentication endpoints (`POST /api/auth/register`, `POST /api/auth/login`, `GET /api/auth/me`, `POST /api/auth/logout`).
3. Full client-side routing (`/` Home landing page, `/login`, `/register`, `/events` protected placeholder for M10, `/admin` admin-only placeholder for M12, `/unauthorized`, and `*` Not Found), centralized `apiClient`, `AuthContext` + `useAuth`, `ProtectedRoute` / `AdminRoute`, accessible responsive `AppShell` (`360px` mobile to desktop), and strict WCAG AA accessibility + XSS safety invariants.

Following `AGENTS.md`:

- **No production or test code is written and no dependencies are installed before this spec (`docs/specs/M9-frontend-auth-shell.md`) and its dependency list are approved.**
- Once approved, M9 follows strict TDD (failing tests written and shown failing first before implementing production modules), adds zero `any` anywhere, never reads or edits `.env` / `.env.test` files, and leaves all changes uncommitted for review.

---

## 2. Requirements

### R1. Layer Architecture & Naming Conventions (`frontend/src/`)

Pages contain **zero `fetch` calls** and **zero raw token/storage manipulation**; all network, auth, validation, and routing concerns live in dedicated layers:

```text
frontend/
  .env.example                  # Documents VITE_API_BASE_URL=/api (no secrets/credentials)
  index.html                    # Loads Fraunces + Bricolage Grotesque fonts & title "Encore — Event Ticket Booking"
  src/
    config/
      env.ts                    # Typed environment reader for VITE_API_BASE_URL
    api/
      errors.ts                 # Typed ApiError & NetworkError classes + backend error parser
      apiClient.ts              # Single HTTP wrapper (Authorization injection, 401 single-flight hook, safe JSON parsing)
      authApi.ts                # Typed auth endpoint wrappers (register, login, getMe, logout)
    auth/
      tokenStorage.ts           # Existing M3 localStorage persistence (key: 'auth_token')
      jwtDecode.ts              # Untrusted client payload & exp decoder (display/pre-check only, never security)
      authClient.ts             # Existing M3 exports preserved for backwards compatibility
    validation/
      authValidation.ts         # Client-side rules mirroring M2 registerSchema & loginSchema
    context/
      AuthContext.tsx           # AuthProvider holding user/status, session restore, expiry timer, cross-tab sync
    hooks/
      useAuth.ts                # Hook consuming AuthContext with missing-provider guard
      useDocumentTitle.ts       # Route-aware document.title updater
      useRouteFocus.ts          # Moves focus to page <h1> / <main> on client-side route transitions
    components/
      AppShell.tsx              # Single <header>, single <nav>, skip link, responsive mobile menu, single <main>
      Button.tsx                # Accessible button primitive with loading state & Encore styling
      TextField.tsx             # Controlled input with label, aria-describedby error, aria-invalid, optional password toggle
      Alert.tsx                 # Form/page alert banner (role="alert" / role="status")
      Spinner.tsx               # Accessible loading indicator for session restoration
      Card.tsx                  # Surface card primitive using Encore tokens
      EncoreTicketCard.tsx      # Static tilted paper ticket preview from Encore auth design
      TicketJourneyStage.tsx    # Scroll-driven interactive Encore 3D ticket journey stage for Home
    routes/
      redirectUtils.ts          # Safe relative ?next= sanitizer (blocks open redirects)
      ProtectedRoute.tsx        # Requires authenticated session; shows Spinner while restoring; redirects to /login?next=...
      AdminRoute.tsx            # Requires authenticated ADMIN; renders/redirects to /unauthorized for USER
      PublicOnlyRoute.tsx       # Redirects already logged-in users away from /login and /register
      AppRouter.tsx             # Single declarative route table
    pages/
      HomePage.tsx              # Encore ticket journey landing page + M10 CTA placeholder + session summary
      LoginPage.tsx             # Split-screen Encore Auth layout in Login mode
      RegisterPage.tsx          # Split-screen Encore Auth layout in Sign up mode
      EventsPlaceholderPage.tsx # Protected placeholder ("Event dashboard arrives in M10")
      AdminPlaceholderPage.tsx  # Admin-only placeholder ("Admin event dashboard arrives in M12")
      UnauthorizedPage.tsx      # 403 Unauthorized screen
      NotFoundPage.tsx          # 404 Not Found screen
    App.tsx                     # Root composition (BrowserRouter/Router wrapper + AuthProvider + AppRouter)
    main.tsx                    # React root entry
    index.css                   # Tailwind v4 + Encore CSS design tokens
```

- **File Naming Rules**:
  - React components, contexts, routes, and pages: `PascalCase.tsx` (`AppShell.tsx`, `LoginPage.tsx`, `AuthContext.tsx`).
  - Hooks: `use<Name>.ts` (`useAuth.ts`, `useDocumentTitle.ts`).
  - Non-UI modules (API, config, validation, storage, utilities): `camelCase.ts` (`apiClient.ts`, `authValidation.ts`).
  - Test files in `frontend/tests/`: `<name>.test.ts` / `<name>.test.tsx`, plus `frontend/tests/mocks/` for MSW server and handlers.

---

### R2. Environment Configuration (`frontend/.env.example` & `frontend/src/config/env.ts`)

- Create `frontend/.env.example`:
  ```dotenv
  # Base URL for backend API requests (uses Vite dev proxy in development)
  VITE_API_BASE_URL=/api
  ```
- `VITE_API_BASE_URL` is a public client routing prefix—never a secret and never contains credentials.
- `frontend/src/config/env.ts` reads `VITE_API_BASE_URL` safely in both Vite (`import.meta.env`) and Jest (`process.env`, avoiding ESM-only `import.meta` syntax errors under CommonJS `ts-jest`), trims trailing slashes, and defaults to `'/api'` when unset.
- Only requests rooted at the configured `apiBaseUrl` are constructed by `apiClient`; arbitrary external URLs are rejected.

---

### R3. Centralized API Client (`frontend/src/api/apiClient.ts` & `errors.ts`)

Every HTTP call in the app goes exclusively through `apiClient`:

1. **Typed Error Hierarchy (`errors.ts`)**:
   - `ApiError`: `{ statusCode: number; code: string; message: string; isServerError: boolean }`
     - Reads backend `{ statusCode, code, message }` JSON shape from M1–M3 (`errorHandler`).
     - For `statusCode >= 500`, `ApiError.userMessage` (and normalized `message` surfaced to UI) is fixed to a generic message (`"Something went wrong on our end. Please try again."`), discarding raw SQL, stack traces, or internal details.
     - For non-JSON or malformed error bodies, falls back cleanly to `ApiError` (`code: 'INVALID_RESPONSE'`) without throwing a `SyntaxError` to UI callers.
   - `NetworkError`: distinct class (`name = 'NetworkError'`) thrown when `fetch` rejects (offline, DNS failure, connection refused) or body stream fails, allowing UI forms to display a retry-friendly message distinct from server validation/auth errors.
2. **Authorization Header Enforcement (Security Rule)**:
   - Reads the active JWT from the injected `getToken()` callback (backed by `tokenStorage`).
   - Attaches `Authorization: Bearer <token>` when a non-empty token exists; omits `Authorization` when no token exists.
   - **Explicitly strips/ignores any `Authorization` header passed by caller options** (`requestHeaders` are sanitized case-insensitively before applying the client's stored token), ensuring component or feature code can never spoof or override `Authorization`.
3. **Single-Flight `401` Session-Expired Handling**:
   - Requests may mark `skipUnauthorizedHandler: true` (used strictly for `POST /api/auth/login`, where `401 INVALID_CREDENTIALS` indicates bad credentials, not an expired session).
   - For all other requests returning HTTP `401`, `apiClient` invokes the registered `onUnauthorized()` callback **at most once per active session** using an idempotent single-flight guard (`unauthorizedNotified` flag reset only when a new valid login succeeds), preventing duplicate logouts, duplicate alerts, or redirect loops when multiple concurrent requests return `401`.
4. **Zero Sensitive Logging**:
   - `apiClient` and `authApi` NEVER pass tokens, `Authorization` headers, or plaintext passwords to `console.log`, `console.info`, `console.warn`, or `console.error`.

---

### R4. Authentication Contracts & Validation (Aligned with Actual Backend M2 + M3)

> **Important Reconciliation Note**: The M2/M3 backend in this repository ALREADY implements:
>
> - `POST /api/auth/register` -> returns **`201 { user: { id, email, role, createdAt } }` (NO `token` returned)** and uses `z.strictObject({ email, password })` (rejecting extra fields such as `name`, `role`, or `terms` with `400 VALIDATION_ERROR`).
> - `POST /api/auth/login` -> returns **`200 { token, user: { id, email, role, createdAt } }`** (`401 INVALID_CREDENTIALS` `"Invalid email or password"` for both wrong email and wrong password).
> - `GET /api/auth/me` -> returns **`200 { user: { id, role } }`** (`401 UNAUTHORIZED` if missing, invalid, expired, or logged out).
> - `POST /api/auth/logout` -> revokes token in PostgreSQL `revoked_tokens` and returns **`200 { message: 'Logged out successfully' }`**.

Client-side validation (`frontend/src/validation/authValidation.ts`) mirrors M2 `backend/src/auth/authSchemas.ts`:

- **Email (Register & Login)**:
  - Trimmed before validation and before sending to the API.
  - Required (`"Enter your email address."`), valid email format (`/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/`), max `254` characters.
- **Password (Register)**:
  - **Never trimmed** (spaces count toward password length and value).
  - Required (`"Choose a password."`).
  - Minimum `8` characters (`password.length >= 8`).
  - Maximum `72` UTF-8 bytes (`new TextEncoder().encode(password).length <= 72`) — properly rejecting multi-byte characters (e.g., 19 four-byte emoji = 76 bytes).
  - Complexity rules matching M2 `registerSchema`: at least 1 uppercase letter (`/[A-Z]/`), 1 numeric digit (`/[0-9]/`), and 1 special character (`/[^A-Za-z0-9\s]/`).
  - Encore 3-segment strength bar (`#bar`) + live requirement hint (`#pwh`) updating as the user types.
- **Password (Login)**:
  - **Never trimmed**.
  - Required (`"Enter your password."`).

---

### R5. `AuthContext`, Session Restoration, Expiry & Cross-Tab Sync

1. **State Exposed via `useAuth()`**:
   - `user: SessionUser | null` (`{ id: string; role: UserRole; email?: string }` — never contains `password` or `passwordHash`).
   - `status: 'restoring' | 'authenticated' | 'unauthenticated'` (`isLoading = status === 'restoring'`).
   - `sessionMessage: string | null` (e.g. `"Your session has expired. Please log in again."` or `"Account created. Log in to continue."`).
   - `login(input: LoginInput): Promise<void>`
   - `register(input: RegisterInput): Promise<void>`
   - `logout(): Promise<void>`
   - `clearSessionMessage(): void`
2. **Startup / Reload Restoration**:
   - Reads `auth_token` from `localStorage`. If absent, immediately enters `'unauthenticated'` without calling `/api/auth/me`.
   - Parses JWT payload client-side via `jwtDecode.ts` (`sub`, `role`, numeric `exp` > `iat`) **purely as an untrusted pre-check & display hint** (explicitly documented: decoding a JWT in the browser proves nothing and is never a security check).
   - If the token is malformed or already expired (`exp * 1000 <= Date.now()`), clears `localStorage` immediately and enters `'unauthenticated'` without crashing or flashing protected screens.
   - Otherwise, stays in `'restoring'` (showing `<Spinner />` on protected routes) and verifies the token authoritatively via `GET /api/auth/me`:
     - `200 OK`: sets `user` from the server response (`{ id, role }`, optionally retaining matching non-sensitive display email if present from same-session login, never trusting client claims over server `id`/`role`).
     - `401` / invalid response: clears `localStorage` and enters `'unauthenticated'`.
3. **Active Expiry Timer & `401` Handling**:
   - Schedules a clamped `setTimeout` (`Math.min(msUntilExpiry, 2_147_483_647)`) when authenticated so an expired token clears state and notifies the user automatically even while idle; clears the timer on logout/unmount.
   - Registers the single-flight `onUnauthorized` handler on `apiClient` so any `401` logs out cleanly, sets `sessionMessage`, and lets `ProtectedRoute` redirect to `/login?next=<originalPath>` once without looping.
4. **Cross-Tab Logout Sync**:
   - Listens to `window` `'storage'` events for `AUTH_TOKEN_STORAGE_KEY` (`'auth_token'`); when another tab clears or removes the token (`event.newValue === null`), immediately resets local `AuthContext` state to `'unauthenticated'` and cancels timers.
5. **M3 Backwards Compatibility**:
   - `<App fetchFn={...} />` continues accepting optional `fetchFn?: FetchLike` (defaulting to `globalThis.fetch`, which MSW intercepts in tests), and [authSession.test.tsx](file:///D:/Event_Ticket_Booking/frontend/tests/authSession.test.tsx) verifies session continuity and role restoration through the active Encore navigation controls (`Log out`, `Admin`, `Sign in`, `Get tickets`) without any `"Signed in"` / `"Not signed in"` status box.

---

### R6. Screens, Encore UI Design & Routing (`AppRouter.tsx`)

All routes are declared in one router file (`frontend/src/routes/AppRouter.tsx`) inside `<AppShell>`:

1. **`/` — Home (`HomePage.tsx`)**:
   - Implements the **Encore Ticket Journey Landing Page** (`Encore_ ticket journey landing page.html`):
     - Ambient radial glow, hero header, scroll-driven 3D flipping paper ticket (`ADMIT ONE` front -> event details + `PAID` stamp + QR stub back), category rail (`Concert`, `Film`, `Comedy`, `Sports`), row-by-row seat map with held countdown chip, step captions + indicator dots, confetti burst on gate tear (respecting `prefers-reduced-motion`), and ending CTA section (`"That was the fun part. Booking is plain and fast."` -> `"Browse events"` link to `/events` or `/login`).
     - Includes an accessible session status card (confirming active role `"Signed in as USER"` / `"Signed in as ADMIN"` with `"Log out"` or `"Not signed in"` prompt with links to Login/Register) so M3 session checks remain visible and verifiable.
     - Scroll progress is driven via React state + `window.scrollY` / `requestAnimationFrame` + CSS 3D transforms (zero `gsap`/`lenis` external scripts).
2. **`/login` — Login (`LoginPage.tsx`, wrapped in `PublicOnlyRoute`)**:
   - Implements the **Encore Log In / Sign Up** split-screen layout (`Encore_ log in or sign up.html`):
     - Left `<aside>` (hidden below `860px` matching design): Encore tilted static paper ticket (`Concert / Neon Parade Live / Riverfront Arena / Sat 20 Dec, 8:00 pm / Seat C6 / ADMIT ONE`) and quote.
     - Right form card: `Log in` / `Sign up` navigation tabs (`aria-current="page"` / active tab indicator routing between `/login` and `/register`), `"Welcome back"` heading, controlled `Email` and `Password` inputs (`autoComplete="email"`, `autoComplete="current-password"`), `Show`/`Hide` password button, inline validation messages, form-level `role="alert"` error for `401 INVALID_CREDENTIALS` (`"Invalid email or password"`) or `NetworkError`, disabled submit button (`"Logging in…"`) with synchronous `useRef` double-submit lock.
     - Clears `password` from React state in `finally` after request settles; preserves `email` on error.
     - Redirects on success to validated relative `?next=` path (ignoring external/protocol-relative open redirects such as `?next=https://evil.test` or `?next=//evil.test`) or `/` (Home).
3. **`/register` — Register (`RegisterPage.tsx`, wrapped in `PublicOnlyRoute`)**:
   - Same Encore split-screen layout with `Sign up` tab active and `"Create your account"` heading.
   - Controlled `Email` (`autoComplete="email"`) and `Password` (`autoComplete="new-password"`) inputs, `Show`/`Hide` toggle, Encore 3-segment strength bar + live M2 password checklist hint.
   - Sends strictly `{ email: email.trim(), password }` to `POST /api/auth/register` (no `role`, no extra keys).
   - Maps `409 CONFLICT` directly to the Email field error (`aria-invalid="true"`, `aria-describedby`); displays `400 VALIDATION_ERROR` or `NetworkError` clearly while preserving typed email and clearing password state after request completion.
   - On `201 Created`: displays Encore's confirmation state (`"Welcome to Encore"` / `"Account created. Log in to continue."`) and/or navigates to `/login` with a status banner prompting the user to sign in (since M2 `/register` does not issue a JWT).
4. **`/events` — Events Placeholder (`EventsPlaceholderPage.tsx`, wrapped in `ProtectedRoute`)**:
   - Placeholder screen announcing the upcoming M10 Event Discovery & Booking Dashboard.
5. **`/admin` — Admin Placeholder (`AdminPlaceholderPage.tsx`, wrapped in `AdminRoute`)**:
   - Protected strictly by `AdminRoute` (`role === 'ADMIN'`). If a logged-in `USER` navigates to `/admin`, renders/redirects to `/unauthorized` immediately with zero admin content rendered at any point.
6. **`/unauthorized` — Unauthorized (`UnauthorizedPage.tsx`)**:
   - Clear `403` access notice in Encore theme with links back to `/` and `/events`.
7. **`*` — Not Found (`NotFoundPage.tsx`)**:
   - Clear `404` page in Encore theme with link back to `/`.

---

### R7. App Shell, Responsiveness, Focus & Accessibility Baseline

- **Landmarks**: Every rendered route has **one `<header>`**, **one `<nav aria-label="Main navigation">`**, and **one `<main id="main-content" tabIndex={-1}>`**. (On `/login` and `/register`, the split-screen ticket `<aside>` sits inside `<main>` alongside the card, or uses a `<div>` decorative panel if avoiding complementary landmark clutter, preserving the exact visual split layout.)
- **Role-Aware Navigation Links**:
  - **Brand Logo**: `Encore` (`/`), returning Home without a separate `Home` nav button.
  - **Logged out**: `Sign in` (`/login`) and `Get tickets` (`/register` pill button) **only** — no `Home` link, no `Events` link, no `Admin` link, no `Log out` button, and no `"Signed in"` / `"Not signed in"` status box.
  - **Logged in (`USER`)**: `Get tickets` (`/events` pill button) and `Log out` button — no `Home` link, no `Events` link, no `Admin` link, and no status box.
  - **Logged in (`ADMIN`)**: `Admin` (`/admin`), `Get tickets` (`/events` pill button), and `Log out` button — no `Home` link, no `Events` link, and no status box.
  - Active route link carries `aria-current="page"`.
- **Responsive Mobile Drawer (`360px` to `1280px+`)**:
  - Below `768px` (`md` breakpoint), nav links collapse into an accessible toggle button (`aria-expanded`, `aria-controls="mobile-nav"`, `aria-label="Toggle navigation menu"`).
  - Mobile menu closes automatically on route navigation and on pressing `Escape`, returning focus to the toggle button when closed via `Escape`.
- **Accessibility Requirements**:
  - Skip-to-content link (`<a href="#main-content">Skip to main content</a>`) visually revealed on keyboard focus (`sr-only focus:not-sr-only`).
  - Every input has an explicit `<label htmlFor=...>`.
  - Field errors are connected via `aria-describedby` and `aria-invalid="true"`.
  - Form-level server/network errors render inside `role="alert"`.
  - Visible focus ring (`outline: 3px solid #ffb547; outline-offset: 2px`) on all interactive controls.
  - Correct heading order (`h1` -> `h2` -> `h3`, never skipping levels).
  - Route change updates `document.title` (`"Encore — <Page Title>"`) and shifts focus cleanly to the page's primary `<h1>` (or `<main>` fallback) on client-side navigation.
  - **Contrast Baseline**: Dark theatre Encore palette meets WCAG 2.1 AA (`>= 4.5:1` normal text, `>= 3:1` large text/UI): `#f5eee2` on `#120d1c` (~16.5:1), `#a79fb6` on `#120d1c` (~7.0:1) & `#1d1630` (~6.5:1), `#1c1426` on `#ffb547` (~9.8:1), `#ff7a8a` on `#120d1c` (~6.2:1).
  - **XSS & Safety**: Zero `dangerouslySetInnerHTML` anywhere (enforced via ESLint `no-restricted-syntax` rule + automated static test).

---

### R8. ESLint, Prettier & Tooling Configuration

- Keep `frontend/eslint.config.mjs` enforcing `@typescript-eslint/no-explicit-any: 'error'`, `@typescript-eslint/no-unused-vars`, `react-hooks`, `react-refresh`, and Prettier compatibility, PLUS add an explicit ESLint restriction forbidding `dangerouslySetInnerHTML` (zero new ESLint plugins required).
- Keep root `.prettierrc` and `.husky/` pre-commit checks covering `frontend/` lint, format, typecheck, and tests.
- Update `README.md` with frontend installation/dev/test commands and the `localStorage` security trade-off note.

---

## 3. Design Decisions, Trade-offs & Recommendations

### Decision 1 — Token Storage (`localStorage` vs `sessionStorage` vs Memory-Only)

- **Options**:
  1. **In-memory React state only**: Immune to persistent storage reads by XSS, but loses session on any refresh/revisit and cannot sync across tabs.
  2. **`sessionStorage`**: Survives page refresh in the active tab, but loses session when closing/reopening the tab (breaking M3 revisit continuity) and does not synchronize logout across tabs.
  3. **`localStorage` (`auth_token`, Chosen — preserves M3 baseline)**: Survives refresh/revisit AND emits browser `storage` events so logging out in one tab logs out all other open tabs automatically.
- **Trade-off & Risk**: `localStorage` is readable by any JavaScript executing on the origin (XSS risk). Mitigated strictly by React's plain-text escaping, forbidding `dangerouslySetInnerHTML` via ESLint + tests, never embedding tokens in URLs/DOM/logs, and keeping the backend `POST /api/auth/logout` revocation list. Documented explicitly in `README.md` (with `HttpOnly` cookies noted as the production defense upgrade).

### Decision 2 — Session Restoration After Refresh (`GET /api/auth/me` + Untrusted JWT Pre-Check)

- **Context**: Unlike a stateless-only backend, M3 already added `GET /api/auth/me` and `POST /api/auth/logout`.
- **Chosen Approach**: Read `auth_token` from `localStorage`, run a structural + `exp` check on the decoded JWT payload **strictly as an untrusted client pre-check** (discarding malformed or expired tokens immediately without firing a doomed request), and then verify authoritatively with `GET /api/auth/me` while rendering a `<Spinner />` so protected pages never flash.
- **Explicit Security Rule**: **Decoding a JWT payload in the browser proves nothing and is never a security check**—any user can craft base64url JSON in `localStorage`. The backend (`GET /api/auth/me` and protected API endpoints verifying HS256 signature + `RevokedToken`) is the sole authority.
- **Alternative**: Rely purely on client-side JWT decoding without calling `GET /api/auth/me` (rejected: fails to detect tokens revoked via `POST /api/auth/logout`, breaks M3 Test 37–38, and contradicts server-as-authority).

### Decision 3 — Handling `401 Unauthorized` & Preventing Loops / Double Logouts

- **Chosen Approach**: `apiClient` attaches a single-flight guard around `onUnauthorized()` (firing once when transitioning out of an active/restoring session, ignored for `POST /api/auth/login` credential errors), clears `localStorage`, sets `"Your session has expired. Please log in again."`, and `ProtectedRoute` redirects once to `/login?next=<safeCurrentPath>` (never redirecting if already on `/login` or `/register`).
- **Alternative**: Let every failing request independently call `logout()` and `navigate('/login')` (rejected: concurrent requests trigger repeated state clears, repeated logout calls, and redirect flicker).

### Decision 4 — Active Token Expiry While App Is Open

- **Chosen Approach**: Validate expiry at startup (local `exp` pre-check + `/api/auth/me`), on every `401` response, **and** via a clamped `setTimeout` computed from decoded `exp` that clears the session and informs the user when the token's lifetime elapses while idle.
- **Alternative**: React only on startup and next API `401` (simpler with zero timers, but leaves stale authenticated UI visible indefinitely on an idle tab).

### Decision 5 — Development CORS (Vite Proxy vs Backend CORS Middleware)

- **Chosen Approach (Recommended)**: Reuse the existing Vite dev server proxy (`frontend/vite.config.ts` forwarding `/api` -> `http://localhost:3000`) with `VITE_API_BASE_URL=/api`. Requires **zero backend code changes** and works identically in production when served from the same origin.
- **Alternative**: Install `cors` middleware on the Express backend (`backend/src/app.ts`) allowing `http://localhost:5173` (rejected for M9: unnecessary surface area; if chosen later, requires its own backend CORS integration tests).

### Decision 6 — Post-Register Flow (Immediate Login vs Redirect/Confirm to Login)

- **Context**: In the actual M2 backend (`backend/src/controllers/authController.ts`), `POST /api/auth/register` returns `201 { user }` **without** a JWT token.
- **Chosen Approach (Recommended)**: On `201 Created`, redirect to `/login` (or show Encore's `#done` confirmation panel linking to `/login` with `"Account created. Log in to continue."`) so the user signs in cleanly via `POST /api/auth/login`.
- **Alternative**: Chain a second automatic `POST /api/auth/login` immediately after `POST /api/auth/register` (rejected: hides the authentication step, keeps the password across two sequential network calls, and creates an ambiguous half-succeeded state if `/register` succeeds and `/login` fails).

### Decision 7 — Register Form Fields (`Encore_ log in or sign up.html` vs M2 `registerSchema`)

- **Context**: `Encore_ log in or sign up.html` includes `Full name` and a `Terms` checkbox on Sign up, plus a `Forgot password?` link on Log in. However, M2 `registerSchema` (`z.strictObject({ email, password })`) rejects `name` and `terms` with `400 VALIDATION_ERROR`, and password reset is out of scope in M9.
- **Chosen Approach (Recommended)**: Keep the full Encore visual design (split-screen ticket `<aside>`, `Log in` / `Sign up` tabs, Show/Hide password toggle, 3-bar strength meter, inline error styling) while rendering strictly the fields backed by the M2 API (`Email` and `Password`) and omitting unused `Full name`, `Terms`, and `Forgot password?` controls.
- **Alternative**: Render `Full name` / `Terms` purely client-side and strip them before calling `POST /api/auth/register` (rejected: misleads users into thinking their name is saved on their account/tickets when the backend stores only `email` and `passwordHash`).

### Decision 8 — Minimal Header Controls & Admin Navigation Hiding

- **Chosen Approach**: Matching `Encore_ ticket journey landing page.html`, the fixed header renders `Encore` (logo linking to `/`) plus `Sign in` (`/login`) and `Get tickets` (`/register`) when logged out, omitting `Home`, `Events`, and any `"Signed in"` / `"Not signed in"` status box. When authenticated, `Get tickets` routes to `/events`, `Log out` signs out, and `Admin` (`/admin`) appears only when `user.role === 'ADMIN'`.
- **Security Note**: Hiding `Admin` links and guarding `/admin` with `AdminRoute` is **UX convenience only, never security**—a user can tamper with client code or `localStorage`, so the backend's `authenticate` + `requireRole('ADMIN')` middleware remains the sole security boundary.
- **Alternative**: Render `Home`, `Events`, and an explicit `"Signed in as USER/ADMIN"` status badge in the header (rejected per user review in favor of the minimal Encore header layout).

### Decision 9 — Encore Scroll-Driven Landing Page (Pure React+CSS vs `gsap` + `lenis`)

- **Chosen Approach (Recommended)**: Implement `TicketJourneyStage.tsx` using pure React state (`scroll` listener + `requestAnimationFrame` + `prefers-reduced-motion` check) and CSS 3D transforms (`perspective`, `rotateY`, CSS custom properties) instead of loading CDN/npm `gsap` and `lenis`.
- **Alternative**: Install `gsap` and `lenis` npm dependencies to replicate the HTML prototype's script directly (rejected: adds two heavy third-party runtime dependencies for a single landing showcase and complicates JSDOM testing).

### Decision 10 — Styling Tokens & Small Reusable Component Set

- **Chosen Approach**: Tailwind CSS utility classes backed by Encore CSS custom properties (`--bg`, `--srf`, `--tx`, `--mut`, `--acc`, `--paper`, `--ink`, `--err`, `--ok`) in `frontend/src/index.css`, canonical dark theatre palette (no light/dark toggle since theme switching is out of scope, guaranteeing WCAG AA contrast >= 6.5:1), and five shared UI primitives (`Button`, `TextField`, `Alert`, `Spinner`, `Card`) plus Encore's `EncoreTicketCard` and `TicketJourneyStage`.
- **Alternative**: Install a component library (MUI / Chakra / Radix) (rejected: bloats bundle, fights Encore's bespoke paper-ticket design, and adds unnecessary dependencies).

### Decision 11 — Test Runner (`Jest` vs `Vitest`) & Existing M0 `App.test.tsx`

- **Test Runner**:
  - **Option A (Recommended — aligned with `AGENTS.md` & M0/M3)**: Keep existing **Jest** (`jest` + `ts-jest` + `jest-environment-jsdom` + `@testing-library/react` + `@testing-library/user-event`) and add `msw` + `jest-axe` + `@types/jest-axe`. Keeps M0/M3 tests and root `package.json` (`npm --prefix frontend test`) consistent with `AGENTS.md` (`Stack: ... Jest`).
  - **Option B**: Replace Jest with **Vitest** (`vitest`, `jsdom`, `@vitest/coverage-v8`) as mentioned in the M9 prompt template (gives native ESM support for MSW v2 without Jest CJS transform configuration, at the cost of migrating M0/M3 tests off Jest).
- **Existing M0 `App.test.tsx` Heading (`<h1>Event Ticket Booking</h1>`)**:
  - **Option A (Recommended if preserving M0 test strictly untouched)**: Render the Home hero `<h1>` as `"Encore Event Ticket Booking — Your night out starts with a ticket."` (or keep `"Event Ticket Booking"` in the Home `<h1>` and `"Your night out starts with a ticket."` as a prominent `<h2>` / visual display tagline) so `App.test.tsx` passes with zero test edits (`AGENTS.md`: "Never weaken or delete a test to make it pass").
  - **Option B (Recommended if matching `Encore_ ticket journey landing page.html` verbatim)**: Explicitly approve updating `App.test.tsx`'s M0 placeholder assertion from `/event ticket booking/i` to `/your night out.*starts with a ticket/i` (mirroring M3 updating `health.test.ts` when `GET /api/health` evolved).

---

## 4. Acceptance Criteria

1. **Dependencies Approved & Clean**: Only explicitly approved packages are added to `frontend/package.json`.
2. **Design Fidelity & Responsive Shell**: `/` matches `Encore_ ticket journey landing page.html` and `/login` + `/register` match `Encore_ log in or sign up.html` cleanly across `360px`, `768px`, and `1280px` widths.
3. **Strict Layering & TypeScript**: Zero `any`, zero `fetch` inside `pages/`, zero `dangerouslySetInnerHTML`, `frontend/.env.example` committed with `VITE_API_BASE_URL=/api` and zero `.env` reads/edits.
4. **Full Auth & Route Guard Correctness**: Register, Login, Session Restore (`GET /api/auth/me` + untrusted JWT pre-check), Logout (`POST /api/auth/logout` + cross-tab sync), single-flight `401` redirect with safe `?next=`, `ProtectedRoute`, `AdminRoute`, `PublicOnlyRoute`, `/unauthorized`, and `*` Not Found all pass MSW + unit tests.
5. **Accessibility & Safety**: Zero `jest-axe` violations on Register, Login, Home, and `AppShell`; WCAG AA contrast met; keyboard-only navigation + mobile Escape handling verified; plain-text XSS escaping verified; tokens/passwords never logged or exposed in URL/DOM.
6. **TDD Evidence & Checks**: All 79 test cases (plus preserved M3 `authSession.test.tsx` tests) are written failing first (TDD Red), followed by passing `npm --prefix frontend run typecheck`, `build`, `lint`, `test`, and root `format:check`, with zero git commits.

---

## 5. Test Plan & Required Test Cases

All tests below MUST be written failing first (TDD Red) before implementing M9 production modules. MSW handlers in `frontend/tests/mocks/handlers.ts` mirror the exact M2/M3 backend contracts (`POST /api/auth/register`, `POST /api/auth/login`, `GET /api/auth/me`, `POST /api/auth/logout`, plus test protected/admin endpoints as needed).

### Group A — API Client (`frontend/tests/apiClient.test.ts`, unit tests, no browser DOM)

| #   | Test Case                                                  | Verification                                                       |
| --- | ---------------------------------------------------------- | ------------------------------------------------------------------ |
| 1   | Adds `Authorization: Bearer <token>` when token exists     | Request sends `Authorization: Bearer <token>`.                     |
| 2   | Sends no `Authorization` header when no token exists       | `Authorization` header is absent.                                  |
| 3   | Successful response returns parsed JSON body               | `200`/`201` JSON payload returned strongly typed.                  |
| 4   | Backend error response mapped to `ApiError`                | `{ statusCode, code, message }` parsed into typed `ApiError`.      |
| 5   | Network failure mapped to `NetworkError`                   | Rejected `fetch` throws `NetworkError`, distinct from `ApiError`.  |
| 6   | Non-JSON response body does not crash app                  | Returns structured `ApiError` without unhandled `SyntaxError`.     |
| 7   | Simultaneous `401` responses trigger `onUnauthorized` once | 3 concurrent `401` calls invoke `onUnauthorized` exactly `1` time. |
| 8   | `500` error surfaces generic message without internals     | Raw SQL/stack in server body is hidden behind generic message.     |
| 9   | Base URL comes from environment variable                   | Request URL starts with configured `VITE_API_BASE_URL`.            |
| 10  | Never logs tokens or passwords                             | Spies on `console.*` show zero token or password substrings.       |

### Group B — Auth State & Session (`frontend/tests/authContext.test.tsx`)

| #   | Test Case                                                | Verification                                                                                |
| --- | -------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| 11  | Initial state with no stored token is logged out         | `status === 'unauthenticated'`, `user === null`.                                            |
| 12  | Valid stored token restores logged-in state after reload | Remounting provider with valid token calls `/api/auth/me` -> `authenticated`.               |
| 13  | Expired stored token is cleared and logged out           | Past `exp` clears `localStorage` and sets `unauthenticated`.                                |
| 14  | Malformed/tampered stored token cleared without crash    | Bad token string clears `localStorage` cleanly -> `unauthenticated`.                        |
| 15  | Login stores token in `localStorage` and sets user       | `localStorage.getItem('auth_token')` set; `user` populated from response.                   |
| 16  | Logout clears token/user and redirects to Login          | Calls `POST /api/auth/logout`, clears `localStorage`, clears `user`, navigates to `/login`. |
| 17  | Logout in one tab logs out other tabs                    | Dispatching `storage` event clearing `auth_token` logs out open session.                    |
| 18  | User object never contains password or hash              | `user` keys exclude `password` and `passwordHash`.                                          |
| 19  | Role and email come from server response, not form input | Manipulated/typed values never override server `user` fields.                               |

_(Plus existing M3 tests 37, 38, 38b, 39 in `frontend/tests/authSession.test.tsx` remain passing.)_

### Group C — Register Form (`frontend/tests/registerPage.test.tsx`)

| #   | Test Case                                                      | Verification                                                                                |
| --- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| 20  | All fields render with accessible labels                       | Email and Password inputs found by label.                                                   |
| 21  | Empty email shows error and sends no request                   | Inline email error shown; MSW receives 0 calls.                                             |
| 22  | Invalid email format shows error and sends no request          | Inline email error shown; MSW receives 0 calls.                                             |
| 23  | Password < 8 chars shows error and sends no request            | Inline password error shown; MSW receives 0 calls.                                          |
| 24  | Password > 72 UTF-8 bytes shows error (multi-byte check)       | E.g. 19 four-byte emoji (`76` bytes, `38` UTF-16 code units) rejected client-side; 0 calls. |
| 25  | Email is trimmed before sending                                | `"  alice@example.com  "` sent as `"alice@example.com"`.                                    |
| 26  | Valid input sends exact backend fields and no `role`           | Payload keys strictly `['email', 'password']`.                                              |
| 27  | Submit disabled during request; double-click sends once        | Button disabled + loading text; MSW receives 1 POST.                                        |
| 28  | `409` duplicate email shows clear message on email field       | Email field error displays server conflict message.                                         |
| 29  | `400` server error shows validation message                    | Alert/field shows server validation feedback.                                               |
| 30  | Network failure shows retry message and preserves typed email  | Retry message displayed; email kept; password cleared safely.                               |
| 31  | Success follows Decision 6 (redirect/confirm to Login)         | Transitions cleanly to Login with success notice without fake token.                        |
| 32  | Password field is masked and has `autocomplete="new-password"` | `type="password"` by default with `autoComplete="new-password"`.                            |

### Group D — Login Form (`frontend/tests/loginPage.test.tsx`)

| #   | Test Case                                               | Verification                                                     |
| --- | ------------------------------------------------------- | ---------------------------------------------------------------- |
| 33  | Fields render with labels                               | Email and Password inputs found by label.                        |
| 34  | Empty fields show errors and send no request            | Inline errors on both; MSW receives 0 calls.                     |
| 35  | Valid input sends strictly `email` and `password`       | Payload keys strictly `['email', 'password']` (trimmed email).   |
| 36  | Wrong email and wrong password show identical message   | Both `401` cases render the exact same alert text.               |
| 37  | Error message never reveals which field was wrong       | Text does not claim email missing vs password wrong.             |
| 38  | Submit disabled during request; double-click sends once | Button disabled + loading text; MSW receives 1 POST.             |
| 39  | Success stores session and redirects to `?next=` or `/` | Navigates to remembered target or Home (`/`).                    |
| 40  | Network failure shows retry-friendly message            | Alert displays clear network retry guidance; email retained.     |
| 41  | Password is not kept in state after request ends        | Password field cleared once submit completes (success or error). |
| 42  | Logged-in user opening `/login` is redirected away      | Immediately navigates to validated `?next=` or `/`.              |

### Group E — Route Protection (`frontend/tests/routeProtection.test.tsx`)

| #   | Test Case                                                              | Verification                                                |
| --- | ---------------------------------------------------------------------- | ----------------------------------------------------------- |
| 43  | Logged-out user opening `/events` redirects to `/login` saving origin  | Navigates to `/login?next=%2Fevents`.                       |
| 44  | Logging in returns user to remembered URL                              | After login, lands back on `/events`.                       |
| 45  | Logged-in `USER` opening `/admin` sees Unauthorized, zero admin flash  | Renders `/unauthorized`; admin content never appears.       |
| 46  | Logged-in `ADMIN` opens `/admin` and sees admin route                  | Renders `AdminPlaceholderPage`.                             |
| 47  | While restoring session, protected routes render loading Spinner       | No `/login` flash while `/api/auth/me` is pending.          |
| 48  | Unknown URL renders Not Found page                                     | Renders `NotFoundPage` (`404`).                             |
| 49  | Open-redirect `?next=https://evil.test` (and `//evil.test`) is ignored | Redirects safely to `/` instead of external host.           |
| 50  | `401` on protected page logs out and redirects once without loop       | Redirects cleanly to `/login?next=...` with session notice. |

### Group F — App Shell & Navigation (`frontend/tests/appShell.test.tsx`)

| #   | Test Case                                                                         | Verification                                                                                      |
| --- | --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| 51  | Logged out shows `Sign in` & `Get tickets` only, no `Home`/`Events`/private links | `Sign in` and `Get tickets` visible; `Home`, `Events`, `Admin`, `Log out`, and status box absent. |
| 52  | Logged in as `USER` shows `Get tickets` & Logout, no `Home`/`Events`/`Admin`      | `Get tickets` + `Log out` visible; `Home`, `Events`, `Admin`, and status box absent.              |
| 53  | Logged in as `ADMIN` shows Admin link as well                                     | `Admin`, `Get tickets`, `Log out` visible; `Home`, `Events`, and status box absent.               |
| 54  | Active nav link marked with `aria-current="page"`                                 | Current route link has `aria-current="page"`.                                                     |
| 55  | `document.title` updates on route change                                          | Title reflects Home, Log in, Sign up, Events, Admin, Unauthorized, Not Found.                     |
| 56  | Focus moves to main heading / `<main>` after route change                         | Active element moves inside new route heading/main on navigation.                                 |
| 57  | Skip-to-content link works via keyboard                                           | Tabbing selects skip link targeting `#main-content`.                                              |
| 58  | Mobile menu opens, closes on route change & `Escape`, keyboard reachable          | Verified toggle state, route click close, and `Escape` close.                                     |
| 59  | Shell has 1 `<main>`, 1 `<nav>`, and 1 `<header>` landmark                        | Exact landmark counts `=== 1` across routes.                                                      |

### Group G — Accessibility (`frontend/tests/accessibility.test.tsx`)

| #   | Test Case                                                             | Verification                                             |
| --- | --------------------------------------------------------------------- | -------------------------------------------------------- |
| 60  | Every input has an accessible name                                    | Verified via `getByLabelText` / accessible name queries. |
| 61  | Field errors linked with `aria-describedby` and `aria-invalid="true"` | Attribute assertions on invalid inputs.                  |
| 62  | Form-level errors announced via `role="alert"`                        | Alert role verified on server/network failure.           |
| 63  | Register and Login flows operable via keyboard only                   | `userEvent.tab()` + typing + `Enter` submits cleanly.    |
| 64  | `jest-axe` reports zero violations on Register, Login, Home, Shell    | `await axe(container)` -> `toHaveNoViolations()`.        |
| 65  | Encore palette contrast meets WCAG AA (`>= 4.5:1` / `>= 3:1`)         | Verified token contrast table / helper unit test.        |

### Group H — Security & Safety (`frontend/tests/security.test.tsx`)

| #   | Test Case                                                          | Verification                                                          |
| --- | ------------------------------------------------------------------ | --------------------------------------------------------------------- |
| 66  | `<script>alert(1)</script>` in server error renders as plain text  | Rendered text literal; zero `<script>` elements created.              |
| 67  | Token never appears in URL, DOM, or console output                 | Checked `location`, `document.body.innerHTML`, and `console.*` spies. |
| 68  | Zero `dangerouslySetInnerHTML` anywhere in `frontend/src/`         | Source scan test + ESLint rule fails if introduced.                   |
| 69  | `apiClient` ignores component attempts to override `Authorization` | Caller-supplied `Authorization` header overwritten/stripped.          |
| 70  | User-facing error messages omit raw SQL/stack server internals     | Verified generic fallback on `500` error messages.                    |
| 71  | Requests only target configured `VITE_API_BASE_URL`                | Asserted `fetch` target prefix matches configured base URL.           |

### Group I — Build & Tooling

| #   | Test Case                                                           | Verification                                                                                             |
| --- | ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| 72  | `lint`, `typecheck`, and `test` run with one command each           | `npm --prefix frontend run lint`, `typecheck`, `test` exit `0`.                                          |
| 73  | Production `vite build` succeeds with no leaked secrets/source maps | `npm --prefix frontend run build` exits `0`; default Vite config emits no `.map` files in `dist/assets`. |
| 74  | Fresh install & run steps documented cleanly in `README.md`         | Verified `README.md` setup commands match scripts and `.env.example`.                                    |

### Group J — Manual Check Against Real Backend (Post-Implementation Checklist)

| #   | Manual Verification Item                                                                                                                                                         |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 75  | Start PostgreSQL + `backend` + `frontend` (`npm run dev`), register, log in, hard-refresh page, log out.                                                                         |
| 76  | Verify wrong password, duplicate email (`409`), and short-lived expired token (`JWT_EXPIRES_IN=10s` in local test environment) redirect to `/login?next=...` with expiry notice. |
| 77  | Log in as `USER` and navigate directly to `/admin` -> verify `/unauthorized` screen and zero admin API access.                                                                   |
| 78  | Inspect responsive layout at `360px`, `768px`, and `1280px` widths (Encore landing page + split-screen Login/Register + mobile drawer).                                          |
| 79  | Complete Register and Login walkthrough using keyboard only (`Tab`, `Shift+Tab`, `Enter`, `Space`, `Escape`).                                                                    |

---

## 6. Out of Scope

- M10 Event Discovery & Search Dashboard (`/events` data fetching and filters).
- M11 Seat Selection & Ticket Booking flow (`POST /api/events/:id/book`, My Bookings, Cancel).
- M12 Admin Event Management CRUD & Add Seats UI.
- Refresh tokens, password reset / "Forgot password?", "Remember me", social OAuth login, phone OTP login, light/dark mode toggle, i18n translations, and browser E2E frameworks (Playwright/Cypress).
- Any backend behavior change (Vite dev proxy handles development routing without modifying `backend/`).
- Git commits (`AGENTS.md`).

---

## 7. Dependencies (Pending User Approval)

Currently installed in `frontend/package.json`:

- Production: `react`, `react-dom`
- Dev: `typescript`, `vite`, `@vitejs/plugin-react`, `tailwindcss`, `@tailwindcss/vite`, `jest`, `ts-jest`, `jest-environment-jsdom`, `@types/jest`, `@testing-library/react`, `@testing-library/user-event`, `@testing-library/jest-dom`, `@testing-library/dom`, `eslint`, `typescript-eslint`, `eslint-plugin-react-hooks`, `eslint-plugin-react-refresh`, `eslint-config-prettier`, `globals`.

### Proposed New Dependencies for M9 (Require Approval Before `npm install`)

1. **`react-router-dom`** (production dependency):
   - _Why_: Declarative client-side SPA routing (`BrowserRouter`, `MemoryRouter`, `Routes`, `Route`, `Outlet`, `NavLink`, `Navigate`), route guards (`ProtectedRoute`, `AdminRoute`), and `?next=` query redirection.
   - _Alternative_: Custom `window.history.pushState` + `popstate` router (rejected: error-prone nested guard composition and lacks `<MemoryRouter>` test isolation).
2. **`msw`** (devDependency):
   - _Why_: Mock Service Worker (`msw/node`) intercepts actual `fetch` requests at the HTTP layer in automated tests using handlers mirroring the exact M2/M3 backend contracts.
   - _Alternative_: Ad-hoc `jest.fn()` `fetch` mocks per test file (rejected for M9 integration tests: MSW exercises the real `apiClient` + `fetch` serialization/deserialization pipeline uniformly).
3. **`jest-axe`** and **`@types/jest-axe`** (devDependencies):
   - _Why_: Runs automated `axe-core` WCAG accessibility audits inside test suites (Test Case 64) on `RegisterPage`, `LoginPage`, `HomePage`, and `AppShell`.
   - _Alternative_: Manual ARIA attribute assertions only (rejected: `axe-core` catches missed structural accessibility issues automatically).

_(Optional alternative noted for user decision: if switching from existing Jest to **Vitest**, add `vitest`, `@vitest/coverage-v8`, `jsdom`, and `vitest-axe` in place of Jest packages; keeping Jest is recommended per `AGENTS.md` and existing M0/M3 tests. Zero animation libraries such as `gsap` or `lenis` are added.)_
