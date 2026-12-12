# M4 Specification: Event Management (Create, Update, Delete)

## 1. Objective

Implement admin-only event management endpoints (`POST /api/events`, `PUT /api/events/:id`, and `DELETE /api/events/:id`) in `backend/` on top of M1's Express + PostgreSQL/Prisma + Zod validation + unified error-handling foundation and M3's `authenticate` + `requireRole('ADMIN')` authorization middleware.

This module introduces:

- The Prisma `EventCategory` enum and `Event` model stored in PostgreSQL (`events` table) with UTC timestamps and a database-level unique constraint on `code`.
- Strict layered separation (`EventsController` -> `EventsService` -> `EventRepository` interface, implemented by `PrismaEventRepository`), where `EventsService` depends strictly on the `EventRepository` interface and `Clock` (zero Prisma, Express, or Zod imports).
- Strict Zod schemas (`createEventSchema`, `updateEventSchema`, `eventIdParamSchema`) rejecting unknown fields and never echoing raw input values on failure.
- Translation of PostgreSQL/Prisma unique constraint violations (`P2002`) inside `PrismaEventRepository` into a pure domain error (`DuplicateEventCodeError`), mapped by the central error middleware to HTTP `409` with `code: 'EVENT_CODE_EXISTS'`.
- Fixed **Seat Protection Rule**: `PUT /api/events/:id` never modifies `seatsAvailable`, enforced by the schema, the service type signature, and the repository update payload.

Following `AGENTS.md`, M4 follows strict TDD (failing tests demonstrated before implementing production code) and introduces **no** new npm dependencies.

---

## 2. Requirements

### R1. Prisma `Event` Model & Database Schema

Update `backend/prisma/schema.prisma` to add `EventCategory` and `Event`:

```prisma
enum EventCategory {
  concert
  conference
  sports
  theatre
}

model Event {
  id             String        @id @default(uuid()) @db.Uuid
  code           String        @unique
  name           String
  venue          String
  category       EventCategory
  startsAt       DateTime      @map("starts_at") @db.Timestamptz(3)
  priceInPaise   Int           @map("price_in_paise")
  seatsAvailable Int           @map("seats_available")
  createdAt      DateTime      @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt      DateTime      @updatedAt @map("updated_at") @db.Timestamptz(3)

  @@map("events")
}
```

- **Fields & Storage**:
  - `id`: UUID primary key (`String @id @default(uuid()) @db.Uuid`), matching `User.id` from M2.
  - `code`: unique string (`@unique` -> PostgreSQL unique constraint `events_code_key`), always persisted trimmed and upper-cased. **The PostgreSQL unique constraint is the sole source of truth guaranteeing code uniqueness**, including under concurrent requests.
  - `name`: trimmed event title (`String`).
  - `venue`: trimmed event venue (`String`).
  - `category`: `EventCategory` enum (`concert`, `conference`, `sports`, `theatre`).
  - `startsAt`: stored in UTC (`@db.Timestamptz(3)` in column `starts_at`).
  - `priceInPaise`: 32-bit integer (`Int` in column `price_in_paise`, never float/decimal).
  - `seatsAvailable`: 32-bit integer (`Int` in column `seats_available`, never float/decimal).
  - `createdAt`: UTC timestamp (`@default(now()) @db.Timestamptz(3)` in column `created_at`), never mutated after creation.
  - `updatedAt`: UTC timestamp (`@updatedAt @db.Timestamptz(3)` in column `updated_at`), updated automatically on modification.
- **Migrations**:
  - Generate and apply SQL migration under `backend/prisma/migrations/` to both the development database (`ticket_booking`) and the test database (`ticket_booking_test`).

---

### R2. Fixed Seat Rule (Lost-Update Prevention)

**Fixed decision (do not change):** `PUT /api/events/:id` **never** accepts or modifies `seatsAvailable`. Initial seat capacity is set once on `POST /api/events`, and any subsequent change to `seatsAvailable` happens exclusively through atomic relative database updates (`seats_available = seats_available + delta` / `seats_available - delta`, used by add-seats in M6 and booking/cancellation in M7 and M8).

#### Why This Rule Exists

Consider an admin opening the event edit form when an event has `100` seats remaining. While the admin takes 30 seconds to fix a typo in `venue` and submit the edit form, 3 customers buy tickets concurrently, reducing the database seat count to `97`. Because the edit form only knows the `100` seats it fetched when the page loaded, sending `seatsAvailable: 100` in the `PUT` payload would overwrite `97` back to `100` — silently erasing 3 sold seats (a classic **lost update** that leads to overselling).

Acquiring a database row lock during the `PUT` request does **not** fix this problem. A row lock only serializes the database write at the moment the save arrives; it cannot change the fact that the `seatsAvailable` number sitting in the admin's browser form was already stale before the save request ever began. The stale value itself—not the write timing—is the bug.

Excluding `seatsAvailable` from `PUT` altogether guarantees that editing metadata (`code`, `name`, `venue`, `category`, `startsAt`, `priceInPaise`) only updates those metadata columns in SQL and leaves `seats_available` untouched. Concurrent relative seat updates (e.g., `UPDATE events SET seats_available = seats_available - $1`) and metadata `PUT` updates commute safely without overwriting each other.

- **Three-layer enforcement**:
  1. **Zod schema (`updateEventSchema`)**: `seatsAvailable` is omitted from the strict schema, so sending `seatsAvailable` in `PUT` is rejected with `400 VALIDATION_ERROR`.
  2. **TypeScript domain interface (`UpdateEventInput` / `EventsService.update`)**: `UpdateEventInput` has no `seatsAvailable` property, making it a compile-time error for the service to pass or accept seat counts on update.
  3. **Repository (`PrismaEventRepository.update`)**: builds the Prisma `data` object explicitly from allowed metadata fields only (`code`, `name`, `venue`, `category`, `startsAt`, `priceInPaise`), so `seatsAvailable` never appears in the `UPDATE` statement, and returns the latest committed `seatsAvailable` currently stored in PostgreSQL.
- **Future improvement (out of scope for M4)**: Adding a `version` integer column for optimistic concurrency control (comparing `WHERE id = $1 AND version = $2` and incrementing `version` on metadata edits, returning `409` on conflict) can detect simultaneous conflicting metadata edits by two admins in a future iteration. It is **not** built in M4.

---

### R3. Precise Field Rules & Normalization

All request fields are validated strictly via Zod (`z.strictObject(...)`) and normalized consistently:

1. **`code`**
   - Type: JSON string (`typeof value === 'string'`).
   - Normalization: `.trim()` then `.toUpperCase()` (in Zod validation **and** defensively inside `EventsService`).
   - Length (after trim): minimum **1** character, maximum **32** characters (`1 <= code.length <= 32`). Empty or whitespace-only strings (`""`, `"   "`, `"\t\n"`) are rejected.
   - Allowed characters (after trim & upper-case): ASCII letters `A-Z`, digits `0-9`, and hyphen `-` (`/^[A-Z0-9-]+$/`). Spaces inside (`"EV 01"`), underscores (`"EV_01"`), symbols (`"EV@1"`, `"EV/1"`), or non-ASCII characters are rejected.

2. **`name`**
   - Type: JSON string.
   - Normalization: `.trim()` (in Zod validation **and** defensively inside `EventsService`).
   - Length (after trim): minimum **1** character, maximum **120** characters (`1 <= name.length <= 120`). Empty or whitespace-only strings are rejected.
   - Plain-text storage: HTML/script strings (e.g. `<script>alert(1)</script>`) are stored and returned verbatim as plain text without backend HTML escaping or stripping; output escaping is the frontend's responsibility (React JSX escaping).

3. **`venue`**
   - Type: JSON string.
   - Normalization: `.trim()` (in Zod validation **and** defensively inside `EventsService`).
   - Length (after trim): minimum **1** character, maximum **200** characters (`1 <= venue.length <= 200`). Empty or whitespace-only strings are rejected.
   - Plain-text storage: stored and returned verbatim as plain text (same XSS/escaping boundary as `name`).

4. **`category`**
   - Type: JSON string.
   - Allowed values: exact fixed set `'concert' | 'conference' | 'sports' | 'theatre'` (case-sensitive lowercase match). Any other string (including `"CONCERT"`, `"music"`, `""`) or non-string is rejected.

5. **`startsAt`**
   - Type: JSON string representing an **ISO 8601 datetime with an explicit timezone** (`YYYY-MM-DDTHH:mm:ss(.sss...)?(Z|[+-]HH:MM)`), validated for calendar and time validity (no month/day rollover such as `2027-02-30T10:00:00Z`, no invalid hours/minutes, and offset hours `00..23` / minutes `00..59`).
   - Rejected formats: date-only strings (`"2027-06-01"`), datetimes without timezone (`"2027-06-01T18:00:00"`), non-ISO strings (`"June 1, 2027"`), numbers, `null`, arrays, or objects.
   - Future-time rule (enforced in `EventsService` using the injected `Clock`): must satisfy `startsAt.getTime() > clock.now().getTime()`. Any timestamp before **or strictly equal to** `clock.now()` is rejected with `400 VALIDATION_ERROR` (`startsAt: startsAt must be in the future`) before the repository is ever called.
   - Storage & serialization: persisted in UTC (`TIMESTAMPTZ(3)`) and always returned as an ISO 8601 UTC string via `.toISOString()` (e.g., `"2027-06-01T12:30:00.000Z"`, even if submitted with `+05:30`).

6. **`priceInPaise`**
   - Type: JSON number (`typeof value === 'number'`, finite, integer — rejects floats such as `99.5`, strings such as `"100"`, `null`, booleans, `NaN`, `Infinity`, arrays, and objects).
   - Bounds: minimum **0** (free events allowed), maximum **10,000,000** (`MAX_PRICE_IN_PAISE = 10_000_000`, i.e., ₹1,00,000.00 per ticket — fits safely inside 32-bit PostgreSQL `INTEGER` even when multiplied by multi-ticket quantities in M7).

7. **`seatsAvailable`** _(create only — forbidden on `PUT`)_
   - Type: JSON number (`typeof value === 'number'`, finite, integer — rejects floats, strings such as `"10"`, `null`, booleans, `NaN`, `Infinity`, arrays, and objects).
   - Bounds on create: minimum **1** (`0` rejected on create — see Decision 3), maximum **100,000** (`MAX_SEATS_AVAILABLE = 100_000`, safe inside 32-bit PostgreSQL `INTEGER`).

8. **Path Parameter `:id`** _(`PUT /api/events/:id` and `DELETE /api/events/:id`)_
   - Format: standard UUID (`8-4-4-4-12` hex format validated by Zod `z.uuid()`).
   - Malformed `:id` values return `400 VALIDATION_ERROR` (see Decision 6) before querying the database.

9. **Strict Unknown-Field Rejection & Non-Echoing Validation Messages**
   - Both `createEventSchema` and `updateEventSchema` use `z.strictObject(...)`. Any extra field (including `id`, `createdAt`, `updatedAt`, and on `PUT`, `seatsAvailable`) is rejected with `400 VALIDATION_ERROR`.
   - Every custom Zod error message names the failing field path (via `validate.ts` `issue.path` prefixing, e.g., `category: Category must be one of: concert, conference, sports, theatre`) and **never echoes raw input values back** in the response body (preventing reflected content or messy input leaks).
   - `express.json({ limit: '100kb' })` (M1's existing 100 KB limit) rejects oversized payloads before JSON parsing with `413 PAYLOAD_TOO_LARGE` in the unified error shape (see R6).

---

### R4. Route Protection & Exact Order of Checks

Mount events routes under `/api/events` in `backend/src/app.ts` (`backend/src/routes/eventRoutes.ts`):

- `POST /api/events` -> `authenticate` -> `requireRole('ADMIN')` -> `validateBody(createEventSchema)` -> `controller.create`
- `PUT /api/events/:id` -> `authenticate` -> `requireRole('ADMIN')` -> `validateParams(eventIdParamSchema)` -> `validateBody(updateEventSchema)` -> `controller.update`
- `DELETE /api/events/:id` -> `authenticate` -> `requireRole('ADMIN')` -> `validateParams(eventIdParamSchema)` -> `controller.delete`

#### Explicit Order of Checks

Every request passes through stages strictly in this order (failing fast at the earliest failing stage):

1. **Transport / Body Framing (`express.json({ limit: '100kb' })`)** — Payload > `100kb` fails with `413 PAYLOAD_TOO_LARGE` before parsing; syntactically broken JSON fails with `400 INVALID_JSON`.
2. **Authentication (`authenticate`)** — Missing, malformed, invalid, expired, or revoked Bearer token fails with `401 UNAUTHORIZED` (`Unauthorized`).
3. **Role Authorization (`requireRole('ADMIN')`)** — Valid `USER` token fails with `403 FORBIDDEN` (`Forbidden`), **before** any `:id` validation, body validation, or database existence lookup. Therefore:
   - A `USER` sending an invalid body gets `403`, never `400`.
   - A `USER` or anonymous caller hitting an unknown (or malformed) event `:id` gets `403` or `401`, never `404` or `400`.
4. **Validation (`validateParams`, `validateBody`, and service input rules)** —
   - Malformed `:id` fails with `400 VALIDATION_ERROR`.
   - Invalid/missing body fields, unknown fields, empty `PUT` body `{}`, or `seatsAvailable` on `PUT` fail with `400 VALIDATION_ERROR`.
   - `startsAt <= clock.now()` fails inside `EventsService` with `400 VALIDATION_ERROR` **before** calling `EventRepository`.
5. **Existence (`PUT` and `DELETE`)** — `EventRepository.findById(id)` / `delete(id)`: if no matching event exists, fails with `404 NOT_FOUND` (`Event not found`).
6. **Domain State & Database Uniqueness** —
   - On `PUT`, if `existing.startsAt <= clock.now()`, fails with `409 EVENT_ALREADY_STARTED` (`Cannot edit an event that has already started`) without writing to the database.
   - On `POST` or `PUT` write, if PostgreSQL rejects duplicate `code` (`P2002`), `PrismaEventRepository` throws `DuplicateEventCodeError`, mapped by `errorHandler` to `409 EVENT_CODE_EXISTS` (`An event with this code already exists`).
   - _(Deferred to M7)_ On `DELETE`, if bookings exist (`P2003` / FK restrict), fails with `409 EVENT_HAS_BOOKINGS` and removes nothing.

---

### R5. Layered Architecture (`EventRepository`, `EventsService`, `EventsController`)

All modules adhere to strict TypeScript with zero `any`:

1. **Domain Error (`backend/src/errors/domainErrors.ts` or `backend/src/events/eventErrors.ts`)**:
   - `DuplicateEventCodeError extends Error` — pure domain error carrying optional normalized `code` context and default safe message `'An event with this code already exists'`. Contains no HTTP status code or Prisma references.

2. **`EventRepository` Interface (`backend/src/repositories/eventRepository.ts`) & `PrismaEventRepository` (`backend/src/repositories/prismaEventRepository.ts`)**:
   - Domain types:
     ```ts
     export type EventCategory = 'concert' | 'conference' | 'sports' | 'theatre';

     export interface EventRecord {
       id: string;
       code: string;
       name: string;
       venue: string;
       category: EventCategory;
       startsAt: Date;
       priceInPaise: number;
       seatsAvailable: number;
       createdAt: Date;
       updatedAt: Date;
     }

     export interface CreateEventRepositoryInput {
       code: string;
       name: string;
       venue: string;
       category: EventCategory;
       startsAt: Date;
       priceInPaise: number;
       seatsAvailable: number;
     }

     export interface UpdateEventRepositoryInput {
       code?: string;
       name?: string;
       venue?: string;
       category?: EventCategory;
       startsAt?: Date;
       priceInPaise?: number;
     }

     export interface EventRepository {
       create(input: CreateEventRepositoryInput): Promise<EventRecord>;
       findById(id: string): Promise<EventRecord | null>;
       update(id: string, input: UpdateEventRepositoryInput): Promise<EventRecord | null>;
       delete(id: string): Promise<boolean>;
     }
     ```
   - `PrismaEventRepository` wraps `PrismaClient`:
     - `create(input)`: inserts via `prisma.event.create(...)`. If Prisma throws `PrismaClientKnownRequestError` with `code === 'P2002'`, throws `new DuplicateEventCodeError(input.code)`. Rethrows every other error untouched.
     - `findById(id)`: queries `prisma.event.findUnique({ where: { id } })`.
     - `update(id, input)`: builds an explicit `Prisma.EventUpdateInput` containing only defined fields among `{ code, name, venue, category, startsAt, priceInPaise }` (**never `seatsAvailable`**). Catches `P2002` -> throws `new DuplicateEventCodeError(input.code)`; catches `P2025` (concurrently deleted row) -> returns `null`; rethrows every other error untouched.
     - `delete(id)`: executes `prisma.event.delete({ where: { id } })` and returns `true`; catches `P2025` -> returns `false`; rethrows every other error untouched.
     - For concurrent seat-protection integration tests (and M6/M7 groundwork), `PrismaEventRepository` also exposes an atomic relative method `decrementSeats(id: string, quantity: number): Promise<EventRecord>` using Prisma `{ seatsAvailable: { decrement: quantity } }` (separated from `EventRepository` via an optional `EventSeatMutationRepository` interface so `EventsService` never receives seat-mutation capabilities).

3. **`EventsService` (`backend/src/events/eventsService.ts`)**:
   - Depends **only on `EventRepository` and `Clock`** (zero Prisma, Express, or Zod imports):
     ```ts
     export interface EventsServiceDependencies {
       eventRepository: EventRepository;
       clock: Clock;
     }
     ```
   - `create(input: CreateEventInput): Promise<EventRecord>`:
     - Checks `if (input.startsAt.getTime() <= this.clock.now().getTime())` -> throws `new ValidationError('startsAt: startsAt must be in the future')` before calling `eventRepository`.
     - Normalizes `code` (`trim().toUpperCase()`), `name` (`trim()`), `venue` (`trim()`).
     - Calls `this.eventRepository.create(...)` directly (relying on the DB unique constraint rather than a racy `findByCode` pre-check). Lets `DuplicateEventCodeError` propagate cleanly.
   - `update(id: string, input: UpdateEventInput): Promise<EventRecord>`:
     - Note `UpdateEventInput` omits `seatsAvailable` completely.
     - If `input.startsAt !== undefined && input.startsAt.getTime() <= this.clock.now().getTime()` -> throws `new ValidationError('startsAt: startsAt must be in the future')` **before** calling `eventRepository`.
     - Normalizes provided `code` (`trim().toUpperCase()`), `name` (`trim()`), `venue` (`trim()`).
     - Fetches `existing = await this.eventRepository.findById(id)`; if `!existing`, throws `new NotFoundError('Event not found')`.
     - Checks `if (existing.startsAt.getTime() <= this.clock.now().getTime())` -> throws `new ConflictError('Cannot edit an event that has already started', 'EVENT_ALREADY_STARTED')`.
     - Calls `updated = await this.eventRepository.update(id, normalizedData)`; if `!updated`, throws `new NotFoundError('Event not found')`. Lets `DuplicateEventCodeError` propagate cleanly.
   - `delete(id: string): Promise<void>`:
     - Calls `deleted = await this.eventRepository.delete(id)`; if `!deleted`, throws `new NotFoundError('Event not found')`.

4. **`EventsController` (`backend/src/controllers/eventsController.ts`) & Validation (`backend/src/events/eventSchemas.ts`, `backend/src/middleware/validate.ts`)**:
   - Add `validateParams(schema)` to `backend/src/middleware/validate.ts` (validating `req.params` with `.strict()` without touching `req.query`, forwarding `ValidationError` on failure).
   - `EventsController` delegates to `EventsService` and serializes `EventRecord` to `SerializedEvent` (converting `startsAt`, `createdAt`, `updatedAt` via `.toISOString()`).
     - `create`: returns `201` with `{ event: serializeEvent(created) }`.
     - `update`: returns `200` with `{ event: serializeEvent(updated) }`.
     - `delete`: returns `204` with no response body.

5. **Application Wiring (`backend/src/app.ts` & `backend/src/server.ts`)**:
   - Extend `AppDependencies` with optional `eventsService?: EventsService`. When provided, `createApp` instantiates `new EventsController(deps.eventsService)` and mounts `apiRouter.use('/events', createEventsRouter(eventsController, tokenVerifier, deps.tokenRevocationStore))`.
   - `bootstrapServer` in `backend/src/server.ts` instantiates `PrismaEventRepository(prisma)` and `EventsService({ eventRepository, clock: systemClock })` and passes `eventsService` to `createApp(...)`.

---

### R6. Error Mapping & Unified Error Response Shape

All error responses continue to pass through M1's central `errorHandler` and emit strictly the 3-field shape `{ statusCode, code, message }` (never leaking SQL, Prisma internals, stack traces, or raw input):

- `DuplicateEventCodeError` -> mapped explicitly in `errorHandler` to:
  - `statusCode: 409`
  - `code: 'EVENT_CODE_EXISTS'`
  - `message: 'An event with this code already exists'`
- `PayloadTooLargeError` from `express.json({ limit: '100kb' })` (`type === 'entity.too.large'` or `status === 413`) -> mapped explicitly in `errorHandler` to:
  - `statusCode: 413`
  - `code: 'PAYLOAD_TOO_LARGE'`
  - `message: 'Request payload too large'`
- Existing `AppError` subclasses (`ValidationError` `400 VALIDATION_ERROR`, `UnauthorizedError` `401 UNAUTHORIZED`, `ForbiddenError` `403 FORBIDDEN`, `NotFoundError` `404 NOT_FOUND`, `ConflictError` `409 EVENT_ALREADY_STARTED` / `409 EVENT_HAS_BOOKINGS` in M7).
- Existing malformed JSON (`SyntaxError` `400 INVALID_JSON`) and unhandled errors (`500 INTERNAL_SERVER_ERROR` `'An unexpected error occurred'`).

---

### R7. HTTP API Contract (Request/Response Examples & Status Codes)

All three endpoints require `Authorization: Bearer <admin-jwt>`.

#### 1. `POST /api/events`

Creates a new event.

- **Request Body (`application/json`)**:

  ```json
  {
    "code": "  summer-fest-2027 ",
    "name": "  Summer Music Festival  ",
    "venue": "  NSCI Dome, Mumbai  ",
    "category": "concert",
    "startsAt": "2027-06-15T23:30:00+05:30",
    "priceInPaise": 250000,
    "seatsAvailable": 500
  }
  ```

- **Status `201 Created`**:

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
      "seatsAvailable": 500,
      "createdAt": "2026-12-12T10:00:00.000Z",
      "updatedAt": "2026-12-12T10:00:00.000Z"
    }
  }
  ```

- **Status `400 Bad Request` — Validation failure** (missing required fields, blank strings, invalid `code`, invalid `category`, invalid/non-timezone/past/now `startsAt`, non-integer/out-of-range `priceInPaise` or `seatsAvailable`, wrong types, unknown fields such as `id`/`createdAt`/`updatedAt`, or empty body):

  ```json
  {
    "statusCode": 400,
    "code": "VALIDATION_ERROR",
    "message": "category: Category must be one of: concert, conference, sports, theatre; startsAt: startsAt must be a valid ISO 8601 datetime with timezone"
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

- **Status `401 Unauthorized` — Missing, invalid, expired, or revoked Bearer token**:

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

- **Status `409 Conflict` — Duplicate event `code` (case-insensitive / trimmed)**:

  ```json
  {
    "statusCode": 409,
    "code": "EVENT_CODE_EXISTS",
    "message": "An event with this code already exists"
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

- **Status `500 Internal Server Error` — Unexpected server/DB error**:

  ```json
  {
    "statusCode": 500,
    "code": "INTERNAL_SERVER_ERROR",
    "message": "An unexpected error occurred"
  }
  ```

#### 2. `PUT /api/events/:id`

Partially updates mutable metadata (`code`, `name`, `venue`, `category`, `startsAt`, `priceInPaise`) of an existing upcoming event. **Never updates `seatsAvailable`.**

- **Request Body (`application/json`)** (at least one allowed field required; `seatsAvailable` forbidden):

  ```json
  {
    "venue": "  Jio World Convention Centre  ",
    "priceInPaise": 300000
  }
  ```

- **Status `200 OK`**:

  ```json
  {
    "event": {
      "id": "8a4f2c10-6b3e-4d1a-9f5c-1234567890ab",
      "code": "SUMMER-FEST-2027",
      "name": "Summer Music Festival",
      "venue": "Jio World Convention Centre",
      "category": "concert",
      "startsAt": "2027-06-15T18:00:00.000Z",
      "priceInPaise": 300000,
      "seatsAvailable": 497,
      "createdAt": "2026-12-12T10:00:00.000Z",
      "updatedAt": "2026-12-12T10:05:00.000Z"
    }
  }
  ```

- **Status `400 Bad Request`**:
  - Malformed `:id` param (`id: Invalid event ID format`), empty body `{}`, `seatsAvailable` or unknown keys (`id`, `createdAt`, `updatedAt`), invalid field values, or `startsAt` in the past / equal to `clock.now()` -> `{ statusCode: 400, code: "VALIDATION_ERROR", message: "..." }`.
  - Malformed JSON -> `{ statusCode: 400, code: "INVALID_JSON", message: "Invalid JSON payload" }`.
- **Status `401 Unauthorized`**: missing/invalid/expired/revoked token -> `{ statusCode: 401, code: "UNAUTHORIZED", message: "Unauthorized" }`.
- **Status `403 Forbidden`**: non-`ADMIN` (`USER`) token -> `{ statusCode: 403, code: "FORBIDDEN", message: "Forbidden" }`.
- **Status `404 Not Found`**: valid UUID `:id` that does not exist -> `{ statusCode: 404, code: "NOT_FOUND", message: "Event not found" }`.
- **Status `409 Conflict`**:
  - Updating `code` to another event's existing `code`: `{ statusCode: 409, code: "EVENT_CODE_EXISTS", message: "An event with this code already exists" }`.
  - Editing an event that has already started (`existing.startsAt <= clock.now()`): `{ statusCode: 409, code: "EVENT_ALREADY_STARTED", message: "Cannot edit an event that has already started" }`.
- **Status `413 Payload Too Large`**: body > `100kb` -> `{ statusCode: 413, code: "PAYLOAD_TOO_LARGE", message: "Request payload too large" }`.
- **Status `500 Internal Server Error`**: unexpected DB/server failure -> `{ statusCode: 500, code: "INTERNAL_SERVER_ERROR", message: "An unexpected error occurred" }`.

#### 3. `DELETE /api/events/:id`

Hard-deletes an existing event.

- **Status `204 No Content`**: empty response body (`Content-Length: 0` / no JSON body).
- **Status `400 Bad Request`**: malformed `:id` (not a valid UUID) -> `{ statusCode: 400, code: "VALIDATION_ERROR", message: "id: Invalid event ID format" }`.
- **Status `401 Unauthorized`**: missing/invalid/expired/revoked token -> `{ statusCode: 401, code: "UNAUTHORIZED", message: "Unauthorized" }`.
- **Status `403 Forbidden`**: non-`ADMIN` (`USER`) token -> `{ statusCode: 403, code: "FORBIDDEN", message: "Forbidden" }`.
- **Status `404 Not Found`**: valid UUID `:id` that does not exist -> `{ statusCode: 404, code: "NOT_FOUND", message: "Event not found" }`.
- **Status `409 Conflict` _(Deferred to M7)_**: event has bookings -> `{ statusCode: 409, code: "EVENT_HAS_BOOKINGS", message: "Cannot delete an event with existing bookings" }`.
- **Status `500 Internal Server Error`**: unexpected DB/server failure -> `{ statusCode: 500, code: "INTERNAL_SERVER_ERROR", message: "An unexpected error occurred" }`.

---

## 3. Design Decisions, Trade-offs & Recommendations

### Decision 1: `category` as a Fixed List vs. Free Text

- **Options & Trade-offs**:
  - **Option A — Fixed list (`concert`, `conference`, `sports`, `theatre`)** enforced by Zod enum and PostgreSQL `EventCategory` enum:
    - _Pros_: Guarantees uniform category values across records, prevents typos and casing variants (`"Concert"` vs `"concerts"`), enables reliable filtering/facets in M5, and enforces integrity at both API and DB layers.
    - _Cons_: Adding a fifth category in the future requires a code and Prisma enum migration.
  - **Option B — Free text string**:
    - _Pros_: Allows arbitrary categories without migrations.
    - _Cons_: Fragments search filters in M5 with inconsistent labels/spellings.
- **Recommendation**: **Option A — Fixed list (`concert`, `conference`, `sports`, `theatre`)**.

### Decision 2: Is `priceInPaise` of `0` Allowed (Free Events)?

- **Options & Trade-offs**:
  - **Option A — Allow `0` (`0 <= priceInPaise <= 10_000_000`)**:
    - _Pros_: Supports free community events, meetups, and zero-cost workshops natively and matches mathematical "whole number" (`0, 1, 2, ...`).
    - _Cons_: Future M7 booking/checkout logic must handle zero-amount bookings without assuming positive totals.
  - **Option B — Require positive integer (`priceInPaise >= 1`)**:
    - _Pros_: Avoids zero-amount edge cases in future payment flows.
    - _Cons_: Blocks legitimate free events.
- **Recommendation**: **Option A — Allow `0` (`priceInPaise >= 0`)**.

### Decision 3: Is `seatsAvailable` of `0` Allowed on Create?

- **Options & Trade-offs**:
  - **Option A — Require at least `1` seat on create (`1 <= seatsAvailable <= 100_000`)**:
    - _Pros_: Prevents admins from accidentally publishing an unbookable zero-capacity event on day one; newly created events are immediately bookable, while `0` remains valid in storage once tickets sell out in M7.
    - _Cons_: An admin cannot pre-create an event shell with `0` seats and release inventory later via M6 `add-seats`.
  - **Option B — Allow `0` on create (`0 <= seatsAvailable <= 100_000`)**:
    - _Pros_: Enables creating an event in advance with `0` seats before releasing seats via M6 `add-seats`.
    - _Cons_: Increases risk of publishing events with `0` seats by mistake.
- **Recommendation**: **Option A — Require `seatsAvailable >= 1` on create** (with `100,000` maximum).

### Decision 4: Is `PUT /api/events/:id` a Full Replacement or Partial Update?

- **Options & Trade-offs**:
  - **Option A — Partial update (`code?`, `name?`, `venue?`, `category?`, `startsAt?`, `priceInPaise?`, requiring at least one field, and always excluding `seatsAvailable`)**:
    - _Pros_: Because `seatsAvailable` is forbidden on `PUT` (R2), `PUT` already cannot perform a full resource replacement; partial updates let callers update just `venue` or `priceInPaise` without resending every field, while rejecting empty `{}` with `400`.
    - _Cons_: Deviates from strict REST `PUT` full-replacement convention (which normally prefers `PATCH` for partial updates).
  - **Option B — Full replacement of all 6 mutable fields**:
    - _Pros_: Requires callers to supply all 6 metadata fields on every `PUT`.
    - _Cons_: Still omits `seatsAvailable`, forces extra payload churn for single-field edits like updating `venue`, and breaks venue-only `PUT` workflows.
- **Recommendation**: **Option A — Partial update** (requiring at least 1 allowed field; `seatsAvailable` strictly forbidden).

### Decision 5: Editing `startsAt` to the Past & Editing Already-Started Events

- **Options & Trade-offs**:
  - **Option A — `startsAt` in `PUT` must be strictly in the future (`startsAt > clock.now()` -> `400`), AND an event that has already started (`existing.startsAt <= clock.now()`) cannot be edited at all (`409 EVENT_ALREADY_STARTED`)**:
    - _Pros_: Keeps past/live events immutable once started so ticket holders' event details (venue, name, price, start time) cannot silently change after doors open, and prevents moving upcoming events into the past before bookings close.
    - _Cons_: Prevents correcting minor metadata typos after start time or rescheduling a delayed event via `PUT` after its original start time passes; requires fetching the existing row in `update`.
  - **Option B — Require any supplied `startsAt` to be in the future, while allowing other fields (or a postponed new future `startsAt`) to be edited after the original `startsAt` passes**:
    - _Pros_: Lets admins fix typos or postpone an event that just passed its start time.
    - _Cons_: Allows changing event name/venue/price retroactively after the event occurred.
- **Recommendation**: **Option A — Reject past `startsAt` (`400`) and forbid editing already-started events (`409 EVENT_ALREADY_STARTED`)**.

### Decision 6: Exact `:id` Format & `400` vs. `404` on Malformed ID

- **Options & Trade-offs**:
  - **Option A — UUID format (`z.uuid()`), returning `400 VALIDATION_ERROR` for malformed `:id`**:
    - _Pros_: Matches `User.id` (`@db.Uuid`), prevents PostgreSQL UUID cast errors (`P2023`) from ever reaching the DB, and strictly preserves the check order (**authentication -> role -> validation -> existence**).
    - _Cons_: Reveals to authenticated `ADMIN` callers that IDs are UUIDs when a non-UUID string returns `400` instead of `404`.
  - **Option B — Return `404 NOT_FOUND` for malformed `:id`**:
    - _Pros_: Treats any non-matching ID uniformly as not found.
    - _Cons_: Blurs input syntax validation with database existence and deviates from validation-before-existence order.
- **Recommendation**: **Option A — UUID format returning `400 VALIDATION_ERROR` on malformed `:id`**.

### Decision 7: Order of Checks

- **Choice**: Strictly enforce **Authentication (`401`) -> Role (`403`) -> Validation (`400`) -> Existence (`404`) -> Domain State / DB Uniqueness (`409`)** across all `/api/events` routes.
- **Why**: Prevents unauthenticated or unauthorized `USER` callers from probing whether an event ID exists (`404`) or probing validation schemas (`400`), and avoids hitting PostgreSQL for syntactically invalid inputs.
- **Alternative**: Validate `:id` or body before `authenticate` / `requireRole`. Rejected because it exposes schema and ID-format details to unauthenticated callers.

### Decision 8: Delete Behavior When Bookings Exist (Deferred to M7)

- **Options & Trade-offs**:
  - **Option A — Reject deletion with `409 EVENT_HAS_BOOKINGS` and remove nothing** (enforced in M7 via PostgreSQL `ON DELETE RESTRICT` on `bookings.event_id`, translating `P2003` -> `EventHasBookingsError` -> `409 EVENT_HAS_BOOKINGS`, while hard-deleting events with no bookings so deleted codes become reusable):
    - _Pros_: Protects customers' ticket/booking records from silent disappearance, enforces referential integrity in PostgreSQL, and allows immediate code reuse after clean deletion of unbooked events.
    - _Cons_: Admins cannot delete events that already have bookings without a separate cancellation/refund workflow.
  - **Option B — Cascade delete (`ON DELETE CASCADE`) or soft-delete (`deletedAt`)**:
    - _Pros_: Always allows `DELETE` to succeed.
    - _Cons_: Cascade delete silently destroys booking audit history; soft-delete is out of scope and breaks immediate reuse of a deleted event's unique `code`.
- **Recommendation**: **Option A — Hard delete when unbooked; reject with `409 EVENT_HAS_BOOKINGS` when bookings exist (test deferred to M7)**.

### Decision 9: `DuplicateEventCodeError` Boundary & Mapping

- **Choice**: `PrismaEventRepository` throws a pure domain error `DuplicateEventCodeError` (extending `Error`, free of HTTP status codes) on Prisma `P2002`; `EventsService` propagates `DuplicateEventCodeError` untouched to `errorHandler`, which maps `DuplicateEventCodeError` to HTTP `409` `{ statusCode: 409, code: 'EVENT_CODE_EXISTS', message: 'An event with this code already exists' }`.
- **Why**: Keeps the repository decoupled from HTTP (`AppError`), lets `errorHandler` own the HTTP status/code mapping (`409 EVENT_CODE_EXISTS`) explicitly as required, and avoids dead branches in `errorHandler`.
- **Alternative**: Have `EventsService` catch `DuplicateEventCodeError` and re-wrap it into `ConflictError(..., 'EVENT_CODE_EXISTS')` (making `errorHandler`'s `DuplicateEventCodeError` branch only a fallback). Easy to switch if preferred, though propagating `DuplicateEventCodeError` directly keeps `errorHandler` as the single HTTP mapping boundary.

### Decision 10: HTTP Response Envelope & `DELETE` Status Code

- **Choice**: Wrap created/updated event responses in `{ event: SerializedEvent }` (`201` on `POST`, `200` on `PUT`) and return `204 No Content` with an empty body on `DELETE`.
- **Why**: Matches M2/M3's `{ user: ... }` envelope convention (`POST /api/auth/register`, `GET /api/auth/me`) and leaves clean room for M5 (`{ events: [...] }`), while `204` is standard REST semantics for hard deletion.
- **Alternative**: Return a flat event JSON object at the top level (`{ id, code, ... }`) and/or `200 { message: 'Event deleted' }` on `DELETE`.

### Decision 11: Payload Size Limit (`100kb`) & `413` Error Mapping

- **Choice**: Make M1's default `express.json({ limit: '100kb' })` explicit in `backend/src/app.ts` and handle `entity.too.large` (`status === 413`) in `errorHandler.ts` with `{ statusCode: 413, code: 'PAYLOAD_TOO_LARGE', message: 'Request payload too large' }`.
- **Why**: Preserves M1's 100 KB limit while preventing `body-parser`'s `413` error from falling through `errorHandler` as a generic `500 INTERNAL_SERVER_ERROR`.
- **Alternative**: Leave `errorHandler` unchanged (mapping `413` to `500`) or configure a custom limit via env var. Rejected because returning `500` for an oversized client request misclassifies a client payload error.

---

## 4. Acceptance Criteria

1. `backend/prisma/schema.prisma` defines `EventCategory` (`concert`, `conference`, `sports`, `theatre`) and `Event` (`id`, `code` unique, `name`, `venue`, `category`, `startsAt` UTC, `priceInPaise` int, `seatsAvailable` int, `createdAt`, `updatedAt`), migrated cleanly to `ticket_booking` and `ticket_booking_test`.
2. `POST /api/events`, `PUT /api/events/:id`, and `DELETE /api/events/:id` are protected by M3's `authenticate` + `requireRole('ADMIN')`, strictly enforcing order: auth (`401`) -> role (`403`) -> validation (`400`) -> existence (`404`) -> state/uniqueness (`409`).
3. `EventsService` depends strictly on the `EventRepository` interface and `Clock`, normalizes `code`/`name`/`venue`, uses `Clock` for future-date validation (`startsAt > clock.now()`) before reaching the repository, and forbids editing already-started events (`409 EVENT_ALREADY_STARTED`).
4. `PrismaEventRepository` relies on PostgreSQL's unique constraint for `code` uniqueness, maps Prisma `P2002` to `DuplicateEventCodeError`, and rethrows all unrelated errors untouched; `errorHandler` maps `DuplicateEventCodeError` to `409 EVENT_CODE_EXISTS` and oversized payloads (> `100kb`) to `413 PAYLOAD_TOO_LARGE` using `{ statusCode, code, message }`.
5. `PUT /api/events/:id` never alters `seatsAvailable` (enforced by Zod schema, `UpdateEventInput` TypeScript type, and SQL `UPDATE` column set) and preserves concurrent atomic seat changes without lost updates.
6. Validation failures (`400 VALIDATION_ERROR`) list failing field names without echoing raw input values, plain text like `<script>` in `name`/`venue` is stored and returned verbatim, and no `500` response leaks SQL/Prisma/stack details.
7. Failing tests for cases 1–67 (except case 47, explicitly deferred to M7) are demonstrated first (TDD Red), followed by passing `typecheck`, `build`, `lint`, backend `test`, frontend `test`, and root `format:check` with zero `any` and zero edits to `.env`/`.env.test`.

---

## 5. Test Plan & Required Test Cases

All tests below (cases **1–67**, with **47** deferred to M7) MUST be written failing first before implementing M4 production code:

### Group A — `POST /api/events`: Success

| #   | Test Case                                                | Verification                                                                                                                                |
| --- | -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Valid event as `ADMIN` returns `201` with the full event | `POST /api/events` with valid payload and `ADMIN` JWT -> `201`, `{ event }` matching saved DB record and UUID `id`.                         |
| 2   | `code` is stored upper-case and trimmed                  | Send `code: "  rock-2027  "` -> response & DB `code` equal `"ROCK-2027"`.                                                                   |
| 3   | `name`, `venue`, and `code` are stored trimmed           | Send surrounding spaces on `name`, `venue`, `code` -> response & DB store trimmed strings.                                                  |
| 4   | `priceInPaise` is returned as integer paise, never float | Send `0` (free boundary) and `149900` (plus max `10_000_000`) -> `Number.isInteger(event.priceInPaise)` is `true` and equals exact integer. |
| 5   | `startsAt` is returned as an ISO UTC string              | Send `"2027-06-15T23:30:00+05:30"` -> returned and stored as `"2027-06-15T18:00:00.000Z"` (`endsWith('Z')`).                                |
| 6   | Response never includes fields outside the contract      | Assert `Object.keys(body).sort()` is `['event']` and `Object.keys(body.event).sort()` equals the exact 10 `Event` contract keys.            |

### Group B — `POST /api/events`: Validation (`400` and creates nothing)

| #   | Test Case                                                             | Verification                                                                                                                                                       |
| --- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 7   | Each required field missing (one test per field)                      | 7 separate tests omitting `code`, `name`, `venue`, `category`, `startsAt`, `priceInPaise`, `seatsAvailable` -> `400 VALIDATION_ERROR`, DB count `0`.               |
| 8   | Empty or whitespace-only `name`, `venue`, and `code`                  | Send `""`, `"   "`, `"\t\n"` for each -> `400 VALIDATION_ERROR`, DB count `0`.                                                                                     |
| 9   | `code` with illegal characters, and `code` over maximum length        | Send `"EV 01"`, `"EV_01"`, `"EV@1"`, `"EV/1"`, `"ÉV-1"`, and `"A".repeat(33)` -> `400 VALIDATION_ERROR` (also verify `"A".repeat(32)` passes `201`), DB count `0`. |
| 10  | `name` and `venue` over maximum length                                | Send `name` length `121` and `venue` length `201` -> `400 VALIDATION_ERROR` (verify `120` and `200` pass `201`), DB count `0`.                                     |
| 11  | `category` not in allowed list                                        | Send `"music"`, `"CONCERT"`, `"workshop"`, `""` -> `400 VALIDATION_ERROR` (also test all 4 valid values pass `201`), DB count `0`.                                 |
| 12  | `priceInPaise` negative, decimal, string `"100"`, `null`, above max   | Send `-1`, `99.5`, `"100"`, `null`, `true`, `10_000_001` -> `400 VALIDATION_ERROR`, DB count `0`.                                                                  |
| 13  | `seatsAvailable` negative, zero, decimal, string `"10"`, `null`, >max | Send `-1`, `0` (Decision 3), `10.5`, `"10"`, `null`, `true`, `100_001` -> `400 VALIDATION_ERROR` (verify `1` and `100_000` pass `201`), DB count `0`.              |
| 14  | `startsAt` not a date, without timezone, invalid calendar, or in past | Send `"not-a-date"`, `"2027-02-30T10:00:00Z"`, `"2027-06-01"`, `"2027-06-01T18:00:00"`, and `clock.now() - 1s` -> `400 VALIDATION_ERROR`, DB count `0`.            |
| 15  | `startsAt` exactly equal to `now` is rejected (injected `Clock`)      | Send `startsAt: fixedClock.now().toISOString()` -> `400 VALIDATION_ERROR`, DB count `0` (while `now + 1ms` succeeds).                                              |
| 16  | Unknown fields rejected, including `id`, `createdAt`, `updatedAt`     | Send `id`, `createdAt`, `updatedAt`, `extraField` -> `400 VALIDATION_ERROR` naming the unrecognized key, DB count `0`.                                             |
| 17  | Wrong types: array or object for any field                            | Send `[]` and `{}` for each of the 7 fields -> `400 VALIDATION_ERROR`, DB count `0`.                                                                               |
| 18  | Empty body and malformed JSON                                         | Send `{}` / no body (`400 VALIDATION_ERROR`), root array `[]` (`400 VALIDATION_ERROR`), and malformed JSON `'{bad'` (`400 INVALID_JSON`), DB count `0`.            |
| 19  | `400` response lists failing fields without echoing raw input back    | Send sentinel values (e.g. `"RAW_SECRET_999"`) in invalid fields -> `400` `message` names every failing field and contains none of the sentinel raw input strings. |

### Group C — `POST /api/events`: Unique `code`

| #   | Test Case                                                           | Verification                                                                                                                                          |
| --- | ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| 20  | Second event with the same `code` returns `409`                     | Create `"EVT-2027"` (`201`), post `"EVT-2027"` again -> `409`.                                                                                        |
| 21  | Same `code` in a different letter case returns `409`                | Create `"EVT-2027"` (`201`), post `"evt-2027"` and `"Evt-2027"` -> `409`.                                                                             |
| 22  | Same `code` with surrounding spaces returns `409`                   | Create `"EVT-2027"` (`201`), post `"  evt-2027  "` -> `409`.                                                                                          |
| 23  | `409` has `code: 'EVENT_CODE_EXISTS'` and no DB/Prisma details      | Assert exact `{ statusCode: 409, code: 'EVENT_CODE_EXISTS', message }` and `response.text` contains neither `Prisma`, `P2002`, nor `events_code_key`. |
| 24  | Two simultaneous `POST`s with one `code` give one `201` & one `409` | Run `Promise.all` of two `POST`s with `"RACE-2027"` / `"  race-2027 "` -> sorted statuses `[201, 409]`, DB row count `1`.                             |
| 25  | Failed duplicate insert changes nothing in the table                | After failed `409`, original row fields and total `prisma.event.count()` remain unchanged.                                                            |

### Group D — `PUT /api/events/:id`: Success

| #   | Test Case                                               | Verification                                                                                                                                          |
| --- | ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| 26  | Valid update returns `200` with the updated event       | `PUT /api/events/:id` with updated fields -> `200`, `{ event }` matching persisted DB values.                                                         |
| 27  | `updatedAt` changes and `createdAt` does not            | Wait briefly between `POST` and `PUT`; assert `event.createdAt === initial.createdAt` and `new Date(event.updatedAt) > new Date(initial.updatedAt)`.  |
| 28  | Updating an event while keeping its own `code` succeeds | `PUT` sending the event's own `code` (including lowercase/whitespace `"  evt-2027 "`) -> `200`, unchanged `code`.                                     |
| 29  | Changing `code` to a free `code` succeeds               | `PUT` with `{ code: "  new-code-2027  " }` -> `200`, DB & response `code === "NEW-CODE-2027"`.                                                        |
| 30  | Fields not sent are unchanged (partial update)          | `PUT` with only `{ venue: "New Venue" }` -> `venue` updates; `code`, `name`, `category`, `startsAt`, `priceInPaise`, `seatsAvailable` stay identical. |
| 31  | Event `id` never changes                                | Assert `body.event.id === created.id`.                                                                                                                |

### Group E — `PUT /api/events/:id`: Failures

| #   | Test Case                                                                         | Verification                                                                                                                                                                                                |
| --- | --------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 32  | Unknown ID returns `404`                                                          | `PUT` with valid random UUID not in DB -> `404 NOT_FOUND`.                                                                                                                                                  |
| 33  | Malformed ID follows spec rule (`400`)                                            | `PUT /api/events/not-a-uuid` -> `400 VALIDATION_ERROR`.                                                                                                                                                     |
| 34  | Changing `code` to another event's `code` returns `409`, any letter case          | Event A & Event B exist; `PUT` Event A with Event B's code (`"  code-b  "`) -> `409 EVENT_CODE_EXISTS`, Event A unchanged in DB.                                                                            |
| 35  | Every applicable Group B validation case returns `400` and leaves event unchanged | Empty/whitespace fields, invalid/overlong `code`, overlong `name`/`venue`, bad `category`, invalid `priceInPaise`, invalid `startsAt`, wrong types, malformed JSON, no raw echo -> `400`, DB row identical. |
| 36  | Empty body returns `400`                                                          | `PUT` with `{}` or no body -> `400 VALIDATION_ERROR`, DB row unchanged.                                                                                                                                     |
| 37  | Unknown fields (`id`, `createdAt`, `updatedAt`, extra) return `400`               | `PUT` including `id`, `createdAt`, `updatedAt`, or `extra` -> `400 VALIDATION_ERROR`, DB row unchanged.                                                                                                     |
| 38  | `startsAt` moved to past (`400`) & editing already-started event (`409`)          | `PUT` with `startsAt <= clock.now()` -> `400 VALIDATION_ERROR`; advancing `Clock` past `existing.startsAt` and sending `PUT { venue }` -> `409 EVENT_ALREADY_STARTED`, DB unchanged.                        |
| 39  | Two simultaneous `PUT`s changing to the same free `code` give `200` & `409`       | `Promise.all` on Event A and Event B changing `code` to `"SHARED-NEW"` -> sorted statuses `[200, 409]`, only one row holds `"SHARED-NEW"`.                                                                  |
| 40  | Failed `PUT` validation never partly applies                                      | `PUT` with valid `{ venue: "Changed" }` + invalid `{ priceInPaise: -5 }` (or past `startsAt`) -> `400`, `venue` remains original value.                                                                     |

### Group F — `DELETE /api/events/:id`

| #   | Test Case                                                         | Verification                                                                                                       |
| --- | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| 41  | `ADMIN` deletes an event -> `204` with no body                    | `DELETE /api/events/:id` -> `204`, empty response body (`response.text === ''`).                                   |
| 42  | Event is gone from the database                                   | `prisma.event.findUnique({ where: { id } }) === null`.                                                             |
| 43  | Deleting the same event again returns `404`                       | Second `DELETE /api/events/:id` -> `404 NOT_FOUND`.                                                                |
| 44  | Unknown and malformed ID follow spec rules                        | Unknown valid UUID -> `404 NOT_FOUND`; malformed ID (`"bad-id"`) -> `400 VALIDATION_ERROR`.                        |
| 45  | After deletion, the same `code` can be used again                 | Delete event with `"REUSE-2027"`, then `POST` new event with `"REUSE-2027"` -> `201` with new `id`.                |
| 46  | Deleting one event never affects another event                    | Create Event A and Event B; delete Event A -> Event B remains completely intact in DB.                             |
| 47  | **DEFERRED to M7**: Deleting an event with bookings returns `409` | Deferred to M7 (`Booking` model & `ON DELETE RESTRICT` -> `409 EVENT_HAS_BOOKINGS`, event and bookings untouched). |

### Group G — Authentication and Authorization (All Three Endpoints)

| #   | Test Case                                                              | Verification                                                                                                       |
| --- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| 48  | No token returns `401`                                                 | `POST /api/events`, `PUT /api/events/:id`, `DELETE /api/events/:id` without `Authorization` -> `401 UNAUTHORIZED`. |
| 49  | Invalid, expired, or revoked token returns `401`                       | Bad signature, expired (via `Clock`), and logged-out tokens -> `401 UNAUTHORIZED` on all 3 endpoints.              |
| 50  | `USER` token returns `403`                                             | Valid `USER` Bearer token -> `403 FORBIDDEN` on all 3 endpoints.                                                   |
| 51  | `USER` sending an invalid body (or malformed ID) gets `403`, not `400` | Valid `USER` sending `{}` / invalid fields / malformed `:id` -> `403 FORBIDDEN` (auth/role precedes validation).   |
| 52  | `USER` or anonymous caller on unknown event ID gets `403` or `401`     | Random non-existent UUID -> `403` (`USER`) and `401` (no token), never `404`.                                      |
| 53  | `USER` cannot create, change, or delete anything                       | Assert DB event rows and counts are identical before and after `USER` attempts on all 3 endpoints.                 |

### Group H — Service and Repository Unit Tests (Fake Repository, No DB, No HTTP)

| #   | Test Case                                                                         | Verification                                                                                                                                                       |
| --- | --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 54  | Service propagates/maps `DuplicateEventCodeError` correctly                       | Fake repo rejects with `DuplicateEventCodeError` on `create` and `update`; `EventsService` rejects with `DuplicateEventCodeError`.                                 |
| 55  | Service normalizes `code` (and `name`/`venue`) before calling repository          | Call `service.create` / `service.update` with `"  mixed-case  "`; spy asserts repo receives `"MIXED-CASE"` and trimmed `name`/`venue`.                             |
| 56  | Service uses injected `Clock` for past-date (and started-event) rules             | Mutating injected `Clock` changes whether the same `startsAt` is accepted or rejected on `create`/`update`, and triggers `409` once started.                       |
| 57  | Service never reaches repository when rule check fails                            | When `startsAt <= clock.now()`, `create` and `update` reject with `ValidationError` and `repo` mock methods have `0` calls.                                        |
| 58  | Repository converts Prisma `P2002` to `DuplicateEventCodeError` & rethrows others | Mock `PrismaClient` throwing `P2002` -> rejects with `DuplicateEventCodeError`; throwing `P1001` or `Error('db down')` -> rethrows exact error instance untouched. |

### Group I — Contract and Safety

| #   | Test Case                                                      | Verification                                                                                                                     |
| --- | -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| 59  | `500` from DB failure returns generic shape with no leaks      | Stub repo throwing `Error('SELECT * FROM events password=secret')` -> `500 INTERNAL_SERVER_ERROR`, no SQL/table/stack text.      |
| 60  | `<script>` text in `name`/`venue` stored & returned verbatim   | Create/update with `"<script>alert(1)</script>"` -> stored in DB and returned unchanged as plain JSON string.                    |
| 61  | Very large request bodies rejected before parsing (M1 `100kb`) | Send > `100kb` payload (both valid oversized JSON and malformed oversized payload) -> `413 PAYLOAD_TOO_LARGE` before JSON parse. |

### Group J — Seat Protection (The Lost-Update Rule)

| #   | Test Case                                                                       | Verification                                                                                                                                                                   |
| --- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 62  | `PUT` with `seatsAvailable` in body returns `400` and changes nothing           | Send `{ venue: "Updated", seatsAvailable: 999 }` -> `400 VALIDATION_ERROR` naming `seatsAvailable`, DB row unchanged.                                                          |
| 63  | Seat decrease via repository followed by venue-only `PUT` keeps decreased count | Create event (`100` seats), decrement 3 seats via repository (`97`), then `PUT { venue: "New Hall" }` -> DB and response have `97` seats.                                      |
| 64  | `PUT` touches only allowed columns; `seatsAvailable` not in update data         | Assert `seatsAvailable` is absent (`'seatsAvailable' in data === false`) in both `EventsService` -> `repo.update` and `PrismaEventRepository` -> `prisma.event.update` `data`. |
| 65  | `PUT` response returns the seat count currently stored in DB                    | After concurrent/prior seat change in DB, `PUT` response returns the actual committed DB `seatsAvailable`, never a stale or request value.                                     |
| 66  | Concurrent seat decrease and venue `PUT` preserve both changes                  | `Promise.all([repo.decrementSeats(id, 4), PUT /api/events/:id { venue: "Updated" }])` -> final `seatsAvailable` is `original - 4` and `venue === "Updated"`.                   |
| 67  | `EventsService.update` type signature has no `seatsAvailable` parameter         | Type-level assertion (`'seatsAvailable' extends keyof UpdateEventInput` is `false` / `@ts-expect-error` compile check on passing `seatsAvailable`).                            |

---

## 6. Out of Scope (Deferred to M5 and Later)

- **Event Listing & Search (`GET /api/events`, `GET /api/events/:id`)**: deferred to M5.
- **Add-Seats Endpoint**: deferred to M6.
- **Bookings & Cancellations**: deferred to M7 and M8 (including Test 47 for delete conflict when bookings exist).
- **Optimistic Concurrency `version` Column**: noted as a future enhancement, not implemented in M4.
- **Pagination, Soft Delete, and Image Upload**: out of scope.
- **Frontend Event Management UI**: deferred to frontend module(s).
- **Git Commits**: no commits created by the agent (`AGENTS.md`).

---

## 7. Dependencies

No new npm dependencies are required for M4 (reuses `express`, `zod`, `@prisma/client`, `prisma`, `typescript`, `jest`, `supertest`, and M3's auth/authorization modules).
