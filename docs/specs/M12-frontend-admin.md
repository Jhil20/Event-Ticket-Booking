# M12 Specification: Encore Admin Frontend (Events Management, Seat Layout & Add Seats)

## 1. Objective

Build the M12 Admin role frontend inside `frontend/` by replicating the visual design and interactions of `C:\Users\jhilb\Downloads\Encore Admin_ events.html` while matching the **existing Express + Prisma backend contract 100%** (no mock data, no backend changes, no new dependencies).

Following `AGENTS.md`:

- **No production or test code is written before this spec (`docs/specs/M12-frontend-admin.md`) is approved.**
- Strict TDD: write failing tests first and show the failure before implementing production code.
- Zero `any`, zero new dependencies, no `.env` edits, no commits.
- One module only: stop once M12 is verified complete.

---

## 2. Backend Contract Alignment (Mockup vs. Real API)

Every displayed field, filter, and action maps directly to the existing backend endpoints:

| Feature                  | HTML Mockup (`Encore Admin_ events.html`)                                                                                                     | Real Backend API                                                                                                                                                        | M12 Behavior                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Events list**          | Hardcoded `S.ev` in `localStorage`                                                                                                            | `GET /api/events` → `{ events: PublicEvent[], truncated, limit }`                                                                                                       | Fetch upcoming events via `apiClient`; show truncation notice if `truncated === true`                                                                                                                                                                                                                                                                                                                                                                                                  |
| **Event fields**         | `t`, `k`, `v`, `ts`, `p`, `rows`, `cols`, `st`                                                                                                | `id`, `code`, `name`, `venue`, `category` (`concert \| conference \| sports \| theatre`), `startsAt`, `priceInPaise`, `seatsAvailable`                                  | Display `name`, `code`, `venue`, `category`, formatted `startsAt`, `₹` from `priceInPaise / 100`, `seatsAvailable`                                                                                                                                                                                                                                                                                                                                                                     |
| **List stats**           | `Events`, `On sale`, `Seats booked`, `Revenue`                                                                                                | No global admin bookings/revenue endpoint exists; `GET /api/events` provides `seatsAvailable`                                                                           | Display honest backend-backed stats: `Upcoming events`, `On sale` (`seatsAvailable > 0`), `Sold out` (`seatsAvailable === 0`), `Total seats available`                                                                                                                                                                                                                                                                                                                                 |
| **Search & filters**     | Text search (title/venue), Category (`Concert`, `Film`, `Comedy`, `Sports`), Status (`On sale`, `Draft`, `Cancelled`, `Sold out`)             | Backend categories: `concert`, `conference`, `sports`, `theatre`; no `Draft`/`Cancelled` status in DB                                                                   | Text search filtering `name`, `code`, and `venue`; Category filter (`All`, `Concert`, `Conference`, `Sports`, `Theatre`); Status filter (`All`, `On sale`, `Sold out`)                                                                                                                                                                                                                                                                                                                 |
| **Create event**         | `POST` to `localStorage`: name, category, venue, datetime, price, status, `rows (1..26)` + `cols (1..40)` with live seat map preview          | `POST /api/events` requires `{ code, name, venue, category, startsAt, priceInPaise, seatsAvailable }` (`1..100,000`)                                                    | Form collects `code` (`[A-Z0-9-]+`, auto-uppercased), `name`, `category`, `venue`, `startsAt` (future ISO with timezone), `priceInPaise` (entered in ₹), and `rows (1..26)` × `cols (1..40)` steppers with live `StageDiagram` + `SeatMap` preview submitting `seatsAvailable = rows * cols`. Omit fake `Draft`/`Cancelled` status dropdown                                                                                                                                            |
| **Edit event**           | Edit all fields including `rows`/`cols`                                                                                                       | `PUT /api/events/:id` accepts partial `{ code, name, venue, category, startsAt, priceInPaise }` and **never accepts `seatsAvailable`**                                  | Edit mode updates `code`, `name`, `venue`, `category`, `startsAt`, `priceInPaise`. Display a clear note linking to the Manage page for adding seats (`POST /api/events/:id/add-seats`). Handle `409 EVENT_ALREADY_STARTED` and `409` duplicate code                                                                                                                                                                                                                                    |
| **Manage / Detail view** | `#event/:id` with hero art, stats (`Seats booked`, `Seats free`, `Revenue`, `Capacity`), seat map, and bookings table with per-booking cancel | `GET /api/events/:id/seats` → `{ eventId, seatsAvailable, takenSeats, mySeats }`; no admin endpoint exists to list all users' bookings or cancel another user's booking | Route `/admin/events/:id` shows hero `EventArtwork`, category tag, availability pill, stats (`Seats booked` = `takenSeats.length + mySeats.length`, `Seats free` = `seatsAvailable`, `Capacity` = booked + free, `Ticket price`), read-only live `SeatMap` + `StageDiagram`, **Add seats** form (`POST /api/events/:id/add-seats`, `1..10,000`), and an honest note in the Bookings section explaining how many seats are booked while individual customer bookings remain user-scoped |
| **Delete event**         | Inline `.al` / `.al.err` confirmation panel; blocked if active bookings exist                                                                 | `DELETE /api/events/:id` → `204 No Content`, or `409 EVENT_HAS_BOOKINGS` if bookings exist                                                                              | Inline confirmation panel (`AdminDeletePanel`). Shows `.al.err` if `bookedCount > 0` or backend returns `409 EVENT_HAS_BOOKINGS`; otherwise confirms `Yes, delete event` / `Keep event`, calls `DELETE /api/events/:id`, shows `Toast`, and updates list or navigates to `/admin`                                                                                                                                                                                                      |

---

## 3. Routes & Navigation

Update `frontend/src/routes/AppRouter.tsx`:

- **Admin routes** (inside `<AdminRoute />`, `ADMIN` role only):
  - `/admin` → `AdminEventsPage`
  - `/admin/new` → `AdminEventFormPage` (create mode)
  - `/admin/events/:id` → `AdminEventDetailPage` (manage event, live seat map, add seats, delete)
  - `/admin/events/:id/edit` → `AdminEventFormPage` (edit mode)
- **Customer-only routes** (inside `<CustomerRoute />`, `USER` role only):
  - `/events`, `/events/:id`, `/tickets` — if an `ADMIN` navigates to any customer booking/ticket route, redirect to `/admin` so admins cannot book tickets or open `My tickets`.
- **Entry & login redirects**:
  - `HomePage` (`/`), `PublicOnlyRoute` (`/login`, `/register`), and `LoginPage` post-login redirect send `ADMIN` users to `/admin` (or a sanitized `/admin*` `?next=` target) instead of `/events`.

Update `frontend/src/components/AppShell.tsx` (Unified Header — no double header):

- When `user?.role === 'ADMIN'`, render the single header matching `Encore Admin_ events.html`:
  - Brand link (`Encore` + amber `Admin` badge) → `/admin`
  - Navigation links: `Events` (`/admin`, `end`), `Add event` (`/admin/new`), admin avatar badge (`A`), and `Log out`
  - Do **not** render `My tickets` or `Get tickets` for `ADMIN`.
- Keep `.encore-nav` fixed transparent overlay only on the `/` landing showcase; use a solid `var(--bg)` sticky header with `border-bottom: 1px solid var(--line)` on authenticated app views (`/admin*`, `/events*`, `/tickets`) so scrolling content never overlaps the header.

---

## 4. Layer & File Architecture (`frontend/src/`)

No new packages are added. Reuse `apiClient`, `EventArtwork`, `StageDiagram`, `SeatMap`, `Toast`, `TicketPrinterLoader`, `Alert`, `useAuth`, `useDocumentTitle`, `categoryTheme`, `formatters`, and existing `--bg`, `--tx`, `--mut`, `--srf`, `--line`, `--acc`, `--ink`, `--err`, `--ok` CSS variables.

```text
frontend/src/
  api/
    adminEventsApi.ts          # createEvent, updateEvent, deleteEvent, addEventSeats
  components/
    AppShell.tsx               # Unified role-aware header (Admin: Encore Admin + Events + Add event + Log out; User: My tickets + Get tickets + Log out)
    AdminDeletePanel.tsx       # Inline delete confirmation & 409 EVENT_HAS_BOOKINGS alert panel
  context/
    AuthContext.tsx            # login() returns AuthSessionUser for role-aware post-login redirect
  routes/
    CustomerRoute.tsx          # Guards /events, /events/:id, /tickets for USER role (redirects ADMIN -> /admin)
    AppRouter.tsx              # Wire CustomerRoute + AdminRoute (/admin, /admin/new, /admin/events/:id, /admin/events/:id/edit)
  pages/
    AdminEventsPage.tsx        # Stats cards, search + category/status filters, events table + inline delete
    AdminEventDetailPage.tsx   # Hero artwork, stats, Add Seats panel, live SeatMap, delete panel
    AdminEventFormPage.tsx     # Create & Edit event form with validation + live Rows/Cols SeatMap preview
  index.css                    # Scoped .encore-app-header + .encore-admin-* styles matching Encore Admin_ events.html
```

---

## 5. Visual Design Replication Details

Replicate the CSS layout and components from `Encore Admin_ events.html` in `frontend/src/index.css` using scoped `.encore-admin-*` classes:

- **Unified Header**: Solid dark theatre header (`background: var(--bg)`, `border-bottom: 1px solid var(--line)`) with `Encore` + amber `Admin` pill, `Events` / `Add event` rounded pills (`aria-current="page"` inverted `--tx` on `--bg`), avatar circle, and `Log out`. Removes the previous double-header layout and fixed transparent overlap.
- **Typography & Theme**: `Fraunces` for headings/stat numbers/totals, `Bricolage Grotesque` for body/tables/forms; dark theatre palette (`#120d1c` background, `#1d1630` surface cards, `#ffb547` amber primary CTA, `#ff7a8a` danger, `#2ecc8f` ok).
- **Stats Grid**: Responsive `repeat(auto-fit, minmax(180px, 1fr))` `.encore-admin-st` cards with `tabular-nums`.
- **Toolbar & Table**: Rounded pill search input (`.encore-srch`), category/status `<select>` controls, scrollable `.encore-admin-tw` table with `64×44` `EventArtwork` thumbnails, status `.encore-pill`, and `Manage` / `Edit` / `Delete` action buttons.
- **Form & Live Seat Preview**: Two-section `.encore-pan` form (`Event details` + `Seats and layout`), `−` / `+` stepper buttons for `Rows (1–26)` and `Seats per row (1–40)`, live `Total seats` counter, and live `StageDiagram` + `SeatMap` preview updating as the admin types.
- **Accessibility**: Semantic landmarks (single `banner`, single `navigation`, single `main`), `aria-invalid`, `aria-live="polite"` field errors, `role="alert"` on delete/error panels, `role="status"` on `Toast`, visible amber focus rings, `jest-axe` verified.

---

## 6. Design Decisions & Alternatives

1. **Deriving `seatsAvailable` from `Rows × Cols` steppers on Create**
   - _Decision_: Keep the mockup's interactive `Rows (1–26)` and `Seats per row (1–40)` steppers with live `StageDiagram` + `SeatMap` preview on the Create form, submitting `seatsAvailable = rows * cols` (`1..1,040`, within backend's `1..100,000`).
   - _Alternative_: Replace steppers with a plain numeric `Total seats` input. Rejected because it loses the signature live seat-map preview from `Encore Admin_ events.html`.
2. **Client-side filtering on `AdminEventsPage` over `GET /api/events`**
   - _Decision_: Fetch upcoming events once via `getUpcomingEvents` and filter client-side by `name`/`code`/`venue`, `category`, and `On sale`/`Sold out`.
   - _Alternative_: Call `GET /api/events/search` on every keystroke. Rejected because `GET /api/events/search` requires separate `name` and `venue` params (no combined search box) and would not support `Sold out` filtering without client-side logic anyway.
3. **Honest Bookings & Capacity Display instead of Mocked Revenue/Customer Rows**
   - _Decision_: Compute `Seats booked`, `Seats free`, and `Capacity` on `AdminEventDetailPage` from `GET /api/events/:id/seats`, and state clearly that individual customer bookings are user-scoped (`GET /api/bookings/me`) rather than inventing fake customer rows or revenue figures.
   - _Alternative_: Hardcode sample bookings in `localStorage` like the HTML mockup. Rejected because all data must come strictly from the real backend.
4. **Unified Role-Separated `AppShell` Header & `CustomerRoute`**
   - _Decision_: Render a single cohesive `Encore Admin` header (`Events`, `Add event`, avatar, `Log out`) directly in `AppShell` when `user.role === 'ADMIN'`, remove `Get tickets` / `My tickets` from the admin nav, and redirect `ADMIN` users away from `/events`, `/events/:id`, and `/tickets` via `CustomerRoute` (plus role-aware login/home redirects to `/admin`). Note: this updates the earlier M9 `ADMIN` shell behavior (`tests/appShell.test.tsx` test 53 and `tests/authSession.test.tsx` line 99) per explicit user request.
   - _Alternative_: Keep `Get tickets` and `My tickets` visible to admins and stack a second `AdminHeader` bar underneath `AppShell`. Rejected because it produced a double header, allowed admins onto customer booking pages, and broke visual parity with `Encore Admin_ events.html`.

---

## 7. TDD Verification Plan

1. Write failing unit/integration tests first (MSW handlers + React Testing Library + `jest-axe`):
   - `adminEventsApi.test.ts`: `createEvent`, `updateEvent`, `deleteEvent`, `addEventSeats` request shapes and error mapping (`409 EVENT_HAS_BOOKINGS`, `409 EVENT_ALREADY_STARTED`, `409 SEAT_LIMIT_EXCEEDED`).
   - `AdminEventsPage.test.tsx`: renders backend events & stats, search/category/status filtering, inline delete confirmation, `409 EVENT_HAS_BOOKINGS` alert, and `jest-axe` check.
   - `AdminEventDetailPage.test.tsx`: renders hero, seat map from `/api/events/:id/seats`, add-seats submission (`POST /api/events/:id/add-seats`), delete flow, and `jest-axe` check.
   - `AdminEventFormPage.test.tsx`: create mode validation + live rows/cols preview + `POST /api/events`; edit mode prefill + `PUT /api/events/:id` (without `seatsAvailable`) + `409` handling, and `jest-axe` check.
   - `routeProtection.test.tsx` / `appShell.test.tsx` / `authSession.test.tsx`:
     - Verify `ADMIN` cannot access customer booking/ticket routes (`/events`, `/events/:id`, `/tickets`), redirecting to `/admin`.
     - Verify `ADMIN` logging in or visiting `/` lands on `/admin`.
     - Verify `ADMIN` header shows `Encore Admin` branding, `Events` (`/admin`), `Add event` (`/admin/new`), avatar badge, and `Log out` — with **no** `Get tickets` or `My tickets` links and no double header.
2. Run `npm test` to confirm all new tests fail before implementation.
3. Implement M12 production code with zero `any`.
4. Run `npm test`, `npm run typecheck`, `npm run lint`, and `npm run build` — all must pass with zero warnings.
