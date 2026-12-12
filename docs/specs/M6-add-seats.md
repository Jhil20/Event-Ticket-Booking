# M6 Specification: Add Seats (Atomic Concurrent Capacity Increment)

## 1. Objective

Implement the admin-only seat addition endpoint (`POST /api/events/:id/add-seats`) in `backend/` on top of M1's Express + PostgreSQL/Prisma + Zod validation + unified error-handling foundation, M3's `authenticate` + `requireRole('ADMIN')` middleware, and M4/M5's `Event` model and layered repository architecture.

This module introduces:

- `POST /api/events/:id/add-seats` accepting `{ "seats": <integer> }`, restricted to `ADMIN` callers via M3's `authenticate` and `requireRole('ADMIN')` middleware.
- **Single atomic relative seat increment** in PostgreSQL (`seats_available = seats_available + n`) via `PrismaEventRepository.addSeats(...)`, never reading `seatsAvailable` first to add in application code and write back.
- A database-enforced total event capacity ceiling (`MAX_TOTAL_SEATS = 100_000`) via a PostgreSQL `CHECK` constraint (`events_seats_available_range_check`), enforced atomically inside the same `UPDATE` statement as the increment, plus a per-request maximum (`MAX_ADD_SEATS_PER_REQUEST = 10_000`).
- Pure domain errors (`EventNotFoundError`, `SeatLimitExceededError`, `EventAlreadyStartedError`) mapped cleanly through `EventsService` (depending strictly on the `EventRepository` interface and `Clock`, with zero Prisma, Express, or Zod imports) and returning M1's exact 3-field `{ statusCode, code, message }` error shape.
- Strict Zod request validation (`addSeatsSchema`) rejecting non-integers, non-positive values, booleans, strings, `null`, arrays, objects, huge/non-finite numbers, and unknown fields without echoing raw input values.

Following `AGENTS.md`, M6 follows strict TDD (all failing tests demonstrated first before implementing production code), introduces **no** new npm dependencies, leaves `.env` / `.env.test` untouched, and creates **no** git commits.

> [!NOTE]
> **Current Repository Baseline (M5 Status Check)**
> On the current `master` branch (`a9d1b22`), `docs/specs/M5-listing-and-search.md`, `backend/src/events/eventQueryBuilder.ts`, `backend/src/events/eventQueryService.ts`, and `EventQueryRepository` are present, while M5's HTTP layer (`EventQueryController`, `eventQuerySchemas.ts`, `validateQuery`, `PrismaEventRepository.find`, `GET /api/events`, `GET /api/events/search`, and `@@index([startsAt])`) is not yet wired into `backend/src/`. Tests **51**, **52**, and **54** in Group H assume M5's `GET /api/events`, `GET /api/events/search`, and M5 HTTP test suite are present before final M6 end-to-end verification.

---

## 2. Requirements

### R1. Atomic Relative Update & Lost-Update Prevention (Link to M4 Seat Rule)

Every call to `POST /api/events/:id/add-seats` MUST apply the seat increase using **one atomic relative database statement**:

```sql
UPDATE events
SET seats_available = seats_available + $1,
    updated_at = $2
WHERE id = $3 AND starts_at > $4
RETURNING ...
```

The implementation MUST **never** read `seatsAvailable`, compute `current + seats` in Node.js application code, and write the computed total back.

#### Why Read-Modify-Write Loses Updates Under Concurrency (and How It Connects to M4's Seat Rule)

In M4 (`R2. Fixed Seat Rule`), `PUT /api/events/:id` was deliberately forbidden from accepting `seatsAvailable` because sending an absolute seat count copied from an earlier read silently overwrites concurrent seat changes—a **lost update** that leads to overselling.

Performing a read-then-compute-then-write inside `add-seats` (`SELECT seats_available` -> `newSeats = current + n` in JavaScript -> `UPDATE events SET seats_available = newSeats`) recreates the **exact same lost-update defect inside the backend**:

1. **Lost addition between two admins**: Suppose an event has `100` seats. Admin A sends `+20` and Admin B sends `+30` concurrently. Both requests read `100` before either writes. Request A computes `100 + 20 = 120` and writes `120`. Request B computes `100 + 30 = 130` and writes `130`. Request A's `+20` is silently overwritten, leaving `130` seats instead of `150`.
2. **Resurrecting sold seats against M4/M7 decrements (overselling risk)**: Suppose an event has `10` seats. An admin sends `add-seats` (`+50`). The handler reads `10`. Before its `UPDATE` runs, a customer books `4` seats using M4/M7's relative decrement (`seats_available = seats_available - 4`), leaving `6` seats in PostgreSQL. When `add-seats` writes back its computed absolute value `10 + 50 = 60`, it erases the `4` booked seats and exposes `60` seats instead of `56`—making it possible to sell `4` more tickets than physical capacity.
3. **Row locks on writes alone cannot fix stale application math**: Even if the `UPDATE` acquires a row lock when writing, the value `10 + 50` computed in Node.js was already stale the moment PostgreSQL released the `SELECT` snapshot.

By issuing one relative `seats_available = seats_available + $n` statement, PostgreSQL acquires an exclusive row lock at the moment of update, reads the latest committed row version under that lock, adds `$n` inside the database engine, evaluates the capacity `CHECK` constraint atomically, and commits. Concurrent additions (`+5`, `+1`), concurrent bookings (`-4`), and concurrent metadata edits via M4 `PUT /api/events/:id` (which never touches `seats_available`) commute cleanly without losing a single seat.

---

### R2. Capacity Cap, Constants & Error Mapping

Define shared capacity constants in `backend/src/events/eventSchemas.ts`:

- `MAX_TOTAL_SEATS = MAX_SEATS_AVAILABLE` (`100_000`): maximum total `seatsAvailable` any event may ever hold in PostgreSQL (consistent with M4's initial creation bound `1..100_000` and safely inside 32-bit PostgreSQL `INTEGER`).
- `MAX_ADD_SEATS_PER_REQUEST = 10_000`: maximum seats that may be added in a single `POST /api/events/:id/add-seats` request. Because `MAX_TOTAL_SEATS + MAX_ADD_SEATS_PER_REQUEST = 110_000 << 2_147_483_647`, `seats_available + seats` can never trigger a 32-bit PostgreSQL integer overflow error before the `CHECK` constraint executes.

#### Database Capacity Constraint

Add a migration (`add_events_seats_range_check`) to `backend/prisma/migrations/` and apply it to both `ticket_booking` and `ticket_booking_test`:

```sql
ALTER TABLE "events"
ADD CONSTRAINT "events_seats_available_range_check"
CHECK ("seats_available" >= 0 AND "seats_available" <= 100000);
```

- Document this constraint in a comment on `model Event` in `backend/prisma/schema.prisma` (Prisma 6 schema syntax has no native `@check` attribute; custom migration SQL is standard and causes zero Prisma drift).
- The `CHECK` constraint runs atomically inside the single `UPDATE` statement against the post-increment value `seats_available + seats`. If `seats_available + seats > 100000`, PostgreSQL aborts the statement (`SQLSTATE 23514`, surfaced by Prisma 6 as `PrismaClientUnknownRequestError` referencing `code: "23514"` and `events_seats_available_range_check`, or `PrismaClientKnownRequestError` `P2004`), leaving `seats_available` and `updated_at` completely unchanged.

#### Error Code Chosen for Cap Exceeded

- **HTTP `409 Conflict`**, `code: 'SEAT_LIMIT_EXCEEDED'`, `message: 'Adding seats would exceed the maximum seat capacity'`.
- Chosen over `400` because `{ "seats": 50 }` is structurally and syntactically valid in isolation and conflicts solely with the event's current persisted seat state (matching M4's `409 EVENT_ALREADY_STARTED` and `409 EVENT_CODE_EXISTS`).
- **Non-leakage guarantee**: The `409 SEAT_LIMIT_EXCEEDED` response MUST NOT disclose the event's current `seatsAvailable`, remaining seat headroom, requested `seats`, PostgreSQL constraint name (`events_seats_available_range_check`), SQL text, or stack trace.

---

### R3. Precise Validation & Business Rules

#### 1. Path Parameter `:id`

- Reuses M4's `eventIdParamSchema` (`z.strictObject({ id: z.uuid({ error: 'Invalid event ID format' }) })`) via `validateParams(eventIdParamSchema)`.
- Malformed `:id` returns `400 VALIDATION_ERROR` (`"id: Invalid event ID format"`) without echoing the raw ID value.

#### 2. Request Body (`addSeatsSchema`)

Defined in `backend/src/events/eventSchemas.ts` using `z.strictObject(..., { error: strictObjectError })`:

- **`seats`** (required):
  - Must be a JSON `number` (`typeof val === 'number'`, finite).
  - Must be a whole integer (`Number.isSafeInteger(val)` / `.int()`).
  - Minimum: **`1`** (`.min(1)`).
  - Maximum: **`MAX_ADD_SEATS_PER_REQUEST`** (`10_000`, `.max(MAX_ADD_SEATS_PER_REQUEST)`).
  - Explicitly rejected with `400 VALIDATION_ERROR`:
    - Missing `seats` (`{}`)
    - `0` or negative integers (`-1`, `-50`) — reducing seats is strictly out of scope
    - Decimals (`1.5`, `50.25`)
    - Strings (`"50"`, `" 50 "`, `""`)
    - `null`, booleans (`true`, `false`), arrays (`[50]`), objects (`{ "count": 50 }`)
    - Values `> 10_000`, including huge numbers (`1e21`, `Number.MAX_SAFE_INTEGER`) and JSON-parsed `Infinity` (`1e309` in V8 `JSON.parse`)
- **Unknown fields**:
  - `z.strictObject` rejects any property other than `seats` (including `id`, `eventId`, `seatsAvailable`, `createdAt`, `updatedAt`, etc.) with `400 VALIDATION_ERROR` naming the unrecognized key(s).
- **Non-object / empty / malformed bodies**:
  - Empty HTTP body (zero bytes), root array (`[50]`), or primitive JSON (`50`, `null`, `"50"`) -> `400 VALIDATION_ERROR` (`"Request body must be a JSON object"`).
  - Syntactically malformed JSON (including unquoted `Infinity` or `NaN` tokens) -> `400 INVALID_JSON` (`"Invalid JSON payload"`).
  - Oversized payloads (> `100kb`, M1's `express.json({ limit: '100kb' })`) -> `413 PAYLOAD_TOO_LARGE` before JSON parsing.
- **Non-echoing validation errors**:
  - Every `400 VALIDATION_ERROR` message names the failing field (`seats`, `id`, or unrecognized key name) and MUST NEVER echo raw user-supplied values back.

#### 3. Event State Rules (Sold-Out & Already-Started)

- **Sold-out events (`seatsAvailable === 0`)**: **Allowed**. Restocking sold-out events is the primary purpose of `add-seats`; `0 + seats` succeeds as long as `seats <= 100_000` and makes the event bookable again (`seatsAvailable > 0`).
- **Already-started or finished events (`startsAt <= clock.now()`)**: **Forbidden** (`409 EVENT_ALREADY_STARTED`, `"Cannot add seats to an event that has already started"`). Consistent with M4 Decision 5 (`PUT` locked at `startsAt <= clock.now()`) and M5 R2 (events with `startsAt <= clock.now()` are hidden from listing and search).

---

### R4. Route Registration & Exact Order of Checks

#### Route Naming and Precedence (`backend/src/routes/eventRoutes.ts`)

Mount `POST /:id/add-seats` in `createEventsRouter`:

```ts
// M5 static GET routes registered first so /search is never captured by /:id
router.get('/', requireAuth, validateQuery(listEventsQuerySchema), queryController.list);
router.get('/search', requireAuth, validateQuery(eventSearchQuerySchema), queryController.search);

// M4 + M6 admin mutation routes
router.post('/', requireAuth, requireAdmin, validateBody(createEventSchema), controller.create);
router.put(
  '/:id',
  requireAuth,
  requireAdmin,
  validateParams(eventIdParamSchema),
  validateBody(updateEventSchema),
  controller.update,
);
router.post(
  '/:id/add-seats',
  requireAuth,
  requireAdmin,
  validateParams(eventIdParamSchema),
  validateBody(addSeatsSchema),
  controller.addSeats,
);
router.delete(
  '/:id',
  requireAuth,
  requireAdmin,
  validateParams(eventIdParamSchema),
  controller.delete,
);
```

- Why it cannot be confused with M4 or M5 routes:
  - `POST /:id/add-seats` has two sub-segments (`/:id` + literal `/add-seats`) and HTTP method `POST`, whereas M4 uses `POST /`, `PUT /:id`, `DELETE /:id` and M5 uses `GET /` and `GET /search`.
  - Unsupported methods on `add-seats` (`GET /api/events/:id/add-seats`, `PUT /api/events/:id/add-seats`, `DELETE /api/events/:id/add-seats`) or `POST /api/events/add-seats` fall through to `notFoundHandler` (`404 NOT_FOUND`).
  - `POST /api/events/search` continues returning `404 NOT_FOUND` (M5).

#### Exact Order of Checks

Every request to `POST /api/events/:id/add-seats` executes stages strictly in this order (failing fast at the earliest failing stage):

1. **Transport / Body Framing (`express.json({ limit: '100kb' })`)**: Payload > `100kb` -> `413 PAYLOAD_TOO_LARGE`; malformed JSON -> `400 INVALID_JSON`.
2. **Authentication (`authenticate(tokenVerifier, tokenRevocationStore)`)**: Missing, malformed, invalid, expired, or revoked Bearer token -> `401 UNAUTHORIZED` (`Unauthorized`).
3. **Role Authorization (`requireRole('ADMIN')`)**: Valid `USER` token -> `403 FORBIDDEN` (`Forbidden`), before ID validation, body validation, or DB access. A `USER` sending an invalid body or hitting an unknown/malformed `:id` always receives `403`, never `400` or `404`.
4. **ID Format (`validateParams(eventIdParamSchema)`)**: Non-UUID `:id` -> `400 VALIDATION_ERROR` (`id: Invalid event ID format`).
5. **Body Validation (`validateBody(addSeatsSchema)` + `EventsService.addSeats` guard)**: Missing/invalid/non-integer/out-of-range `seats`, array/empty body, or unknown fields -> `400 VALIDATION_ERROR` before calling the repository.
6. **Existence (`EventNotFoundError` -> `404 NOT_FOUND`)**: Non-existent event `:id` -> `404 NOT_FOUND` (`Event not found`).
7. **Domain Rules (`409 Conflict`)**:
   - Event already started/finished (`startsAt <= clock.now()`) -> `409 EVENT_ALREADY_STARTED`.
   - Total capacity cap exceeded (`seats_available + seats > 100_000`) -> `409 SEAT_LIMIT_EXCEEDED`.

---

### R5. Layered Architecture (`EventRepository`, `EventsService`, `EventsController`)

All layers strictly prohibit `any` (`AGENTS.md`):

1. **Pure Domain Errors (`backend/src/errors/domainErrors.ts`)**:
   - Keep `DuplicateEventCodeError`.
   - Add pure domain errors (extending `Error`, carrying no HTTP status codes or Prisma references):
     - `EventNotFoundError` (`message = 'Event not found'`, optional `eventId?: string`)
     - `SeatLimitExceededError` (`message = 'Adding seats would exceed the maximum seat capacity'`, optional `eventId?: string`)
     - `EventAlreadyStartedError` (`message = 'Cannot add seats to an event that has already started'`, optional `eventId?: string`)

2. **`EventRepository` Interface (`backend/src/repositories/eventRepository.ts`)**:
   - Add `addSeats` directly to `EventRepository`:
     ```ts
     export interface EventRepository {
       create(input: CreateEventRepositoryInput): Promise<EventRecord>;
       findById(id: string): Promise<EventRecord | null>;
       update(id: string, input: UpdateEventRepositoryInput): Promise<EventRecord | null>;
       delete(id: string): Promise<boolean>;
       addSeats(id: string, seats: number, startsAfter: Date): Promise<EventRecord>;
     }
     ```
   - `PrismaEventRepository.addSeats(id: string, seats: number, startsAfter: Date): Promise<EventRecord>`:
     - Defensive invariant check: if `!Number.isSafeInteger(seats) || seats < 1`, throws `new Error('seats increment must be a positive safe integer')` (preventing negative increments from ever reaching SQL).
     - Calls **one** write statement with **zero read before it**:
       ```ts
       const updated = await this.prisma.event.update({
         where: {
           id,
           startsAt: { gt: startsAfter },
         },
         data: {
           seatsAvailable: {
             increment: seats,
           },
         },
       });
       return toEventRecord(updated);
       ```
     - Returns the `EventRecord` directly from `prisma.event.update` (`UPDATE ... RETURNING *`) with **no second read** on success.
     - Error handling in `catch`:
       - If Prisma `P2004` (`PrismaClientKnownRequestError`) referencing `events_seats_available_range_check` -> throws `new SeatLimitExceededError(id)` (no read before or after).
       - If Prisma `P2025` (no row matched `{ id, startsAt: { gt: startsAfter } }`) -> disambiguates missing vs already-started via `prisma.event.findUnique({ where: { id }, select: { id: true } })`:
         - If row exists -> throws `new EventAlreadyStartedError(id)`.
         - If row is `null` -> throws `new EventNotFoundError(id)`.
       - Every other error (`P1001`, unrelated `P2004`, generic `Error`, etc.) is rethrown **untouched**.

3. **`EventsService` (`backend/src/events/eventsService.ts`)**:
   - Continues depending **strictly on `EventRepository` and `Clock`** (zero Prisma, Express, or Zod imports).
   - Add `addSeats(id: string, seats: number): Promise<EventRecord>`:
     - Defensive rule validation **before** calling `eventRepository`:
       - Non-empty string `id` (`id.trim().length > 0`), else throws `new ValidationError('id: Invalid event ID format')`.
       - `Number.isSafeInteger(seats) && seats >= 1 && seats <= MAX_ADD_SEATS_PER_REQUEST`, else throws `new ValidationError(\`seats: seats must be a whole number between 1 and ${MAX_ADD_SEATS_PER_REQUEST}\`)`.
     - Never calls `findById` or reads current seats before updating.
     - Calls `await this.eventRepository.addSeats(id, seats, this.clock.now())` once inside a `try/catch`:
       - `EventNotFoundError` -> throws `new NotFoundError('Event not found')` (`404 NOT_FOUND`)
       - `SeatLimitExceededError` -> throws `new ConflictError('Adding seats would exceed the maximum seat capacity', 'SEAT_LIMIT_EXCEEDED')` (`409 SEAT_LIMIT_EXCEEDED`)
       - `EventAlreadyStartedError` -> throws `new ConflictError('Cannot add seats to an event that has already started', 'EVENT_ALREADY_STARTED')` (`409 EVENT_ALREADY_STARTED`)
       - Rethrows any other error untouched.

4. **Fallback Error Mapping (`backend/src/middleware/errorHandler.ts`)**:
   - Existing `AppError` (`ValidationError`, `UnauthorizedError`, `ForbiddenError`, `NotFoundError`, `ConflictError`), `INVALID_JSON`, `PAYLOAD_TOO_LARGE`, and generic `500 INTERNAL_SERVER_ERROR` rules remain intact.
   - Optionally add defensive fallback branches in `errorHandler.ts` mapping `EventNotFoundError` -> `404 NOT_FOUND`, `SeatLimitExceededError` -> `409 SEAT_LIMIT_EXCEEDED`, and `EventAlreadyStartedError` -> `409 EVENT_ALREADY_STARTED` if ever thrown outside `EventsService`, without exposing internal details.

5. **`EventsController` (`backend/src/controllers/eventsController.ts`)**:
   - Add `addSeats = async (req: Request, res: Response): Promise<void>`:
     - Reads `:id` via `getParamId(req)` (never from `req.body`) and `const { seats } = req.body as AddSeatsBody`.
     - Calls `const updated = await this.eventsService.addSeats(getParamId(req), seats)`.
     - Responds with HTTP `200 OK` and `{ event: serializeEvent(updated) }` (the exact 10-field `SerializedEvent` contract from M4, reflecting the committed database `seatsAvailable` and `updatedAt`).

6. **Planned Non-Weakening Conformance Update to M4 Test Fixtures**:
   - Because `EventRepository` gains the required method `addSeats`, two M4 test files that construct inline object literals typed as `: EventRepository` (`backend/tests/eventsService.test.ts` line 39 and `backend/tests/eventsApi.test.ts` line 983) need a mechanical stub `addSeats` method added to satisfy strict TypeScript compilation, with **zero** changes to any M4 test assertions or behavior (mirroring M5's planned fixture conformance note).

---

### R6. HTTP API Contract (`POST /api/events/:id/add-seats`)

Requires `Authorization: Bearer <admin-jwt>`.

- **Request**:

  ```http
  POST /api/events/8a4f2c10-6b3e-4d1a-9f5c-1234567890ab/add-seats HTTP/1.1
  Authorization: Bearer <valid-admin-jwt>
  Content-Type: application/json

  {
    "seats": 50
  }
  ```

- **Status `200 OK` — Seats added (example starting from `0` sold-out seats or `100` seats)**:

  ```json
  {
    "event": {
      "id": "8a4f2c10-6b3e-4d1a-9f5c-1234567890ab",
      "code": "SUMMER-FEST-2027",
      "name": "Summer Music Festival",
      "venue": "NSCI Dome, Mumbai",
      "category": "concert",
      "startsAt": "2027-06-15T18:00:00.000Z",
      "priceInPaise": 250000,
      "seatsAvailable": 50,
      "createdAt": "2026-12-12T10:00:00.000Z",
      "updatedAt": "2026-12-12T12:45:00.000Z"
    }
  }
  ```

- **Status `400 Bad Request` — Validation failure** (malformed `:id`, missing `seats`, `0`, negative, decimal, string `"50"`, `null`, boolean, array, object, `> 10_000`, `1e21`, `1e309`, empty/array body, or unknown field like `eventId`/`id`/`seatsAvailable`):

  ```json
  {
    "statusCode": 400,
    "code": "VALIDATION_ERROR",
    "message": "seats: seats must be a whole number between 1 and 10000"
  }
  ```

- **Status `400 Bad Request` — Malformed JSON payload** (including invalid JSON syntax or unquoted `NaN`/`Infinity`):

  ```json
  {
    "statusCode": 400,
    "code": "INVALID_JSON",
    "message": "Invalid JSON payload"
  }
  ```

- **Status `401 Unauthorized` — Missing, malformed, invalid, expired, or logged-out Bearer token**:

  ```json
  {
    "statusCode": 401,
    "code": "UNAUTHORIZED",
    "message": "Unauthorized"
  }
  ```

- **Status `403 Forbidden` — Authenticated `USER` (non-`ADMIN`)**:

  ```json
  {
    "statusCode": 403,
    "code": "FORBIDDEN",
    "message": "Forbidden"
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

- **Status `409 Conflict` — Capacity cap (`100_000`) would be exceeded**:

  ```json
  {
    "statusCode": 409,
    "code": "SEAT_LIMIT_EXCEEDED",
    "message": "Adding seats would exceed the maximum seat capacity"
  }
  ```

- **Status `409 Conflict` — Event has already started or finished (`startsAt <= clock.now()`)**:

  ```json
  {
    "statusCode": 409,
    "code": "EVENT_ALREADY_STARTED",
    "message": "Cannot add seats to an event that has already started"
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

---

## 3. Design Decisions, Trade-offs & Recommendations

### Decision 1: May Seats Be Added to an Event That Has Already Started or Finished?

- **Options & Trade-offs**:
  - **Option A — Reject adding seats once `startsAt <= clock.now()` with `409 EVENT_ALREADY_STARTED`**:
    - _Pros_: Keeps the lifecycle rule consistent across M4 (`PUT` rejects `startsAt <= clock.now()` with `409 EVENT_ALREADY_STARTED`), M5 (`GET /api/events` and `/search` hide `startsAt <= clock.now()`), and M6. Because the `Event` model has no `endsAt` column, the backend cannot distinguish an event that started 10 minutes ago from one that finished a year ago; blocking `startsAt <= clock.now()` prevents adding phantom unbookable seats to past events that customers cannot even list or search.
    - _Cons_: Prevents adding last-minute walk-up seats to an ongoing multi-hour event after `startsAt` has passed, and requires checking `startsAt > startsAfter` in the repository `update` `where` clause (with a fallback lookup only on `P2025` to tell `404` apart from `409 EVENT_ALREADY_STARTED`).
  - **Option B — Allow adding seats to any existing event regardless of `startsAt`**:
    - _Pros_: Supports walk-up capacity releases during an ongoing event and keeps `addSeats(id, seats)` slightly simpler (only `where: { id }`, no `Clock` passed to repository).
    - _Cons_: Allows adding seats to events that ended months ago and contradicts M4/M5's `startsAt > clock.now()` boundary.
- **Recommendation**: **Option A — Reject adding seats once `startsAt <= clock.now()` (`409 EVENT_ALREADY_STARTED`)**, checked inside the atomic `update` predicate `startsAt: { gt: startsAfter }` using the injected `Clock`.

### Decision 2: May Seats Be Added to a Sold-Out Event?

- **Options & Trade-offs**:
  - **Option A — Allow adding seats when `seatsAvailable === 0`**:
    - _Pros_: Restocking a sold-out event (e.g., releasing extra balcony/standing inventory) is the primary use case for `add-seats`, and directly complements M5 Decision 4 (which keeps sold-out upcoming events visible so they return to bookable state once seats are added).
    - _Cons_: None; `0 + n` obeys the exact same `[0, 100_000]` bounds as any other starting seat count.
  - **Option B — Forbid adding seats when `seatsAvailable === 0`**:
    - _Pros_: Forces admins to create a duplicate event when an event sells out.
    - _Cons_: Breaks the core business workflow of releasing more seats for a sold-out event.
- **Recommendation**: **Option A — Allow adding seats to sold-out (`seatsAvailable === 0`) events.**

### Decision 3: Does the Response Return the Whole Event or Only the New Seat Count?

- **Options & Trade-offs**:
  - **Option A — Return `200 OK` with `{ event: SerializedEvent }` (full 10-field admin event contract with DB-committed `seatsAvailable` and `updatedAt`)**:
    - _Pros_: Matches M4's `{ event: SerializedEvent }` envelope on `POST /api/events` and `PUT /api/events/:id`, returns the latest committed `seatsAvailable` (including concurrent bookings) and `updatedAt` in one response without an extra `GET`, and requires zero client state merging.
    - _Cons_: Slightly larger JSON payload (~250 bytes) than `{ seatsAvailable }`.
  - **Option B — Return only `{ seatsAvailable: number }` (or `{ id, seatsAvailable }`)**:
    - _Pros_: Minimal payload.
    - _Cons_: Inconsistent with M4's `{ event }` envelope and omits `updatedAt` and any concurrent metadata changes (`venue`, `priceInPaise`).
- **Recommendation**: **Option A — Return `{ event: SerializedEvent }` containing the full event with the committed DB seat count.**

### Decision 4: How to Apply the Capacity Cap Atomically?

- **Options & Trade-offs**:
  - **Option A — PostgreSQL `CHECK` constraint (`CHECK (seats_available >= 0 AND seats_available <= 100000)`) + single `prisma.event.update` relative increment (`{ seatsAvailable: { increment: seats } }`)**:
    - _Pros_:
      1. **Database-wide safety invariant**: PostgreSQL guarantees `0 <= seats_available <= 100000` for every writer (`add-seats`, `decrementSeats`, future M8 cancellations, or manual SQL), not just one endpoint.
      2. **Zero pre-read & zero post-read on success or cap failure**: `prisma.event.update` executes one atomic SQL `UPDATE ... SET seats_available = seats_available + $1 ... RETURNING *`. PostgreSQL evaluates the `CHECK` constraint under the row lock inside that same statement (`P2004` / `23514`), never touching `findUnique` before or after on valid or cap-exceeded requests.
      3. **Clean typed Prisma unit testability**: `prisma.event.update` directly receives `{ seatsAvailable: { increment: seats } }` and returns the updated row natively (no raw SQL string building, no manual snake-case mapping, automatic `@updatedAt`).
    - _Cons_:
      1. Changing the `100,000` cap later requires a SQL migration (`ALTER TABLE events DROP/ADD CONSTRAINT`), and Prisma 6 schema syntax requires writing the `CHECK` constraint in custom migration SQL rather than a model directive.
      2. When `startsAt: { gt: startsAfter }` is also in `where` and `P2025` occurs (missing OR already started), one fallback `findUnique` after `update` failure is needed to distinguish `404` from `409 EVENT_ALREADY_STARTED`. (Even if deleted concurrently during that fallback, returning `404` is accurate.)
  - **Option B — Conditional atomic `UPDATE` (`WHERE id = $1 AND starts_at > $2 AND seats_available + $3 <= $4`) via single-statement CTE (`prisma.$queryRaw`) without a `CHECK` constraint**:
    - _Pros_: Parameterizes the `100,000` cap in application code (no migration needed if the cap changes) and can disambiguate `not found` vs `already started` vs `limit exceeded` in a single CTE statement without a second round-trip. _(Note: using Prisma `updateMany` instead of `$queryRaw` avoids raw SQL, but only returns `{ count }`, forcing both a second read on success to fetch the event and a racy follow-up read on `count === 0`.)_
    - _Cons_: Relies on `$queryRaw` SQL rather than typed `prisma.event.update({ data: { seatsAvailable: { increment } } })`, requires manual column mapping and manual `updated_at` assignment (bypassing `@updatedAt`), and does not guard against other future writers exceeding `100,000` in PostgreSQL.
- **Recommendation**: **Option A — Database `CHECK` constraint (`events_seats_available_range_check`: `0 <= seats_available <= 100000`) + single `prisma.event.update` relative `{ increment }`.**

### Decision 5: Is "Add Seats" Increase-Only, and How Does the Spec Stop Capacity Reduction?

- **Choice**: `add-seats` is strictly an **increase-only** operation (`seats >= 1`). Reducing capacity is completely out of scope.
- **Multi-layer enforcement**:
  1. **Zod schema (`addSeatsSchema`)**: `.int().min(1).max(MAX_ADD_SEATS_PER_REQUEST)` rejects `0`, negative numbers, and decimals with `400 VALIDATION_ERROR`.
  2. **Service (`EventsService.addSeats`)**: Defensive `Number.isSafeInteger(seats) && seats >= 1 && seats <= MAX_ADD_SEATS_PER_REQUEST` throws `ValidationError` before calling `EventRepository`.
  3. **Repository (`PrismaEventRepository.addSeats`)**: Defensive `seats >= 1` guard plus Prisma `{ increment: seats }` guarantees only positive additions occur; M4's `PUT /api/events/:id` continues rejecting `seatsAvailable`.
- **Alternative**: Accept signed integer deltas (`delta != 0`) or a `seatsAvailable` setter on `PUT`. Rejected because M4 R2 forbids absolute `seatsAvailable` updates and decreasing capacity below existing sold tickets requires separate refund/capacity rules out of scope here.

### Decision 6: Order of Checks

- **Choice**: Explicitly enforce **`express.json` framing (`413` / `400`) -> `authenticate` (`401`) -> `requireRole('ADMIN')` (`403`) -> `validateParams` `:id` format (`400`) -> `validateBody` + service input bounds (`400`) -> Event existence (`404`) -> Business rules (`409 EVENT_ALREADY_STARTED`, `409 SEAT_LIMIT_EXCEEDED`)**.
- **Why**: Prevents unauthenticated or `USER` callers from probing event existence (`404`), `:id` format, or body validation schemas (`400`), and blocks invalid payloads before hitting PostgreSQL.
- **Alternative**: Validate `:id` or body before `authenticate` / `requireRole`. Rejected because it leaks schema/UUID rules to unauthorized callers and diverges from M4/M5's security boundary.

### Decision 7: Route Naming and Registration

- **Choice**: Register `POST /:id/add-seats` inside `createEventsRouter` (`backend/src/routes/eventRoutes.ts`), keeping M5 static `GET /` and `GET /search` routes registered first, M4 `POST /`, `PUT /:id`, `DELETE /:id` intact, and mounting `POST /:id/add-seats` with explicit `validateParams(eventIdParamSchema)` + `validateBody(addSeatsSchema)`.
- **Why**: Keeps all `/api/events` precedence visible in one router file, guarantees `/api/events/search` is never parsed as `:id`, and avoids any collision with M4 (`PUT /:id`, `DELETE /:id`, `POST /`) or M5 (`GET /`, `GET /search`) routes.
- **Alternative**: Expose `PATCH /api/events/:id/seats` or a separate top-level `/api/seats` router. Rejected because the contract specifies `POST /api/events/:id/add-seats` and keeping all `/api/events` routes in `eventRoutes.ts` makes route ordering explicit.

---

## 4. Acceptance Criteria

1. `POST /api/events/:id/add-seats` is protected by M3's `authenticate` + `requireRole('ADMIN')` and strictly follows the check order: framing (`413`/`400`) -> auth (`401`) -> role (`403`) -> `:id` UUID format (`400`) -> body validation (`400`) -> existence (`404`) -> business rules (`409`).
2. `PrismaEventRepository.addSeats` executes one atomic relative Prisma `update` (`{ seatsAvailable: { increment: seats } }`) with zero pre-read and zero post-read on success, enforcing `0 <= seats_available <= 100000` via PostgreSQL `CHECK` constraint (`events_seats_available_range_check`), and returning the updated row directly from `update`.
3. Concurrent `add-seats` calls, concurrent `add-seats` + `decrementSeats`, concurrent `add-seats` near the `100_000` cap, and concurrent `add-seats` + `PUT` venue updates preserve exact seat counts with zero lost updates and never exceed `100_000`.
4. `addSeatsSchema` strictly allows whole integers `1..10_000` and rejects `0`, negatives, decimals, strings, `null`, booleans, arrays, objects, `> 10_000`, `1e21`, `1e309`, empty/array bodies, and unknown fields with non-echoing `400 VALIDATION_ERROR`.
5. `EventsService` depends solely on the `EventRepository` interface and `Clock`, validates inputs before calling the repository, never reads current seats before updating, and maps `EventNotFoundError` (`404 NOT_FOUND`), `SeatLimitExceededError` (`409 SEAT_LIMIT_EXCEEDED`), and `EventAlreadyStartedError` (`409 EVENT_ALREADY_STARTED`).
6. Responses return `{ event: SerializedEvent }` (`200 OK`) with exact 10-field contract and DB-committed `seatsAvailable`; all error responses use `{ statusCode, code, message }` without leaking current DB seat counts, constraint names, SQL, or stack traces.
7. Failing tests for all cases below are demonstrated first (TDD Red), followed by passing `typecheck`, `build`, `lint`, backend/frontend `test`, and root `format:check` with zero `any`, zero edits to `.env`/`.env.test`, and no git commits.

---

## 5. Test Plan & Required Test Cases

All test cases below MUST be written failing first (TDD Red) before implementing M6 production code:

### Group A — Success (`200 OK`)

| #   | Test Case                                                        | Verification                                                                                                                        |
| --- | ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `ADMIN` adds 50 seats and gets `200` with the updated event      | `POST /api/events/:id/add-seats` with `{ seats: 50 }` and `ADMIN` JWT -> `200`, `{ event }` with `seatsAvailable === initial + 50`. |
| 2   | Stored `seatsAvailable` increased by exactly 50                  | Query `prisma.event.findUnique({ where: { id } })`; assert persisted `seatsAvailable === initial + 50`.                             |
| 3   | Adding to a sold-out event (`0` seats) works & makes it bookable | Decrement event to `0` seats, call `add-seats` with `{ seats: 25 }` -> `200`, response & DB `seatsAvailable === 25`.                |
| 4   | Adding the minimum (`1`) works                                   | Send `{ seats: 1 }` -> `200`, `seatsAvailable === initial + 1`.                                                                     |
| 5   | Adding the per-request maximum (`10_000`) works                  | Send `{ seats: 10000 }` on event with `100` seats -> `200`, `seatsAvailable === 10100`.                                             |
| 6   | Other event fields are unchanged                                 | Assert `id`, `code`, `name`, `venue`, `category`, `startsAt`, `priceInPaise`, and `createdAt` equal initial values byte-for-byte.   |
| 7   | `updatedAt` changes                                              | Wait briefly between `POST /api/events` and `add-seats`; assert `new Date(after.updatedAt) > new Date(before.updatedAt)`.           |
| 8   | Adding seats to one event never changes another event            | Create Event A and Event B; add seats to Event A -> Event B row (`seatsAvailable`, `updatedAt`, metadata) is identical in DB.       |
| 9   | Response shows the database value, not a computed request value  | After creating with `100` and decrementing directly in DB/repo by `7` (`93`), add `10` -> response & DB equal `103` (not `110`).    |
| 10  | Two sequential calls (`10`, then `20`) add `30` in total         | Call `{ seats: 10 }` then `{ seats: 20 }` -> first returns `initial + 10`, second returns `initial + 30`, DB equals `initial + 30`. |

### Group B — Validation (Each Returns `400`, Seat Count Unchanged)

| #   | Test Case                                                         | Verification                                                                                                                                                        |
| --- | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 11  | `seats` missing                                                   | Send `{}` -> `400 VALIDATION_ERROR`, DB `seatsAvailable` unchanged.                                                                                                 |
| 12  | `seats` is `0`                                                    | Send `{ seats: 0 }` -> `400 VALIDATION_ERROR`, DB unchanged.                                                                                                        |
| 13  | `seats` negative                                                  | Send `{ seats: -1 }` and `{ seats: -50 }` -> `400 VALIDATION_ERROR`, DB unchanged.                                                                                  |
| 14  | `seats` decimal                                                   | Send `{ seats: 1.5 }` and `{ seats: 50.01 }` -> `400 VALIDATION_ERROR`, DB unchanged.                                                                               |
| 15  | `seats` as a string                                               | Send `{ seats: "50" }` and `{ seats: " 50 " }` -> `400 VALIDATION_ERROR`, DB unchanged.                                                                             |
| 16  | `seats` `null`, boolean, array, or object                         | Send `null`, `true`, `false`, `[50]`, `{ count: 50 }` for `seats` -> `400 VALIDATION_ERROR`, DB unchanged.                                                          |
| 17  | `seats` above per-request maximum (`10_000`)                      | Send `{ seats: 10001 }` -> `400 VALIDATION_ERROR`, DB unchanged.                                                                                                    |
| 18  | `seats` as huge number (`1e21`) and Infinity-like values          | Send `{ seats: 1e21 }`, `{ seats: 9007199254740991 }`, raw `'{"seats":1e309}'` -> `400 VALIDATION_ERROR`; raw `'{"seats":Infinity}'` / `NaN` -> `400 INVALID_JSON`. |
| 19  | Empty body, malformed JSON, and array body                        | Zero-byte empty body & `{}` -> `400 VALIDATION_ERROR`; root array `[50]` -> `400 VALIDATION_ERROR`; malformed `'{bad'` -> `400 INVALID_JSON`; DB unchanged.         |
| 20  | Unknown fields rejected (`eventId`, `id`, `seatsAvailable`, etc.) | Send `{ seats: 10, eventId: otherId }`, `{ seats: 10, id: otherId }`, `{ seats: 10, seatsAvailable: 500 }`, `{ seats: 10, extra: 1 }` -> `400 VALIDATION_ERROR`.    |
| 21  | `400` lists failing field and does not echo raw input back        | Send invalid string sentinel `"RAW_SENTINEL_999"` and unknown key `secretKey` -> `message` names failing field (`seats`/`secretKey`), contains no raw sentinel.     |

### Group C — Event Lookup

| #   | Test Case                                             | Verification                                                                                                                         |
| --- | ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| 22  | Unknown event ID returns `404`, nothing is created    | `POST /api/events/<unknown-uuid>/add-seats` with `{ seats: 50 }` -> `404 NOT_FOUND`, `prisma.event.count()` unchanged (`0` created). |
| 23  | Malformed ID follows M4 rule (`400 VALIDATION_ERROR`) | `POST /api/events/BAD_RAW_ID_XYZ/add-seats` -> `400 VALIDATION_ERROR` naming `id` without echoing `"BAD_RAW_ID_XYZ"`.                |
| 24  | Event deleted earlier returns `404`                   | Create event, `DELETE /api/events/:id` (`204`), then `POST /api/events/:id/add-seats` -> `404 NOT_FOUND`.                            |
| 25  | `404` body uses unified error shape and stable code   | Assert exact keys `['code', 'message', 'statusCode']` and `{ statusCode: 404, code: 'NOT_FOUND', message: 'Event not found' }`.      |

### Group D — Capacity Cap & Started-Event Rules

| #   | Test Case                                                               | Verification                                                                                                                                                                                                                   |
| --- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 26  | Adding seats up to exactly the cap (`100_000`) succeeds                 | Create event with `99_950` seats, add `50` -> `200`, DB `seatsAvailable === 100_000`.                                                                                                                                          |
| 27  | Adding one seat beyond the cap fails and leaves seat count unchanged    | Event at `100_000` seats, add `1` -> `409 SEAT_LIMIT_EXCEEDED`, DB `seatsAvailable === 100_000`, `updatedAt` unchanged.                                                                                                        |
| 28  | Valid request (`<= 10_000`) that exceeds cap with existing seats fails  | Event at `96_000` seats, add `5_000` -> `409 SEAT_LIMIT_EXCEEDED`, DB `seatsAvailable === 96_000`.                                                                                                                             |
| 29  | Cap check and increment happen in one statement (no read before update) | Spy/mock `PrismaClient`: assert `findUnique`, `findFirst`, `findMany` have `0` calls before `prisma.event.update` on both success and `P2004`.                                                                                 |
| 30  | Cap error response does not reveal internal numbers or DB details       | Assert `409` body equals `{ statusCode: 409, code: 'SEAT_LIMIT_EXCEEDED', message: 'Adding seats would exceed the maximum seat capacity' }` (no current seats, headroom, delta, SQL, or `events_seats_available_range_check`). |
| 30b | Adding seats to an already-started or finished event returns `409`      | Advance injected `Clock` to `startsAt` (`===`) and past `startsAt` (`>`); assert `409 EVENT_ALREADY_STARTED` and DB `seatsAvailable` unchanged.                                                                                |

### Group E — Concurrency (PostgreSQL Integration)

| #   | Test Case                                                              | Verification                                                                                                                                                          |
| --- | ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 31  | 10 simultaneous requests of `+5` each add exactly `+50`                | `Promise.all` of 10 `POST /add-seats { seats: 5 }` -> all 10 return `200`, DB `seatsAvailable === initial + 50`.                                                      |
| 32  | 50 simultaneous requests of `+1` each add exactly `+50`                | `Promise.all` of 50 `POST /add-seats { seats: 1 }` -> all 50 return `200`, DB `seatsAvailable === initial + 50`.                                                      |
| 33  | Concurrent `add-seats` and direct repository seat decreases stay exact | `Promise.all` mixing `add-seats` (`+5` x 10 = `+50`) and `repository.decrementSeats` (`-2` x 10 = `-20`) -> final DB `seatsAvailable === initial + 30`.               |
| 34  | Concurrent `add-seats` near the cap never exceeds `100_000`            | Event at `99_970` (`30` room left), `Promise.all` of 10 concurrent `+5` requests -> exactly `6` return `200`, `4` return `409 SEAT_LIMIT_EXCEEDED`, DB `=== 100_000`. |
| 35  | Concurrent `add-seats` and `PUT` (venue change) preserve both updates  | `Promise.all` of `add-seats { seats: 25 }` and `PUT { venue: 'Updated Dome' }` -> both `200`, DB `seatsAvailable === initial + 25` and `venue === 'Updated Dome'`.    |
| 36  | Repeat tests 31 and 32 several times in a loop                         | Run tests 31 and 32 in a `5`-iteration sequential loop (fresh/tracked totals each round) -> every round produces exact `+50` with zero lost updates.                  |

### Group F — Authentication & Authorization

| #   | Test Case                                                        | Verification                                                                                                                                  |
| --- | ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| 37  | No token returns `401`                                           | Call `POST /api/events/:id/add-seats` without `Authorization` -> `401 UNAUTHORIZED`.                                                          |
| 38  | Invalid, expired, or revoked token returns `401`                 | Bad signature, expired (via `Clock`), and logged-out tokens -> `401 UNAUTHORIZED`.                                                            |
| 39  | `USER` token returns `403`                                       | Call with valid `USER` Bearer token -> `403 FORBIDDEN` without naming `'ADMIN'`.                                                              |
| 40  | `USER` sending an invalid body (or malformed ID) gets `403`      | Valid `USER` sending `{ seats: -5 }` or `/api/events/not-a-uuid/add-seats` -> `403 FORBIDDEN`, never `400`.                                   |
| 41  | `USER` or anonymous caller on unknown event ID gets `403`/`401`  | Random non-existent UUID -> `403` (`USER`) and `401` (no token), never `404`.                                                                 |
| 42  | `USER` cannot change the seat count                              | Assert DB `seatsAvailable` and `updatedAt` are identical before and after `USER` attempts.                                                    |
| 43  | M3 middleware order passes cleanly with valid token & wrong role | Verify `req.user` is populated by `authenticate` and `requireRole('ADMIN')` stops the request at `403` before reaching validation/controller. |

### Group G — Unit Tests (Fake Repository / Fake Prisma Client, No DB, No HTTP)

| #   | Test Case                                                                       | Verification                                                                                                                                                                                                              |
| --- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 44  | Service calls `repository.addSeats` once with ID, number, and `Clock` timestamp | Call `eventsService.addSeats(id, 50)`; assert `repo.addSeats` called once with `(id, 50, clock.now())` and returns exact `EventRecord`.                                                                                   |
| 45  | Service maps `EventNotFoundError`, `SeatLimitExceededError`, & started error    | Fake repo rejects with `EventNotFoundError` -> `NotFoundError`; `SeatLimitExceededError` -> `ConflictError('...', 'SEAT_LIMIT_EXCEEDED')`; `EventAlreadyStartedError` -> `ConflictError('...', 'EVENT_ALREADY_STARTED')`. |
| 46  | Service never calls repository when rule check fails                            | Pass `0`, `-5`, `1.5`, `10_001`, `NaN`, `Infinity`, or blank `id` to `service.addSeats` -> rejects `ValidationError`, `repo.addSeats` calls `=== 0`.                                                                      |
| 47  | Service never reads current seats before updating                               | Assert `repo.findById` calls `=== 0` on both successful and failing `service.addSeats` calls.                                                                                                                             |
| 48  | Repository uses a relative `{ increment }` update on fake `PrismaClient`        | Spy on `mockPrisma.event.update`; assert argument equals `{ where: { id, startsAt: { gt: startsAfter } }, data: { seatsAvailable: { increment: 50 } } }`.                                                                 |
| 49  | Repository returns event from update result, not from a second read             | Assert `mockPrisma.event.findUnique` is called `0` times on success (and `0` times on `P2004`), and returned `EventRecord` equals the `update` result.                                                                    |
| 50  | Repository rethrows every unrelated error untouched                             | Mock `prisma.event.update` rejecting with `P1001`, unrelated `P2004`, and `Error('db down')` -> `repo.addSeats` rejects with the exact same error instance.                                                               |

### Group H — Interaction with Earlier Modules

| #   | Test Case                                                                  | Verification                                                                                                                                                                                                                  |
| --- | -------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 51  | Newly added seats appear in `GET /api/events` and `GET /api/events/search` | Create upcoming event (`10` seats), add `40` seats -> `GET /api/events` and `GET /api/events/search` return `seatsAvailable: 50`.                                                                                             |
| 52  | Sold-out event returns as bookable in listing/search after adding seats    | Decrement event to `0` (`GET /api/events` shows `0`), add `20` seats -> `GET /api/events` and `GET /api/events/search` return `seatsAvailable: 20`.                                                                           |
| 53  | `PUT /api/events/:id` still rejects `seatsAvailable` (M4 rule intact)      | Send `PUT /api/events/:id` with `{ venue: 'X', seatsAvailable: 500 }` -> `400 VALIDATION_ERROR` naming `seatsAvailable`; `add-seats` remains the sole API seat-add path.                                                      |
| 54  | M4 and M5 test suites still pass without changes                           | Full `npm --prefix backend test` passes all M4 and M5 tests with zero weakened or deleted assertions (only the 2 non-functional `addSeats` stub methods on `EventRepository` mocks in M4 tests for TS interface conformance). |

### Group I — Contract and Safety

| #   | Test Case                                                      | Verification                                                                                                                                               |
| --- | -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 55  | Database failure returns generic `500` shape with no leaks     | Stub repo `addSeats` throwing `Error('UPDATE "events" password=secret')` -> `500 INTERNAL_SERVER_ERROR`, no SQL, `"events"`, or `"stack"` in response.     |
| 56  | Path `:id` and body cannot mutate a different event            | Sending `{ seats: 10, eventId: eventB.id }` or `{ seats: 10, id: eventB.id }` to `/api/events/${eventA.id}/add-seats` -> `400`, both A and B unchanged.    |
| 57  | Response never includes fields outside the contract            | Assert `Object.keys(body).sort()` is `['event']` and `Object.keys(body.event).sort()` equals the exact 10 `Event` contract keys.                           |
| 58  | Very large request bodies rejected before parsing (M1 `100kb`) | Send > `100kb` payload (valid oversized JSON and malformed oversized payload) to `POST /api/events/:id/add-seats` -> `413 PAYLOAD_TOO_LARGE` before parse. |

---

## 6. Out of Scope

- **Reducing seats / decreasing capacity**: rejected with `400 VALIDATION_ERROR` (`seats < 1`).
- **Seat history / audit log table**: out of scope.
- **Bookings (M7) and cancellations (M8)**: out of scope.
- **Per-user or per-admin rate limiting**: out of scope.
- **Frontend Add-Seats UI**: deferred to frontend module(s).
- **Git commits**: no commits created by the agent (`AGENTS.md`).

---

## 7. Dependencies

No new npm dependencies are required for M6 (reuses `express`, `zod`, `@prisma/client`, `prisma`, `typescript`, `jest`, `supertest`, and existing M1–M4 modules).
