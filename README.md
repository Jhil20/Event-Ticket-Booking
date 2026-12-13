# Encore — Event Ticket Booking System

A full-stack, Test-Driven Development (TDD) Event Ticket Booking System built with **Express + TypeScript (strict)**, **PostgreSQL + Prisma**, **Jest**, and **React + Tailwind CSS v4**.

Customers can browse and filter upcoming events, inspect live seat availability on an interactive venue seat map, book specific seats atomically, view paper-stub tickets with reference QR visuals, and cancel upcoming bookings (immediately releasing seats back to inventory). Administrators can manage upcoming events, inspect real-time seat occupancy, atomically add seat capacity, and safely delete events without active bookings.

---

## Table of Contents

- [Project Overview & Architecture](#project-overview--architecture)
- [Tech Stack](#tech-stack)
- [Repository Structure](#repository-structure)
- [Core Business Rules & Engineering Highlights](#core-business-rules--engineering-highlights)
- [API & Frontend Route Reference](#api--frontend-route-reference)
- [Local Setup & Running Instructions](#local-setup--running-instructions)
- [Application Screenshots](#application-screenshots)
- [My AI Usage](#my-ai-usage)
- [Test Report](#test-report)

---

## Project Overview & Architecture

The application is split into a decoupled **REST API (`backend/`)** and **Single-Page Application (`frontend/`)** backed by **PostgreSQL** via **Prisma ORM**:

- **Layered Backend (`backend/src/`)**:
  - `routes/` → `controllers/` → `services/` (`auth/`, `events/`, `bookings/`) → `repositories/` interfaces → `Prisma*Repository` implementations.
  - Pure application factory (`createApp(deps)` in `backend/src/app.ts`) separated from composition root (`backend/src/server.ts`) so tests run against Express directly without binding live network sockets and with injectable `Clock` dependencies for deterministic time-boundary testing.
  - Strict Zod input validation (`validateBody`, `validateParams`, `validateQuery`) using `z.strictObject(...)` to reject unknown keys without echoing raw user input in `{ statusCode, code, message }` error payloads.
- **Layered Frontend (`frontend/src/`)**:
  - `pages/` → `components/` → `context/` (`AuthContext`) & `hooks/` → `api/` (`apiClient`, `authApi`, `eventsApi`, `bookingsApi`, `adminEventsApi`) / `auth/` / `validation/` / `utils/` → `routes/`.
  - Role-aware routing via `ProtectedRoute`, `CustomerRoute`, `AdminRoute`, and `PublicOnlyRoute` with open-redirect sanitization on `?next=`.
  - **Encore** dark-theatre visual system (`Fraunces` display serif + `Bricolage Grotesque` UI sans, category-themed SVG event artwork, interactive stage diagrams, live seat maps, paper ticket stubs, custom future-only dark-theatre date-time picker, and 9 ticket-themed CSS loaders respecting `prefers-reduced-motion`).

---

## Tech Stack

| Layer        | Technologies                                                                                 |
| ------------ | -------------------------------------------------------------------------------------------- |
| **Backend**  | Node.js (`v22+`), Express `^5.3.0`, TypeScript `~6.0.3` (`strict`, zero `any`), Zod `^4.6.7` |
| **Database** | PostgreSQL (local), Prisma ORM (`@prisma/client` & `prisma` `^6.19.3`)                       |
| **Auth**     | `bcrypt` `^6.0.0`, `jsonwebtoken` `^9.0.3` (`HS256` pinned), SHA-256 `RevokedToken` table    |
| **Frontend** | React `^19.3.1`, React Router `^7.18.7`, Vite `^8.4.2`, Tailwind CSS `^4.3.5`                |
| **Testing**  | Jest `^30.5.2`, `ts-jest`, Supertest, React Testing Library, MSW `^3.0.10`, `jest-axe`       |
| **Tooling**  | ESLint (`@typescript-eslint/no-explicit-any: "error"`), Prettier, Husky + `lint-staged`      |

---

## Repository Structure

```text
Event_Ticket_Booking/
├── backend/
│   ├── prisma/
│   │   ├── migrations/        # SQL migrations including PostgreSQL CHECK & UNIQUE constraints
│   │   └── schema.prisma      # User, RevokedToken, Event, Booking, BookingSeat models
│   ├── scripts/               # migrateTestDb.ts, seedAdmin.ts, seedEvents.ts
│   ├── src/
│   │   ├── auth/              # AuthService, bcrypt hasher, HS256 JWT & revocation store
│   │   ├── bookings/          # Transactional booking & cancellation domain logic
│   │   ├── config/            # Strict Zod env parser (loadConfig / parseConfig)
│   │   ├── controllers/       # HTTP request/response serialization
│   │   ├── db/                # Prisma lifecycle & *_test DB safety guard
│   │   ├── errors/            # AppError hierarchy & domain errors
│   │   ├── events/            # Event CRUD, pure query builder, pagination & add-seats
│   │   ├── middleware/        # authenticate, requireRole, validate, errorHandler
│   │   ├── repositories/      # Repository interfaces & Prisma implementations
│   │   ├── routes/            # /api/auth, /api/events, /api/bookings routers
│   │   ├── seed/              # Idempotent admin seeding domain logic
│   │   ├── app.ts             # Pure Express app factory
│   │   └── server.ts          # Composition root & graceful shutdown
│   └── tests/                 # 37 Jest unit, integration, DB & concurrency test suites
├── frontend/
│   ├── src/
│   │   ├── api/               # Single-flight apiClient & typed endpoint wrappers
│   │   ├── auth/              # JWT payload reader & localStorage session persistence
│   │   ├── components/        # AppShell, SeatMap, StageDiagram, EncoreLoaders, DatePicker, etc.
│   │   ├── context/           # AuthContext (session restore, expiry timer, cross-tab logout)
│   │   ├── pages/             # Home, Login, Register, Events, EventDetail, MyTickets, Admin pages
│   │   ├── routes/            # Role-gated SPA routing & redirect sanitization
│   │   └── utils/             # Seat layout generator, INR/date formatters, pagination, event codes
│   └── tests/                 # 25 Jest + RTL + MSW + jest-axe + XSS security test suites
├── docs/
│   ├── screenshots/           # Live application screenshots (01 through 08)
│   └── specs/                 # Module specifications (M0 through M12) approved prior to coding
├── prompts/                   # Raw Antigravity CLI .jsonl chat logs from every assessment session
├── AGENTS.md                  # Strict TDD kata rules
└── package.json               # Root Husky, Prettier & combined lint/typecheck/test scripts
```

---

## Core Business Rules & Engineering Highlights

1. **Zero Lost Updates on Seat Inventory (`PUT /api/events/:id` & `add-seats`)**:
   - `PUT /api/events/:id` strictly excludes `seatsAvailable` at three layers (Zod schema, TypeScript `UpdateEventInput`, and Prisma `data` payload), preventing stale admin edit forms from overwriting concurrent customer bookings.
   - `POST /api/events/:id/add-seats` executes one atomic relative SQL update (`seats_available = seats_available + $n`), bounded by `MAX_ADD_SEATS_PER_REQUEST = 10,000` and a PostgreSQL `CHECK` constraint (`0..100,000`).
2. **Double-Booking Prevention & Atomic Seat Reservation (`POST /api/events/:id/book`)**:
   - Executes inside a single PostgreSQL transaction: a conditional atomic decrement (`seats_available = seats_available - tickets WHERE id = :id AND seats_available >= tickets AND starts_at > now`) paired with `Booking` creation (`totalInPaise = priceInPaise * tickets` computed from PostgreSQL `RETURNING`) and `BookingSeat` rows constrained by `@@unique([eventId, seatLabel])`.
   - Concurrent attempts to book the last seat or the same seat label fail cleanly with `409 INSUFFICIENT_SEATS`, `409 SOLD_OUT`, or `409 SEAT_ALREADY_TAKEN`.
3. **Transactional Seat Release on Cancellation (`POST /api/bookings/:id/cancel`)**:
   - Only the booking owner (`booking.userId === req.user.id`, strictly before `event.startsAt`) can cancel a `CONFIRMED` booking.
   - Inside one transaction, the booking transitions to `CANCELLED` with `cancelledAt` (enforced by PostgreSQL `CHECK` constraint `bookings_cancelled_at_status_check`), live `booking_seats` locks are deleted to free those exact seats immediately, historical `Booking.seats` labels remain preserved on the ticket stub, and `seats_available` is incremented atomically.
4. **Authentication, RBAC & Persistent Logout**:
   - Passwords require `>= 8` characters (max `72` UTF-8 bytes), at least one uppercase letter, digit, and special character, hashed with `bcrypt`.
   - `JwtTokenService` pins `HS256`, attaches a unique `jti`, and validates header, signature, `iat`/`exp`/`nbf`, `sub`, and `role`.
   - `POST /api/auth/logout` hashes the token (`SHA-256`) into `revoked_tokens` so logged-out JWTs are rejected (`401`) even before expiry.
   - `ADMIN_EMAIL` configured in the environment is reserved against public `/api/auth/register`.
5. **Listing Safety Caps & Pagination**:
   - Both `GET /api/events` and `GET /api/events/search` enforce a **500-result** safety cap (`limit: 500`, deterministic `startsAt ASC, id ASC`), returning `{ events, truncated, limit }`.
   - `GET /api/bookings/me` enforces a **500-result** safety cap (`limit: 500`, deterministic `bookedAt DESC, id DESC`), returning `{ bookings, truncated, limit }`.
   - `GET /api/events/paginated` provides server-side pagination (`page`, `limit`), unified search (`q`), availability `status` (`all | on-sale | sold-out`), filter parameters, and live aggregate `stats`.
6. **Token Storage Trade-off (`localStorage`) & XSS Defense**:
   - The frontend stores the JWT in `window.localStorage` under `auth_token` so authenticated sessions survive browser refreshes/revisits and logouts synchronize across tabs via the `storage` event. The trade-off is exposure if an XSS vulnerability executes JavaScript on the origin. To mitigate this, the frontend renders all server data strictly as plain text, forbids `dangerouslySetInnerHTML` via ESLint and automated tests, never places tokens in URLs, DOM attributes, or console logs, and relies on backend `POST /api/auth/logout` token revocation. In a production deployment with dedicated cookie infrastructure, migrating the JWT into an `HttpOnly`, `Secure`, `SameSite` cookie is recommended.
7. **Test Database Safety Guard (`_test`)**:
   - `assertTestDatabaseUrl` validates both `parseConfig` (when `NODE_ENV === 'test'`) and Jest `globalSetup`, aborting immediately if `DATABASE_URL` is missing or its database name does not end with `_test`.

---

## API & Frontend Route Reference

### Backend Endpoints (`/api`)

| Method   | Endpoint                    | Access        | Description                                                     |
| -------- | --------------------------- | ------------- | --------------------------------------------------------------- |
| `GET`    | `/api/health`               | `ADMIN`       | PostgreSQL connectivity check (`SELECT 1`) + server timestamp   |
| `POST`   | `/api/auth/register`        | Public        | Register a new `USER` account                                   |
| `POST`   | `/api/auth/login`           | Public        | Authenticate and issue HS256 JWT + user payload                 |
| `GET`    | `/api/auth/me`              | Authenticated | Return current `{ id, role }` from verified non-revoked JWT     |
| `POST`   | `/api/auth/logout`          | Authenticated | Revoke current Bearer token in PostgreSQL (`revoked_tokens`)    |
| `GET`    | `/api/events`               | Authenticated | List upcoming events (max `500`, `startsAt ASC, id ASC`)        |
| `GET`    | `/api/events/search`        | Authenticated | Search upcoming events (`name`, `venue`, `category`, dates, ₹)  |
| `GET`    | `/api/events/paginated`     | Authenticated | Paginated upcoming events + unified `q`, `status`, and `stats`  |
| `GET`    | `/api/events/:id/seats`     | Authenticated | Live seat occupancy (`seatsAvailable`, `takenSeats`, `mySeats`) |
| `POST`   | `/api/events/:id/book`      | Authenticated | Atomically book `1..10` tickets (with optional exact `seats[]`) |
| `POST`   | `/api/events`               | `ADMIN`       | Create a new upcoming event                                     |
| `PUT`    | `/api/events/:id`           | `ADMIN`       | Update event metadata (never modifies `seatsAvailable`)         |
| `POST`   | `/api/events/:id/add-seats` | `ADMIN`       | Atomically increment seat inventory (`1..10,000` per call)      |
| `DELETE` | `/api/events/:id`           | `ADMIN`       | Delete an event (`409 EVENT_HAS_BOOKINGS` if bookings exist)    |
| `GET`    | `/api/bookings/me`          | Authenticated | List caller's bookings (max `500`, newest first)                |
| `POST`   | `/api/bookings/:id/cancel`  | Booking Owner | Cancel confirmed upcoming booking & release seats atomically    |

### Frontend Routes (`frontend/`)

| Route                    | Access      | Description                                                               |
| ------------------------ | ----------- | ------------------------------------------------------------------------- |
| `/`                      | Public      | Encore 3D Ticket Journey showcase (redirects logged-in users by role)     |
| `/login`, `/register`    | Public Only | Split-panel Encore auth forms with tilted paper ticket preview            |
| `/events`                | `USER`      | Upcoming events catalog with search, category/date/price filters & paging |
| `/events/:id`            | `USER`      | Event detail, venue stage diagram, interactive seat map & booking flow    |
| `/tickets`               | `USER`      | Upcoming / Past / Cancelled paper ticket stubs with inline cancellation   |
| `/admin`                 | `ADMIN`     | Admin events dashboard with live stats, search, filters & pagination      |
| `/admin/new`             | `ADMIN`     | Create event form with auto-generated code, custom date picker & map      |
| `/admin/events/:id`      | `ADMIN`     | Admin event view with live seat map, atomic Add Seats & Delete panel      |
| `/admin/events/:id/edit` | `ADMIN`     | Edit event metadata (preserving live `seatsAvailable`)                    |
| `/unauthorized`, `*`     | Any         | Role violation (`403`) & Not Found (`404`) screens                        |

---

## Local Setup & Running Instructions

### Prerequisites

- **Node.js** `v22+` (verified on `v22.17.1`) and **npm** `v10+`
- **PostgreSQL** installed and running locally on port `5432` (no Docker required)

### 1. Install Dependencies

Run from the repository root (`Event_Ticket_Booking/`):

```bash
npm install
npm --prefix backend install
npm --prefix frontend install
```

### 2. Create PostgreSQL Databases

Create two local PostgreSQL databases—one for development and one for automated tests (whose name **must** end with `_test`):

```sql
CREATE DATABASE ticket_booking;
CREATE DATABASE ticket_booking_test;
```

### 3. Configure Environment Variables

#### Backend (`backend/.env` and `backend/.env.test`)

Copy `backend/.env.example` into both `backend/.env` (development) and `backend/.env.test` (Jest tests):

```bash
cp backend/.env.example backend/.env
cp backend/.env.example backend/.env.test
```

Edit `backend/.env` with your local PostgreSQL credentials and secrets:

```env
NODE_ENV=development
PORT=3000
DATABASE_URL="postgresql://YOUR_DB_USER:YOUR_DB_PASSWORD@localhost:5432/ticket_booking?schema=public"
JWT_SECRET="replace-with-a-strong-random-jwt-secret"
JWT_EXPIRES_IN="1h"
ADMIN_EMAIL="admin@example.com"
ADMIN_PASSWORD="ChangeMeAdmin123!"
```

Edit `backend/.env.test` to point to your `_test` database:

```env
NODE_ENV=test
PORT=3000
DATABASE_URL="postgresql://YOUR_DB_USER:YOUR_DB_PASSWORD@localhost:5432/ticket_booking_test?schema=public"
JWT_SECRET="test-only-random-jwt-secret"
JWT_EXPIRES_IN="1h"
ADMIN_EMAIL="admin@example.com"
ADMIN_PASSWORD="ChangeMeAdmin123!"
```

> **Note:** Both `backend/.env` and `backend/.env.test` are gitignored. Never commit real credentials.

#### Frontend (`frontend/.env`, optional)

```bash
cp frontend/.env.example frontend/.env
```

By default, `VITE_API_BASE_URL=/api` and `frontend/vite.config.ts` proxies `/api` and `/health` requests to `http://localhost:3000`, so local development works out of the box with no CORS configuration needed.

### 4. Generate Prisma Client, Run Migrations & Seed Data

From `backend/` (or using `npm --prefix backend`):

```bash
# Generate Prisma Client
npm --prefix backend run prisma:generate

# Apply migrations to development database (ticket_booking)
npm --prefix backend exec prisma migrate deploy

# Apply migrations to test database (ticket_booking_test)
npm --prefix backend run prisma:migrate:test

# Seed the idempotent Admin account (uses ADMIN_EMAIL & ADMIN_PASSWORD from backend/.env)
npm --prefix backend run seed:admin

# Seed 12 sample upcoming events across Concert, Conference, Theatre, and Sports categories
npm --prefix backend run seed:events
```

### 5. Run the Application Locally

Open two terminals from the repository root:

**Terminal 1 — Start Backend API (`http://localhost:3000`):**

```bash
npm --prefix backend run dev
```

_(For production build mode: `npm --prefix backend run build && npm --prefix backend run start`)_

**Terminal 2 — Start Frontend Dev Server (`http://localhost:5173`):**

```bash
npm --prefix frontend run dev
```

Open **[http://localhost:5173](http://localhost:5173)** in your browser:

- **Customer flow**: Click **Sign in** → **Create an account** (`/register`), browse `/events`, pick seats on `/events/:id`, and manage tickets on `/tickets`.
- **Admin flow**: Sign in with the `ADMIN_EMAIL` / `ADMIN_PASSWORD` configured in `backend/.env` to access `/admin`, create events (`/admin/new`), manage live seats (`/admin/events/:id`), or edit/delete events.

### 6. Verification & Quality Checks

```bash
# Root formatting, typecheck, lint & tests
npm run format:check
npm run typecheck
npm run lint

# Backend checks & coverage
npm --prefix backend run build
npm --prefix backend run test:coverage

# Frontend checks & coverage
npm --prefix frontend run build
npm --prefix frontend test -- --runInBand
npm --prefix frontend run test:coverage -- --runInBand
```

_(On Windows PowerShell, pass `--runInBand` directly via `npx jest --coverage --runInBand` inside `frontend/` if PowerShell strips bare `--`.)_

---

## Application Screenshots

### 1. Encore Landing Showcase (`/`)

![Encore Landing Page](docs/screenshots/01-landing-page.png)

### 2. Split Sign-In Screen (`/login`)

![Encore Login Page](docs/screenshots/02-login-page.png)

### 3. Customer Upcoming Events Catalog (`/events`)

![Customer Upcoming Events](docs/screenshots/03-customer-events.png)

### 4. Interactive Stage Diagram & Live Seat Selection (`/events/:id`)

![Event Seat Selection](docs/screenshots/04-event-seat-selection.png)

### 5. Customer My Tickets Paper Stub & Cancellation (`/tickets`)

![My Tickets Paper Stub](docs/screenshots/05-my-tickets.png)

### 6. Admin Events Dashboard & Live Aggregate Stats (`/admin`)

![Admin Events Dashboard](docs/screenshots/06-admin-dashboard.png)

### 7. Admin Event Management, Live Seat Occupancy & Add Seats (`/admin/events/:id`)

![Admin Event Detail and Add Seats](docs/screenshots/07-admin-event-detail.png)

### 8. Admin Create Event Form with Custom Date-Time Picker & Live Seating Preview (`/admin/new`)

![Admin Add Event Form](docs/screenshots/08-admin-add-event.png)

---

## My AI Usage

### AI Tools Used

- **Google Antigravity CLI (`agy`)** running **Gemini 4 Hydrogen** — used as the sole AI coding assistant across all assessment sessions (`M0` through `M14` and final documentation/verification; no other AI tools were used).

### How I Used AI

1. **Specification-First Decomposition (`docs/specs/M0`–`M12`)**:
   - Before writing implementation code for each module, I used Antigravity CLI to identify ambiguities in the kata brief and write detailed specifications (`docs/specs/<module>.md`) covering requirements, edge cases, error codes, security rules, and acceptance criteria—stopping for human review and approval before moving to implementation.
2. **Strict Test-Driven Development (Red-Green-Refactor)**:
   - Under `AGENTS.md` rules, I prompted the assistant to write failing unit, integration, repository, concurrency, accessibility (`jest-axe`), and XSS security tests first, observe the failure output, and only then implement the minimal clean production code to pass every test without ever weakening assertions.
3. **Architecture, Concurrency & Security Design**:
   - Used AI to reason through and compare alternatives for critical backend invariants:
     - Preventing lost seat updates by omitting `seatsAvailable` from `PUT /api/events/:id` and using relative SQL updates (`seats_available = seats_available +/- n`) in `add-seats`, `book`, and `cancel`.
     - Combining conditional inventory decrements with `BookingSeat` unique constraints (`@@unique([eventId, seatLabel])`) inside single PostgreSQL transactions to eliminate double-booking races.
     - Designing a `Clock`-injected architecture (`createApp(deps)`) for deterministic JWT expiry and event start-time tests without `sleep` delays.
     - Evaluating `localStorage` JWT persistence vs. `HttpOnly` cookies alongside SHA-256 token revocation on logout.
4. **Frontend UI Integration & Verification**:
   - Used AI to translate the Encore design system into modular React + Tailwind v4 components strictly aligned with actual backend API capabilities (replacing client-side placeholders with real `POST /api/events/:id/book`, `GET /api/events/:id/seats`, `GET /api/events/paginated`, and `POST /api/bookings/:id/cancel` contracts, plus custom ticket-themed loaders and a dark-theatre date-time picker).
   - Used AI to run full `tsc`, `eslint`, `prettier`, Jest coverage suites, capture live headless Chrome screenshots, and archive raw session transcripts.

### Reflection on AI Impact

- **Higher Design Rigor Through Guardrails**: Pairing Antigravity CLI with `AGENTS.md` (mandatory spec approval, failing-tests-first, zero `any`, explaining alternatives, and human-controlled commits) prevented the common AI failure mode of rushing ahead with brittle code. Every edge case—from Express 5 read-only `req.query` handling to literal `LIKE`/`ILIKE` escaping (`%`, `_`, `\`) and `P2002` Prisma unique error mapping—was caught and tested explicitly before implementation.
- **Honest Contract Alignment**: When integrating the frontend UI, AI helped audit every mockup control against real backend API behavior rather than faking unsupported features (e.g., removing invented refund percentage tiers or fake hold timers and building real PostgreSQL-backed seat reservation in M11 instead).
- **Speed & Verification Discipline**: AI dramatically accelerated boilerplate test authoring across 480 automated tests while keeping the human developer in full control of architectural sign-off, database migrations, and every Git commit.

### AI Chat History (`prompts/`)

All raw session transcripts saved natively by Google Antigravity CLI (`transcript.jsonl`) are preserved in [`prompts/`](prompts/) in chronological order (with local user home paths redacted as `<USER_HOME>` and zero summarization, conversion, or content editing):

| File                                                                                                     | Scope                                                             |
| -------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| [`00-m0-initial-canceled_fbf053a2.jsonl`](prompts/00-m0-initial-canceled_fbf053a2.jsonl)                 | M0 initial canceled prompt                                        |
| [`01-m0-repository-setup_70f1fd0c.jsonl`](prompts/01-m0-repository-setup_70f1fd0c.jsonl)                 | M0: Repository setup, tooling, `.gitignore` & foundation spec     |
| [`02-m1-api-skeleton_e569a933.jsonl`](prompts/02-m1-api-skeleton_e569a933.jsonl)                         | M1: Express skeleton, Prisma/PostgreSQL, Zod env & `_test` guard  |
| [`03-m2-auth_c0bcbb48.jsonl`](prompts/03-m2-auth_c0bcbb48.jsonl)                                         | M2: Registration, login, bcrypt hashing & HS256 JWT generation    |
| [`04-m3-authorization_4555ff18.jsonl`](prompts/04-m3-authorization_4555ff18.jsonl)                       | M3: `authenticate`, `requireRole`, logout revocation & admin seed |
| [`05-m4-event-management_f5f8a43d.jsonl`](prompts/05-m4-event-management_f5f8a43d.jsonl)                 | M4: Admin event CRUD, unique codes & lost-update seat rule        |
| [`06-m5-listing-and-search_bb9b9965.jsonl`](prompts/06-m5-listing-and-search_bb9b9965.jsonl)             | M5: Upcoming event listing, multi-filter search & 500 safety cap  |
| [`07-m6-add-seats_2fad1930.jsonl`](prompts/07-m6-add-seats_2fad1930.jsonl)                               | M6: Atomic relative seat increment & PostgreSQL capacity checks   |
| [`08-m7-book-tickets_413a21fb.jsonl`](prompts/08-m7-book-tickets_413a21fb.jsonl)                         | M7: Transactional ticket booking & concurrency race verification  |
| [`09-m8-my-bookings-cancel_5fcc3a41.jsonl`](prompts/09-m8-my-bookings-cancel_5fcc3a41.jsonl)             | M8: Booking history (`GET /api/bookings/me`) & atomic cancel      |
| [`10-m9-frontend-auth-shell_4acaf45a.jsonl`](prompts/10-m9-frontend-auth-shell_4acaf45a.jsonl)           | M9: Encore React SPA shell, landing stage, auth & route guards    |
| [`11-m10-frontend-user-views_5f249081.jsonl`](prompts/11-m10-frontend-user-views_5f249081.jsonl)         | M10: Customer events catalog, booking page & My Tickets UI        |
| [`12-m11-seat-selection_7c48f7e3.jsonl`](prompts/12-m11-seat-selection_7c48f7e3.jsonl)                   | M11: Real PostgreSQL-backed seat selection (`BookingSeat`)        |
| [`13-m12-frontend-admin_4a73ac07.jsonl`](prompts/13-m12-frontend-admin_4a73ac07.jsonl)                   | M12: Admin dashboard, event form, live occupancy & Add Seats UI   |
| [`14-m13-m14-admin-fixes-loaders_a01ed87c.jsonl`](prompts/14-m13-m14-admin-fixes-loaders_a01ed87c.jsonl) | M13/M14: Backend pagination, custom date-time picker & loaders    |
| [`15-docs-readme-prompts_2742239d.jsonl`](prompts/15-docs-readme-prompts_2742239d.jsonl)                 | Final verification, screenshots, test report, README & prompts    |

---

## Test Report

All static checks, production builds, and automated test suites were executed directly after the final code implementation (`b4fa508`).

### Overall Summary

| Workspace    | TypeScript (`tsc --noEmit`) | ESLint (`--max-warnings=0`) | Production Build | Test Suites        | Individual Tests     | Stmts Coverage | Branch Coverage | Funcs Coverage | Lines Coverage |
| ------------ | --------------------------- | --------------------------- | ---------------- | ------------------ | -------------------- | -------------- | --------------- | -------------- | -------------- |
| **Backend**  | Passed (0 errors)           | Passed (0 warnings)         | Passed (`tsc`)   | **37 / 37 passed** | **346 / 346 passed** | **96.10%**     | **91.64%**      | **97.30%**     | **95.91%**     |
| **Frontend** | Passed (0 errors)           | Passed (0 warnings)         | Passed (`vite`)  | **25 / 25 passed** | **134 / 134 passed** | **85.61%**     | **73.44%**      | **81.62%**     | **86.01%**     |
| **Total**    | **Passed**                  | **Passed**                  | **Passed**       | **62 / 62 passed** | **480 / 480 passed** | —              | —               | —              | —              |

### Backend Coverage Breakdown (`npm --prefix backend run test:coverage`)

Executed against local PostgreSQL test database (`ticket_booking_test` enforced by `globalSetup`): **37 suites, 346 tests passed** in `106.29 s`.
_(Includes the M5 2,500-event seeded query benchmark in `tests/eventQueryApi.test.ts`: `GET /api/events = 57.71ms`, `GET /api/events/search = 47.47ms`.)_

| Module / Directory    | % Stmts   | % Branch  | % Funcs   | % Lines   |
| --------------------- | --------- | --------- | --------- | --------- |
| **All files**         | **96.10** | **91.64** | **97.30** | **95.91** |
| `src/app.ts`          | 100.00    | 100.00    | 100.00    | 100.00    |
| `src/auth`            | 95.04     | 90.24     | 100.00    | 94.91     |
| `src/bookings`        | 95.68     | 93.50     | 94.11     | 95.65     |
| `src/config`          | 89.39     | 86.48     | 85.00     | 88.70     |
| `src/controllers`     | 94.73     | 61.11     | 100.00    | 94.44     |
| `src/db`              | 100.00    | 91.66     | 100.00    | 100.00    |
| `src/errors`          | 100.00    | 89.47     | 100.00    | 100.00    |
| `src/events`          | 97.70     | 94.85     | 100.00    | 97.58     |
| `src/middleware`      | 94.77     | 95.94     | 91.66     | 94.44     |
| `src/repositories`    | 97.39     | 91.97     | 100.00    | 97.23     |
| `src/routes`          | 100.00    | 77.77     | 100.00    | 100.00    |
| `src/seed`            | 80.00     | 50.00     | 100.00    | 78.26     |
| `src/utils` (`clock`) | 100.00    | 100.00    | 100.00    | 100.00    |

### Frontend Coverage Breakdown (`npx jest --coverage --runInBand` in `frontend/`)

Executed sequentially (`--runInBand` to avoid CPU contention timing out Testing Library `findByRole` 1,000 ms defaults during TypeScript coverage instrumentation): **25 suites, 134 tests passed** in `71.534 s` (covering React Testing Library UI flows, MSW network mocks, `jest-axe` accessibility assertions, and XSS safety checks).

| Module / Directory | % Stmts   | % Branch  | % Funcs   | % Lines   |
| ------------------ | --------- | --------- | --------- | --------- |
| **All files**      | **85.61** | **73.44** | **81.62** | **86.01** |
| `src/App.tsx`      | 100.00    | 100.00    | 100.00    | 100.00    |
| `src/api`          | 92.34     | 79.87     | 100.00    | 91.70     |
| `src/auth`         | 86.20     | 81.57     | 100.00    | 84.61     |
| `src/components`   | 82.30     | 75.14     | 81.45     | 82.58     |
| `src/config`       | 82.60     | 72.22     | 100.00    | 81.81     |
| `src/context`      | 92.14     | 65.90     | 96.29     | 91.97     |
| `src/hooks`        | 97.29     | 80.00     | 77.77     | 96.96     |
| `src/pages`        | 82.19     | 68.97     | 72.68     | 83.59     |
| `src/routes`       | 96.26     | 86.66     | 100.00    | 95.91     |
| `src/styles`       | 95.83     | 50.00     | 100.00    | 95.45     |
| `src/utils`        | 90.86     | 75.49     | 92.00     | 89.88     |
| `src/validation`   | 92.45     | 89.18     | 100.00    | 91.48     |
