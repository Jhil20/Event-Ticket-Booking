# M7 Specification: Book Tickets (Atomic Transactional Seat Reservation)

## 1. Objective

Implement authenticated ticket booking (`POST /api/events/:id/book`) in `backend/` on top of M1's Express + PostgreSQL/Prisma + Zod validation + unified error-handling foundation, M3's `authenticate` middleware, M4/M5's `Event` model and router, and M6's PostgreSQL seat-range safety constraints.

This module introduces:

- The Prisma `BookingStatus` enum (`CONFIRMED`, `CANCELLED`, default `CONFIRMED`) and `Booking` model (`bookings` table) with UUID primary keys, PostgreSQL foreign keys (`ON DELETE RESTRICT` to `users` and `events`), and database-level `CHECK` constraints (`tickets >= 1`, `total_in_paise >= 0`).
- **One database transaction** combining **one conditional relative seat decrement** (`seats_available = seats_available - n WHERE id = :id AND seats_available >= n AND starts_at > now`) with `Booking` row insertion, computing `totalInPaise = priceInPaise * tickets` strictly from the updated row returned by PostgreSQL (`RETURNING`), never reading seats in application code beforehand.
- Strict layered separation (`BookingsController` -> `BookingsService` -> `BookingRepository` interface, implemented by `PrismaBookingRepository`), where `BookingsService` depends **strictly on interfaces** (`BookingRepository` and `Clock`, with zero Prisma, Express, or Zod imports) and takes `userId` exclusively from `req.user.id`.
- Pure domain errors (`EventNotFoundError`, `EventStartedError`, `InsufficientSeatsError`, `SoldOutError`, `EventHasBookingsError`, `BookingUserNotFoundError`) mapped cleanly to M1's exact 3-field `{ statusCode, code, message }` shape.
- Enforcement of M4's deferred delete rule: `DELETE /api/events/:id` rejects deleting an event that has bookings with `409 EVENT_HAS_BOOKINGS` (enabling previously deferred M4 Test 47).

Following `AGENTS.md`, M7 strictly follows TDD (all failing tests 1–82 demonstrated before implementing production code), introduces **no** new npm dependencies, never reads or edits `.env` / `.env.test`, and leaves all changes uncommitted for review.

---

## 2. Requirements

### R1. Prisma `Booking` Model, Database Constraints & `totalInPaise` Capacity Proof

Update `backend/prisma/schema.prisma` to add `BookingStatus`, `Booking`, and the opposite relation arrays (`bookings Booking[]`) on `User` and `Event`:

```prisma
enum BookingStatus {
  CONFIRMED
  CANCELLED
}

model Booking {
  id           String        @id @default(uuid()) @db.Uuid
  userId       String        @map("user_id") @db.Uuid
  eventId      String        @map("event_id") @db.Uuid
  tickets      Int
  totalInPaise Int           @map("total_in_paise")
  status       BookingStatus @default(CONFIRMED)
  bookedAt     DateTime      @map("booked_at") @db.Timestamptz(3)
  createdAt    DateTime      @default(now()) @map("created_at") @db.Timestamptz(3)

  user  User  @relation(fields: [userId], references: [id], onDelete: Restrict)
  event Event @relation(fields: [eventId], references: [id], onDelete: Restrict)

  @@index([userId])
  @@index([eventId])
  @@map("bookings")
}
```

- **Fields & Storage**:
  - `id`: UUID primary key (`String @id @default(uuid()) @db.Uuid`), matching `User.id` and `Event.id`.
  - `userId`: UUID foreign key (`@map("user_id") @db.Uuid`) referencing `users(id)` with `ON DELETE RESTRICT`.
  - `eventId`: UUID foreign key (`@map("event_id") @db.Uuid`) referencing `events(id)` with `ON DELETE RESTRICT`.
  - `tickets`: 32-bit signed integer (`Int`), whole ticket count booked.
  - `totalInPaise`: 32-bit signed integer (`Int`, `@map("total_in_paise")`), storing the price snapshot `event.priceInPaise * tickets` in integer paise (never float/decimal).
  - `status`: PostgreSQL enum `BookingStatus` (`CONFIRMED` | `CANCELLED`, defaulting to `CONFIRMED`).
  - `bookedAt`: UTC timestamp (`@map("booked_at") @db.Timestamptz(3)`), explicitly set from the injected `Clock` (`clock.now()`).
  - `createdAt`: UTC audit timestamp (`@default(now()) @map("created_at") @db.Timestamptz(3)`), set at insert time.
  - `cancelledAt` is **deferred to M8** (see Decision 1).
- **Database-Level `CHECK` Constraints & Enum**:
  Add a migration (`add_booking_model`) to `backend/prisma/migrations/` and apply it to both `ticket_booking` and `ticket_booking_test`, appending two PostgreSQL `CHECK` constraints (documented via comment on `model Booking` in `schema.prisma`, matching M6's convention):
  ```sql
  ALTER TABLE "bookings"
  ADD CONSTRAINT "bookings_tickets_positive_check"
  CHECK ("tickets" >= 1);

  ALTER TABLE "bookings"
  ADD CONSTRAINT "bookings_total_in_paise_non_negative_check"
  CHECK ("total_in_paise" >= 0);
  ```
  Together with the PostgreSQL `"BookingStatus"` enum (`'CONFIRMED'`, `'CANCELLED'`) and the two `FOREIGN KEY ... ON DELETE RESTRICT` constraints (`bookings_user_id_fkey`, `bookings_event_id_fkey`), PostgreSQL itself rejects `tickets < 1`, `total_in_paise < 0`, invalid `status`, or missing `user_id` / `event_id` even on raw SQL inserts bypassing Zod.
- **Indexes**:
  - `@@index([userId])` on `bookings(user_id)` supports upcoming M8 user booking queries (`GET /api/bookings`).
  - `@@index([eventId])` on `bookings(event_id)` prevents full-table scans when PostgreSQL verifies `ON DELETE RESTRICT` during `DELETE /api/events/:id`.
- **`totalInPaise` Column Type & Overflow Proof**:
  - Column type: PostgreSQL 32-bit signed `INTEGER` (`int4`, Prisma `Int`), maximum positive value **`2,147,483,647`**.
  - From M4 (`backend/src/events/eventSchemas.ts`): `MAX_PRICE_IN_PAISE = 10_000_000` (₹1,00,000.00 per ticket).
  - Per-request ticket limit in M7: `MAX_TICKETS_PER_BOOKING = 10`.
  - Maximum possible booking total: `10_000_000 * 10 = 100_000_000` paise (₹10,00,000.00).
  - Comparison: `100,000,000` is **4.66%** of `2,147,483,647` (> 21× headroom before signed 32-bit integer overflow, and well within JavaScript `Number.MAX_SAFE_INTEGER = 9,007,199,254,740,991`). Therefore `Int` (`INTEGER`) stores every valid total as an exact integer with zero overflow risk and zero float conversion.

---

### R2. Single Transaction, Conditional Relative Update & Price Snapshot

Every call to `POST /api/events/:id/book` MUST execute inside **one database transaction** (`prisma.$transaction`) with all-or-nothing atomicity:

1. **One Conditional Relative Update First (Zero Pre-Read)**:
   Inside the transaction, execute one conditional relative update matching:

   ```sql
   UPDATE "events"
   SET "seats_available" = "seats_available" - $1,
       "updated_at" = NOW()
   WHERE "id" = $2
     AND "seats_available" >= $1
     AND "starts_at" > $3
   RETURNING "id", "name", "starts_at", "price_in_paise", "seats_available"
   ```

   Implemented in `PrismaBookingRepository` via Prisma's single conditional update (`tx.event.update({ where: { id: eventId, seatsAvailable: { gte: tickets }, startsAt: { gt: bookedAt } }, data: { seatsAvailable: { decrement: tickets } }, select: { id: true, name: true, startsAt: true, priceInPaise: true, seatsAvailable: true } })`).
   - **Never** read `seatsAvailable` first, check `seatsAvailable >= n` in JavaScript/TypeScript, and write back.
   - If the conditional update touches **zero rows** (`P2025`), no booking is ever inserted; a single diagnostic `tx.event.findUnique` inside the same transaction classifies the reason (see Decision 2) and throws a domain error, rolling back the transaction cleanly.

2. **Price Snapshot from the Updated Row (`RETURNING`)**:
   Compute `totalInPaise = updatedEvent.priceInPaise * input.tickets` using the exact `priceInPaise` returned from `tx.event.update` (`RETURNING`), **not** from an earlier read or client payload. Even if an admin changes `priceInPaise` via `PUT /api/events/:id` concurrently, the row-level lock held by `UPDATE` guarantees the price used for `totalInPaise` is the exact committed price at the instant seats were reserved.

3. **Booking Insert Inside the Same Transaction**:
   Insert the `Booking` row (`userId`, `eventId: updatedEvent.id`, `tickets`, `totalInPaise`, `status: 'CONFIRMED'`, `bookedAt: input.bookedAt`) via `tx.booking.create` inside the same `prisma.$transaction` block.
   - If the booking insert fails for any reason (e.g. `bookings_user_id_fkey` foreign key failure for a deleted user, or any unexpected DB/driver failure), PostgreSQL rolls back the entire transaction—restoring `seatsAvailable` and leaving zero booking rows behind.

#### Why Read-Check-Write Oversells Under Concurrency (Linked to M4 and M6 Rules)

Suppose an event has `5` seats left (`seats_available = 5`). User A sends a request for `4` tickets at the exact same instant User B sends a request for `3` tickets. If the backend reads `seats_available` (`SELECT`), checks `seats >= requested` in Node.js, and then writes back:

1. **Both checks pass on the same stale snapshot**: Both requests read `seats_available = 5` before either writes. In Node.js, `5 >= 4` is `true` for User A and `5 >= 3` is `true` for User B.
2. **Absolute write-back creates a lost update (same bug M4 & M6 eliminated)**: If the write stores `SET seats_available = 5 - n`, User A writes `1` and User B writes `2` (or vice versa). Two bookings totaling `7` tickets succeed for `5` seats, and the table still shows `2` seats left—allowing even more overselling. This is the exact same lost-update bug prevented by **M4 (`R2. Fixed Seat Rule`)**, which forbade `seatsAvailable` from `PUT /api/events/:id` so an admin saving a venue typo with a stale `100` from the edit form cannot erase concurrent bookings, and by **M6 (`R1`)**, which forbade `SELECT` + `current + added` in `add-seats` so adding `+50` cannot resurrect seats booked after the `SELECT`.
3. **Unconditional relative decrement still oversells**: Even if the write uses `SET seats_available = seats_available - n WHERE id = $id`, without `AND seats_available >= n` inside the `UPDATE` predicate (and a DB `CHECK` constraint), both decrements run after both Node.js checks already passed: `5 - 4 - 3 = -2` seats—selling `7` tickets when only `5` exist.
4. **Why row locks on write alone do not save an application-level check**: Acquiring a row lock only when the `UPDATE` runs is too late if the `seats >= n` decision was made in Node.js using an earlier unlocked `SELECT` snapshot.

By putting `seatsAvailable >= n` and `startsAt > now` directly into the single relative `UPDATE ... WHERE ... RETURNING` statement, PostgreSQL acquires an exclusive row lock on the target `events` row, evaluates the predicate against the latest committed `seats_available` and `starts_at` under that lock, and decrements atomically (further backed by M6's `events_seats_available_range_check`: `seats_available >= 0`). The second concurrent request waits on the lock, re-evaluates `1 >= 3`, matches `0` rows, and rolls back cleanly—while M4 metadata `PUT`s and M6 `add-seats` increments commute safely with zero lost seats.

---

### R3. Precise Validation & Business Rules

#### 1. Path Parameter `:id`

- Reuses M4's `eventIdParamSchema` (`z.strictObject({ id: z.uuid({ error: 'Invalid event ID format' }) })`) via `validateParams(eventIdParamSchema)`.
- Malformed `:id` returns `400 VALIDATION_ERROR` (`"id: Invalid event ID format"`) without echoing the raw ID string.

#### 2. Request Body (`bookTicketsSchema`)

Defined in `backend/src/bookings/bookingSchemas.ts` using `z.strictObject(..., { error: strictObjectError })`:

- **`tickets`** (required):
  - Must be a JSON `number` (`typeof val === 'number'`, finite).
  - Must be a whole integer (`Number.isSafeInteger(val)` / `.int()`).
  - Minimum: **`1`** (`.min(1)`).
  - Maximum: **`MAX_TICKETS_PER_BOOKING`** (**`10`**, `.max(MAX_TICKETS_PER_BOOKING)`).
  - Explicitly rejected with `400 VALIDATION_ERROR`:
    - Missing `tickets` (`{}`)
    - `0` or negative numbers (`-1`, `-5`)
    - Decimals (`1.5`, `2.01`)
    - Strings (`"2"`, `" 2 "`, `""`)
    - `null`, booleans (`true`, `false`), arrays (`[2]`), objects (`{ "count": 2 }`)
    - Values `> 10` (`11`), huge numbers (`1e21`, `Number.MAX_SAFE_INTEGER`), and JSON-parsed `Infinity` (`1e309`)
- **Unknown fields**:
  - `z.strictObject` rejects **every** field other than `tickets`—including `userId`, `eventId`, `status`, `totalInPaise`, `bookedAt`, `createdAt`, `id`, and arbitrary keys—with `400 VALIDATION_ERROR` naming the unrecognized key(s).
  - **User Identity Rule**: The booking `userId` is **ALWAYS** taken exclusively from `req.user.id` populated by M3's `authenticate` middleware. Sending `userId` in the request body is rejected with `400 VALIDATION_ERROR` (`Unrecognized key: "userId"`).
- **Empty, array, primitive, malformed, and oversized bodies**:
  - Zero-byte empty body, `{}` , root array (`[2]`), or primitive JSON (`2`, `null`, `"2"`) -> `400 VALIDATION_ERROR` (`"Request body must be a JSON object"` / `"tickets: ..."`).
  - Syntactically malformed JSON (including unquoted `Infinity` or `NaN`) -> `400 INVALID_JSON` (`"Invalid JSON payload"`).
  - Bodies larger than M1's `100kb` limit (`express.json({ limit: '100kb' })`) -> `413 PAYLOAD_TOO_LARGE` before JSON parsing.
- **Non-echoing validation errors**:
  - Every `400 VALIDATION_ERROR` lists the failing field(s) (`tickets`, `id`, or unrecognized key name) and **never echoes raw user-supplied input values** back.

#### 3. Event Start-Time Boundary & Seat Rules

- **Event started boundary (matches M4 & M5)**:
  - An event is bookable only if `event.startsAt > clock.now()` (strictly greater than).
  - An event starting **in the past** (`startsAt < clock.now()`) OR **exactly at** `clock.now()` (`startsAt.getTime() === clock.now().getTime()`) is rejected with `409 EVENT_ALREADY_STARTED` (even if many seats remain).
  - An event starting **1 millisecond after** `clock.now()` (`startsAt.getTime() === clock.now().getTime() + 1`) is bookable (`201 Created`).
- **Seat availability**:
  - `tickets === seatsAvailable` succeeds (`201 Created`) and leaves `seatsAvailable === 0`.
  - `seatsAvailable === 0` is rejected with `409 SOLD_OUT`.
  - `1 <= seatsAvailable < tickets` is rejected with `409 INSUFFICIENT_SEATS`.
- **Zero partial state on failure**:
  - On any failure (`400`, `401`, `404`, `409`, `413`, `500`), `events.seats_available` is unchanged and zero `bookings` rows are inserted.

---

### R4. Route Registration & Explicit Order of Checks

#### Route Registration (`backend/src/routes/eventRoutes.ts`)

Extend `EventsRouterControllers` with optional `bookingsController?: BookingsController` and register inside `createEventsRouter` (keeping M5 static `GET /` and `GET /search` first):

```ts
if (controllers.bookingsController) {
  router.post(
    '/:id/book',
    requireAuth,
    validateParams(eventIdParamSchema),
    validateBody(bookTicketsSchema),
    controllers.bookingsController.book,
  );
}
```

- **Accessible to any logged-in user (`USER` or `ADMIN`)**: uses `requireAuth` (`authenticate(tokenVerifier, tokenRevocationStore)`) **without** `requireRole`.
- **Cannot collide with M4 or M5**:
  - `POST /:id/book` has two segments (`/:id` + literal `/book`) and HTTP method `POST`, distinct from M5 (`GET /`, `GET /search`), M4 (`POST /`, `PUT /:id`, `DELETE /:id`), and M6 (`POST /:id/add-seats`).
  - `POST /api/events/book` (missing `:id`), `GET /api/events/:id/book`, `PUT /api/events/:id/book`, and `DELETE /api/events/:id/book` all fall through to `notFoundHandler` (`404 NOT_FOUND`).

#### Explicit Order of Checks

Every request to `POST /api/events/:id/book` executes stages strictly in this order:

1. **Body Framing (`express.json({ limit: '100kb' })`)**: Payload > `100kb` fails with `413 PAYLOAD_TOO_LARGE` before parsing; broken JSON syntax fails with `400 INVALID_JSON`.
2. **Authentication (`authenticate(tokenVerifier, tokenRevocationStore)`)**: Missing, malformed, invalid, expired (`Clock`), or logged-out Bearer token fails with `401 UNAUTHORIZED` (`Unauthorized`) **before** `:id` validation, body validation, or any event lookup. (An invalid body or unknown event ID with no/invalid token ALWAYS returns `401`, never `400` or `404`.)
3. **ID Format (`validateParams(eventIdParamSchema)`)**: Non-UUID `:id` fails with `400 VALIDATION_ERROR` (`id: Invalid event ID format`) before body validation or DB lookup.
4. **Body Validation (`validateBody(bookTicketsSchema)` + `BookingsService` defensive checks)**: Missing/invalid/out-of-range `tickets`, empty/array body, or unknown fields (including `userId`) fail with `400 VALIDATION_ERROR` before looking up the event or touching the DB.
5. **Booking Transaction & Business Rules (`BookingsService` -> `PrismaBookingRepository.bookTickets`)**:
   - Single conditional relative `UPDATE` runs first.
   - If 0 rows matched, diagnostic `tx.event.findUnique` in the same transaction classifies in strict priority order:
     1. Missing event -> `404 NOT_FOUND` (`Event not found`)
     2. Started/past event (`startsAt <= bookedAt`) -> `409 EVENT_ALREADY_STARTED`
     3. Zero seats (`seatsAvailable === 0`) -> `409 SOLD_OUT`
     4. Insufficient seats (`seatsAvailable < tickets`, or concurrent add-seats fallback) -> `409 INSUFFICIENT_SEATS`
   - If 1 row matched, `tx.booking.create` persists the booking; if `bookings_user_id_fkey` (`P2003`) rejects a deleted user's token (see R6 / Test 63), transaction rolls back and returns `401 UNAUTHORIZED`.

**Security & M4 Non-Leakage Note**: Unauthenticated callers stop at Stage 2 (`401`). Authenticated `USER` callers are legitimately permitted to query/book upcoming events (M5 + M7), never see other users' bookings or exact remaining seats in error responses, and remain barred from M4/M6 admin routes (`403 FORBIDDEN` before validation/lookup).

---

### R5. Layered Architecture (`BookingsController`, `BookingsService`, `BookingRepository`)

All modules enforce strict TypeScript (`strict: true`, zero `any`):

1. **Pure Domain Errors (`backend/src/errors/domainErrors.ts`)**:
   - Reuse existing `EventNotFoundError`.
   - Add pure domain errors (extending `Error`, zero HTTP/Prisma imports):
     - `EventStartedError` (`message = 'Cannot book tickets for an event that has already started'`, optional `eventId?: string`)
     - `InsufficientSeatsError` (`message = 'Not enough seats available for this booking'`, optional `eventId?: string`)
     - `SoldOutError` (`message = 'Event is sold out'`, optional `eventId?: string`)
     - `EventHasBookingsError` (`message = 'Cannot delete an event with existing bookings'`, optional `eventId?: string`)
     - `BookingUserNotFoundError` (`message = 'Unauthorized'`, optional `userId?: string`)

2. **`BookingRepository` Interface (`backend/src/repositories/bookingRepository.ts`)**:

   ```ts
   export type BookingStatus = 'CONFIRMED' | 'CANCELLED';

   export interface BookingEventSummary {
     name: string;
     startsAt: Date;
   }

   export interface BookingRecord {
     id: string;
     userId: string;
     eventId: string;
     tickets: number;
     totalInPaise: number;
     status: BookingStatus;
     bookedAt: Date;
     createdAt: Date;
   }

   export interface BookingWithEvent extends BookingRecord {
     event: BookingEventSummary;
   }

   export interface CreateBookingRepositoryInput {
     userId: string;
     eventId: string;
     tickets: number;
     bookedAt: Date;
   }

   export interface BookingRepository {
     bookTickets(input: CreateBookingRepositoryInput): Promise<BookingWithEvent>;
   }
   ```
   - Notice `BookingRepository` exposes **no** pre-read `findEvent` / `getSeats` method, making it structurally impossible for `BookingsService` to read seats before updating.

3. **`PrismaBookingRepository` (`backend/src/repositories/prismaBookingRepository.ts`)**:
   - Implements `BookingRepository` using `PrismaClient`:
     - Asserts defensive invariant `Number.isSafeInteger(input.tickets) && input.tickets >= 1`.
     - Executes inside `await this.prisma.$transaction(async (tx) => { ... })`:
       1. Runs `tx.event.update({ where: { id: input.eventId, seatsAvailable: { gte: input.tickets }, startsAt: { gt: input.bookedAt } }, data: { seatsAvailable: { decrement: input.tickets } }, select: { id: true, name: true, startsAt: true, priceInPaise: true, seatsAvailable: true } })`.
       2. If `P2025` occurs (0 rows updated), runs `tx.event.findUnique({ where: { id: input.eventId }, select: { startsAt: true, seatsAvailable: true } })`:
          - `!existing` -> throws `new EventNotFoundError(input.eventId)`
          - `existing.startsAt.getTime() <= input.bookedAt.getTime()` -> throws `new EventStartedError(input.eventId)`
          - `existing.seatsAvailable === 0` -> throws `new SoldOutError(input.eventId)`
          - Otherwise -> throws `new InsufficientSeatsError(input.eventId)`
       3. Computes `const totalInPaise = updatedEvent.priceInPaise * input.tickets` strictly from `updatedEvent` returned by `tx.event.update`.
       4. Runs `tx.booking.create({ data: { userId: input.userId, eventId: updatedEvent.id, tickets: input.tickets, totalInPaise, status: 'CONFIRMED', bookedAt: input.bookedAt } })`.
       5. Catches Prisma `P2003` targeting `bookings_user_id_fkey` (`user_id`) and throws `new BookingUserNotFoundError(input.userId)`.
       6. Rethrows every other error (`P1001`, unrelated `P2003`, generic `Error`, etc.) **untouched**, causing `$transaction` to roll back.
       7. Maps and returns `BookingWithEvent` (`{ ...booking, event: { name: updatedEvent.name, startsAt: updatedEvent.startsAt } }`).

4. **`BookingsService` (`backend/src/bookings/bookingsService.ts`)**:
   - Depends **only on interfaces** (`BookingRepository` and `Clock`), zero Prisma, Express, or Zod imports:
     ```ts
     export interface BookingsServiceDependencies {
       bookingRepository: BookingRepository;
       clock: Clock;
     }

     export interface BookTicketsInput {
       tickets: number;
     }
     ```
   - `bookTickets(userId: string, eventId: string, input: BookTicketsInput): Promise<BookingWithEvent>`:
     - Taking `userId` as an explicit caller parameter separate from `input` guarantees `userId` can never come from a request body even at the TypeScript signature level.
     - Validates defensively before calling `bookingRepository`:
       - Non-empty trimmed `userId` (`userId.trim().length > 0`), else throws `new UnauthorizedError('Unauthorized')`.
       - Valid UUID `eventId` (UUID hex pattern), else throws `new ValidationError('id: Invalid event ID format')`.
       - `Number.isSafeInteger(input.tickets) && input.tickets >= 1 && input.tickets <= MAX_TICKETS_PER_BOOKING`, else throws `new ValidationError(\`tickets: tickets must be a whole number between 1 and ${MAX_TICKETS_PER_BOOKING}\`)`.
     - Reads `const bookedAt = this.clock.now();` once and calls `this.bookingRepository.bookTickets({ userId, eventId, tickets: input.tickets, bookedAt })`.
     - Catches domain errors and maps cleanly:
       - `EventNotFoundError` -> `NotFoundError('Event not found')`
       - `EventStartedError` -> `ConflictError('Cannot book tickets for an event that has already started', 'EVENT_ALREADY_STARTED')`
       - `InsufficientSeatsError` -> `ConflictError('Not enough seats available for this booking', 'INSUFFICIENT_SEATS')`
       - `SoldOutError` -> `ConflictError('Event is sold out', 'SOLD_OUT')`
       - `BookingUserNotFoundError` -> `UnauthorizedError('Unauthorized')`
       - Any other error -> rethrown untouched.

5. **`BookingsController` (`backend/src/controllers/bookingsController.ts`)**:
   - Depends on `BookingsService`.
   - `book = async (req: Request, res: Response): Promise<void>`:
     - Asserts `req.user` exists (`if (!req.user) throw new UnauthorizedError(UNAUTHENTICATED_MESSAGE)`).
     - Reads `eventId = getParamId(req)` and `const { tickets } = req.body as BookTicketsBody`.
     - Calls `const booking = await this.bookingsService.bookTickets(req.user.id, eventId, { tickets })`.
     - Responds with HTTP `201 Created` and `{ booking: serializeBooking(booking) }`, converting `bookedAt`, `createdAt`, and `event.startsAt` via `.toISOString()`.

6. **Event Delete Protection (`PrismaEventRepository.delete` & `EventsService.delete`)**:
   - `PrismaEventRepository.delete(id)` catches Prisma `P2003` referencing `bookings_event_id_fkey` (`event_id`) and throws `new EventHasBookingsError(id)`.
   - `EventsService.delete(id)` catches `EventHasBookingsError` and throws `new ConflictError('Cannot delete an event with existing bookings', 'EVENT_HAS_BOOKINGS')`.

7. **Application Wiring (`backend/src/app.ts` & `backend/src/server.ts`)**:
   - Extend `AppDependencies` in `backend/src/app.ts` with optional `bookingsService?: BookingsService`. When `deps.eventsService || deps.eventQueryService || deps.bookingsService` is present, instantiate `BookingsController` if `deps.bookingsService` is provided and pass it to `createEventsRouter`.
   - `bootstrapServer` in `backend/src/server.ts` instantiates `PrismaBookingRepository(prisma)` and `BookingsService({ bookingRepository, clock: systemClock })` and passes `bookingsService` into `createApp(...)`.

---

### R6. Domain Error Mapping & Unified Error Response Shape

All error responses flow through M1's `errorHandler` and emit strictly `{ statusCode, code, message }` (never leaking SQL, table/constraint names, internal seat counts, other users' bookings, or stack traces):

| Domain / Infrastructure Error | HTTP Status | Stable `code`             | `message`                                                     |
| ----------------------------- | ----------- | ------------------------- | ------------------------------------------------------------- |
| `EventNotFoundError`          | `404`       | `'NOT_FOUND'`             | `'Event not found'`                                           |
| `EventStartedError`           | `409`       | `'EVENT_ALREADY_STARTED'` | `'Cannot book tickets for an event that has already started'` |
| `InsufficientSeatsError`      | `409`       | `'INSUFFICIENT_SEATS'`    | `'Not enough seats available for this booking'`               |
| `SoldOutError`                | `409`       | `'SOLD_OUT'`              | `'Event is sold out'`                                         |
| `EventHasBookingsError`       | `409`       | `'EVENT_HAS_BOOKINGS'`    | `'Cannot delete an event with existing bookings'`             |
| `BookingUserNotFoundError`    | `401`       | `'UNAUTHORIZED'`          | `'Unauthorized'`                                              |

- Both `BookingsService` / `EventsService` (mapping to `AppError` subclasses) AND `errorHandler.ts` (explicit `instanceof` branches for all pure domain errors above) produce the identical `{ statusCode, code, message }` payload.
- Existing `ValidationError` (`400 VALIDATION_ERROR`), `UnauthorizedError` (`401 UNAUTHORIZED`), malformed JSON (`400 INVALID_JSON`), oversized body (`413 PAYLOAD_TOO_LARGE`), unmatched route (`404 NOT_FOUND`), and unexpected errors (`500 INTERNAL_SERVER_ERROR`) remain intact.
- **M3 Deleted-User Token Rule (Test 63)**: Per M3 Decision 1, `authenticate` does NOT query `users` on every request, so an unrevoked, unexpired JWT for a deleted user passes middleware authentication (e.g., an invalid body returns `400 VALIDATION_ERROR`). When a valid booking attempt executes the transaction, PostgreSQL's `bookings_user_id_fkey` (`P2003`) rejects the insert, rolls back `seats_available`, and `BookingUserNotFoundError` maps cleanly to `401 UNAUTHORIZED` rather than returning a `500`.

---

### R7. HTTP API Contract (`POST /api/events/:id/book`)

Requires `Authorization: Bearer <user-or-admin-jwt>`.

- **Request**:

  ```http
  POST /api/events/8a4f2c10-6b3e-4d1a-9f5c-1234567890ab/book HTTP/1.1
  Authorization: Bearer <valid-user-or-admin-jwt>
  Content-Type: application/json

  {
    "tickets": 2
  }
  ```

- **Status `201 Created` — Booking succeeded** (`priceInPaise = 250000`, `tickets = 2` -> `totalInPaise = 500000`):

  ```json
  {
    "booking": {
      "id": "9f1c2d3e-4a5b-4c6d-8e9f-0123456789ab",
      "userId": "550e8400-e29b-41d4-a716-446655440000",
      "eventId": "8a4f2c10-6b3e-4d1a-9f5c-1234567890ab",
      "tickets": 2,
      "totalInPaise": 500000,
      "status": "CONFIRMED",
      "bookedAt": "2026-12-12T10:00:00.000Z",
      "createdAt": "2026-12-12T10:00:00.000Z",
      "event": {
        "name": "Summer Music Festival",
        "startsAt": "2027-06-15T18:00:00.000Z"
      }
    }
  }
  ```

- **Status `400 Bad Request` — Validation failure** (malformed `:id`, missing `tickets`, `0`, negative, decimal, `"2"`, `null`, boolean, array, object, `> 10`, `1e21`, `1e309`, empty/array body, or unknown fields including `userId`, `eventId`, `status`, `totalInPaise`, `bookedAt`):

  ```json
  {
    "statusCode": 400,
    "code": "VALIDATION_ERROR",
    "message": "tickets: tickets must be a whole number between 1 and 10"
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

- **Status `401 Unauthorized` — Missing, malformed, invalid, expired, revoked, or deleted-user Bearer token**:

  ```json
  {
    "statusCode": 401,
    "code": "UNAUTHORIZED",
    "message": "Unauthorized"
  }
  ```

- **Status `404 Not Found` — Valid UUID `:id` does not exist (or was deleted)**:

  ```json
  {
    "statusCode": 404,
    "code": "NOT_FOUND",
    "message": "Event not found"
  }
  ```

- **Status `409 Conflict` — Event has already started (`startsAt <= clock.now()`)**:

  ```json
  {
    "statusCode": 409,
    "code": "EVENT_ALREADY_STARTED",
    "message": "Cannot book tickets for an event that has already started"
  }
  ```

- **Status `409 Conflict` — Not enough seats (`0 < seatsAvailable < tickets`)**:

  ```json
  {
    "statusCode": 409,
    "code": "INSUFFICIENT_SEATS",
    "message": "Not enough seats available for this booking"
  }
  ```

- **Status `409 Conflict` — Event is sold out (`seatsAvailable === 0`)**:

  ```json
  {
    "statusCode": 409,
    "code": "SOLD_OUT",
    "message": "Event is sold out"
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

- **Status `500 Internal Server Error` — Unexpected database/server error**:

  ```json
  {
    "statusCode": 500,
    "code": "INTERNAL_SERVER_ERROR",
    "message": "An unexpected error occurred"
  }
  ```

- **M4 `DELETE /api/events/:id` Update — Status `409 Conflict` when bookings exist**:

  ```json
  {
    "statusCode": 409,
    "code": "EVENT_HAS_BOOKINGS",
    "message": "Cannot delete an event with existing bookings"
  }
  ```

---

## 3. Design Decisions, Trade-offs & Recommendations

### Decision 1: Should `cancelledAt` Be Added Now in M7 or Deferred to M8?

- **Options & Trade-offs**:
  - **Option A — Defer `cancelledAt` to M8**:
    - _Pros_: Keeps M7 scoped strictly to booking creation (`id`, `userId`, `eventId`, `tickets`, `totalInPaise`, `status`, `bookedAt`, `createdAt`), avoids an unused nullable column and premature M8 serialization/constraint assumptions (e.g., whether `cancelledAt` is omitted or `null` on `CONFIRMED` bookings), and adding a nullable `TIMESTAMPTZ(3)` column in M8 is a non-breaking metadata-only DDL operation in PostgreSQL.
    - _Cons_: Requires adding one column in the M8 migration.
  - **Option B — Add nullable `cancelledAt DateTime? @map("cancelled_at") @db.Timestamptz(3)` in M7**:
    - _Pros_: Avoids altering the `bookings` table in M8.
    - _Cons_: Introduces dead schema for an out-of-scope M8 feature and leaves `cancelledAt` permanently `null` throughout M7.
- **Recommendation**: **Option A — Defer `cancelledAt` to M8.**

### Decision 2: Disambiguating Zero-Row Conditional Updates Without a Racy Oversell

- **Question**: When `UPDATE events SET seats_available = seats_available - n WHERE id = :id AND seats_available >= n AND starts_at > now` updates zero rows, how do we tell `event not found`, `event started`, `sold out`, and `not enough seats` apart safely?
- **Options & Trade-offs**:
  - **Option A — Atomic conditional `UPDATE` decides first; ONLY when 0 rows match (`P2025`), run one diagnostic `tx.event.findUnique({ where: { id }, select: { startsAt: true, seatsAvailable: true } })` inside the same transaction solely to pick which error to throw**:
    - _Pros_: Zero reads on the happy path; clean typed Prisma query; cannot cause an oversell because the diagnostic read runs **only after** the atomic `UPDATE` has already refused the booking, never authorizes or retries a write, and unconditionally throws an error that rolls back the transaction. Priority check (`!existing` -> `startsAt <= bookedAt` -> `seatsAvailable === 0` -> `InsufficientSeatsError` fallback) guarantees a started event never reports `SOLD_OUT`, and even if concurrent `add-seats` increases seats between the failed `UPDATE` and the diagnostic read under `READ COMMITTED`, the fallback still throws `InsufficientSeatsError` rather than falling through.
    - _Cons_: On a failure path (`404`/`409`), uses a second statement inside the transaction; under extreme concurrency where the very last seat sells out between the failed `UPDATE` and diagnostic read, a request for `2` tickets when `1` existed can receive `SOLD_OUT` instead of `INSUFFICIENT_SEATS` (which accurately reflects the state at read time).
  - **Option B — Single-statement raw SQL CTE (`WITH updated AS (UPDATE ... RETURNING ...), diag AS (SELECT ... FROM events WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM updated)) ...`)**:
    - _Pros_: Classifies failure in one DB round-trip under a single snapshot.
    - _Cons_: Requires `$queryRaw` SQL, manual snake-case mapping, manual `updated_at` assignment (bypassing Prisma `@updatedAt`), and brittle raw-SQL string assertions in unit tests.
- **Recommendation**: **Option A — Atomic conditional `tx.event.update` decides, and an in-transaction `tx.event.findUnique` on zero rows only selects the rejection error (with `InsufficientSeatsError` fallback and zero chance of oversell).**

### Decision 3: Distinct `SoldOutError` (`0` Seats) vs. `InsufficientSeatsError` (`> 0` Seats) & Error Codes

- **Options & Trade-offs**:
  - **Option A — Separate domain errors and stable `409` codes: `SoldOutError` (`409 SOLD_OUT`) when `seatsAvailable === 0`, and `InsufficientSeatsError` (`409 INSUFFICIENT_SEATS`) when `1 <= seatsAvailable < tickets` (both omitting exact remaining seat counts from the message)**:
    - _Pros_: Gives users and the React frontend a clear, actionable distinction ("Event is sold out" vs "Not enough seats available — try fewer tickets") without leaking exact `seatsAvailable` counts or other users' bookings, while aligning `EventStartedError` (`409 EVENT_ALREADY_STARTED`) and `EventNotFoundError` (`404 NOT_FOUND`) with M4 and M6.
    - _Cons_: Adds one extra branch in the zero-row diagnostic check.
  - **Option B — Merge both into `409 INSUFFICIENT_SEATS` (or use `400`/`422`)**:
    - _Pros_: One fewer error code.
    - _Cons_: Hides whether `0` seats remain vs partial availability; `400` misclassifies a syntactically valid request that conflicts with persisted server state.
- **Recommendation**: **Option A — Distinct `SoldOutError` (`409 SOLD_OUT`) and `InsufficientSeatsError` (`409 INSUFFICIENT_SEATS`), plus `EventStartedError` (`409 EVENT_ALREADY_STARTED`) and `EventNotFoundError` (`404 NOT_FOUND`).**

### Decision 4: Multiple Bookings by the Same User & Double-Click Prevention

- **Question**: May the same user book the same event multiple times, and what happens on a double click of the Book button?
- **Options & Trade-offs**:
  - **Option A — Yes: allow the same user to book the same event multiple times (each valid request creates a new `Booking` row and decreases seats independently)**:
    - _Pros_: Supports buying extra tickets later without cancelling existing bookings, requires no per-user quota checks (explicitly out of scope), and avoids extra uniqueness locks on `(user_id, event_id)`.
    - _Cons_: Because idempotency keys are out of scope, two accidental rapid clicks both reach the backend as separate valid bookings and reserve twice as many seats if capacity permits.
  - **Option B — Restrict to one booking per `(userId, eventId)` via DB unique index**:
    - _Pros_: Blocks accidental duplicate bookings server-side.
    - _Cons_: Prevents legitimate repeat purchases for the same event.
- **Recommendation**: **Option A — Allow multiple bookings by the same user.**
- **Frontend Double-Submit Mitigation (Since Idempotency Keys Are Out of Scope)**:
  When the React booking UI is built in the frontend module, the Book control MUST guard against accidental double clicks by:
  1. Checking a synchronous `useRef<boolean>` lock at the start of the click/submit handler (preventing two clicks in the same React render tick from both dispatching `fetch`).
  2. Setting React `isSubmitting` state to `true` immediately, disabling the Book button (`disabled={isSubmitting}`) and showing a loading label while `POST /api/events/:id/book` is in flight, and keeping it disabled until the promise settles and `seatsAvailable` refreshes from the server.

### Decision 5: May an `ADMIN` Book Tickets?

- **Options & Trade-offs**:
  - **Option A — Yes (`POST /api/events/:id/book` uses `authenticate` only; both `USER` and `ADMIN` return `201`)**:
    - _Pros_: Matches the requirement ("any logged-in user (`USER` or `ADMIN`)") and stays consistent with M5 (`GET /api/events` and `GET /api/events/search` both allow `USER` and `ADMIN`).
    - _Cons_: Admins can create bookings without logging into a separate `USER` account.
  - **Option B — No (`requireRole('USER')` rejecting `ADMIN` with `403 FORBIDDEN`)**:
    - _Pros_: Separates operational and customer roles strictly.
    - _Cons_: Contradicts the M7 requirement that any logged-in user (`USER` or `ADMIN`) may book.
- **Recommendation**: **Option A — Yes, an `ADMIN` may book tickets.**

### Decision 6: `201` Response Shape (Booking + Event Summary vs. Booking Only)

- **Options & Trade-offs**:
  - **Option A — Return `201 Created` with `{ booking: { id, userId, eventId, tickets, totalInPaise, status, bookedAt, createdAt, event: { name, startsAt } } }`**:
    - _Pros_: Supplies confirmation UIs with the event `name` and `startsAt` at zero extra database cost (already returned by `UPDATE events ... RETURNING`), avoids an extra round-trip to `GET /api/events`, and aligns naturally with M8 booking views.
    - _Cons_: Slightly larger response object than booking fields alone.
  - **Option B — Return booking fields only (`{ booking: { id, userId, eventId, tickets, totalInPaise, status, bookedAt, createdAt } }`)**:
    - _Pros_: Minimal flat booking DTO.
    - _Cons_: Forces the client to keep or re-fetch event details for confirmation screens.
- **Recommendation**: **Option A — Return `{ booking }` with the embedded `event: { name, startsAt }` summary.**

### Decision 7: Price Snapshot on Booking vs. Dynamic Lookup

- **Choice (Required by Business Rules)**: Store `totalInPaise` as an immutable snapshot on the `Booking` row (`priceInPaise * tickets`, computed from the `RETURNING` row of the atomic `UPDATE`) rather than joining `events.price_in_paise` later.
- **Why**: Guarantees historical bookings retain the exact ticket price at booking time even after an admin updates `priceInPaise` via M4 `PUT /api/events/:id`, and eliminates TOCTOU price skew under concurrent price updates.
- **Alternative**: Look up `event.priceInPaise * booking.tickets` dynamically on reads. Rejected because admin price edits would retroactively rewrite existing customers' totals.

### Decision 8: Foreign Keys & Event Deletion Behavior

- **Rule**: Deleting an event that has existing bookings (`CONFIRMED` or `CANCELLED`) MUST be rejected with **`409 Conflict` (`EVENT_HAS_BOOKINGS`)**, leaving both the event and all its bookings intact.
- **Mechanism & Trade-offs**:
  - **Option A — PostgreSQL `ON DELETE RESTRICT` on `bookings.event_id` (and `bookings.user_id`), translating `P2003` inside `PrismaEventRepository.delete` to `EventHasBookingsError` -> `409 EVENT_HAS_BOOKINGS`, while hard-deleting unbooked events (`204 No Content`)**:
    - _Pros_: Enforces referential integrity at the database engine level (even under concurrent booking + delete races, Test 54), preserves booking history, and allows deleted unbooked event `code`s to be reused (M4 Test 45).
    - _Cons_: Admins cannot delete events that already have bookings.
  - **Option B — `ON DELETE CASCADE` or soft-delete (`deletedAt`)**:
    - _Pros_: Always allows `DELETE` to return `204`.
    - _Cons_: Cascade silently destroys customer bookings; soft-delete breaks unique `code` reuse on unbooked deleted events.
- **Recommendation**: **Option A — `ON DELETE RESTRICT` + `409 EVENT_HAS_BOOKINGS` (enabling M4 Test 47 in M7).**

### Decision 9: Transaction Isolation Level (`READ COMMITTED` vs. `REPEATABLE READ` / `SERIALIZABLE`)

- **Options & Trade-offs**:
  - **Option A — PostgreSQL default `READ COMMITTED` paired with the single conditional relative `UPDATE`**:
    - _Pros_: In PostgreSQL `READ COMMITTED`, concurrent `UPDATE`s on the same `events` row serialize on the row lock and re-evaluate `WHERE seats_available >= n AND starts_at > now` against the latest committed row—preventing overselling with zero retry loops and allowing 10 concurrent 1-ticket bookings on a 100-seat event to all succeed without serialization aborts.
    - _Cons_: Multi-statement reads inside the same transaction do not share a single snapshot (addressed by Decision 2's fallback handling).
  - **Option B — `SERIALIZABLE` (or `REPEATABLE READ`) isolation**:
    - _Pros_: Detects arbitrary multi-statement anomalies automatically.
    - _Cons_: Under PostgreSQL snapshot isolation, concurrent bookings on the same popular event fail with `40001` (`P2034` write skew/conflict) even when plenty of seats remain, forcing application-level retry loops and degrading throughput unnecessarily.
- **Recommendation**: **Option A — `READ COMMITTED` (stronger isolation is unnecessary with the single conditional relative update).**

### Decision 10: Order of Checks

- **Choice**: Explicitly enforce **`express.json` framing (`413`/`400`) -> `authenticate` (`401`) -> `validateParams` `:id` UUID (`400`) -> `validateBody` (`400`) -> `BookingsService` / `BookingRepository` transaction (`404` / `409` / `401`)**.
- **Why**: Blocks unauthenticated callers at `401` before revealing `:id` syntax, body validation errors, or event existence (`404`), and blocks malformed payloads at `400` before touching PostgreSQL. For valid `USER` tokens, `:id` and body validation run before any DB event lookup while never exposing anything M4 forbids (other users' bookings, exact remaining seat counts, internal audit fields, or admin-only endpoints which still enforce `requireRole('ADMIN')` -> `403` before validation).
- **Alternative**: Check event existence (`404`) before validating body (`400`). Rejected because it hits PostgreSQL unnecessarily for invalid `{ tickets: -1 }` or `{ userId }` payloads.

### Decision 11: Route Naming & Registration

- **Choice**: Register `POST /:id/book` inside `createEventsRouter` (`backend/src/routes/eventRoutes.ts`), preserving M5 static `GET /` and `GET /search` first, M4 `POST /`, `PUT /:id`, `DELETE /:id`, and M6 `POST /:id/add-seats`.
- **Why**: Keeps all `/api/events` routes and precedence visible in one file, prevents `/book` from ever colliding with M4 (`PUT /:id`, `DELETE /:id`) or M5 (`GET /`, `GET /search`), and leaves `POST /api/events/book` (missing `:id`) and non-`POST` methods on `/:id/book` falling through to `404 NOT_FOUND`.
- **Alternative**: Expose `POST /api/bookings` taking `eventId` in the JSON body on a separate `/api/bookings` router. Rejected because the endpoint contract is `POST /api/events/:id/book`.

---

## 4. Acceptance Criteria

1. `backend/prisma/schema.prisma` defines `BookingStatus` (`CONFIRMED`, `CANCELLED`) and `Booking` (`id`, `userId`, `eventId`, `tickets`, `totalInPaise`, `status`, `bookedAt`, `createdAt`) with `ON DELETE RESTRICT` foreign keys to `users` and `events`, PostgreSQL `CHECK` constraints (`tickets >= 1`, `total_in_paise >= 0`), and clean migrations applied to `ticket_booking` and `ticket_booking_test`.
2. `POST /api/events/:id/book` authenticates any logged-in user (`USER` or `ADMIN`) via M3 `authenticate`, always takes `userId` from `req.user.id`, rejects `userId` and unknown fields in the body, enforces whole integer `tickets` in `1..10`, and executes in order: framing (`413`/`400`) -> auth (`401`) -> `:id` UUID (`400`) -> body (`400`) -> atomic booking transaction (`404`/`409`/`401`/`201`).
3. `PrismaBookingRepository.bookTickets` performs ONE conditional relative update (`seats_available = seats_available - n WHERE id = :id AND seats_available >= n AND starts_at > now`) and `tx.booking.create` inside ONE `READ COMMITTED` transaction, computes `totalInPaise = updated.priceInPaise * tickets` from the updated row, performs zero pre-reads on success, and rolls back completely on any failure.
4. `BookingsService` depends strictly on `BookingRepository` and `Clock` interfaces, uses `Clock` for both `startsAt > now` and `bookedAt`, validates defensively before calling the repository, and maps `EventNotFoundError` (`404`), `EventStartedError` (`409`), `InsufficientSeatsError` (`409`), `SoldOutError` (`409`), and `BookingUserNotFoundError` (`401`); `errorHandler` maps every failure to `{ statusCode, code, message }` with zero SQL/table/stack leaks.
5. Under concurrency (including 50+ concurrent requests, `add-seats`, `PUT` venue updates, `DELETE` races, and `startsAt` clock boundary), `sum(CONFIRMED booking tickets) + event.seatsAvailable === startingSeats + totalSeatsAdded` always holds, `seatsAvailable` never goes negative, and `DELETE /api/events/:id` returns `409 EVENT_HAS_BOOKINGS` when bookings exist (enabling M4 Test 47).
6. All 82 failing tests are demonstrated first (TDD Red), followed by passing `typecheck`, `build`, `lint`, backend/frontend `test`, and root `format:check` with zero `any`, zero `.env`/`.env.test` reads/edits, and zero git commits.

---

## 5. Test Plan & Required Test Cases

All 82 test cases below MUST be written failing first (TDD Red) before implementing M7 production code:

### Group A — Success (`201 Created`)

| #   | Test Case                                                            | Verification                                                                                                                                                 |
| --- | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | Logged-in `USER` books 2 tickets and gets `201`                      | `POST /api/events/:id/book` with `{ tickets: 2 }` and `USER` JWT -> `201 Created`.                                                                           |
| 2   | `seatsAvailable` decreased by exactly 2                              | Query `prisma.event.findUnique({ where: { id } })`; assert `seatsAvailable === initial - 2`.                                                                 |
| 3   | Exactly one booking row exists with right `userId`, `eventId`, count | Assert `prisma.booking.count() === 1` and stored row matches caller `userId`, `eventId`, and `tickets === 2`.                                                |
| 4   | `status` is `CONFIRMED`                                              | Assert both response `booking.status` and DB `status` equal `'CONFIRMED'`.                                                                                   |
| 5   | `totalInPaise` is `price x tickets` as an integer                    | Event at `149_900` paise, book `2` -> `totalInPaise === 299_800` and `Number.isInteger(totalInPaise) === true`.                                              |
| 6   | `bookedAt` equals the injected `Clock`'s `now`                       | Set `Clock` to fixed `T0`; assert `booking.bookedAt === T0.toISOString()` and DB `bookedAt` equals `T0`.                                                     |
| 7   | Booking exact last seats succeeds and leaves `0`                     | Event with `3` seats, book `3` -> `201`, DB `seatsAvailable === 0`.                                                                                          |
| 8   | Booking `1` ticket (minimum) works                                   | Send `{ tickets: 1 }` -> `201`, `seatsAvailable === initial - 1`.                                                                                            |
| 9   | Booking per-request maximum (`10`) works                             | Send `{ tickets: 10 }` on event with `20` seats -> `201`, `seatsAvailable === 10`.                                                                           |
| 10  | `ADMIN` can book (per Decision 5)                                    | Send `POST /api/events/:id/book` with `ADMIN` JWT -> `201`, `booking.userId === adminUser.id`.                                                               |
| 11  | Same user booking same event twice creates 2 bookings & -seats twice | Same user posts `{ tickets: 2 }` then `{ tickets: 3 }` -> 2 rows in DB (`tickets` 2 and 3), `seatsAvailable === initial - 5`.                                |
| 12  | Two different users booking same event both succeed                  | User A books `2`, User B books `3` -> 2 separate rows with respective `userId`s, `seatsAvailable === initial - 5`.                                           |
| 13  | Booking one event never changes another event's seats                | Create Event A and Event B; book Event A -> Event B row in DB is untouched.                                                                                  |
| 14  | Response shows stored values, not values computed/taken from request | Assert `booking` fields (`userId`, `totalInPaise`, `status`, `bookedAt`, `event.name`, `event.startsAt`) match committed DB rows.                            |
| 15  | Response never includes fields outside the contract                  | Assert `Object.keys(body)` is `['booking']`, `Object.keys(body.booking).sort()` equals exact 9 contract keys, and `event` keys equal `['name', 'startsAt']`. |

### Group B — Price Snapshot

| #   | Test Case                                                           | Verification                                                                                                                   |
| --- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| 16  | Booking keeps its total after admin changes price with `PUT` (M4)   | Book `2` tickets at `100_000` (`totalInPaise: 200_000`), admin `PUT`s `priceInPaise: 150_000` -> original row stays `200_000`. |
| 17  | A booking made after the price change uses the new price            | Book `2` more tickets after the `PUT` above -> new booking has `totalInPaise: 300_000`.                                        |
| 18  | Free event (`priceInPaise: 0`, allowed in M4) books with `total: 0` | Event with `priceInPaise: 0`, book `3` tickets -> `201`, response and DB `totalInPaise === 0`.                                 |
| 19  | Largest allowed price x largest ticket count does not overflow      | Event with `priceInPaise: 10_000_000`, book `10` -> `201`, response & DB `totalInPaise === 100_000_000` (no int4 overflow).    |
| 20  | Total is never a float in response or database                      | Assert `Number.isInteger(body.booking.totalInPaise)` and `typeof dbRow.totalInPaise === 'number' && Number.isInteger(...)`.    |

### Group C — Validation (Each Returns `400`, Seats Unchanged, Zero Booking Rows)

| #   | Test Case                                                                          | Verification                                                                                                                                                        |
| --- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 21  | `tickets` missing                                                                  | Send `{}` -> `400 VALIDATION_ERROR`, seats unchanged, 0 bookings.                                                                                                   |
| 22  | `tickets` `0`                                                                      | Send `{ tickets: 0 }` -> `400 VALIDATION_ERROR`, seats unchanged, 0 bookings.                                                                                       |
| 23  | `tickets` negative                                                                 | Send `{ tickets: -1 }` and `{ tickets: -5 }` -> `400 VALIDATION_ERROR`, seats unchanged, 0 bookings.                                                                |
| 24  | `tickets` decimal (`1.5`)                                                          | Send `{ tickets: 1.5 }` -> `400 VALIDATION_ERROR`, seats unchanged, 0 bookings.                                                                                     |
| 25  | `tickets` as a string (`"2"`)                                                      | Send `{ tickets: '2' }` and `{ tickets: ' 2 ' }` -> `400 VALIDATION_ERROR`, seats unchanged, 0 bookings.                                                            |
| 26  | `tickets` `null`, `true`/`false`, array, object                                    | Send `null`, `true`, `false`, `[2]`, `{ count: 2 }` -> `400 VALIDATION_ERROR`, seats unchanged, 0 bookings.                                                         |
| 27  | `tickets` above per-request maximum (`11`)                                         | Send `{ tickets: 11 }` -> `400 VALIDATION_ERROR`, seats unchanged, 0 bookings.                                                                                      |
| 28  | `tickets` as a huge number (`1e21`) or `1e309` (`Infinity`)                        | Send `{ tickets: 1e21 }`, `{ tickets: Number.MAX_SAFE_INTEGER }`, raw `'{"tickets":1e309}'` -> `400 VALIDATION_ERROR` (and `Infinity`/`NaN` -> `400 INVALID_JSON`). |
| 29  | Empty body, malformed JSON, and array body                                         | Zero-byte empty body -> `400 VALIDATION_ERROR`; `[2]` -> `400 VALIDATION_ERROR`; `'{bad'` -> `400 INVALID_JSON`; DB unchanged.                                      |
| 30  | Unknown fields including `userId`, `eventId`, `status`, `totalInPaise`, `bookedAt` | Send each extra field alongside `tickets: 2` -> `400 VALIDATION_ERROR` naming the unrecognized key, 0 bookings.                                                     |
| 31  | `400` lists failing field and never echoes raw input back                          | Send sentinel raw values (e.g. `"RAW_TICKET_SENTINEL"`) and unknown key `secretExtra` -> `message` names failing field without sentinel.                            |

### Group D — Seat Rules (Seats Unchanged, Zero Booking Rows After Each Failure)

| #   | Test Case                                                         | Verification                                                                                                                    |
| --- | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| 32  | `tickets > seatsAvailable` rejected with `409 INSUFFICIENT_SEATS` | Event has `3` seats, request `5` -> `409`, `{ statusCode: 409, code: 'INSUFFICIENT_SEATS', message }`, seats `3`, 0 bookings.   |
| 33  | Sold-out event (`0` seats) rejected with `409 SOLD_OUT`           | Decrement/book event to `0`, request `1` -> `409`, `{ statusCode: 409, code: 'SOLD_OUT', message }`, seats `0`, 0 new bookings. |
| 34  | `tickets === seatsAvailable` succeeds; one more is rejected       | Event has `4` seats; User A books `4` (`201`, seats `0`); User B books `1` -> `409 SOLD_OUT`.                                   |
| 35  | Error response hides other bookings and exact remaining seats     | Assert `409 INSUFFICIENT_SEATS` and `409 SOLD_OUT` bodies never contain remaining seat count, other booking IDs, or user IDs.   |

### Group E — Event State

| #   | Test Case                                                 | Verification                                                                                                     |
| --- | --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| 36  | Unknown event ID returns `404`                            | Valid random UUID not in DB -> `404`, `{ statusCode: 404, code: 'NOT_FOUND', message: 'Event not found' }`.      |
| 37  | Malformed ID follows M4 rule (`400 VALIDATION_ERROR`)     | `POST /api/events/BAD_RAW_ID/book` -> `400 VALIDATION_ERROR` naming `id` without echoing `'BAD_RAW_ID'`.         |
| 38  | Event deleted earlier returns `404`                       | Admin deletes event (`204`), user books it -> `404 NOT_FOUND`.                                                   |
| 39  | Event started 1 second ago is rejected                    | Event `startsAt = clock.now() - 1000ms` -> `409 EVENT_ALREADY_STARTED`.                                          |
| 40  | Event starting exactly at injected `now` is rejected      | Advance `Clock` so `clock.now() === event.startsAt` -> `409 EVENT_ALREADY_STARTED`.                              |
| 41  | Event starting 1 millisecond after `now` can be booked    | Event `startsAt = clock.now() + 1ms` -> `201 Created`.                                                           |
| 42  | Past event is rejected even with many seats left          | Past event with `100` seats -> `409 EVENT_ALREADY_STARTED`.                                                      |
| 43  | Seats and bookings remain unchanged after every rejection | Snapshot `events` and `bookings` before and after tests 36–42; assert exact equality (`0` unintended mutations). |

### Group F — Atomicity (All or Nothing)

| #   | Test Case                                                     | Verification                                                                                                                                      |
| --- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| 44  | Booking insert failure after seat decrease rolls back seats   | Against real PostgreSQL, wrap `tx.booking.create` to throw after real SQL `tx.event.update` ran -> throws, DB `seatsAvailable` unchanged, 0 rows. |
| 45  | If seat decrease affects no row, no booking is inserted       | Both on mocked `tx` and PostgreSQL (`P2025`), `tx.booking.create` is called `0` times and `prisma.booking.count() === 0`.                         |
| 46  | Unexpected error mid-transaction leaves seats/bookings intact | Simulated mid-transaction DB failure leaves `events.seats_available` and `bookings` identical to pre-call state.                                  |
| 47  | Any rejected request never leaves a partial row behind        | Assert across all failure classes (`400`, `401`, `404`, `409`, `500`) that no orphan/partial `Booking` or changed `seatsAvailable` persists.      |

### Group G — Concurrency (PostgreSQL Integration — Core of M7)

| #   | Test Case                                                        | Verification                                                                                                                                  |
| --- | ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| 48  | `5` seats left, `10` simultaneous requests for `1` ticket each   | `Promise.all` -> exactly `5` x `201`, `5` x `409`, `seatsAvailable === 0`, `5` bookings.                                                      |
| 49  | `5` seats left, `10` simultaneous requests for `2` tickets each  | `Promise.all` -> exactly `2` x `201`, `8` x `409`, `seatsAvailable === 1` (never negative), `2` bookings.                                     |
| 50  | `1` seat left, `20` simultaneous requests by different users     | `Promise.all` across 20 users -> exactly `1` x `201`, `19` x `409`, `1` booking row, `seatsAvailable === 0`.                                  |
| 51  | Same user sends `5` simultaneous requests for the last `5` seats | Same user `Promise.all` of 5 requests for `5` tickets each (and `3` tickets each) on 5 seats -> total booked `<= 5`, `seatsAvailable >= 0`.   |
| 52  | Concurrent bookings and `add-seats` (M6)                         | `Promise.all` mixing bookings (`-2` x 5) and `add-seats` (`+5` x 4) -> final `seatsAvailable === initial + added - sum(booked)`.              |
| 53  | Concurrent booking and `PUT` changing `venue` (M4)               | `Promise.all` of booking `-3` and `PUT { venue: 'Updated Dome' }` -> both succeed, `seatsAvailable === initial - 3` and `venue` updated.      |
| 54  | Concurrent booking and event `DELETE` (M4)                       | `Promise.all([book, delete])` -> either `(201, 409 EVENT_HAS_BOOKINGS)` with booking+event intact, or `(404 NOT_FOUND, 204)` with 0 bookings. |
| 55  | Concurrent booking at exact start time using injected `Clock`    | Flip `Clock` to `startsAt` across concurrent requests -> no booking ever persisted with `bookedAt >= event.startsAt`.                         |
| 56  | Repeat tests 48–50 several times in a loop                       | Run tests 48, 49, and 50 across a `5`-iteration loop -> every round passes exact counts and invariants.                                       |
| 57  | Seat conservation invariant checked after every concurrency test | After every test 48–56, assert `sum(CONFIRMED booking.tickets) + event.seatsAvailable === initialSeats + totalSeatsAdded`.                    |

### Group H — Authentication

| #   | Test Case                                                   | Verification                                                                                                                             |
| --- | ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| 58  | No token returns `401`                                      | `POST /api/events/:id/book` without `Authorization` -> `401 UNAUTHORIZED`.                                                               |
| 59  | Invalid, expired, or revoked token returns `401`            | Bad signature, expired (`Clock`), and logged-out tokens -> `401 UNAUTHORIZED`.                                                           |
| 60  | Invalid body with no token returns `401`, not `400`         | Send `{ tickets: 0 }` with no token -> `401 UNAUTHORIZED`.                                                                               |
| 61  | Unknown event ID with no token returns `401`, not `404`     | Send `{ tickets: 2 }` to unknown UUID with no token -> `401 UNAUTHORIZED`.                                                               |
| 62  | `userId` in body is rejected & cannot book for someone else | User A sends `{ tickets: 2, userId: userB.id }` -> `400 VALIDATION_ERROR` naming `userId`, 0 bookings for User B.                        |
| 63  | Token for deleted user follows the M3 rule                  | `authenticate` passes per M3 Decision 1 (invalid body -> `400`), while valid booking hits `bookings_user_id_fkey` -> rolls back & `401`. |

### Group I — Unit Tests (Fake Repository & Fake Clock, No DB, No HTTP)

| #   | Test Case                                                                    | Verification                                                                                                                                                                                                  |
| --- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 64  | Service passes `userId` from caller, never from request body                 | Call `service.bookTickets(callerId, eventId, smuggledBodyWithUserId)` -> repo receives `userId: callerId`.                                                                                                    |
| 65  | Service uses `Clock` for started-event rule and for `bookedAt`               | Mutating `Clock` changes `bookedAt` passed into `bookingRepository.bookTickets` (used for both `startsAt > bookedAt` and `bookedAt`).                                                                         |
| 66  | Service maps each domain error correctly                                     | Fake repo rejects with `EventNotFoundError`, `EventStartedError`, `InsufficientSeatsError`, `SoldOutError`, `BookingUserNotFoundError` -> mapped `NotFoundError`, `ConflictError` codes, `UnauthorizedError`. |
| 67  | Service never calls repository when validation fails                         | Call `bookTickets` with `0`, `-1`, `1.5`, `11`, `NaN`, `Infinity`, bad `eventId`, blank `userId` -> throws before calling repo (`0` calls).                                                                   |
| 68  | Service never reads seats before updating them                               | Assert `BookingRepository` / fake repo has zero read calls prior to `bookTickets` update.                                                                                                                     |
| 69  | Repository uses a relative, conditional update on fake `PrismaClient`        | Assert `tx.event.update` called with `where: { id, seatsAvailable: { gte: n }, startsAt: { gt: bookedAt } }` and `data: { seatsAvailable: { decrement: n } }`.                                                |
| 70  | Repository runs seat update and booking insert inside one `$transaction`     | Assert `prisma.$transaction` runs once and both `tx.event.update` and `tx.booking.create` execute via the same `tx` object.                                                                                   |
| 71  | Repository rethrows every unknown error untouched                            | Mock `tx.event.update` / `tx.booking.create` rejecting with `P1001`, unrelated `P2003`, `Error('db down')` -> exact same error thrown.                                                                        |
| 72  | Repository computes `totalInPaise` from price returned by update, not a read | Assert `tx.event.findUnique` called `0` times on success and `tx.booking.create` receives `totalInPaise === updated.priceInPaise * n`.                                                                        |

### Group J — Interaction With Earlier Modules

| #   | Test Case                                                               | Verification                                                                                                                               |
| --- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| 73  | Booking reduces seats shown by `GET /api/events` and `/search` (M5)     | Create event (`10` seats), book `4` -> `GET /api/events` and `GET /api/events/search` both show `seatsAvailable: 6`.                       |
| 74  | Fully booked event appears in M5 list/search with `0` seats             | Book all remaining seats -> event still appears in `GET /api/events` and `/search` with `seatsAvailable: 0`.                               |
| 75  | Adding seats with M6 makes a sold-out event bookable again              | Sell out event (`0`), admin calls `POST /add-seats { seats: 5 }` (`200`), user books `2` -> `201`, `seatsAvailable: 3`.                    |
| 76  | M4 Test 47 (previously deferred): deleting event with bookings -> `409` | Enable M4 Test 47 in `eventsApi.test.ts`: create event, create booking, `DELETE /api/events/:id` -> `409 EVENT_HAS_BOOKINGS`, both remain. |
| 77  | After tests 76 and 36, M4 delete still allows deleting unbooked events  | Create unbooked event alongside booked event; `DELETE` unbooked event -> `204 No Content`, deleted cleanly.                                |
| 78  | M2 to M6 test suites still pass without weakened assertions             | Run full `npm --prefix backend test` and confirm all M2–M6 suites pass alongside M7 (with Test 47 enabled, zero weakened tests).           |

### Group K — Contract and Safety

| #   | Test Case                                                               | Verification                                                                                                                                                               |
| --- | ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 79  | Database failure returns generic `500` shape with no leaks              | Stub repo throwing `Error('INSERT INTO bookings password=secret')` -> `500 INTERNAL_SERVER_ERROR`, no SQL/table/stack text.                                                |
| 80  | Very large request bodies (> `100kb`) rejected before parsing           | Send `> 100kb` valid/malformed payload to `POST /api/events/:id/book` -> `413 PAYLOAD_TOO_LARGE` before JSON parse.                                                        |
| 81  | DB refuses `tickets < 1`, `total_in_paise < 0`, or invalid `status`     | Execute raw SQL `INSERT INTO bookings` directly against PostgreSQL with `tickets = 0`, `total_in_paise = -1`, `status = 'PENDING'` -> each fails DB constraint/enum error. |
| 82  | DB refuses a booking pointing to a missing event or user (foreign keys) | Execute `prisma.booking.create` / SQL `INSERT` with nonexistent `eventId` and nonexistent `userId` -> each fails PostgreSQL FK constraint (`23503`).                       |

---

## 6. Out of Scope

- **Cancellation (`POST /api/bookings/:id/cancel`) and `cancelledAt`**: deferred to M8.
- **Listing bookings (`GET /api/bookings` / `GET /api/events/:id/bookings`)**: deferred to M8.
- **Payments, seat holds / expiration timers, idempotency keys, email confirmations**: out of scope.
- **Per-user booking limits and rate limiting**: out of scope.
- **Frontend booking UI**: deferred to frontend module(s) (with double-submit guard requirements documented in Decision 4).
- **Git commits**: no commits created by the agent (`AGENTS.md`).

---

## 7. Dependencies

No new npm dependencies are required for M7 (reuses `express`, `zod`, `@prisma/client`, `prisma`, `typescript`, `jest`, `supertest`, and existing M1–M6 modules).
