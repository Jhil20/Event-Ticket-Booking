# M8 Specification: My Bookings & Cancel (Transactional Seat Return)

## 1. Objective

Implement authenticated user booking history (`GET /api/bookings/me`) and atomic booking cancellation (`POST /api/bookings/:id/cancel`) in `backend/` on top of M1's Express + PostgreSQL/Prisma + Zod validation + unified error-handling foundation, M3's `authenticate` middleware, M4/M5/M6's `Event` lifecycle and seat-range rules, and M7's `Booking` model and booking service layers.

This module introduces:

- `GET /api/bookings/me` returning only the logged-in user's (`req.user.id`) bookings (both `CONFIRMED` and `CANCELLED`, including past/started events), ordered deterministically newest-first (`bookedAt DESC, id DESC`), capped safely at `500` items (`{ bookings, truncated, limit }`), with live event summaries (`id`, `code`, `name`, `venue`, `startsAt`), booking-time price snapshots (`totalInPaise`), and server-computed `canCancel`.
- `POST /api/bookings/:id/cancel` allowing only the booking owner (`USER` or `ADMIN` — an `ADMIN` cannot cancel another user's booking) to cancel a `CONFIRMED` booking strictly before the event starts (`startsAt > clock.now()`).
- **One database transaction** executing **one conditional update** on `bookings` (`status = 'CANCELLED'`, `cancelled_at = now` `WHERE id = :id AND user_id = :userId AND status = 'CONFIRMED' AND event.starts_at > now`) followed immediately in the same transaction by a **relative seat increment** (`seats_available = seats_available + tickets`) using `tickets` returned from the just-updated booking row (`RETURNING`), never reading status or seats beforehand in application code.
- Database-level integrity via `Booking.cancelledAt` (`cancelled_at TIMESTAMPTZ(3)`) paired with a PostgreSQL `CHECK` constraint (`bookings_cancelled_at_status_check`) refusing `CANCELLED` rows without `cancelled_at` and `CONFIRMED` rows with `cancelled_at`.
- Pure domain errors (`BookingNotFoundError`, `AlreadyCancelledError`, and reused `EventStartedError`) mapped cleanly to M1's exact 3-field `{ statusCode, code, message }` error shape.

Following `AGENTS.md`, M8 strictly follows TDD (all failing tests 1–89 demonstrated before implementing production code), introduces **no** new npm dependencies, leaves `.env` / `.env.test` untouched, leaves all M2–M7 test suites passing without changes, and leaves all changes uncommitted for review.

---

## 2. Requirements

### R1. Prisma `Booking.cancelledAt` Column & Database `CHECK` Constraints

Update `model Booking` in `backend/prisma/schema.prisma` to add the nullable `cancelledAt` timestamp:

```prisma
// Enforced in PostgreSQL via CHECK constraints bookings_tickets_positive_check (>= 1),
// bookings_total_in_paise_non_negative_check (>= 0), and
// bookings_cancelled_at_status_check ((status = 'CONFIRMED' AND cancelled_at IS NULL) OR (status = 'CANCELLED' AND cancelled_at IS NOT NULL))
model Booking {
  id           String        @id @default(uuid()) @db.Uuid
  userId       String        @map("user_id") @db.Uuid
  eventId      String        @map("event_id") @db.Uuid
  tickets      Int
  totalInPaise Int           @map("total_in_paise")
  status       BookingStatus @default(CONFIRMED)
  bookedAt     DateTime      @map("booked_at") @db.Timestamptz(3)
  cancelledAt  DateTime?     @map("cancelled_at") @db.Timestamptz(3)
  createdAt    DateTime      @default(now()) @map("created_at") @db.Timestamptz(3)

  user  User  @relation(fields: [userId], references: [id], onDelete: Restrict)
  event Event @relation(fields: [eventId], references: [id], onDelete: Restrict)

  @@index([userId])
  @@index([eventId])
  @@map("bookings")
}
```

- **Migration (`add_booking_cancelled_at`)**:
  Generate and apply SQL migration under `backend/prisma/migrations/` to both `ticket_booking` and `ticket_booking_test`, appending the PostgreSQL `CHECK` constraint:

  ```sql
  ALTER TABLE "bookings"
  ADD COLUMN "cancelled_at" TIMESTAMPTZ(3);

  ALTER TABLE "bookings"
  ADD CONSTRAINT "bookings_cancelled_at_status_check"
  CHECK (
    ("status" = 'CONFIRMED' AND "cancelled_at" IS NULL) OR
    ("status" = 'CANCELLED' AND "cancelled_at" IS NOT NULL)
  );
  ```

- **Database Guarantees**:
  - Any direct SQL or client attempt to insert or update a row with `status = 'CANCELLED'` and `cancelled_at IS NULL` fails at the PostgreSQL constraint layer.
  - Any direct SQL or client attempt to insert or update a row with `status = 'CONFIRMED'` and `cancelled_at IS NOT NULL` fails at the PostgreSQL constraint layer.
  - Existing `BookingStatus` enum (`'CONFIRMED'`, `'CANCELLED'`) continues rejecting any status outside the allowed list at the database layer.
  - Existing foreign keys (`bookings_user_id_fkey` and `bookings_event_id_fkey`, both `ON DELETE RESTRICT`) and `@@index([userId])` remain intact.

---

### R2. Single Transaction, Conditional Atomic Cancel & Seat Return (Link to M6 & M7 Rules)

Every call to `POST /api/bookings/:id/cancel` MUST execute inside **one database transaction** (`prisma.$transaction`) with all-or-nothing atomicity:

1. **One Conditional Update First (Zero Pre-Read)**:
   Inside the transaction, execute one conditional state transition matching:

   ```sql
   UPDATE "bookings"
   SET "status" = 'CANCELLED',
       "cancelled_at" = $1
   WHERE "id" = $2
     AND "user_id" = $3
     AND "status" = 'CONFIRMED'
     AND "id" IN (
       SELECT b."id"
       FROM "bookings" b
       INNER JOIN "events" e ON e."id" = b."event_id"
       WHERE e."starts_at" > $1
     )
   RETURNING "id", "user_id", "event_id", "tickets", "total_in_paise", "status", "booked_at", "cancelled_at";
   ```

   Implemented in `PrismaBookingRepository.cancelBooking` via Prisma's single conditional update (`tx.booking.update`):

   ```ts
   const updatedBooking = await tx.booking.update({
     where: {
       id: input.bookingId,
       userId: input.userId,
       status: 'CONFIRMED',
       event: {
         startsAt: { gt: input.cancelledAt },
       },
     },
     data: {
       status: 'CANCELLED',
       cancelledAt: input.cancelledAt,
     },
     select: {
       id: true,
       userId: true,
       eventId: true,
       tickets: true,
       totalInPaise: true,
       status: true,
       bookedAt: true,
       cancelledAt: true,
     },
   });
   ```

   - **Never** read `booking.status` or `booking.tickets`, check `status === 'CONFIRMED'` in Node.js application code, and then write back.
   - Because `select` selects scalar columns of `Booking` only (no nested `event` relation selection), Prisma does not perform a follow-up `SELECT` for the event before returning the updated booking row.
   - If the conditional update touches **zero rows** (`P2025`), no seats are ever modified; a single read-only diagnostic `tx.booking.findUnique` inside the same transaction classifies the failure (see Decision 1) and unconditionally throws a domain error, rolling back the transaction.

2. **Relative Seat Return Using `tickets` from the Just-Updated Row (`RETURNING`)**:
   Immediately inside the **same** `prisma.$transaction`, return the tickets to `events.seats_available` using a relative increment sourced strictly from `updatedBooking.tickets` (and `updatedBooking.eventId`) returned by `tx.booking.update` (`RETURNING`), never from an earlier read:

   ```ts
   const updatedEvent = await tx.event.update({
     where: { id: updatedBooking.eventId },
     data: {
       seatsAvailable: { increment: updatedBooking.tickets },
     },
     select: {
       id: true,
       code: true,
       name: true,
       venue: true,
       startsAt: true,
     },
   });
   ```

   - Note: because `tx.event.update` executes `SET seats_available = seats_available + $1 ... RETURNING id, code, name, venue, starts_at`, it both performs the relative seat increment atomically and supplies the live event summary without an extra `SELECT`.
   - If `tx.event.update` fails for any reason (forced test failure, DB error, or constraint error), PostgreSQL rolls back the entire transaction—reverting `bookings.status` back to `'CONFIRMED'` and `bookings.cancelled_at` back to `NULL`.

#### Why Read-Check-Write Lets Two Simultaneous Cancels Return Seats Twice (Linked to M6 & M7 Rules)

Suppose a `CONFIRMED` booking holds `3` tickets (`tickets = 3`) for an upcoming event that currently has `10` seats remaining (`seats_available = 10`). The user triggers two simultaneous `POST /api/bookings/:id/cancel` requests (e.g., an accidental double click or two open browser tabs using different tokens).

If the backend reads the booking (`SELECT status, tickets FROM bookings WHERE id = :id`), checks `if (booking.status === 'CONFIRMED')` in Node.js, and then writes:

1. **Both requests pass the stale application-level `if` check**: Both requests read the committed row before either commits its update, so both observe `status === 'CONFIRMED'` and `tickets === 3` in memory.
2. **Both requests execute the seat return**:
   - Even if the booking update writes `SET status = 'CANCELLED' WHERE id = :id` and the seat increment uses relative math (`SET seats_available = seats_available + 3`), both requests already entered the "confirmed" branch in Node.js.
   - Request 1 sets `status = 'CANCELLED'` and runs `seats_available = 10 + 3 = 13`.
   - Request 2 overwrites `status = 'CANCELLED'` (a silent no-op overwrite) and **runs `seats_available = 13 + 3 = 16`**—returning **`6` seats** for a **`3`-ticket** booking!
   - Those `3` extra phantom seats allow future M7 bookings to oversell past the event's true physical capacity.
3. **Why row locks on the write alone do not save an application-level status check**: Acquiring a PostgreSQL row lock at the moment of the `UPDATE` comes too late if the `status === 'CONFIRMED'` decision was already made in Node.js from an earlier unlocked `SELECT` snapshot.
4. **How this links directly to M4, M6, and M7**:
   - **M4 (`R2. Fixed Seat Rule`)** excluded `seatsAvailable` from `PUT /api/events/:id` so stale values read in an admin form cannot overwrite concurrent ticket reservations.
   - **M6 (`R1. Atomic Relative Update`)** forbade `SELECT seats` -> `current + added` -> `UPDATE SET seats = total` in `add-seats`, because computing new seat totals from an earlier `SELECT` loses concurrent additions and resurrects tickets booked in between.
   - **M7 (`R2. Conditional Relative Update`)** forbade `SELECT seats` -> `if (seats >= n)` -> `UPDATE` in `book`, because two concurrent buyers both pass the stale check and oversell below `0`.
   - **M8** is the exact inverse of M7: whereas M7 prevents **under-counting** capacity (overselling via double-accepted decrements), M8 prevents **over-refunding** capacity (phantom seats via double-accepted increments). Putting `id`, `userId`, `status = 'CONFIRMED'`, and `event.startsAt > now` directly into the single conditional `UPDATE` on `bookings` forces PostgreSQL to lock the booking row and re-evaluate `status = 'CONFIRMED'` against the latest committed state: Request 1 transitions the row and refunds `3` seats once; Request 2 blocks on the row lock, wakes up under `READ COMMITTED`, sees `status = 'CANCELLED'`, matches `0` rows (`P2025`), leaves `events.seats_available` untouched, and returns `409 ALREADY_CANCELLED`.

---

### R3. Precise Validation, Ownership, `canCancel`, Ordering & Business Rules

#### 1. Booking ID Format & `400` vs. `404`

- **ID Format**: Standard UUID (`8-4-4-4-12` hex format matching `Booking.id`, `User.id`, and `Event.id`), validated via Zod `z.uuid()` (`bookingIdParamSchema = z.strictObject({ id: z.uuid({ error: 'Invalid booking ID format' }) })`) using `validateParams(bookingIdParamSchema)`.
- **Malformed IDs**: Any non-UUID `:id` (e.g., `"not-a-uuid"`, `"123"`, `"-1"`, `"99999999999999999999999999"`, `"00000000-0000-0000-0000-00000000000g"`, `"BAD_RAW_ID"`) returns **`400 VALIDATION_ERROR`** (`"id: Invalid booking ID format"`, without echoing the raw ID value) before touching the repository or PostgreSQL.
- **Valid UUID That Does Not Exist**: Returns **`404 NOT_FOUND`** (`"Booking not found"`).

#### 2. User Identity & Ownership Rules

- `userId` is **ALWAYS** taken exclusively from `req.user.id` populated by M3's `authenticate` middleware (`USER` or `ADMIN`), never from request params, query string, or body.
- **List (`GET /api/bookings/me`)**: Returns only bookings whose `booking.userId === req.user.id` (filtered in the SQL `WHERE` clause). An `ADMIN` calling `GET /api/bookings/me` sees **only** their own bookings, never other users' bookings.
- **Cancel (`POST /api/bookings/:id/cancel`)**:
  - Only the booking owner (`booking.userId === req.user.id`) may cancel it.
  - Another `USER` attempting to cancel someone else's booking is rejected with **`404 NOT_FOUND`** (`Booking not found`).
  - An `ADMIN` attempting to cancel someone else's booking is likewise rejected with **`404 NOT_FOUND`** (`Booking not found`); an `ADMIN` can only cancel bookings they made themselves.
  - `"not yours"` (including when that booking is already `CANCELLED` or for a started event) and `"does not exist"` return **byte-for-byte identical** `404 NOT_FOUND` responses (`{ statusCode: 404, code: 'NOT_FOUND', message: 'Booking not found' }`).

#### 3. Request Body & Query Policy

- **`POST /api/bookings/:id/cancel` request body**: **None**.
  - `cancelBookingBodySchema = z.strictObject({}, { error: strictObjectError }).optional()` allows an absent body (`req.body === undefined`) or an empty JSON object (`{}`).
  - Any non-empty body field (including `{ userId }`, `{ tickets }`, `{ reason }`, `{ extra }`) or non-object JSON payload (`[]`, `"str"`, `123`, `null`) is **rejected with `400 VALIDATION_ERROR`** naming the failing key without echoing values.
  - Malformed JSON (`'{bad'`) returns `400 INVALID_JSON` (`Invalid JSON payload`).
  - Bodies exceeding M1's `100kb` limit (`express.json({ limit: '100kb' })`) are rejected **before JSON parsing** with `413 PAYLOAD_TOO_LARGE` (`Request payload too large`).
- **Query string on both endpoints**:
  - `emptyBookingQuerySchema = z.strictObject({})` via `validateQuery(emptyBookingQuerySchema)` rejects unexpected query parameters (including `?userId=...`, `?page=2`, `?status=CONFIRMED`) with `400 VALIDATION_ERROR`.

#### 4. List & Cancel Booking Response Shape

Every booking returned in `GET /api/bookings/me` (`bookings[i]`) and `POST /api/bookings/:id/cancel` (`booking`) uses the exact `SerializedMyBooking` contract (8 booking fields, 5 nested event fields):

```ts
export interface SerializedMyBooking {
  id: string;
  tickets: number;
  totalInPaise: number;
  status: 'CONFIRMED' | 'CANCELLED';
  bookedAt: string; // ISO 8601 UTC string (.toISOString())
  cancelledAt: string | null; // ISO 8601 UTC string when CANCELLED; null when CONFIRMED
  canCancel: boolean;
  event: {
    id: string;
    code: string;
    name: string;
    venue: string;
    startsAt: string; // ISO 8601 UTC string (.toISOString())
  };
}
```

- **Strict Data Isolation / No Internal Fields**:
  - Never includes `userId`, `eventId` (redundant with `event.id`), `createdAt`, `user` object, `email`, `passwordHash`, `event.seatsAvailable`, `event.priceInPaise`, `event.createdAt`, or `event.updatedAt`.
- **Snapshot vs. Live Event Summary**:
  - `totalInPaise` is the integer price snapshot stored on `bookings` at booking time (never recomputed from `event.priceInPaise` — changing `event.priceInPaise` via M4 `PUT` leaves `totalInPaise` unchanged).
  - `event` (`id`, `code`, `name`, `venue`, `startsAt`) is read live from `events`, so admin `PUT` edits to `name`, `venue`, `code`, or `startsAt` are reflected accurately on subsequent list or cancel responses.
- **Included Scope in `GET /api/bookings/me`**:
  - Includes **cancelled bookings** (`status: 'CANCELLED'`, `cancelledAt: '<ISO UTC>'`, `canCancel: false`).
  - Includes **bookings for events that have already started or finished** (`startsAt <= clock.now()`, with `canCancel: false`).
  - Users with zero bookings receive `200 OK` with `{ bookings: [], truncated: false, limit: 500 }`, never a `404`.
  - Read-only guarantee: repeated calls to `GET /api/bookings/me` return identical results and perform zero DB writes.

#### 5. `canCancel` Field & Exact Start-Time Boundary

- **Exact field name**: `canCancel` (`boolean`), computed exclusively on the server inside `BookingsService` using the injected `Clock` (`now = this.clock.now()` taken once per request):

  ```ts
  canCancel = booking.status === 'CONFIRMED' && booking.event.startsAt.getTime() > now.getTime();
  ```

- **Exact start-time boundary (matches M4, M5, M6, and M7)**:
  - `startsAt > clock.now()` (strictly greater than):
    - Event starting **1 millisecond after** `clock.now()` (`startsAt.getTime() === now.getTime() + 1`) -> `canCancel: true`, cancellable (`200 OK`).
    - Event starting **exactly at** `clock.now()` (`startsAt.getTime() === now.getTime()`) -> `canCancel: false`, rejected on cancel (`409 EVENT_ALREADY_STARTED`).
    - Event starting **in the past** (`startsAt < clock.now()`) -> `canCancel: false`, rejected on cancel (`409 EVENT_ALREADY_STARTED`).
  - Any `CANCELLED` booking always has `canCancel: false` regardless of `startsAt`.
  - Advancing the injected `Clock` past `startsAt` transitions `canCancel` from `true` to `false` on the next `GET /api/bookings/me` call without any database mutation.

#### 6. Deterministic List Ordering & Safety Cap

- **Ordering**: Newest booking first with `id` as a deterministic tie-breaker:
  `ORDER BY booked_at DESC, id DESC` (Prisma `orderBy: [{ bookedAt: 'desc' }, { id: 'desc' }]`).
- **Safety Cap (`MAX_BOOKING_QUERY_LIMIT = 500`)**:
  - Pagination is out of scope for M8.
  - `PrismaBookingRepository.findByUserId` queries `take: query.limit + 1` (`501`). If `rows.length > query.limit`, it slices the first `500` rows and returns `truncated: true`; otherwise `truncated: false`.
  - `GET /api/bookings/me` returns `{ bookings, truncated, limit: 500 }`.
  - `README.md` MUST be updated to document this `500`-item safety cap on `GET /api/bookings/me` alongside M5's safety cap.

#### 7. Interaction With Event Edits (`PUT`), Add-Seats (M6), and Delete (M4/M7)

- **After M4 `PUT /api/events/:id` or M6 `POST /api/events/:id/add-seats`**: Cancelling still restores the exact `updatedBooking.tickets` via relative increment (`seats_available = seats_available + tickets`), adding cleanly onto whatever seats were added or updated in between.
- **Event deletion rule (M4/M7 `ON DELETE RESTRICT`)**: M7 forbids deleting any event with associated bookings (`bookings_event_id_fkey` `ON DELETE RESTRICT` -> `409 EVENT_HAS_BOOKINGS`), even if all bookings for that event are `CANCELLED`. Therefore, a booking's referenced event can never be missing in PostgreSQL, and `DELETE /api/events/:id` continues returning `409 EVENT_HAS_BOOKINGS` when only `CANCELLED` bookings exist (tested in Test 81).

---

### R4. Route Registration & Explicit Order of Checks

Create `backend/src/routes/bookingRoutes.ts` exporting `createBookingsRouter(controller, tokenVerifier, tokenRevocationStore)` mounted at `/api/bookings` in `backend/src/app.ts`:

```ts
export const createBookingsRouter = (
  controller: BookingsController,
  tokenVerifier: TokenVerifier = failClosedTokenVerifier,
  tokenRevocationStore?: TokenRevocationStore,
): Router => {
  const router = Router();
  const requireAuth = authenticate(tokenVerifier, tokenRevocationStore);

  // Static route registered BEFORE any parameterized /:id route so /me is never captured as :id
  router.get('/me', requireAuth, validateQuery(emptyBookingQuerySchema), controller.listMyBookings);

  router.post(
    '/:id/cancel',
    requireAuth,
    validateParams(bookingIdParamSchema),
    validateQuery(emptyBookingQuerySchema),
    validateBody(cancelBookingBodySchema),
    controller.cancel,
  );

  return router;
};
```

- **Route collision safety**:
  - `GET /me` is registered **before** `POST /:id/cancel` (and before any future `/:id` route), ensuring `/api/bookings/me` is never captured as an `:id` parameter.
  - `POST /:id/cancel` has HTTP method `POST` and two segments (`/:id` + `/cancel`), distinct from `GET /me` and distinct from `/api/events/:id/book` (which remains on `eventRoutes.ts` under `/api/events`).
  - Unsupported methods/paths (`POST /api/bookings/me`, `PUT /api/bookings/me`, `DELETE /api/bookings/me`, `GET /api/bookings/:id/cancel`, `PUT /api/bookings/:id/cancel`, `DELETE /api/bookings/:id/cancel`, `GET /api/bookings`, `POST /api/bookings/cancel`) do not match any handler and fall through to M1's `notFoundHandler`, returning `{ statusCode: 404, code: 'NOT_FOUND', message: 'Route not found' }`.

#### Explicit Order of Checks

- **`GET /api/bookings/me`**:
  1. **Authentication (`authenticate`)**: Missing, malformed, invalid, expired (`Clock`), or logged-out Bearer token -> `401 UNAUTHORIZED` (`Unauthorized`) before query validation or DB reads.
  2. **Query Validation (`validateQuery(emptyBookingQuerySchema)`)**: Any query parameter (e.g. `?userId=...`) -> `400 VALIDATION_ERROR` before calling service/repository.
  3. **Service & Repository (`BookingsService.listMyBookings` -> `findByUserId`)**: Uses `req.user.id` + `Clock.now()`, runs one `SELECT ... WHERE user_id = $1 ORDER BY booked_at DESC, id DESC LIMIT 501`, computes `canCancel`, and returns `200 OK` (or `500 INTERNAL_SERVER_ERROR` on DB failure).

- **`POST /api/bookings/:id/cancel`**:
  1. **Body Framing (`express.json({ limit: '100kb' })`)**: Payload > `100kb` -> `413 PAYLOAD_TOO_LARGE` before parsing; syntactically broken JSON -> `400 INVALID_JSON`.
  2. **Authentication (`authenticate`)**: Missing, malformed, invalid, expired (`Clock`), or logged-out Bearer token -> `401 UNAUTHORIZED` (`Unauthorized`) **before** `:id` validation, query/body validation, or DB access. An invalid `:id` or unknown `:id` with no token ALWAYS returns `401`, never `400` or `404`.
  3. **ID Format (`validateParams(bookingIdParamSchema)` + defensive `BookingsService` UUID check)**: Non-UUID `:id` -> `400 VALIDATION_ERROR` (`id: Invalid booking ID format`) before query/body validation or DB access.
  4. **Query & Body Validation (`validateQuery(emptyBookingQuerySchema)`, `validateBody(cancelBookingBodySchema)`)**: Any query parameter or non-empty body / non-object payload -> `400 VALIDATION_ERROR` before DB access.
  5. **Ownership & State Transition in One Atomic Statement (`BookingsService.cancelBooking` -> `PrismaBookingRepository.cancelBooking`)**:
     - Conditional `UPDATE` (`WHERE id = :id AND user_id = :userId AND status = 'CONFIRMED' AND event.starts_at > :now`) runs first.
     - If `1` row updated -> relative `seats_available = seats_available + updatedBooking.tickets` runs in the same transaction -> `200 OK` with `{ booking }`.
     - If `0` rows updated (`P2025`) -> diagnostic `tx.booking.findUnique` inside the same transaction classifies in strict priority order:
       1. `!existing || existing.userId !== userId` -> `404 NOT_FOUND` (`Booking not found`)
       2. `existing.status === 'CANCELLED'` -> `409 ALREADY_CANCELLED` (`Booking is already cancelled`)
       3. `existing.event.startsAt <= now` -> `409 EVENT_ALREADY_STARTED` (`Cannot cancel a booking for an event that has already started`)

---

### R5. Layered Architecture (`BookingRepository`, `BookingsService`, `BookingsController`)

All modules enforce strict TypeScript (`strict: true`, zero `any`):

1. **Pure Domain Errors (`backend/src/errors/domainErrors.ts`)**:
   - Reuse M7's `EventStartedError` (with cancel-specific message `'Cannot cancel a booking for an event that has already started'`).
   - Add pure domain errors (extending `Error`, carrying zero HTTP status codes or Prisma references):
     - `BookingNotFoundError` (`bookingId?: string`, default message `'Booking not found'`)
     - `AlreadyCancelledError` (`bookingId?: string`, default message `'Booking is already cancelled'`)

2. **Repository Interfaces (`backend/src/repositories/bookingRepository.ts`)**:
   - Preserve M7's `BookingRepository` (`{ bookTickets(input: CreateBookingRepositoryInput): Promise<BookingWithEvent>; }`) untouched so all M7 unit and integration tests (including `bookingsService.test.ts`'s `Object.keys(repo)` assertion and `bookingsApi.test.ts`'s `failingRepo`) compile and pass with zero changes.
   - Add M8 domain models and `BookingOperationsRepository` interface in `backend/src/repositories/bookingRepository.ts`:

     ```ts
     export interface MyBookingEventSummary {
       id: string;
       code: string;
       name: string;
       venue: string;
       startsAt: Date;
     }

     export interface BookingWithEventSummary {
       id: string;
       tickets: number;
       totalInPaise: number;
       status: BookingStatus;
       bookedAt: Date;
       cancelledAt: Date | null;
       event: MyBookingEventSummary;
     }

     export interface BookingListQuery {
       userId: string;
       limit: number;
     }

     export interface BookingListResult {
       bookings: BookingWithEventSummary[];
       truncated: boolean;
     }

     export interface CancelBookingRepositoryInput {
       bookingId: string;
       userId: string;
       cancelledAt: Date;
     }

     export interface BookingOperationsRepository {
       findByUserId(query: BookingListQuery): Promise<BookingListResult>;
       cancelBooking(input: CancelBookingRepositoryInput): Promise<BookingWithEventSummary>;
     }
     ```

3. **`PrismaBookingRepository` (`backend/src/repositories/prismaBookingRepository.ts`)**:
   - Implements both `BookingRepository` and `BookingOperationsRepository`.
   - `findByUserId(query: BookingListQuery): Promise<BookingListResult>`:
     - Queries `this.prisma.booking.findMany({ where: { userId: query.userId }, orderBy: [{ bookedAt: 'desc' }, { id: 'desc' }], take: query.limit + 1, select: { id: true, tickets: true, totalInPaise: true, status: true, bookedAt: true, cancelledAt: true, event: { select: { id: true, code: true, name: true, venue: true, startsAt: true } } } })`.
     - Computes `truncated = rows.length > query.limit`, slices `rows.slice(0, query.limit)`, and returns `{ bookings, truncated }`.
   - `cancelBooking(input: CancelBookingRepositoryInput): Promise<BookingWithEventSummary>`:
     - Executes inside `await this.prisma.$transaction(async (tx) => { ... })`:
       1. Runs `tx.booking.update({ where: { id: input.bookingId, userId: input.userId, status: 'CONFIRMED', event: { startsAt: { gt: input.cancelledAt } } }, data: { status: 'CANCELLED', cancelledAt: input.cancelledAt }, select: { id: true, userId: true, eventId: true, tickets: true, totalInPaise: true, status: true, bookedAt: true, cancelledAt: true } })`.
       2. On `P2025` (`isRecordNotFoundError(err)`), runs diagnostic `tx.booking.findUnique({ where: { id: input.bookingId }, select: { userId: true, status: true, event: { select: { id: true, startsAt: true } } } })`:
          - `!existing || existing.userId !== input.userId` -> throws `new BookingNotFoundError(input.bookingId)`
          - `existing.status === 'CANCELLED'` -> throws `new AlreadyCancelledError(input.bookingId)`
          - `existing.event.startsAt.getTime() <= input.cancelledAt.getTime()` -> throws `new EventStartedError(existing.event.id, 'Cannot cancel a booking for an event that has already started')`
          - Defensive fallback (unreachable under current M4 `PUT` rules) -> throws `new EventStartedError(existing.event.id, 'Cannot cancel a booking for an event that has already started')`.
       3. Defensive invariant guard: asserts `Number.isSafeInteger(updatedBooking.tickets) && updatedBooking.tickets >= 1`.
       4. Runs `tx.event.update({ where: { id: updatedBooking.eventId }, data: { seatsAvailable: { increment: updatedBooking.tickets } }, select: { id: true, code: true, name: true, venue: true, startsAt: true } })`.
       5. Maps and returns `BookingWithEventSummary` from `updatedBooking` and `updatedEvent`.
     - Rethrows every unknown error (`P1001`, unexpected `Error`, etc.) untouched, causing `$transaction` to roll back.

4. **`BookingsService` (`backend/src/bookings/bookingsService.ts`)**:
   - Depends **only on interfaces** (`BookingRepository`, `BookingOperationsRepository`, `Clock` — zero Prisma, Express, or Zod imports):

     ```ts
     export interface BookingsServiceDependencies {
       bookingRepository: BookingRepository;
       bookingOperationsRepository?: BookingOperationsRepository;
       clock: Clock;
     }

     export interface MyBookingItem extends BookingWithEventSummary {
       canCancel: boolean;
     }

     export interface MyBookingsResult {
       bookings: MyBookingItem[];
       truncated: boolean;
       limit: number;
     }
     ```

   - Constructor resolves `bookingOperationsRepository` cleanly from `deps.bookingOperationsRepository` (falling back to a type-guarded check if `deps.bookingRepository` also implements `findByUserId` and `cancelBooking`, so `server.ts` and M8 tests work either way while M7 tests pass `{ bookingRepository, clock }` unchanged).
   - `listMyBookings(userId: string): Promise<MyBookingsResult>`:
     - Validates `userId.trim().length > 0`, else throws `new UnauthorizedError('Unauthorized')`.
     - Reads `const now = this.clock.now()` once.
     - Calls `operationsRepo.findByUserId({ userId, limit: MAX_BOOKING_QUERY_LIMIT })`.
     - Attaches `canCancel: computeCanCancel(booking.status, booking.event.startsAt, now)` to each booking and returns `{ bookings, truncated, limit: MAX_BOOKING_QUERY_LIMIT }`.
   - `cancelBooking(userId: string, bookingId: string): Promise<MyBookingItem>`:
     - Validates `userId.trim().length > 0`, else throws `new UnauthorizedError('Unauthorized')`.
     - Validates `UUID_REGEX.test(bookingId)`, else throws `new ValidationError('id: Invalid booking ID format')` before calling the repository.
     - Reads `const now = this.clock.now()` once and calls `operationsRepo.cancelBooking({ bookingId, userId, cancelledAt: now })` directly (never calls `findByUserId` or any read method beforehand).
     - Maps domain errors:
       - `BookingNotFoundError` -> `new NotFoundError('Booking not found')`
       - `AlreadyCancelledError` -> `new ConflictError('Booking is already cancelled', 'ALREADY_CANCELLED')`
       - `EventStartedError` -> `new ConflictError('Cannot cancel a booking for an event that has already started', 'EVENT_ALREADY_STARTED')`
       - Any other error -> rethrown untouched.
     - Returns `{ ...cancelled, canCancel: computeCanCancel(cancelled.status, cancelled.event.startsAt, now) }`.

5. **`BookingsController` (`backend/src/controllers/bookingsController.ts`)**:
   - Keeps `book` (`POST /api/events/:id/book`) and its M7 `SerializedBooking` contract untouched.
   - Adds `listMyBookings = async (req: Request, res: Response): Promise<void>`:
     - Asserts `req.user`, reads `req.user.id`, calls `this.bookingsService.listMyBookings(req.user.id)`, and returns `200 OK` with `{ bookings: result.bookings.map(serializeMyBooking), truncated: result.truncated, limit: result.limit }`.
   - Adds `cancel = async (req: Request, res: Response): Promise<void>`:
     - Asserts `req.user`, reads `req.user.id` and `getParamId(req)` (never reading `req.body` or `req.query`), calls `this.bookingsService.cancelBooking(req.user.id, getParamId(req))`, and returns `200 OK` with `{ booking: serializeMyBooking(cancelled) }`.

6. **Application & Server Wiring (`backend/src/app.ts` & `backend/src/server.ts`)**:
   - In `backend/src/app.ts`, when `deps.bookingsService` is present, instantiate one `BookingsController(deps.bookingsService)`, pass it into `createEventsRouter` (for `POST /api/events/:id/book`), and mount `apiRouter.use('/bookings', createBookingsRouter(bookingsController, tokenVerifier, deps.tokenRevocationStore))`.
   - In `backend/src/server.ts`, pass `{ bookingRepository, bookingOperationsRepository: bookingRepository, clock: systemClock }` to `new BookingsService(...)`.

---

### R6. Domain Error Mapping & Unified Error Response Shape

All error responses flow through M1's central `errorHandler` and emit strictly the 3-field JSON shape `{ statusCode, code, message }` (never leaking SQL, table/constraint names, other users' data, or stack traces):

| Domain / Infrastructure Error | HTTP Status | Stable `code`             | `message`                                                         |
| ----------------------------- | ----------- | ------------------------- | ----------------------------------------------------------------- |
| `BookingNotFoundError`        | `404`       | `'NOT_FOUND'`             | `'Booking not found'`                                             |
| `AlreadyCancelledError`       | `409`       | `'ALREADY_CANCELLED'`     | `'Booking is already cancelled'`                                  |
| `EventStartedError` (cancel)  | `409`       | `'EVENT_ALREADY_STARTED'` | `'Cannot cancel a booking for an event that has already started'` |

- Both `BookingsService` (mapping to `NotFoundError` / `ConflictError`) AND `errorHandler.ts` (explicit `instanceof` branches for `BookingNotFoundError`, `AlreadyCancelledError`, and existing `EventStartedError`) emit the exact same `{ statusCode, code, message }` payload.
- Existing `ValidationError` (`400 VALIDATION_ERROR`), `UnauthorizedError` (`401 UNAUTHORIZED`), malformed JSON (`400 INVALID_JSON`), oversized body (`413 PAYLOAD_TOO_LARGE`), unmatched route (`404 NOT_FOUND`), and unexpected errors (`500 INTERNAL_SERVER_ERROR`) remain intact.
- **M3 Deleted-User Token Rule (Test 65)**: Per M3 Decision 1, `authenticate` checks JWT validity and `RevokedToken` without querying `users`. Because `bookings.user_id` uses `ON DELETE RESTRICT`, a deleted user cannot own any bookings in PostgreSQL:
  - A deleted user's valid unrevoked token passes `authenticate` (e.g., malformed `:id` on cancel returns `400 VALIDATION_ERROR`).
  - `GET /api/bookings/me` returns `200 OK` with `{ bookings: [], truncated: false, limit: 500 }`.
  - `POST /api/bookings/:id/cancel` for any valid UUID returns `404 NOT_FOUND` (`Booking not found`) and mutates nothing.

---

### R7. HTTP API Contract (Request/Response Examples & Status Codes)

Both endpoints require `Authorization: Bearer <user-or-admin-jwt>`.

#### 1. `GET /api/bookings/me`

Returns the authenticated caller's bookings ordered newest-first (`bookedAt DESC, id DESC`), capped at `500`.

- **Request**:

  ```http
  GET /api/bookings/me HTTP/1.1
  Authorization: Bearer <valid-user-or-admin-jwt>
  ```

- **Status `200 OK` — Caller has bookings (including confirmed, cancelled, upcoming, and started)**:

  ```json
  {
    "bookings": [
      {
        "id": "b7e2c1a0-1234-4abc-9def-111111111111",
        "tickets": 2,
        "totalInPaise": 500000,
        "status": "CONFIRMED",
        "bookedAt": "2026-12-12T12:00:00.000Z",
        "cancelledAt": null,
        "canCancel": true,
        "event": {
          "id": "8a4f2c10-6b3e-4d1a-9f5c-1234567890ab",
          "code": "SUMMER-2027",
          "name": "Summer Music Festival",
          "venue": "NSCI Dome, Mumbai",
          "startsAt": "2027-06-15T18:00:00.000Z"
        }
      },
      {
        "id": "a6d1b0f9-1234-4abc-9def-222222222222",
        "tickets": 3,
        "totalInPaise": 300000,
        "status": "CANCELLED",
        "bookedAt": "2026-12-12T10:00:00.000Z",
        "cancelledAt": "2026-12-12T11:15:00.000Z",
        "canCancel": false,
        "event": {
          "id": "9b5e3d21-7c4f-4e2b-8a6d-2345678901bc",
          "code": "TECH-CONF-2026",
          "name": "Architecture Conf",
          "venue": "Bengaluru Convention Hall",
          "startsAt": "2026-12-12T09:00:00.000Z"
        }
      }
    ],
    "truncated": false,
    "limit": 500
  }
  ```

- **Status `200 OK` — Caller has no bookings**:

  ```json
  {
    "bookings": [],
    "truncated": false,
    "limit": 500
  }
  ```

- **Status `400 Bad Request` — Unexpected query parameter (e.g. `?userId=...` or `?page=2`)**:

  ```json
  {
    "statusCode": 400,
    "code": "VALIDATION_ERROR",
    "message": "Unrecognized key: \"userId\""
  }
  ```

- **Status `401 Unauthorized` — Missing, malformed, invalid, expired, or revoked Bearer token**:

  ```json
  {
    "statusCode": 401,
    "code": "UNAUTHORIZED",
    "message": "Unauthorized"
  }
  ```

- **Status `500 Internal Server Error` — Unexpected database/server failure**:

  ```json
  {
    "statusCode": 500,
    "code": "INTERNAL_SERVER_ERROR",
    "message": "An unexpected error occurred"
  }
  ```

#### 2. `POST /api/bookings/:id/cancel`

Cancels one `CONFIRMED` booking owned by `req.user.id` for an upcoming event and restores its tickets to `events.seats_available`.

- **Request (no body)**:

  ```http
  POST /api/bookings/b7e2c1a0-1234-4abc-9def-111111111111/cancel HTTP/1.1
  Authorization: Bearer <valid-user-or-admin-jwt>
  ```

- **Status `200 OK` — Booking cancelled**:

  ```json
  {
    "booking": {
      "id": "b7e2c1a0-1234-4abc-9def-111111111111",
      "tickets": 2,
      "totalInPaise": 500000,
      "status": "CANCELLED",
      "bookedAt": "2026-12-12T12:00:00.000Z",
      "cancelledAt": "2026-12-12T12:30:00.000Z",
      "canCancel": false,
      "event": {
        "id": "8a4f2c10-6b3e-4d1a-9f5c-1234567890ab",
        "code": "SUMMER-2027",
        "name": "Summer Music Festival",
        "venue": "NSCI Dome, Mumbai",
        "startsAt": "2027-06-15T18:00:00.000Z"
      }
    }
  }
  ```

- **Status `400 Bad Request` — Validation failure** (malformed `:id`, non-empty body such as `{ "userId": "..." }` or `{ "tickets": 1 }`, non-object body `[1]`, or query parameter `?userId=...`):

  ```json
  {
    "statusCode": 400,
    "code": "VALIDATION_ERROR",
    "message": "id: Invalid booking ID format"
  }
  ```

- **Status `400 Bad Request` — Malformed JSON payload**:

  ```json
  {
    "statusCode": 400,
    "code": "INVALID_JSON",
    "message": "Invalid JSON payload"
  }
  ```

- **Status `401 Unauthorized` — Missing, malformed, invalid, expired, or revoked Bearer token** (even with malformed or unknown `:id`):

  ```json
  {
    "statusCode": 401,
    "code": "UNAUTHORIZED",
    "message": "Unauthorized"
  }
  ```

- **Status `404 Not Found` — Booking does not exist OR belongs to another user** (identical response):

  ```json
  {
    "statusCode": 404,
    "code": "NOT_FOUND",
    "message": "Booking not found"
  }
  ```

- **Status `409 Conflict` — Booking is already cancelled**:

  ```json
  {
    "statusCode": 409,
    "code": "ALREADY_CANCELLED",
    "message": "Booking is already cancelled"
  }
  ```

- **Status `409 Conflict` — Event has already started (`startsAt <= clock.now()`)**:

  ```json
  {
    "statusCode": 409,
    "code": "EVENT_ALREADY_STARTED",
    "message": "Cannot cancel a booking for an event that has already started"
  }
  ```

- **Status `413 Payload Too Large` — Body exceeds M1's `100kb` limit**:

  ```json
  {
    "statusCode": 413,
    "code": "PAYLOAD_TOO_LARGE",
    "message": "Request payload too large"
  }
  ```

- **Status `500 Internal Server Error` — Unexpected database/server failure**:

  ```json
  {
    "statusCode": 500,
    "code": "INTERNAL_SERVER_ERROR",
    "message": "An unexpected error occurred"
  }
  ```

_(Unsupported methods/paths such as `POST /api/bookings/me` and `GET /api/bookings/:id/cancel` return `404 NOT_FOUND` `'Route not found'`.)_

---

## 3. Design Decisions, Trade-offs & Recommendations

### Decision 1: Disambiguating Zero-Row Conditional Updates Without a Racy Double Refund

- **Question**: When `UPDATE bookings SET status = 'CANCELLED', cancelled_at = $1 WHERE id = $2 AND user_id = $3 AND status = 'CONFIRMED' AND event.starts_at > $1` touches zero rows, how do we tell `"booking not found"`, `"belongs to someone else"`, `"already cancelled"`, and `"event started"` apart without introducing a race condition?
- **Options & Trade-offs**:
  - **Option A — The single atomic conditional `UPDATE` decides first; ONLY when 0 rows match (`P2025`), run one read-only `tx.booking.findUnique` inside the same transaction solely to pick which rejection error to throw**:
    - _Pros_: Zero pre-reads on the happy path; clean typed Prisma queries matching M6/M7; **cannot cause a double refund of seats** because the diagnostic read runs **only inside the `catch (P2025)` branch** after the atomic `UPDATE` already returned `0` rows, never triggers `tx.event.update` (`seatsAvailable + tickets`), never retries a write, and unconditionally throws an error that rolls back the transaction. Ownership (`!existing || existing.userId !== userId`) is checked first so other users' cancelled or started bookings still return `404`.
    - _Cons_: On a rejection path, executes a second DB round-trip inside the transaction.
  - **Option B — Single-statement raw SQL CTE (`WITH updated AS (UPDATE ... RETURNING ...), diag AS (SELECT ... FROM bookings ... WHERE NOT EXISTS (SELECT 1 FROM updated)) ...`)**:
    - _Pros_: Classifies failure in one round-trip under a single snapshot.
    - _Cons_: Forces raw SQL (`$queryRaw`), manual column mapping, and fragile SQL-string assertions in unit tests.
- **Recommendation**: **Option A — Conditional `tx.booking.update` decides atomically, and an in-transaction diagnostic `tx.booking.findUnique` on `P2025` only selects which error to throw.**

### Decision 2: Should Someone Else's Booking Return `404` or `403`?

- **Options & Trade-offs**:
  - **Option A — Return `404 NOT_FOUND` (`{ statusCode: 404, code: 'NOT_FOUND', message: 'Booking not found' }`)**, strictly identical to a non-existent booking ID:
    - _Pros_: Prevents an **IDOR existence oracle**. Probing booking UUIDs (whether as a `USER` or an `ADMIN`) yields zero confirmation of whether a booking exists or belongs to another account, and checking ownership before `status`/`startsAt` guarantees even someone else's `CANCELLED` or started booking returns the identical `404`.
    - _Cons_: A legitimate user who pastes another person's booking ID sees `"Booking not found"` rather than `"Forbidden"`.
  - **Option B — Return `403 FORBIDDEN` (`Forbidden`)**:
    - _Pros_: Explicitly distinguishes "does not exist" from "belongs to someone else".
    - _Cons_: Leaks existence (and potentially status) of other users' bookings to an authenticated attacker.
- **Recommendation**: **Option A — Return `404 NOT_FOUND` with an identical response for `"does not exist"` and `"not yours"`.**

### Decision 3: Are Cancelled Bookings Shown in `GET /api/bookings/me`?

- **Options & Trade-offs**:
  - **Option A — Yes: include `CANCELLED` bookings in the list with `status: 'CANCELLED'`, `cancelledAt`, and `canCancel: false`**:
    - _Pros_: Gives users full visibility into their booking history, confirms completed cancellations in UI and tests, and avoids bookings silently vanishing after cancellation.
    - _Cons_: Slightly longer list over time if a user cancels frequently.
  - **Option B — Exclude `CANCELLED` bookings (`WHERE status = 'CONFIRMED'`)**:
    - _Pros_: Shows only active bookings.
    - _Cons_: Users cannot see cancelled bookings or their `cancelledAt` timestamp in "My Bookings".
- **Recommendation**: **Option A — Include cancelled bookings with their `CANCELLED` status and `cancelledAt` timestamp.**

### Decision 4: Does `GET /api/bookings/me` Include Bookings for Already-Started or Finished Events?

- **Options & Trade-offs**:
  - **Option A — Yes: include all bookings owned by the user regardless of whether `event.startsAt <= clock.now()`, setting `canCancel: false` for started/finished events**:
    - _Pros_: Preserves historical tickets/receipts after an event begins or finishes and lets the UI clearly display past bookings with cancellation disabled (`canCancel: false`).
    - _Cons_: Past bookings remain in the user's list alongside upcoming ones.
  - **Option B — Exclude past/started events (`WHERE event.starts_at > clock.now()`)**:
    - _Pros_: Keeps the list focused solely on upcoming events.
    - _Cons_: Users lose access to their past booking records as soon as the event starts.
- **Recommendation**: **Option A — Include bookings for already-started and finished events (with `canCancel: false`).**

### Decision 5: Pagination & Safety Result Cap

- **Options & Trade-offs**:
  - **Option A — Keep full pagination out of scope, enforce a `500`-item safety cap (`MAX_BOOKING_QUERY_LIMIT = 500`, `take: 501` probe), return `{ bookings, truncated, limit: 500 }`, and document the cap in `README.md`**:
    - _Pros_: Matches M5's exact safety-cap pattern (`GET /api/events`), prevents unbounded memory/payload spikes using a single query, and explicitly signals `truncated: true` if a user ever exceeds `500` bookings.
    - _Cons_: Users with more than `500` bookings only receive the `500` newest until pagination is added later.
  - **Option B — Return an unbounded array `{ bookings }` with no limit**:
    - _Pros_: No truncation logic or metadata fields.
    - _Cons_: Risk of unbounded memory/JSON response size on heavy accounts.
- **Recommendation**: **Option A — Safety cap of `500` with `{ bookings, truncated, limit }` and `README.md` documentation.**

### Decision 6: Adding `cancelledAt` Now & Using the Injected `Clock`

- **Options & Trade-offs**:
  - **Option A — Add nullable `cancelledAt DateTime? @map("cancelled_at") @db.Timestamptz(3)` now in M8, enforce `(status = 'CONFIRMED' AND cancelled_at IS NULL) OR (status = 'CANCELLED' AND cancelled_at IS NOT NULL)` via a PostgreSQL `CHECK` constraint, and set `cancelledAt` from the injected `Clock`**:
    - _Pros_: Provides an authoritative cancellation audit timestamp in API responses and PostgreSQL, enforces state-timestamp consistency at the database level (impossible to have `CANCELLED` without `cancelledAt` or `CONFIRMED` with `cancelledAt`), and using `Clock.now()` makes both the start-time boundary and `cancelledAt` 100% deterministic in tests without `sleep`.
    - _Cons_: Requires one non-breaking migration adding a nullable column and `CHECK` constraint (existing M7 `CONFIRMED` rows all have `NULL`, satisfying the constraint immediately).
  - **Option B — Omit `cancelledAt` or let PostgreSQL `NOW()` set `cancelled_at`**:
    - _Pros_: No `Clock` parameter passed for `cancelledAt`.
    - _Cons_: Omitting `cancelledAt` loses cancellation history; using DB `NOW()` breaks deterministic `Clock` verification in tests and allows `cancelledAt` to drift from the `startsAt > clock.now()` check.
- **Recommendation**: **Option A — Add `cancelledAt`, enforce `bookings_cancelled_at_status_check`, and populate `cancelledAt` from the injected `Clock`.**

### Decision 7: Exact Start-Time Boundary

- **Choice**: An event starting **at or before** the injected `now` (`startsAt.getTime() <= clock.now().getTime()`) **cannot** be cancelled (`409 EVENT_ALREADY_STARTED`) and reports `canCancel: false`. An event starting **1ms after** `now` (`startsAt.getTime() > clock.now().getTime()`) **can** be cancelled (`200 OK`) and reports `canCancel: true`.
- **Why**: Identical strict `>` future boundary used across M4 (`PUT`), M5 (upcoming listing/search), M6 (`add-seats`), and M7 (`book`).
- **Alternative**: Allow cancellation up to `startsAt` inclusive (`>=`) or require a cutoff window (e.g., 24 hours before `startsAt`). Rejected because cancellation cutoff deadlines are explicitly out of scope and `startsAt > now` aligns uniformly across all modules.

### Decision 8: Relative Seat Restoration After Edits (`PUT`) or Seat Additions (M6)

- **Choice**: Restore seats exclusively via `tx.event.update({ where: { id: updatedBooking.eventId }, data: { seatsAvailable: { increment: updatedBooking.tickets } } })` inside the same transaction.
- **Why**: Relative increment (`seats_available = seats_available + tickets`) guarantees that intermediate M6 seat additions (`+n`) and M4 `PUT` metadata edits (`venue`, `name`, `priceInPaise`) are never overwritten, and the returned seat count always equals `tickets` from the just-updated booking row.
- **Alternative**: Read `event.seatsAvailable` first and write `current + tickets`. Rejected as a classic lost-update defect (see R2).

### Decision 9: What Happens If the Event Was Deleted?

- **Choice**: Rely on M7's `bookings_event_id_fkey` (`ON DELETE RESTRICT`). Deleting any event that has bookings (`CONFIRMED` or `CANCELLED`) remains forbidden (`409 EVENT_HAS_BOOKINGS`), so a booking's event can never be missing in PostgreSQL and `GET /api/bookings/me` always has a live event summary.
- **Why**: Preserves complete user booking history (including `CANCELLED` bookings) and enforces referential integrity in PostgreSQL without orphaned foreign keys or nullable event summaries.
- **Alternative**: Allow `DELETE /api/events/:id` once all bookings for an event are `CANCELLED` (cascading deletion of cancelled bookings). Rejected because it destroys user cancellation history in `GET /api/bookings/me` and weakens M7 Decision 8.

### Decision 10: Transaction Isolation Level

- **Options & Trade-offs**:
  - **Option A — PostgreSQL default `READ COMMITTED` paired with the single conditional `UPDATE` on `bookings` and relative increment on `events`**:
    - _Pros_: Under `READ COMMITTED`, concurrent cancels of the **same** booking serialize on the `bookings` row lock and re-evaluate `status = 'CONFIRMED'`, ensuring only one succeeds (`200`) and all others roll back (`409 ALREADY_CANCELLED`); meanwhile, concurrent cancels, bookings, `add-seats`, and `PUT` edits on the **same event** serialize cleanly on the `events` row lock and commute via relative increments/decrements with zero serialization retries.
    - _Cons_: Diagnostic `findUnique` after `P2025` runs as a separate statement inside the transaction (harmless because it never writes or retries; see Decision 1).
  - **Option B — `REPEATABLE READ` or `SERIALIZABLE` isolation**:
    - _Pros_: Snapshot/serializable conflict detection across multi-statement reads.
    - _Cons_: Concurrent bookings/cancels/add-seats on the same popular event trigger PostgreSQL serialization aborts (`40001` / `P2034`), degrading concurrency throughput and requiring retry loops unnecessarily.
- **Recommendation**: **Option A — Default `READ COMMITTED`; stronger isolation is unnecessary with the single conditional update.**

### Decision 11: Order of Checks

- **Choice**: Strictly enforce **`express.json` framing (`413`/`400`) -> `authenticate` (`401`) -> `:id` UUID format (`400`) -> query/body validation (`400`) -> atomic ownership & state transition (`200` / `404` / `409`)**.
- **Why**: Blocks unauthenticated callers at `401` before leaking `:id` validation (`400`), body validation (`400`), or booking existence (`404`); validates syntax before hitting PostgreSQL; and evaluates ownership before `CANCELLED` / `EVENT_ALREADY_STARTED` state so non-owners cannot probe booking state.
- **Alternative**: Validate `:id` before `authenticate`. Rejected because it exposes ID format rules to unauthenticated callers.

### Decision 12: Route Naming and Registration

- **Choice**: Create `createBookingsRouter` (`backend/src/routes/bookingRoutes.ts`) mounted at `/api/bookings` in `app.ts`, registering `GET /me` **before** `POST /:id/cancel`, while keeping `POST /api/events/:id/book` on `eventRoutes.ts`.
- **Why**: Registering static `GET /me` before parameterized `/:id/cancel` ensures `/api/bookings/me` can never be matched as an `:id` parameter, separates `/api/bookings/*` cleanly from `/api/events/*`, and leaves unsupported methods/paths (`POST /api/bookings/me`, `GET /api/bookings/:id/cancel`) falling through to `404 NOT_FOUND`.
- **Alternative**: Mount cancel at `POST /api/events/:id/cancel` or `DELETE /api/bookings/:id`. Rejected because the required paths are `GET /api/bookings/me` and `POST /api/bookings/:id/cancel`.

### Decision 13: Cancel Response (`200` with Updated Booking vs. `204` No Content)

- **Options & Trade-offs**:
  - **Option A — Return `200 OK` with `{ booking: SerializedMyBooking }`** (`status: 'CANCELLED'`, `cancelledAt`, `canCancel: false`, and live `event` summary):
    - _Pros_: Matches M4 `PUT` (`200 { event }`), M6 `add-seats` (`200 { event }`), and M7 `book` (`201 { booking }`), immediately provides the server-authoritative `cancelledAt` and `canCancel: false` without requiring a follow-up `GET /api/bookings/me`, and treats cancel cleanly as a resource state transition rather than resource deletion.
    - _Cons_: Slightly larger response body than `204`.
  - **Option B — Return `204 No Content` with empty body**:
    - _Pros_: Minimal wire payload.
    - _Cons_: Forces the frontend to re-fetch `GET /api/bookings/me` to obtain `cancelledAt`.
- **Recommendation**: **Option A — `200 OK` with `{ booking: SerializedMyBooking }`.**

### Decision 14: Request Body & Query Policy on Cancel

- **Options & Trade-offs**:
  - **Option A — Reject non-empty bodies and unexpected query params with `400 VALIDATION_ERROR` (allowing absent body `undefined` or empty `{}` on `POST /cancel`)**:
    - _Pros_: Prevents silent misuse if a client sends `{ tickets: 1 }` expecting partial cancel or `{ userId: otherId }` attempting impersonation, while still tolerating HTTP clients that send `{}` with `Content-Type: application/json`, and always taking `userId` from `req.user.id`.
    - _Cons_: Slightly stricter than silently ignoring arbitrary JSON fields.
  - **Option B — Ignore any JSON body/query parameters (like `POST /api/auth/logout`)**:
    - _Pros_: Accepts arbitrary extra body keys as long as `<= 100kb` valid JSON.
    - _Cons_: Silently accepts `{ tickets: 1 }` and cancels the entire booking instead of informing the caller that parameters are unsupported.
- **Recommendation**: **Option A — Accept no body (`undefined` or `{}`) and reject unexpected body keys, non-object bodies, and unexpected query keys with `400 VALIDATION_ERROR`.**

### Decision 15: Reusing M7 `EventStartedError` vs. Adding a Cancel-Specific Error Class

- **Options & Trade-offs**:
  - **Option A — Reuse M7's `EventStartedError`**, passing the cancel message `'Cannot cancel a booking for an event that has already started'` and mapping it to `{ statusCode: 409, code: 'EVENT_ALREADY_STARTED', message: 'Cannot cancel a booking for an event that has already started' }`:
    - _Pros_: Reuses the existing `EventStartedError` domain class and existing `EVENT_ALREADY_STARTED` error code consistent across M4 (`PUT`), M6 (`add-seats`), M7 (`book`), and M8 (`cancel`) without duplicating domain error classes.
    - _Cons_: Callers instantiating `EventStartedError` for cancel must pass the cancel message rather than relying on the default booking constructor message.
  - **Option B — Add a new `CancelEventStartedError` class** (mapped to `409 EVENT_ALREADY_STARTED` or a distinct code):
    - _Pros_: Separate class name in `instanceof` checks.
    - _Cons_: Unnecessary proliferation of started-event error classes when M4, M6, and M7 already share `EVENT_ALREADY_STARTED`.
- **Recommendation**: **Option A — Reuse M7's `EventStartedError` with `409 EVENT_ALREADY_STARTED` and cancel-specific message.**

### Decision 16: Segregated `BookingOperationsRepository` Interface (Preserving M7 Test Suites Unchanged)

- **Options & Trade-offs**:
  - **Option A — Keep M7's `BookingRepository` (`{ bookTickets }`) intact and add `BookingOperationsRepository` (`{ findByUserId, cancelBooking }`) in `backend/src/repositories/bookingRepository.ts`**, implemented by `PrismaBookingRepository` and wired into `BookingsService`:
    - _Pros_: Keeps `BookingsService` dependent **strictly on repository interfaces** (zero Prisma imports), keeps `PrismaBookingRepository` as the unified repository implementation, AND allows M7's `bookingsService.test.ts` (which explicitly asserts `expect(Object.keys(repo)).toEqual(['bookTickets'])`) and `bookingsApi.test.ts` (`failingRepo: BookingRepository`) to compile and pass **100% untouched** (satisfying Test 84 and `AGENTS.md`).
    - _Cons_: `BookingsServiceDependencies` includes `bookingOperationsRepository?: BookingOperationsRepository` alongside `bookingRepository` (auto-detected when a `PrismaBookingRepository` instance is passed via `bookingRepository`, and explicitly passed in `server.ts`).
  - **Option B — Add `findByUserId` and `cancelBooking` directly to `BookingRepository`**:
    - _Pros_: Single interface in `bookingRepository.ts`.
    - _Cons_: Breaks M7's `bookingsService.test.ts` (`Object.keys(repo)` assertion on line 212) and `bookingsApi.test.ts` (`failingRepo` on line 1142), requiring edits to existing M7 test suites contrary to Test 84.
- **Recommendation**: **Option A — Add `BookingOperationsRepository` in `bookingRepository.ts` while keeping `BookingRepository` backward-compatible so M2–M7 test suites pass with zero changes.**

### Decision 17: Typed Prisma `tx.booking.update` vs. Raw SQL `UPDATE ... FROM`

- **Options & Trade-offs**:
  - **Option A — Use typed `tx.booking.update({ where: { id, userId, status: 'CONFIRMED', event: { startsAt: { gt: cancelledAt } } }, data: { status: 'CANCELLED', cancelledAt }, select: ... })`** (with scalar `select` only, followed by `tx.event.update` in the same `$transaction`):
    - _Pros_: Matches M6 and M7's typed Prisma pattern, executes atomically on PostgreSQL (`UPDATE ... WHERE ... RETURNING`), avoids manual snake-case mapping, and enables clean unit assertions on fake `PrismaClient` arguments (Test 74). _(Verified via Prisma `$on('query')` log tests against PostgreSQL to confirm zero standalone pre-read `SELECT` queries; if a Prisma engine upgrade ever split a relation filter into a pre-read `SELECT`, a single-statement `$queryRaw` `UPDATE ... FROM "events" ... RETURNING` would be required.)_
    - _Cons_: Uses a nested relation filter inside `where`.
  - **Option B — Use `tx.$queryRaw` (`UPDATE "bookings" b SET ... FROM "events" e WHERE ... RETURNING ...`)**:
    - _Pros_: Explicit raw SQL join in `UPDATE ... FROM`.
    - _Cons_: Bypasses Prisma's typed client, requires manual UUID casting and snake-case row mapping, and makes Test 74 rely on raw SQL string matching.
- **Recommendation**: **Option A — Typed `tx.booking.update` + `tx.event.update` inside one `$transaction`, backed by PostgreSQL query-log verification.**

---

## 4. Acceptance Criteria

1. `backend/prisma/schema.prisma` adds `cancelledAt DateTime? @map("cancelled_at") @db.Timestamptz(3)` on `Booking`, backed by PostgreSQL `CHECK` constraint `bookings_cancelled_at_status_check` refusing `CANCELLED` without `cancelled_at` and `CONFIRMED` with `cancelled_at`, migrated cleanly to `ticket_booking` and `ticket_booking_test`.
2. `GET /api/bookings/me` and `POST /api/bookings/:id/cancel` authenticate any logged-in `USER` or `ADMIN` via M3 `authenticate`, derive `userId` exclusively from `req.user.id`, register `/me` before `/:id/cancel`, enforce the check order (`413`/`400` framing -> `401` auth -> `400` UUID ID -> `400` query/body -> atomic `404`/`409`/`200`), and leave unsupported methods returning `404 NOT_FOUND`.
3. `GET /api/bookings/me` returns `{ bookings, truncated, limit: 500 }` ordered by `(bookedAt DESC, id DESC)`, includes `CONFIRMED`, `CANCELLED`, and past-event bookings belonging strictly to `req.user.id`, preserves booking-time `totalInPaise` snapshots alongside live `event` summaries (`id`, `code`, `name`, `venue`, `startsAt`), and computes `canCancel` on the server from `Clock` (`status === 'CONFIRMED' && event.startsAt > clock.now()`).
4. `POST /api/bookings/:id/cancel` executes inside one `READ COMMITTED` transaction with ONE conditional `tx.booking.update` (`id`, `userId`, `status = 'CONFIRMED'`, `event.startsAt > now`) and a relative `tx.event.update` (`seatsAvailable + updatedBooking.tickets`), reads zero status/seats before updating, returns identical `404 NOT_FOUND` for missing and non-owner bookings (including `ADMIN` trying to cancel another user's booking), returns `409 ALREADY_CANCELLED` on double cancel, returns `409 EVENT_ALREADY_STARTED` when `startsAt <= now`, and rolls back completely on any failure.
5. Under concurrency (10 simultaneous cancels of one booking, two tokens of same user, concurrent cancel + book/add-seats/`PUT`/start-boundary, 20 owners cancelling concurrently, repeated loops), `event.seatsAvailable + sum(CONFIRMED booking.tickets) === startingSeats + totalSeatsAdded` always holds and seats are never returned twice.
6. All 89 failing tests are demonstrated first (TDD Red), followed by passing `typecheck`, `build`, `lint`, backend/frontend `test` (including unmodified M2–M7 suites), and root `format:check` with zero `any`, zero `.env`/`.env.test` reads/edits, `README.md` safety-cap documentation updated, and zero git commits.

---

## 5. Test Plan & Required Test Cases

All 89 test cases below MUST be written failing first (TDD Red) before implementing M8 production code:

### Group A — List: Success (`200 OK`)

| #   | Test Case                                                                  | Verification                                                                                                                                                                                                                           |
| --- | -------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | User with bookings gets `200` and exactly their bookings                   | User creates 2 bookings -> `GET /api/bookings/me` returns `200` with those exact 2 bookings.                                                                                                                                           |
| 2   | User with no bookings gets an empty result, not an error                   | New user with 0 bookings -> `200`, `{ bookings: [], truncated: false, limit: 500 }`.                                                                                                                                                   |
| 3   | Another user's bookings are never included                                 | User A and User B both create bookings -> User A's `GET /api/bookings/me` contains only User A's booking IDs.                                                                                                                          |
| 4   | `ADMIN` sees only their own bookings, not everyone's                       | User A and Admin each create bookings -> Admin's `GET /api/bookings/me` returns only Admin's bookings.                                                                                                                                 |
| 5   | Bookings are ordered newest first                                          | Create bookings at `T1 < T2 < T3` via `Clock` -> response lists `[T3, T2, T1]`.                                                                                                                                                        |
| 6   | Bookings with the same `bookedAt` are ordered deterministically by `id`    | Create 3 bookings at identical `Clock` timestamp -> ordered by `id DESC`, identical order across repeated calls.                                                                                                                       |
| 7   | Cancelled bookings are included with status `CANCELLED`                    | Book then cancel one booking alongside a confirmed booking -> both appear in list, cancelled one has `status: 'CANCELLED'` and `cancelledAt`.                                                                                          |
| 8   | Each booking includes event summary and booking-time price snapshot        | Assert each item has `event: { id, code, name, venue, startsAt }` and `totalInPaise === priceInPaise * tickets`.                                                                                                                       |
| 9   | Changing event price afterwards does not change listed booking's total     | Book 2 tickets at `100_000` (`totalInPaise: 200_000`), admin `PUT`s `priceInPaise: 150_000` -> listed `totalInPaise` remains `200_000`.                                                                                                |
| 10  | Editing event `name` or `venue` is reflected in the summary (live summary) | Admin `PUT`s `name` and `venue` after booking -> `GET /api/bookings/me` shows updated `event.name` and `event.venue` while `totalInPaise` stays unchanged.                                                                             |
| 11  | Response has exactly the fields in the contract                            | Assert top-level keys `['bookings', 'limit', 'truncated']`, booking keys `['bookedAt', 'canCancel', 'cancelledAt', 'event', 'id', 'status', 'tickets', 'totalInPaise']`, and event keys `['code', 'id', 'name', 'startsAt', 'venue']`. |
| 12  | `totalInPaise` is an integer and `bookedAt` is an ISO UTC string           | Assert `Number.isInteger(b.totalInPaise)` and `bookedAt` (plus `cancelledAt` when present, `event.startsAt`) match ISO UTC (`endsWith('Z')`).                                                                                          |
| 13  | Calling list twice returns identical output and writes nothing             | Call `GET /api/bookings/me` twice -> identical bodies, DB row counts and timestamps unchanged.                                                                                                                                         |

### Group B — List: `canCancel`

| #   | Test Case                                                              | Verification                                                                                                              |
| --- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| 14  | Confirmed booking for a future event has `canCancel: true`             | Future event + `CONFIRMED` booking -> `canCancel === true`.                                                               |
| 15  | Cancelled booking has `canCancel: false`                               | Future event + `CANCELLED` booking -> `canCancel === false`.                                                              |
| 16  | Confirmed booking for an event that has started has `canCancel: false` | Advance `Clock` past `event.startsAt` -> `canCancel === false`.                                                           |
| 17  | Event starting exactly at injected `now` gives `canCancel: false`      | Set `Clock` to `event.startsAt` (`===`) -> `canCancel === false`.                                                         |
| 18  | Event starting 1 millisecond after `now` gives `canCancel: true`       | Set `Clock` to `event.startsAt - 1ms` -> `canCancel === true`.                                                            |
| 19  | Advancing `Clock` past start changes `canCancel` without data change   | Call `GET /me` at `startsAt - 1ms` (`true`), advance `Clock` to `startsAt + 1ms`, call `GET /me` (`false`), DB unchanged. |

### Group C — Cancel: Success (`200 OK`)

| #   | Test Case                                                           | Verification                                                                                                                                  |
| --- | ------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| 20  | Owner cancels confirmed booking and gets `200` with updated booking | `POST /api/bookings/:id/cancel` -> `200`, `{ booking }` with `status: 'CANCELLED'`, `canCancel: false`, exact contract keys.                  |
| 21  | Booking status becomes `CANCELLED` in the database                  | Query `prisma.booking.findUnique({ where: { id } })` -> `status === 'CANCELLED'`.                                                             |
| 22  | `cancelledAt` equals the injected `Clock`'s `now`                   | Fix `Clock` at `T_cancel` -> response `booking.cancelledAt === T_cancel.toISOString()` and DB `cancelledAt` equals `T_cancel`.                |
| 23  | Event's `seatsAvailable` increases by exact `booking.tickets`       | Book `4` from `20` (`16`), cancel -> DB `seatsAvailable === 20`.                                                                              |
| 24  | Event's other fields are unchanged                                  | Assert `id`, `code`, `name`, `venue`, `category`, `startsAt`, `priceInPaise`, `createdAt` match pre-cancel values.                            |
| 25  | Other bookings of the same user and event are unchanged             | User has 2 bookings on same event -> cancelling one leaves the other `CONFIRMED` with `cancelledAt === null`.                                 |
| 26  | Another event's seats are never changed                             | Cancel Event A booking -> Event B row in DB is identical.                                                                                     |
| 27  | After cancelling, the seats can be booked again                     | Event has `5` seats, book `5` (`0` left), cancel -> another user books `5` -> `201 Created`.                                                  |
| 28  | Cancelling a booking made for maximum ticket count (`10`) works     | Book `10` (`MAX_TICKETS_PER_BOOKING`), cancel -> `200`, `10` seats restored.                                                                  |
| 29  | After cancelling, booking appears in list as `CANCELLED`            | Cancel -> `GET /api/bookings/me` shows `status: 'CANCELLED'`, `canCancel: false`, `cancelledAt`.                                              |
| 30  | Price snapshot (`totalInPaise`) on cancelled booking is unchanged   | Assert response and DB `totalInPaise` match original booking-time total.                                                                      |
| 31  | Seats returned are correct after M6 `add-seats` in between          | Start `10`, book `3` (`7`), admin adds `+20` (`27`), cancel `3` -> DB `seatsAvailable === 30`.                                                |
| 32  | Seats returned are correct after M4 `PUT` in between                | Start `10`, book `3` (`7`), admin `PUT`s `venue`/`priceInPaise`, cancel `3` -> `seatsAvailable === 10`, new `venue`, original `totalInPaise`. |

### Group D — Cancel: Ownership

| #   | Test Case                                                             | Verification                                                                                                                                                               |
| --- | --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 33  | Another `USER` cancelling the booking is rejected with `404`          | User B posts cancel on User A's booking -> `404 NOT_FOUND` (`Booking not found`).                                                                                          |
| 34  | `ADMIN` cancelling someone else's booking is rejected with `404`      | Admin posts cancel on User A's booking -> `404 NOT_FOUND` (and Admin cancelling Admin's own booking -> `200`).                                                             |
| 35  | After each ownership rejection, booking is `CONFIRMED` & seats intact | Assert DB booking remains `CONFIRMED`, `cancelledAt === null`, and `seatsAvailable` unchanged.                                                                             |
| 36  | `"not yours"` and `"does not exist"` return identical `404` responses | Compare status & body for unknown UUID, User A's `CONFIRMED` booking, User A's `CANCELLED` booking, and User A's started booking -> byte-for-byte identical.               |
| 37  | `userId` in body or query string is rejected (`400`) & cannot spoof   | User B sends `{ userId: userA.id }` or `?userId=${userA.id}` on cancel (and `?userId=${userA.id}` on `/me`) -> `400 VALIDATION_ERROR`, User A's booking stays `CONFIRMED`. |

### Group E — Cancel: Rules

| #   | Test Case                                                               | Verification                                                                                                                        |
| --- | ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| 38  | Cancelling an already-cancelled booking returns `409 ALREADY_CANCELLED` | Pre-cancelled booking -> `409`, `{ statusCode: 409, code: 'ALREADY_CANCELLED', message }`, seats unchanged.                         |
| 39  | Cancelling twice in a row: first `200`, second `409`, seats +once       | Sequential cancel -> `200` then `409 ALREADY_CANCELLED`, `seatsAvailable` incremented once, first `cancelledAt` preserved.          |
| 40  | Cancelling a booking for a started event is rejected (`409`)            | Advance `Clock` past `startsAt` -> `409 EVENT_ALREADY_STARTED`, booking stays `CONFIRMED`, `cancelledAt === null`, seats unchanged. |
| 41  | Event starting exactly at injected `now` is rejected (`409`)            | Set `Clock` to `startsAt` (`===`) -> `409 EVENT_ALREADY_STARTED`.                                                                   |
| 42  | Event starting 1 millisecond after `now` can be cancelled (`200`)       | Set `Clock` to `startsAt - 1ms` -> `200 OK`, seats restored.                                                                        |
| 43  | Unknown booking ID returns `404`                                        | Valid random UUID -> `404 NOT_FOUND` (`Booking not found`).                                                                         |
| 44  | Malformed ID follows spec rule (`400 VALIDATION_ERROR`)                 | `POST /api/bookings/BAD_RAW_ID/cancel` -> `400 VALIDATION_ERROR` naming `id` without echoing `'BAD_RAW_ID'`.                        |
| 45  | Numeric huge or negative booking ID follows spec rule (`400`)           | `POST /api/bookings/-1/cancel`, `.../0/cancel`, `.../99999999999999999999999999/cancel` -> `400 VALIDATION_ERROR`.                  |
| 46  | Cancelled booking's tickets can never be returned twice via any path    | Verify via repeated cancel, different-token cancel, and DB constraint that seats return at most once.                               |

### Group F — Atomicity (All or Nothing)

| #   | Test Case                                                          | Verification                                                                                                                                                                                           |
| --- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 47  | Seat increase failure after status change rolls back status change | Against PostgreSQL, wrap `tx.event.update` inside `$transaction` to throw after real `tx.booking.update` ran -> throws, booking stays `CONFIRMED`, `cancelledAt === null`, `seatsAvailable` unchanged. |
| 48  | If status update affects 0 rows (`P2025`), no seats are changed    | Both on fake `tx` (`tx.event.update` called `0` times) and PostgreSQL, `seatsAvailable` stays unchanged.                                                                                               |
| 49  | Unexpected error mid-transaction leaves booking & seats untouched  | Forced DB error inside transaction leaves `bookings` and `events` identical to pre-call snapshot.                                                                                                      |
| 50  | Any rejected cancel never leaves a partial change behind           | Verify across `400`, `401`, `404`, `409`, `413`, `500` that no booking status, `cancelledAt`, or `seatsAvailable` changes.                                                                             |

### Group G — Concurrency (PostgreSQL Integration — Core of M8)

| #   | Test Case                                                             | Verification                                                                                                                          |
| --- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| 51  | `10` simultaneous cancels of one booking: 1 succeeds, 9 fail `409`    | `Promise.all` of 10 cancels -> exactly `1` x `200`, `9` x `409 ALREADY_CANCELLED`, `seatsAvailable` increases once.                   |
| 52  | Concurrent cancels through two different tokens of the same user      | Sign 2 distinct tokens (`jti`) for same user, fire simultaneous cancels -> `1` x `200`, `1` x `409`, seats +once.                     |
| 53  | Booking of `3` tickets cancelled twice concurrently never returns `6` | `Promise.all` of 2 cancels on 3-ticket booking -> `seatsAvailable === initial + 3`, never `+6`.                                       |
| 54  | Concurrent cancel and new M7 booking of the same event                | `Promise.all([cancel(3), book(2)])` -> final seats = `original - 2 + 3` (`original + 1`), invariant holds.                            |
| 55  | Concurrent cancel and M6 `add-seats` on the same event                | `Promise.all` mixing cancels (`+3` x 3) and `add-seats` (`+5` x 2) -> final seats = `original + 9 + 10`.                              |
| 56  | Concurrent cancel and M4 `PUT` changing `venue`                       | `Promise.all([cancel(4), PUT({ venue: 'Updated Venue' })])` -> both succeed `200`, seats `+4`, venue updated.                         |
| 57  | Concurrent cancel at exact event start moment using injected `Clock`  | Flip `Clock` to `startsAt` mid-batch -> no cancel persists `cancelledAt >= event.startsAt`, invariant holds.                          |
| 58  | `20` bookings cancelled simultaneously by their respective owners     | 20 distinct users each cancel their booking via `Promise.all` -> all `20` return `200`, total seats returned = sum of all 20 tickets. |
| 59  | Repeat tests 51–53 several times in a loop                            | Run tests 51, 52, and 53 in a `5`-iteration loop -> every round passes exact counts and invariants.                                   |
| 60  | Seat conservation invariant after every concurrency test              | After tests 51–59, assert `event.seatsAvailable + sum(CONFIRMED booking.tickets) === startingSeats + totalSeatsAdded`.                |

### Group H — Authentication & Routing

| #   | Test Case                                                            | Verification                                                                                                                                              |
| --- | -------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 61  | No token returns `401` on both endpoints                             | `GET /api/bookings/me` and `POST /api/bookings/:id/cancel` without `Authorization` -> `401 UNAUTHORIZED`.                                                 |
| 62  | Invalid, bad-signature, expired (`Clock`), or revoked token -> `401` | Bad JWT, wrong secret, expired (`Clock`), and logged-out tokens -> `401 UNAUTHORIZED` on both endpoints.                                                  |
| 63  | Invalid ID with no token returns `401`, not `400`                    | `POST /api/bookings/bad-id/cancel` without token -> `401 UNAUTHORIZED`.                                                                                   |
| 64  | Unknown booking ID with no token returns `401`, not `404`            | `POST /api/bookings/<unknown-uuid>/cancel` without token -> `401 UNAUTHORIZED`.                                                                           |
| 65  | Token for deleted user follows the M3 rule                           | `authenticate` skips DB `users` lookup: bad ID on cancel -> `400`, valid ID on cancel -> `404`, `GET /me` -> `200 { bookings: [] }`.                      |
| 66  | `/api/bookings/me` is not captured by an `:id` route                 | `GET /api/bookings/me` reaches `listMyBookings` (`200`), never `400 Invalid booking ID format`.                                                           |
| 67  | Other methods on these paths do not reach handlers & return M1 shape | `POST/PUT/DELETE /api/bookings/me`, `GET/PUT/DELETE /api/bookings/:id/cancel`, `GET /api/bookings` -> `404 NOT_FOUND` in `{ statusCode, code, message }`. |

### Group I — Unit Tests (Fake Repository & Fake Clock, No DB, No HTTP)

| #   | Test Case                                                                    | Verification                                                                                                                                                                                   |
| --- | ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 68  | Service passes `userId` from caller, never from request                      | Call `listMyBookings(callerId)` and `cancelBooking(callerId, bookingId)` -> repo receives `userId: callerId`.                                                                                  |
| 69  | Service computes `canCancel` with `Clock`                                    | Test `listMyBookings` and `cancelBooking` with mutable `Clock` across `startsAt - 1ms`, `startsAt`, `startsAt + 1ms`, and `CANCELLED`.                                                         |
| 70  | Service uses `Clock` for `cancelledAt` and started-event rule                | Mutating `Clock` updates `cancelledAt` passed to `cancelBooking` (used for both `startsAt > now` and `cancelledAt`).                                                                           |
| 71  | Service maps each domain error correctly                                     | Fake repo rejects with `BookingNotFoundError` (`404 NOT_FOUND`), `AlreadyCancelledError` (`409 ALREADY_CANCELLED`), `EventStartedError` (`409 EVENT_ALREADY_STARTED`), unknown error rethrown. |
| 72  | Service never calls repository when ID validation fails                      | Call `cancelBooking` with `''`, `'   '`, `'not-a-uuid'`, `'-1'`, or blank `userId` -> throws before calling repo (`0` calls).                                                                  |
| 73  | Service never reads booking status before updating it                        | `cancelBooking` invokes `operationsRepo.cancelBooking` directly (`findByUserId` called `0` times).                                                                                             |
| 74  | Repository uses conditional `tx.booking.update` (`user`, `CONFIRMED`, start) | Assert fake `PrismaClient` `tx.booking.update` receives `where: { id, userId, status: 'CONFIRMED', event: { startsAt: { gt: now } } }` and `data: { status: 'CANCELLED', cancelledAt: now }`.  |
| 75  | Repository runs status change & seat increase inside one `$transaction`      | Assert `prisma.$transaction` runs once and `tx.booking.update` + `tx.event.update` execute on the same `tx` object in order.                                                                   |
| 76  | Seat increase uses `tickets` from updated booking row, not an earlier read   | Assert `tx.booking.findUnique` called `0` times on success and `tx.event.update` increments by `updatedBooking.tickets`.                                                                       |
| 77  | Repository rethrows every unknown error untouched                            | Mock `tx.booking.update` / `tx.event.update` / `booking.findMany` throwing `P1001` or `Error('db down')` -> exact same error thrown.                                                           |
| 78  | Repository list query filters by `userId` in the query itself                | Assert `prisma.booking.findMany` receives `where: { userId }`, `orderBy: [{ bookedAt: 'desc' }, { id: 'desc' }]`, `take: limit + 1`.                                                           |

### Group J — Interaction With Earlier Modules

| #   | Test Case                                                              | Verification                                                                                                                        |
| --- | ---------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| 79  | Cancelling a booking makes `GET /api/events` & `/search` (M5) go up    | Book `4` from `10` (`6` in M5), cancel -> M5 list & search both show `seatsAvailable: 10`.                                          |
| 80  | Sold-out event becomes bookable again after a cancel                   | Book all `5` (`0` left, M7 returns `409 SOLD_OUT`), cancel -> M7 `POST /book` succeeds `201`.                                       |
| 81  | M4 delete rule: event with only `CANCELLED` bookings cannot be deleted | Create booking, cancel it -> `DELETE /api/events/:id` returns `409 EVENT_HAS_BOOKINGS`; event & cancelled booking remain in DB.     |
| 82  | User can book, cancel, and book the same event again                   | Book (`201`) -> cancel (`200`) -> book again (`201`) -> both bookings appear in `GET /api/bookings/me` (`CANCELLED` + `CONFIRMED`). |
| 83  | M7 seat conservation invariant holds after cancels                     | Run mixed book + add-seats + cancel sequence -> `assertSeatConservation` passes.                                                    |
| 84  | M2 to M7 test suites still pass without changes                        | Full `npm --prefix backend test` passes all existing M2–M7 suites untouched alongside M8 suites.                                    |

### Group K — Contract and Safety

| #   | Test Case                                                                     | Verification                                                                                                                           |
| --- | ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| 85  | Database failure returns generic `500` shape with no SQL/table/stack leaks    | Stub repo throwing `Error('UPDATE bookings SET status ... secret')` on list & cancel -> `500 INTERNAL_SERVER_ERROR`, zero leaks.       |
| 86  | Cancel body handling & oversized payload rejection (`> 100kb`) before parsing | `{ extra: 1 }` / `{ userId }` / `[1]` -> `400 VALIDATION_ERROR`; `'{bad'` -> `400 INVALID_JSON`; `> 100kb` -> `413 PAYLOAD_TOO_LARGE`. |
| 87  | DB refuses `CANCELLED` without `cancelled_at` or `CONFIRMED` with one         | Raw SQL `INSERT` / `UPDATE` violating `bookings_cancelled_at_status_check` fails directly in PostgreSQL (`23514`).                     |
| 88  | DB refuses a `status` outside the allowed enum list                           | Raw SQL `INSERT` / `UPDATE` with invalid status `'PENDING'` fails directly in PostgreSQL.                                              |
| 89  | Responses never contain other users' emails, password hashes, or bookings     | Assert serialized responses on both endpoints contain none of `email`, `passwordHash`, `userId`, or other users' booking IDs.          |

---

## 6. Out of Scope

- Partial cancellation (cancelling a subset of tickets on one booking).
- Refunds, payment gateways, cancellation fees, or cancellation cutoff deadlines prior to `startsAt`.
- Admin cancellation of another user's booking.
- Email or push notifications.
- Pagination, filtering, or sorting parameters on `GET /api/bookings/me`.
- Restoring/uncancelling a `CANCELLED` booking.
- Frontend UI pages/components for My Bookings & Cancel (deferred to Frontend modules).
- Git commits (user commits after review per `AGENTS.md`).

---

## 7. Dependencies

No new npm dependencies are required for M8 (reuses `express`, `zod`, `@prisma/client`, `prisma`, `typescript`, `jest`, `supertest`, and existing M1–M7 modules).
