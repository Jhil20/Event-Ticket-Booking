# M10 Specification: Encore Normal-User Frontend (Events, Booking & My Tickets)

## 1. Objective

Build the M10 normal-user (customer) frontend inside `frontend/` by replicating the visual design and interactions of `C:\Users\jhilb\Downloads\Encore_ events (1).html` while matching the **existing Express + Prisma backend contract 100%** (no mock data, no backend changes, no new dependencies).

Following `AGENTS.md`:

- **No production or test code is written before this spec (`docs/specs/M10-frontend-user-views.md`) is approved.**
- Strict TDD: write failing tests first and show the failure before implementing production code.
- Zero `any`, zero new dependencies, no `.env` edits, no commits.
- One module only: stop once M10 is verified complete.

---

## 2. Backend Contract Alignment (Mockup vs. Real API)

Every displayed field, filter, and action maps directly to the existing backend endpoints:

| Feature                      | HTML Mockup (`Encore_ events (1).html`)                                                                        | Real Backend API                                                                                                                                        | M10 Behavior                                                                                                                                                                                                                                                                                                                                                                                                     |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Events listing**           | Hardcoded `EV` array                                                                                           | `GET /api/events` → `{ events: PublicSerializedEvent[], truncated: boolean, limit: number }`                                                            | Fetch upcoming events via `apiClient`; show truncation notice if `truncated === true`                                                                                                                                                                                                                                                                                                                            |
| **Event fields**             | `id`, `t`, `k`, `v`, `d`, `p`, `sd`, `rows`, `cols`                                                            | `id`, `code`, `name`, `venue`, `category`, `startsAt`, `priceInPaise`, `seatsAvailable`                                                                 | Display `name`, `venue`, `category`, formatted `startsAt`, `₹` formatted from `priceInPaise / 100`, `seatsAvailable` left, `code` on ticket/detail                                                                                                                                                                                                                                                               |
| **Categories**               | `Concert`, `Film`, `Comedy`, `Sports`                                                                          | `concert`, `conference`, `sports`, `theatre`                                                                                                            | Chips: `All`, `Concert`, `Conference`, `Sports`, `Theatre` with matching category accent colors & bespoke SVG art/stage diagrams                                                                                                                                                                                                                                                                                 |
| **Text search**              | Single `q` matching title + venue                                                                              | `GET /api/events/search` accepts **separate** `name` and `venue` query params (no combined `q`)                                                         | Pill search bar provides **Name** and **Venue** inputs (or pill bar with a compact `Name` / `Venue` field toggle) so every search maps strictly to backend `name` / `venue` params                                                                                                                                                                                                                               |
| **Date range filter**        | `from` / `to` (`YYYY-MM-DD`) + presets                                                                         | `from` / `to` as **ISO 8601 datetime with timezone** (`from <= to`)                                                                                     | Convert local start-of-day (`T00:00:00.000Z` / local offset ISO) and end-of-day (`T23:59:59.999Z` / local offset ISO); validate `from <= to`                                                                                                                                                                                                                                                                     |
| **Price range filter**       | `min` / `max` in ₹ + presets                                                                                   | `minPrice` / `maxPrice` as whole numbers in **paise** (`0..max`, `minPrice <= maxPrice`)                                                                | UI accepts ₹; convert `Math.round(rupees * 100)` before calling backend; validate non-negative and `minPrice <= maxPrice`                                                                                                                                                                                                                                                                                        |
| **Event detail route**       | `#event/:id`                                                                                                   | **No `GET /api/events/:id` endpoint exists**                                                                                                            | Route `/events/:id` receives event via React Router navigation state if navigated from `/events`, or falls back to fetching `GET /api/events` and matching by `id` (with a clear not-found state if missing)                                                                                                                                                                                                     |
| **Booking / Seat selection** | Individual row/column seat map (`B4, B5`), 5-min hold timer, payment method radio (`UPI`/`Card`/`Net banking`) | `POST /api/events/:id/book` with `{ tickets: 1..10 }` → `201 { booking: SerializedBooking }` (no individual seat IDs, no hold timer, no payment method) | Replicate the Encore two-column booking layout (`.hero`, category `.tag`, `.bk` grid, `.pan` stage card + `.sum` sticky summary panel), but replace fake seat coordinates with a **real ticket quantity selector (`1`–`10`, capped by `seatsAvailable`)**, live total (`tickets * priceInPaise`), explicit "Seats are confirmed atomically when you book" note, and **no fake hold timer or fake payment radio** |
| **Booking errors**           | None                                                                                                           | `409 EVENT_ALREADY_STARTED`, `409 INSUFFICIENT_SEATS`, `409 SOLD_OUT`, `404`                                                                            | Show clear inline Encore alert banners; on `SOLD_OUT` / `INSUFFICIENT_SEATS`, refresh event availability                                                                                                                                                                                                                                                                                                         |
| **My tickets list**          | `localStorage` `B` array with `EN-xxxx` IDs                                                                    | `GET /api/bookings/me` → `{ bookings: SerializedMyBooking[], truncated, limit }`                                                                        | Fetch real bookings; group into `Upcoming` (`CONFIRMED` & `startsAt > now`), `Past` (`CONFIRMED` & `startsAt <= now`), and `Cancelled` (`CANCELLED`). Show truncation notice if `truncated === true`                                                                                                                                                                                                             |
| **Ticket stub fields**       | `seats`, `Gate 4`, `refund` amount                                                                             | `id`, `tickets`, `totalInPaise`, `status`, `bookedAt`, `cancelledAt`, `canCancel`, `event: { id, code, name, venue, startsAt }`                         | Paper ticket stub (`.t`) with side notches, dashed divider, deterministic QR-style visual generated from `booking.id` (labeled as booking ref code, not a fake gate number), `event.code`, `event.name`, `event.venue`, `startsAt`, `{tickets} ticket(s)`, `Ref {id.slice(0, 8)}`, `Paid ₹...` / `Cancelled`. Omit fake `Gate 4` and fake `7-day/48-hour` refund tiers                                           |
| **Cancellation**             | Refund preview `100% / 50% / 0%`                                                                               | `POST /api/bookings/:id/cancel` → `200 { booking: SerializedMyBooking }`; server computes `canCancel = status === 'CONFIRMED' && startsAt > now`        | Show `Cancel booking` button **only when `booking.canCancel === true`**; inline confirmation panel (`.cp`) stating seats will be released and cancellation cannot be undone (no invented refund percentages). When `canCancel === false` on a `CONFIRMED` booking, display `Cancellation closed (event has started)`                                                                                             |

---

## 3. Routes & Navigation

Update `frontend/src/routes/AppRouter.tsx` (inside existing `<ProtectedRoute />`):

- `/events` → `EventsPage` (replaces `EventsPlaceholderPage`)
- `/events/:id` → `EventDetailPage` (book tickets for a single event)
- `/tickets` → `MyTicketsPage` (view upcoming/past/cancelled bookings & cancel)

Update `frontend/src/components/AppShell.tsx`:

- When authenticated, add a `My tickets` nav link (`/tickets`) alongside `Get tickets` (`/events`), matching the reference HTML header (`Events` / `My tickets` with an optional upcoming confirmed count pill when available, plus the user initial avatar circle derived from `user.email`). Keep existing `Admin` and `Log out` controls and mobile menu behavior intact.

---

## 4. Layer & File Architecture (`frontend/src/`)

No new packages are added. Reuse existing `apiClient`, `Button`, `Alert`, `Spinner`, `useAuth`, `useDocumentTitle`, and Encore CSS variables (`--bg`, `--tx`, `--mut`, `--srf`, `--line`, `--acc`, `--ink`, `--err`, `--ok`, `--paper`).

```text
frontend/src/
  api/
    eventsApi.ts              # getUpcomingEvents(), searchEvents(filters)
    bookingsApi.ts            # bookTickets(eventId, tickets), getMyBookings(), cancelBooking(bookingId)
  utils/
    formatters.ts             # formatInrFromPaise(paise), formatEventDate(iso), rupeesInputToPaise(val)
    categoryTheme.ts          # Category metadata: label, accent color, gradient palette (concert/conference/sports/theatre)
    bookingGrouping.ts        # groupBookings(bookings, now) -> { upcoming, past, cancelled }
  components/
    EventArtwork.tsx          # Pure SVG category poster art (concert, conference, sports, theatre) seeded from event.code/id
    StageDiagram.tsx          # Pure SVG stage/venue diagram matching the event category
    TicketPrinterLoader.tsx   # Encore thermal ticket-printer loading overlay (respects prefers-reduced-motion)
    Toast.tsx                 # Accessible status toast banner (role="status")
    BookingStubCard.tsx       # Paper ticket stub with notches, dashed divider, deterministic QR grid, inline cancel confirmation
  pages/
    EventsPage.tsx            # Browse/search upcoming events with pill search bar, category chips, date/price dropdowns, 6/page pagination
    EventDetailPage.tsx       # Event hero + stage visual + ticket quantity selector (1..10) + atomic booking summary
    MyTicketsPage.tsx         # Upcoming / Past / Cancelled tabs + ticket stubs + inline cancellation flow
```

---

## 5. Visual Design Replication Details

Directly replicate the CSS design tokens and classes from `Encore_ events (1).html` into `frontend/src/index.css` (scoped with `encore-` prefixes so nothing collides with existing M9 landing/auth styles):

- **Colors**: Dark theatre `--bg: #120d1c`, surface `--srf: #1d1630`, text `--tx: #f5eee2`, muted `--mut: #a79fb6`, amber `--acc: #ffb547`, paper `--paper: #f6ecd9`, ink `--ink: #1c1426`, error `--err: #ff7a8a`, ok `--ok: #2ecc8f`.
- **Category accent palette**:
  - `concert`: `#ffb547` (warm amber, gradient `#2a0f4a → #d63a85`)
  - `conference`: `#4fd1e8` (cyan, gradient `#05202e → #1f7a99`)
  - `theatre`: `#b6e35a` (lime, gradient `#1d2b0b → #5f8f1f`)
  - `sports`: `#ff6b4a` (coral, gradient `#3a0f08 → #d9531f`)
- **Typography**: `Fraunces` for headings/card titles/totals, `Bricolage Grotesque` for UI copy/buttons/inputs.
- **Filter bar**: Rounded pill search container with `Clear all`, category pill chips with colored dots, native `<details>` dropdown panels for Date range (with `Next 7 days`, `Next 30 days`, `Any date`) and Price range (with `Under ₹500`, `₹500 to ₹1,500`, `Over ₹1,500`, `Any price`).
- **Event grid**: Responsive `repeat(auto-fill, minmax(250px, 1fr))` cards with SVG `.band`, category & price badges, venue + date, seats left, `Book` button, and 6-per-page client-side pagination.
- **Booking page**: Back link (`← All events`), hero SVG banner, category tag, metadata row, two-column `.bk` grid (`.pan` with `StageDiagram` + capacity/availability visual on the left; sticky `.pan.sum` booking summary on the right with ticket stepper `1..10`, total in `₹`, primary action button, and honest cancellation policy note).
- **My tickets page**: `Upcoming / Past / Cancelled` underline tabs (`role="tablist"`), cream paper `.t` stubs with side punch notches, dashed vertical perforation, deterministic 7×7 QR grid from booking ID, action strip, and inline `.cp` danger confirmation panel.
- **Loader**: Thermal ticket-printer overlay shown briefly during booking/navigation; respects `prefers-reduced-motion: reduce`.
- **Accessibility**: Semantic landmarks, proper `aria-label` / `aria-pressed` / `aria-selected` / `aria-live`, keyboard-navigable controls, visible amber focus rings, no color-only status.

---

## 6. Design Decisions & Alternatives

1. **Ticket quantity stepper instead of fake seat-map grid**
   - _Decision_: Show an accurate `1–10` ticket selector with live availability (`seatsAvailable`) inside the Encore two-column `.bk` layout and category `StageDiagram`.
   - _Alternative_: Render a mock row/column seat map with hardcoded taken seats. Rejected because the backend has no seat-level model and would display misleading seat IDs that do not exist or persist.
2. **Honest cancellation flow without invented refund percentages**
   - _Decision_: Gate cancellation strictly on server-provided `booking.canCancel` and display a plain confirmation panel stating seats will be released.
   - _Alternative_: Replicate the mockup's `100% / 50% / 0%` refund tiers. Rejected because the backend enforces only `status === 'CONFIRMED' && startsAt > now` and returns no refund calculation.
3. **Separate `name` and `venue` search inputs inside the pill search bar**
   - _Decision_: Keep the pill search aesthetic while letting users filter by `name`, `venue`, or both via a clean mode toggle or dual fields so queries map directly to `GET /api/events/search`.
   - _Alternative_: Send a single `q` param as both `name` and `venue`. Rejected because backend `AND`s `name` and `venue` filters, so searching `"Riverfront"` for both would return zero matches when the event name doesn't contain `"Riverfront"`.
4. **Client-side 6-per-page pagination over the backend result list**
   - _Decision_: Paginate the returned `events` array 6 per page (matching the mockup's `PS = 6`) and display a notice when `truncated === true`.
   - _Alternative_: Add server-side pagination query params. Rejected because `GET /api/events` and `/search` use strict Zod schemas that reject unknown query params, and M10 does not modify the backend.
5. **Fallback event lookup for `/events/:id`**
   - _Decision_: Pass the selected event via router state from `/events`, and if a user opens `/events/:id` directly, fetch `GET /api/events` and locate the event by `id`.
   - _Alternative_: Add a new `GET /api/events/:id` backend endpoint. Rejected because this milestone is strictly frontend-only and matches the existing backend.

---

## 7. TDD & Verification Plan

Tests to write **first** (and show failing before implementation) using Jest + React Testing Library + MSW (`frontend/tests/`):

1. `eventsApi.test.ts` — URL construction, paise/ISO conversions, `GET /api/events`, `GET /api/events/search` query params.
2. `bookingsApi.test.ts` — `POST /api/events/:id/book`, `GET /api/bookings/me`, `POST /api/bookings/:id/cancel`, error propagation (`409`, `404`).
3. `eventsPage.test.tsx` — renders upcoming events, formats `priceInPaise` as `₹`, filters by `name`, `venue`, `category`, date range, price range, presets, clear all, pagination (6/page), empty state, truncation notice, error state.
4. `eventDetailPage.test.tsx` — displays event details (via router state and via direct URL fallback), enforces ticket stepper bounds (`1..Math.min(10, seatsAvailable)`), computes live total, books tickets & redirects to `/tickets`, handles `SOLD_OUT` / `INSUFFICIENT_SEATS` / `EVENT_ALREADY_STARTED`.
5. `myTicketsPage.test.tsx` — groups bookings into `Upcoming` / `Past` / `Cancelled` tabs, renders paper ticket stub details matching backend fields, shows `Cancel booking` only when `canCancel === true`, inline cancel confirmation (keep vs confirm), refreshes state after cancellation, truncation notice.
6. Update existing `appShell.test.tsx` / `routeProtection.test.tsx` only where `/events` placeholder assertions change to the real `EventsPage` and `My tickets` nav link.

After implementation, run:

- `npm test` (in `frontend/`)
- `npm run typecheck` (in `frontend/`)
- `npm run lint` (in `frontend/`)
- `npm run build` (in `frontend/`)
