# M5 Specification: Event Listing & Search

## 1. Objective

Implement authenticated upcoming-event listing (`GET /api/events`) and filtered upcoming-event search (`GET /api/events/search`) in `backend/` on top of M1's Express + PostgreSQL/Prisma + Zod validation + unified error-handling foundation, M3's `authenticate` middleware, and M4's `Event` schema and repository layer.

This module introduces:

- `GET /api/events` (all upcoming events) and `GET /api/events/search` (filtered upcoming events), accessible to any authenticated caller (`USER` or `ADMIN`).
- Strict query-parameter validation (`validateQuery` middleware + Zod query schemas) rejecting unknown keys, repeated/array parameters, object-style parameters, empty parameter values, non-integer/out-of-range prices, invalid/un-timezoned dates, and inverted ranges (`from > to`, `minPrice > maxPrice`), without mutating Express 5's read-only `req.query` or echoing raw input values.
- A pure, database-free filter-to-query function (`buildEventQuery(filters, clock)`) that normalizes text/enum filters, omits unsent optional filters, and always enforces `startsAt > clock.now()`, deterministic `(startsAt ASC, id ASC)` ordering, and the safety result cap (`500`).
- Layered read separation (`EventQueryController` -> `EventQueryService` -> `EventRepository.find(query)` implemented by `PrismaEventRepository`) with literal, parameterized matching for `%`, `_`, `\`, regex metacharacters, SQL payloads, and Unicode text.
- One justified B-tree index (`@@index([startsAt])`) on `events.starts_at` and safety-cap documentation in the response and `README.md`.

Following `AGENTS.md`, M5 follows strict TDD (all 68 failing tests demonstrated before implementing production code), introduces **no** new npm dependencies, makes **no** changes to M4 behavior, and leaves `.env` / `.env.test` untouched.

---

## 2. Requirements

### R1. Endpoints, Authentication & Exact Order of Checks

Mount read endpoints on the `/api/events` router (`backend/src/routes/eventRoutes.ts`), accessible to any valid authenticated user (`USER` or `ADMIN` — using `authenticate` alone, never `requireRole`):

- `GET /api/events` -> `authenticate` -> `validateQuery(listEventsQuerySchema)` -> `queryController.list`
- `GET /api/events/search` -> `authenticate` -> `validateQuery(eventSearchQuerySchema)` -> `queryController.search`

#### Route Registration Order

Static paths (`GET /` and `GET /search`) MUST be registered **before** any parameterized `/:id` routes (`PUT /:id`, `DELETE /:id`, and any future `GET /:id`) in `backend/src/routes/eventRoutes.ts`. This ensures `/api/events/search` is never captured as an `:id` parameter and never triggers a spurious `400` or `404` from `:id` UUID validation/lookup.

Unsupported HTTP methods on these paths do not reach search and continue returning M1/M4 unified errors:

- `POST /api/events/search`, `PUT /api/events`, `DELETE /api/events` -> fall through to `notFoundHandler` (`404 NOT_FOUND`).
- `PUT /api/events/search`, `DELETE /api/events/search` -> match M4's admin `/:id` routes (`401 UNAUTHORIZED` if unauthenticated, `403 FORBIDDEN` if `USER`, `400 VALIDATION_ERROR` `id: Invalid event ID format` if `ADMIN`), never reaching `EventQueryController` or `EventQueryService`.

#### Exact Order of Checks

Every request to `GET /api/events` and `GET /api/events/search` executes stages strictly in this order:

1. **Authentication (`authenticate(tokenVerifier, tokenRevocationStore)`)**: Missing, malformed, invalid-signature, expired (relative to `Clock`), or logged-out Bearer tokens fail immediately with `401 UNAUTHORIZED` (`{ statusCode: 401, code: 'UNAUTHORIZED', message: 'Unauthorized' }`) **before** query validation or database queries. An invalid query string with no/invalid token MUST return `401`, never `400`.
2. **Query Validation (`validateQuery`)**: Unknown query keys, repeated keys (arrays), object-style keys (`?name[a]=b`), empty/blank values, malformed dates/prices, and inverted ranges (`from > to`, `minPrice > maxPrice`) fail with `400 VALIDATION_ERROR` **before** calling `EventQueryService` or `EventRepository`.
3. **Query Execution (`EventQueryService` -> `buildEventQuery` -> `EventRepository.find`)**: Validates domain filter invariants defensively, builds the pure `EventQuery` using the injected `Clock`, executes a single read-only query against PostgreSQL, and serializes the contract response with HTTP `200 OK` (or `500 INTERNAL_SERVER_ERROR` on database failure).

---

### R2. Upcoming Event Semantics, Deterministic Sorting & Safety Cap

1. **Upcoming Definition (`Clock`-Driven)**:
   - An event is upcoming if and only if `startsAt > clock.now()` (strictly greater than, matching M4's future-time rule).
   - Events starting in the past (`startsAt < clock.now()`) OR **exactly at** `clock.now()` (`startsAt.getTime() === clock.now().getTime()`) MUST be excluded.
   - Events starting even **1 millisecond** after `clock.now()` (`startsAt.getTime() === clock.now().getTime() + 1`) MUST be included (when matching any active filters).
   - No filter combination (including `from` in the past) may ever relax `startsAt > clock.now()`.
2. **Sold-Out Events Included**:
   - Upcoming events with `seatsAvailable === 0` are included in both listing and search results so the frontend can display them with a disabled Book button.
   - Only `seatsAvailable` (integer) is returned; no derived `soldOut` boolean is added.
3. **Deterministic Sorting**:
   - Results MUST always be ordered by `startsAt` ascending, then by `id` ascending (`ORDER BY starts_at ASC, id ASC`).
   - Ties on `startsAt` are broken deterministically by UUID `id` so repeated calls return the exact same order.
4. **Safety Result Cap (`MAX_EVENT_QUERY_LIMIT = 500`)**:
   - Pagination is out of scope for M5, so queries apply a generous safety cap of **`500`** events (`MAX_EVENT_QUERY_LIMIT = 500`).
   - `PrismaEventRepository.find(query)` fetches `take: query.limit + 1` rows (`501`). If more than `query.limit` rows exist, it returns the first `query.limit` rows with `truncated: true`; otherwise it returns all fetched rows with `truncated: false`.
   - Every `200 OK` response wraps results in `{ events, truncated, limit }`.
   - `README.md` MUST document this `500`-result safety cap and the `truncated` / `limit` fields.
5. **Read-Only Guarantee**:
   - `GET /api/events` and `GET /api/events/search` MUST perform zero database writes; repeating the call returns identical results and leaves `createdAt`, `updatedAt`, and row counts unchanged.

---

### R3. Query Parameter Schema & Precise Filter Rules

#### Endpoint Parameter Allowance (Decision 2)

- `GET /api/events` accepts **no** query parameters (`listEventsQuerySchema = z.strictObject({})`). Any query parameter on `GET /api/events` (e.g., `?sort=desc`, `?page=2`, `?name=rock`) fails with `400 VALIDATION_ERROR`.
- `GET /api/events/search` accepts **zero or more** of the 7 optional filters (`name`, `venue`, `category`, `from`, `to`, `minPrice`, `maxPrice`) via `eventSearchQuerySchema = z.strictObject({ ... })`. Calling `GET /api/events/search` with no query parameters returns all upcoming events identically to `GET /api/events`.
- All provided filters combine with logical **`AND`**. Query parameter order has no effect on validation or results.

#### Structural & Security Rules (All Query Parameters)

1. **Unknown Parameters Rejected (`400`)**: `z.strictObject(...)` rejects any key outside `{ name, venue, category, from, to, minPrice, maxPrice }` (such as `?sort=desc` or `?page=2`) with `400 VALIDATION_ERROR`.
2. **Repeated Parameters Rejected (`400`)**: If a parameter is sent more than once (e.g., `?category=sports&category=concert` or `?name=a&name=b`), Express parses it as a `string[]`. Every field schema MUST require a single `string` (`typeof val === 'string'`) and reject arrays with `400 VALIDATION_ERROR` (`<field> must be a single string value`).
3. **Object-Style Parameters Rejected (`400`)**:
   - Under Express 5's default `'simple'` query parser, `?name[a]=b` arrives as unrecognized key `'name[a]'`, which `z.strictObject` rejects with `400 VALIDATION_ERROR`.
   - Even if parsed by an extended parser or called directly on the schema (`{ name: { a: 'b' } }`), the `typeof val === 'string'` check rejects non-string objects with `400 VALIDATION_ERROR`.
4. **Empty & Whitespace-Only Values Rejected (`400`)**:
   - Any parameter present in the query string with an empty or whitespace-only value (e.g., `?name=`, `?name=%20%20%20`, `?venue=`, `?category=`, `?from=`, `?to=`, `?minPrice=`, `?maxPrice=`, or bare `?name`) is rejected uniformly with `400 VALIDATION_ERROR`. Callers wanting to omit a filter simply omit the query parameter.
5. **Non-Echoing Validation Errors**:
   - Every `400 VALIDATION_ERROR` response uses `{ statusCode: 400, code: 'VALIDATION_ERROR', message }`, names the failing parameter(s), and **never echoes raw user-supplied parameter values** back in `message`.

#### Per-Filter Rules

| Parameter  | Allowed Input & Normalization                                                                                                                                                                                                                                                                              | Matching & Bounds                                                                                                                                                                                                               |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`     | Single string, trimmed (`.trim()`). Length after trim: `1..120` (`MAX_EVENT_NAME_LENGTH`). Empty/whitespace-only or `> 120` chars rejected (`400`). Unicode, regex chars (`.*`), `%`, `_`, `\`, quotes/SQL text allowed as valid input.                                                                    | Case-insensitive literal substring ("contains") match on `event.name`. `%`, `_`, `\` are matched literally, never as wildcards.                                                                                                 |
| `venue`    | Single string, trimmed (`.trim()`). Length after trim: `1..200` (`MAX_EVENT_VENUE_LENGTH`). Empty/whitespace-only or `> 200` chars rejected (`400`).                                                                                                                                                       | Case-insensitive literal substring ("contains") match on `event.venue`. `%`, `_`, `\` are matched literally, never as wildcards.                                                                                                |
| `category` | Single string, trimmed and lower-cased (`.trim().toLowerCase()` — Decision 8). Empty/whitespace-only rejected (`400`). Must match one of `'concert' \| 'conference' \| 'sports' \| 'theatre'`.                                                                                                             | Exact equality match on `event.category` (`EventCategory`).                                                                                                                                                                     |
| `from`     | Single string, exact ISO 8601 datetime with explicit timezone (`YYYY-MM-DDTHH:mm:ss(.sss...)?(Z\|[+-]HH:MM)`), validated for calendar/time validity via M4's `parseIsoDatetimeWithTimezone`. Date-only (`2027-01-15`), no-TZ, invalid calendar (`2027-02-30T10:00:00Z`), non-date, empty rejected (`400`). | `event.startsAt >= from` (inclusive) **AND** `event.startsAt > clock.now()`. Past `from` is allowed (returns `200`, filtered to upcoming events only). Must satisfy `from <= to` when `to` is also sent (`400` if `from > to`). |
| `to`       | Same strict ISO 8601 datetime with explicit timezone validation as `from`.                                                                                                                                                                                                                                 | `event.startsAt <= to` (inclusive) **AND** `event.startsAt > clock.now()`. Must satisfy `from <= to` when `from` is also sent (`400` if `from > to`).                                                                           |
| `minPrice` | Single string of ASCII digits `/^\d+$/` only (no spaces, no `+`/`-`, no decimals `"10.5"`, no scientific notation `"1e3"`, no empty string `""`). Parsed integer MUST satisfy `0 <= minPrice <= 10_000_000` (`MAX_PRICE_IN_PAISE`).                                                                        | `event.priceInPaise >= minPrice` (inclusive, in paise). `0` matches free events. Must satisfy `minPrice <= maxPrice` when `maxPrice` is also sent (`400` if `minPrice > maxPrice`).                                             |
| `maxPrice` | Same whole-integer paise digit validation and `0..10_000_000` bounds as `minPrice`.                                                                                                                                                                                                                        | `event.priceInPaise <= maxPrice` (inclusive, in paise). `0` matches free events only (`priceInPaise === 0`). Must satisfy `minPrice <= maxPrice` (`400` if `minPrice > maxPrice`).                                              |

> [!NOTE]
> In URL query strings, an unencoded `+` in a timezone offset such as `+05:30` decodes to a space `' '` per `application/x-www-form-urlencoded` rules; callers MUST percent-encode `+` as `%2B` (e.g., `2027-01-15T18:00:00%2B05:30`) or use `Z` / `-HH:MM`. An unencoded `+` fails `ISO_DATETIME_TZ_REGEX` with `400 VALIDATION_ERROR` rather than silently corrupting the timestamp.

---

### R4. Safe Text Matching & SQL Injection / Wildcard Protection

1. **Database-Agnostic Pure Query Object**:
   - `buildEventQuery(filters, clock)` stores trimmed literal strings in `nameContains` and `venueContains` without SQL escaping syntax so the domain/query layer remains independent of PostgreSQL `LIKE` semantics.
2. **Literal Matching of `%`, `_`, `\`, Regex Characters & Unicode**:
   - Inside `PrismaEventRepository.find(query)`, `%`, `_`, and `\` MUST be matched literally and MUST NEVER act as SQL `LIKE`/`ILIKE` wildcards or escape prefixes:
     - Searching `name=%` matches only events whose name literally contains `%`.
     - Searching `name=_` matches only events whose name literally contains `_`.
     - Searching `name=\` matches only events whose name literally contains `\`.
     - Searching `name=.*` matches only events whose name literally contains `.*`.
     - Unicode characters (e.g., `"Café Concert"` matched by `"café"`) match case-insensitively with exact diacritics.
   - `PrismaEventRepository.find(query)` uses parameterized Prisma queries (`prisma.event.findMany` with `where`, `orderBy`, `take`, `select`) and escapes `\`, `%`, and `_` in `LIKE`/`ILIKE` literals (order: `\` -> `\\`, `%` -> `\%`, `_` -> `\_` via `escapeLikeLiteral`) — or uses parameterized `Prisma.sql` (`ILIKE ... ESCAPE '\'` / `STRPOS(LOWER(...), LOWER(...)) > 0`) if Prisma's query engine behavior on `ticket_booking_test` conflicts with literal `\` matching — ensuring zero string interpolation into SQL and 100% literal behavior across `%`, `_`, and `\` verified directly against PostgreSQL.
3. **SQL Injection Safety**:
   - All filter parameters are bound via Prisma parameterized queries (never concatenated into raw SQL). Inputs such as `name=' OR 1=1 --` execute safely as bound parameters, returning `{ events: [], truncated: false, limit: 500 }` with status `200` when no event name contains that text.

---

### R5. Layered Architecture & Pure Query Builder

All modules use strict TypeScript with zero `any`:

1. **Query Validation Schemas (`backend/src/events/eventQuerySchemas.ts`) & Middleware (`backend/src/middleware/validate.ts`)**:
   - Reuse `EVENT_CATEGORIES`, `MAX_EVENT_NAME_LENGTH`, `MAX_EVENT_VENUE_LENGTH`, `MAX_PRICE_IN_PAISE`, and `parseIsoDatetimeWithTimezone` exported from `backend/src/events/eventSchemas.ts` (without changing any M4 validation rules).
   - Export `listEventsQuerySchema` (`z.strictObject({})`), `eventSearchQuerySchema`, and inferred `EventSearchFilters`.
   - Add `validateQuery<T>(schema: z.ZodType<T>): RequestHandler` to `backend/src/middleware/validate.ts`:
     - Applies `ensureStrictObjectSchema(schema)` and `safeParse(req.query)`.
     - On failure, forwards `ValidationError` (`400 VALIDATION_ERROR`) with non-echoing field messages.
     - On success, stores parsed data on `res.locals.validatedQuery` (declared in `backend/src/types/express.d.ts` via `Express.Locals` declaration merging) and **never mutates Express 5's read-only `req.query`**.
2. **Pure Filter-to-Query Function (`backend/src/events/eventQueryBuilder.ts`)**:
   - Export `MAX_EVENT_QUERY_LIMIT = 500`.
   - Export `EventQuery`:
     ```ts
     export interface EventQueryOrderBy {
       readonly field: 'startsAt' | 'id';
       readonly direction: 'asc';
     }

     export interface EventQuery {
       startsAfter: Date;
       nameContains?: string;
       venueContains?: string;
       category?: EventCategory;
       startsFrom?: Date;
       startsTo?: Date;
       minPriceInPaise?: number;
       maxPriceInPaise?: number;
       orderBy: readonly [
         { readonly field: 'startsAt'; readonly direction: 'asc' },
         { readonly field: 'id'; readonly direction: 'asc' },
       ];
       limit: number;
     }
     ```
   - Export `buildEventQuery(filters: EventSearchInput, clock: Clock): EventQuery`:
     - Pure function with zero database, Express, or Zod dependencies.
     - Reads `startsAfter = new Date(clock.now().getTime())` unconditionally on every call.
     - Normalizes `name` (`trim()`), `venue` (`trim()`), and `category` (`trim().toLowerCase()`) defensively before attaching them.
     - Leaves out any optional filter not provided (`'nameContains' in query === false`, etc.).
     - Always sets `orderBy: [{ field: 'startsAt', direction: 'asc' }, { field: 'id', direction: 'asc' }]` and `limit: MAX_EVENT_QUERY_LIMIT`.
3. **`EventRepository` Extension (`backend/src/repositories/eventRepository.ts`) & `PrismaEventRepository` (`backend/src/repositories/prismaEventRepository.ts`)**:
   - Add `EventListItem`, `EventQueryResult`, and `find(query: EventQuery): Promise<EventQueryResult>` to `EventRepository`:
     ```ts
     export interface EventListItem {
       id: string;
       code: string;
       name: string;
       venue: string;
       category: EventCategory;
       startsAt: Date;
       priceInPaise: number;
       seatsAvailable: number;
     }

     export interface EventQueryResult {
       events: EventListItem[];
       truncated: boolean;
     }

     export interface EventRepository {
       create(input: CreateEventRepositoryInput): Promise<EventRecord>;
       findById(id: string): Promise<EventRecord | null>;
       find(query: EventQuery): Promise<EventQueryResult>;
       update(id: string, input: UpdateEventRepositoryInput): Promise<EventRecord | null>;
       delete(id: string): Promise<boolean>;
     }
     ```
   - `PrismaEventRepository.find(query)`:
     - Translates `EventQuery` into `prisma.event.findMany(...)` with:
       - `where: { AND: [...] }` combining `{ startsAt: { gt: query.startsAfter } }` and every present optional filter (`startsFrom` -> `gte`, `startsTo` -> `lte`, `nameContains` -> case-insensitive literal substring, `venueContains` -> case-insensitive literal substring, `category`, `minPriceInPaise` -> `gte`, `maxPriceInPaise` -> `lte`).
       - `orderBy: [{ startsAt: 'asc' }, { id: 'asc' }]`.
       - `take: query.limit + 1`.
       - `select` projecting strictly `{ id: true, code: true, name: true, venue: true, category: true, startsAt: true, priceInPaise: true, seatsAvailable: true }` (never fetching or exposing `createdAt` or `updatedAt`).
     - Computes `truncated = rows.length > query.limit`, slices `rows.slice(0, query.limit)`, and returns `{ events, truncated }`.
     - Lets database errors propagate untouched to `errorHandler`.
   - **Database Schema (`backend/prisma/schema.prisma`)**:
     - Add `@@index([startsAt])` on `Event` and generate/apply SQL migration (`add_events_starts_at_index`) to both `ticket_booking` and `ticket_booking_test`.
4. **`EventQueryService` (`backend/src/events/eventQueryService.ts`)**:
   - Depends strictly on `{ eventRepository: Pick<EventRepository, 'find'>; clock: Clock }` (zero Prisma or Express imports).
   - Exposes one shared method `findUpcoming(filters: EventSearchInput = {}): Promise<EventQueryResult>`:
     - Validates domain filter invariants defensively (non-empty trimmed `name`/`venue` within max length, valid `category` after trim + lowercase, valid non-NaN `from`/`to` dates with `from <= to`, safe integer `minPrice`/`maxPrice` in `0..MAX_PRICE_IN_PAISE` with `minPrice <= maxPrice`), throwing `ValidationError` before building a query or calling `eventRepository.find` if invalid.
     - Calls `const query = buildEventQuery(filters, this.clock)`.
     - Calls and returns `this.eventRepository.find(query)` unchanged.
5. **`EventQueryController` (`backend/src/controllers/eventQueryController.ts`)**:
   - Separate read controller accepting `EventQueryService` (never builds queries or accesses `EventRepository`).
   - `list(req, res)`: calls `eventQueryService.findUpcoming({})` and responds `200` with `{ events: result.events.map(serializePublicEvent), truncated: result.truncated, limit: MAX_EVENT_QUERY_LIMIT }`.
   - `search(req, res)`: reads validated filters from `res.locals.validatedQuery`, calls `eventQueryService.findUpcoming(filters)`, and responds `200` with `{ events: result.events.map(serializePublicEvent), truncated: result.truncated, limit: MAX_EVENT_QUERY_LIMIT }`.
   - `serializePublicEvent(event)` outputs strictly the 8 contract keys (`id`, `code`, `name`, `venue`, `category`, `startsAt: event.startsAt.toISOString()`, `priceInPaise`, `seatsAvailable`) — never `createdAt`, `updatedAt`, or `soldOut`.
6. **Application & Router Wiring (`backend/src/routes/eventRoutes.ts`, `backend/src/app.ts`, `backend/src/server.ts`)**:
   - Update `createEventsRouter` to accept `{ eventsController?: EventsController; eventQueryController?: EventQueryController }` (keeping full compatibility for M4-only tests while registering `GET /` and `GET /search` before `POST /`, `PUT /:id`, `DELETE /:id`).
   - Extend `AppDependencies` in `backend/src/app.ts` with optional `eventQueryService?: EventQueryService`.
   - Instantiate `EventQueryService({ eventRepository, clock: systemClock })` in `bootstrapServer` (`backend/src/server.ts`) and pass it to `createApp(...)`.
7. **README Documentation**:
   - Create/update `README.md` at repository root documenting the M5 `500`-result safety cap on `GET /api/events` and `GET /api/events/search` and the `truncated` / `limit` response fields.

---

### R6. Unified Error Shape & Non-Leaking Responses

All error responses flow through M1's central `errorHandler` (`{ statusCode, code, message }`):

- **Unauthenticated / invalid / expired / revoked token**: `401 UNAUTHORIZED` (`{ statusCode: 401, code: 'UNAUTHORIZED', message: 'Unauthorized' }`).
- **Invalid query parameter(s) / unknown key / array / object / empty value / out-of-range**: `400 VALIDATION_ERROR` (`{ statusCode: 400, code: 'VALIDATION_ERROR', message: '...' }`) naming failing parameter(s) without echoing raw values.
- **Unmatched route or method (e.g. `POST /api/events/search`, `PUT /api/events`)**: `404 NOT_FOUND` (`{ statusCode: 404, code: 'NOT_FOUND', message: 'Route not found' }`).
- **Unexpected database failure**: `500 INTERNAL_SERVER_ERROR` (`{ statusCode: 500, code: 'INTERNAL_SERVER_ERROR', message: 'An unexpected error occurred' }`) with zero SQL, table names, connection strings, or stack traces.

---

### R7. HTTP API Contract (Request/Response Examples & Status Codes)

Both endpoints require `Authorization: Bearer <user-or-admin-jwt>`.

#### 1. `GET /api/events`

Returns all upcoming events (`startsAt > now`), ordered by `(startsAt ASC, id ASC)`, capped at `500`.

- **Request**:
  ```http
  GET /api/events HTTP/1.1
  Authorization: Bearer <valid-user-or-admin-jwt>
  ```
- **Status `200 OK` — Upcoming events found**:
  ```json
  {
    "events": [
      {
        "id": "8a4f2c10-6b3e-4d1a-9f5c-1234567890ab",
        "code": "FREE-MEETUP-2027",
        "name": "Open Source Meetup",
        "venue": "Indiranagar Hall",
        "category": "conference",
        "startsAt": "2027-01-15T10:00:00.000Z",
        "priceInPaise": 0,
        "seatsAvailable": 0
      },
      {
        "id": "9b5e3d21-7c4f-4e2b-8a6d-2345678901bc",
        "code": "SUMMER-2027",
        "name": "Summer Music Festival",
        "venue": "NSCI Dome, Mumbai",
        "category": "concert",
        "startsAt": "2027-06-15T18:00:00.000Z",
        "priceInPaise": 250000,
        "seatsAvailable": 497
      }
    ],
    "truncated": false,
    "limit": 500
  }
  ```
- **Status `200 OK` — No upcoming events**:
  ```json
  {
    "events": [],
    "truncated": false,
    "limit": 500
  }
  ```
- **Status `200 OK` — More than `500` upcoming events exist**:
  ```json
  {
    "events": ["...500 items..."],
    "truncated": true,
    "limit": 500
  }
  ```
- **Status `400 Bad Request` — Unexpected query parameter on `/api/events`** (e.g., `GET /api/events?sort=desc` or `GET /api/events?name=rock`):
  ```json
  {
    "statusCode": 400,
    "code": "VALIDATION_ERROR",
    "message": "Unrecognized key: \"sort\""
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
- **Status `500 Internal Server Error` — Unexpected DB/server error**:
  ```json
  {
    "statusCode": 500,
    "code": "INTERNAL_SERVER_ERROR",
    "message": "An unexpected error occurred"
  }
  ```

#### 2. `GET /api/events/search`

Returns upcoming events (`startsAt > now`) matching all supplied optional filters combined with `AND`, ordered by `(startsAt ASC, id ASC)`, capped at `500`.

- **Request (multiple filters combined, timezone `+05:30` percent-encoded as `%2B05:30`)**:
  ```http
  GET /api/events/search?name=%20%20Summer%20%20&category=Concert&from=2027-06-01T00:00:00%2B05:30&to=2027-06-30T23:59:59Z&minPrice=0&maxPrice=300000 HTTP/1.1
  Authorization: Bearer <valid-user-or-admin-jwt>
  ```
- **Status `200 OK` — Matching events**:
  ```json
  {
    "events": [
      {
        "id": "9b5e3d21-7c4f-4e2b-8a6d-2345678901bc",
        "code": "SUMMER-2027",
        "name": "Summer Music Festival",
        "venue": "NSCI Dome, Mumbai",
        "category": "concert",
        "startsAt": "2027-06-15T18:00:00.000Z",
        "priceInPaise": 250000,
        "seatsAvailable": 497
      }
    ],
    "truncated": false,
    "limit": 500
  }
  ```
- **Status `200 OK` — No matches** (or filters combined match nothing, or `from` and `to` fall in the past):
  ```json
  {
    "events": [],
    "truncated": false,
    "limit": 500
  }
  ```
- **Status `400 Bad Request` — Validation failures** (unknown parameter `?page=2`, repeated `?category=sports&category=concert`, object `?name[a]=b`, empty `?name=`, invalid `category`, invalid/no-TZ/date-only `from`/`to`, `from > to`, negative/decimal/`1e3`/over-max `minPrice`/`maxPrice`, `minPrice > maxPrice`):
  ```json
  {
    "statusCode": 400,
    "code": "VALIDATION_ERROR",
    "message": "minPrice: minPrice must be a whole number between 0 and 10000000; Unrecognized key: \"page\""
  }
  ```
- **Status `401 Unauthorized` — Missing, invalid, expired, or revoked Bearer token** (even when query params are invalid):
  ```json
  {
    "statusCode": 401,
    "code": "UNAUTHORIZED",
    "message": "Unauthorized"
  }
  ```
- **Status `500 Internal Server Error` — Unexpected DB/server error**:
  ```json
  {
    "statusCode": 500,
    "code": "INTERNAL_SERVER_ERROR",
    "message": "An unexpected error occurred"
  }
  ```

#### 3. Unsupported Methods on Search & Listing Paths

- `POST /api/events/search` -> **`404 Not Found`**:
  ```json
  {
    "statusCode": 404,
    "code": "NOT_FOUND",
    "message": "Route not found"
  }
  ```
- `PUT /api/events/search` (or `DELETE /api/events/search`) -> routed to M4's admin `/:id` handler (never reaches search):
  - No/invalid token -> `401 UNAUTHORIZED`
  - `USER` token -> `403 FORBIDDEN`
  - `ADMIN` token -> `400 VALIDATION_ERROR` (`"id: Invalid event ID format"`)

---

## 3. Design Decisions, Trade-offs & Recommendations

### Decision 1: Separate `EventQueryController` vs. Extending M4 `EventsController`

- **Options & Trade-offs**:
  - **Option A — Separate `EventQueryController` (`backend/src/controllers/eventQueryController.ts`)**:
    - _Pros_: Aligns 1-to-1 with the CQRS read/write split (`EventQueryController` -> `EventQueryService` for public user/admin reads; `EventsController` -> `EventsService` for admin mutations), leaves M4's `EventsController` constructor and tests untouched, and keeps each class focused and small.
    - _Cons_: Adds one extra controller file and one optional `eventQueryService?` dependency on `AppDependencies`.
  - **Option B — Extend M4 `EventsController` with `list` and `search`**:
    - _Pros_: Keeps all `/api/events` HTTP handlers in one class.
    - _Cons_: Forces `EventsController` to accept two services (making `eventQueryService` optional in its constructor or breaking M4 test setup) and mixes admin-only writes with general authenticated reads.
- **Recommendation**: **Option A — Separate `EventQueryController`**.

### Decision 2: Does `GET /api/events` Accept Filters Too, or Only `GET /api/events/search`?

- **Options & Trade-offs**:
  - **Option A — Only `GET /api/events/search` accepts filter query parameters; `GET /api/events` rejects any query parameters (`400`) and calls the same shared `EventQueryService.findUpcoming({})` method**:
    - _Pros_: Gives each endpoint a clear, distinct contract (`GET /api/events` = full upcoming list, `GET /api/events/search` = filtered upcoming search), catches mistakes where a caller sends `?sort=desc` or typos on `/api/events`, and still shares one service method, one pure query builder, and one `EventRepository.find` implementation.
    - _Cons_: Clients applying filters must target `/api/events/search` instead of `/api/events`.
  - **Option B — Both `GET /api/events` and `GET /api/events/search` accept the same 7 filters via `eventSearchQuerySchema` and call the same shared service method**:
    - _Pros_: Supports REST-style filtering directly on `/api/events` as well as `/api/events/search`.
    - _Cons_: Creates two duplicate endpoints with identical behavior (`GET /api/events?category=concert` vs `GET /api/events/search?category=concert`).
- **Recommendation**: **Option A — Only `GET /api/events/search` accepts filters; `GET /api/events` rejects query parameters with `400` and shares `EventQueryService.findUpcoming`**.

### Decision 3: Response Shape (`{ events, truncated, limit }` vs. `{ data }` vs. Bare Array)

- **Options & Trade-offs**:
  - **Option A — Object envelope `{ events: [...], truncated: boolean, limit: number }`**:
    - _Pros_: Consistent with M2/M3 (`{ user: ... }`) and M4 (`{ event: ... }`, which anticipated `{ events: [...] }`), allows returning safety-cap metadata (`truncated`, `limit`) immediately, and allows future growth (e.g., adding `pagination` or `total`) without breaking existing consumers.
    - _Cons_: Slightly more verbose than returning a bare array `[...]`.
  - **Option B — Generic `{ data: [...] }` object envelope**:
    - _Pros_: Also extensible for metadata and future pagination.
    - _Cons_: Inconsistent with M2/M3 (`user`) and M4 (`event`) resource-named envelopes.
  - **Option C — Bare JSON array `[...]`**:
    - _Pros_: Minimal payload.
    - _Cons_: Cannot communicate `truncated` / `limit` safety-cap status or grow to support pagination later without a breaking contract change.
- **Recommendation**: **Option A — Object envelope `{ events, truncated, limit }`**.

### Decision 4: Are Sold-Out Events (`seatsAvailable === 0`) Included in Results?

- **Options & Trade-offs**:
  - **Option A — Include sold-out events (`seatsAvailable >= 0`)**:
    - _Pros_: Enables the frontend to display sold-out upcoming events with a disabled Book button so users know an event exists and is sold out (and handles events whose seats later reopen on M8 cancellations).
    - _Cons_: Clients needing only bookable events check `event.seatsAvailable > 0` in UI logic.
  - **Option B — Exclude `seatsAvailable === 0` in the query (`WHERE seats_available > 0`)**:
    - _Pros_: Shows only events with open seats.
    - _Cons_: Prevents the frontend from rendering sold-out events with a disabled Book button.
- **Recommendation**: **Option A — Include sold-out events (`seatsAvailable === 0`)**.

### Decision 5: Computed `soldOut` Field & Internal Audit Fields (`createdAt`, `updatedAt`)

- **Options & Trade-offs**:
  - **Option A — Omit computed `soldOut` (return `seatsAvailable` only) AND omit `createdAt` / `updatedAt` from public list/search items (`id`, `code`, `name`, `venue`, `category`, `startsAt`, `priceInPaise`, `seatsAvailable`)**:
    - _Pros_: Avoids redundant derived boolean fields (`seatsAvailable === 0` is the single source of truth), omits internal admin audit timestamps (`createdAt`, `updatedAt`) from user-facing read endpoints (and avoids even selecting them from PostgreSQL), and keeps the public read contract minimal.
    - _Cons_: Frontend checks `event.seatsAvailable === 0` rather than reading `event.soldOut`, and list items carry 8 fields whereas M4 admin write responses (`POST`/`PUT`) carry 10 fields.
  - **Option B — Include `soldOut: boolean` and/or `createdAt` / `updatedAt`**:
    - _Pros_: Matches M4's 10-field `SerializedEvent` or provides a convenience flag.
    - _Cons_: Duplicates `seatsAvailable === 0` state and exposes internal audit timestamps to non-admin browsing endpoints.
- **Recommendation**: **Option A — Return `seatsAvailable` only (no `soldOut`) and exclude internal audit fields (`createdAt`, `updatedAt`)**.

### Decision 6: Price Filter Unit on the Wire (Paise vs. Rupees)

- **Options & Trade-offs**:
  - **Option A — Whole integer paise (`0..10_000_000`)**:
    - _Pros_: Matches `priceInPaise` stored in PostgreSQL and returned in responses, eliminates rupee-to-paise floating-point rounding bugs (`19.99 * 100`), and cleanly rejects decimals (`"10.5"`) and exponential strings (`"1e3"`).
    - _Cons_: Frontend converts user rupee inputs (`₹ * 100`) to paise before calling the API.
  - **Option B — Rupees (decimal strings converted server-side)**:
    - _Pros_: Slightly easier for manual `curl` calls.
    - _Cons_: Unit mismatch between query parameters and `priceInPaise` response field, and incompatible with rejecting `"10.5"`.
- **Recommendation**: **Option A — Whole integer paise**.

### Decision 7: Date-Only Values (`2027-01-15`) for `from` and `to`

- **Options & Trade-offs**:
  - **Option A — Reject date-only values with `400 VALIDATION_ERROR` (require full ISO 8601 datetime with explicit timezone `Z` or `±HH:MM`)**:
    - _Pros_: Enforces the rule that `from` and `to` carry an explicit timezone (a bare date `"2027-01-15"` has no timezone and differs by 5.5 hours between UTC and IST), matches M4's `startsAt` rule (`parseIsoDatetimeWithTimezone`), and avoids silent midnight assumptions.
    - _Cons_: Callers/frontend date pickers must format local day start/end into an ISO timestamp with explicit offset or `Z`.
  - **Option B — Accept `YYYY-MM-DD` and interpret in UTC (`from` -> `00:00:00.000Z`, `to` -> `23:59:59.999Z`)**:
    - _Pros_: Shorter manual query strings.
    - _Cons_: Contradicts the explicit-timezone requirement and silently assumes UTC regardless of caller timezone.
- **Recommendation**: **Option A — Reject date-only values with `400 VALIDATION_ERROR`**.

### Decision 8: `category` Case Rule

- **Options & Trade-offs**:
  - **Option A — Trim and lower-case `category` on query search (`?category=Concert` -> `'concert'`), rejecting values outside `concert | conference | sports | theatre` with `400`**:
    - _Pros_: Tolerates natural URL casing (`?category=Concert`, `?category=SPORTS`) while mapping cleanly to the PostgreSQL `EventCategory` enum, and enables `buildEventQuery` to normalize `name`, `venue`, and `category` uniformly before querying. (M4 `POST`/`PUT` remains unchanged and case-sensitive.)
    - _Cons_: More permissive on query casing than M4 JSON bodies.
  - **Option B — Case-sensitive lowercase exact match (`"CONCERT"` -> `400`), matching M4**:
    - _Pros_: Identical strictness across M4 bodies and M5 query params.
    - _Cons_: Rejects `?category=Concert` in user-typed/bookmarked URLs with `400`.
- **Recommendation**: **Option A — Trim and lower-case `category` in query search** (while keeping M4 `POST`/`PUT` untouched).

### Decision 9: Empty Query Parameter Values (`?name=`)

- **Options & Trade-offs**:
  - **Option A — Reject empty or whitespace-only values (`""`, `"   "`) with `400 VALIDATION_ERROR` uniformly across all 7 parameters**:
    - _Pros_: Consistent across every parameter (`?name=`, `?category=`, `?minPrice=`, `?from=` all obey one rule), aligns directly with rejecting empty `minPrice=`/`maxPrice=` and M4's blank-string rejection, and prevents silent no-op filters caused by malformed client query builders.
    - _Cons_: Frontend/client URL builders must omit unset filter keys rather than serializing `?name=`.
  - **Option B — Treat empty string `""` as "filter not sent" (at least for text parameters)**:
    - _Pros_: Tolerates raw HTML form serialization (`?name=&venue=`).
    - _Cons_: Either breaks empty `minPrice=`/`maxPrice=` rejection (`400`) or creates inconsistent per-field rules (`?name=` ignored while `?minPrice=` is `400`).
- **Recommendation**: **Option A — Uniformly reject empty/blank parameter values with `400 VALIDATION_ERROR`**.

### Decision 10: Maximum Result Cap (`500`) vs. Unbounded Results

- **Options & Trade-offs**:
  - **Option A — Cap results at `MAX_EVENT_QUERY_LIMIT = 500` using `take: 501` (`limit + 1` probe), returning `{ events, truncated, limit: 500 }` and documenting the cap in `README.md`**:
    - _Pros_: Prevents unbounded memory/serialization spikes when pagination is out of scope, requires only one database query (`LIMIT 501`, no extra `COUNT(*)`), signals truncation explicitly in the JSON response (`truncated: true`) and `README.md`, and gives callers actionable feedback to refine search filters.
    - _Cons_: Cannot browse past event #500 without narrowing filters until pagination is added later.
  - **Option B — Unbounded `findMany` with no limit**:
    - _Pros_: Returns every matching row regardless of count.
    - _Cons_: Risk of high memory usage and slow JSON responses as the `events` table grows.
- **Recommendation**: **Option A — Safety cap of `500` results with `truncated` and `limit` in the response and documented in `README.md`**.

### Decision 11: Database Index on `startsAt` (Avoiding Premature Optimization)

- **Options & Trade-offs**:
  - **Option A — Add ONE B-tree index `@@index([startsAt])` on `Event` in M5, while explicitly deferring indexes on `category`, `priceInPaise`, and GIN trigram indexes on `name`/`venue`**:
    - _Pros_: Every single M5 listing and search query unconditionally filters on `startsAt > now` and sorts primarily by `startsAt ASC` with `LIMIT 501`. Because historical past events accumulate permanently over time (never deleted on expiry), `startsAt` selectivity grows monotonically while M7 seat decrements never modify `startsAt` (preserving PostgreSQL HOT updates). Adding just this one structural index supports ordered upcoming scans without speculative multi-column or trigram indexing.
    - _Cons_: Adds one small migration and negligible index-write cost on admin `POST`/`PUT`/`DELETE`; on very small tables (hundreds of rows), PostgreSQL may choose a sequential scan anyway.
  - **Option B — Defer even `@@index([startsAt])` until production data growth / `EXPLAIN ANALYZE` proves a bottleneck**:
    - _Pros_: Zero schema migration in M5; a sequential scan + top-N heapsort over a few thousand rows already completes in single-digit milliseconds, and avoiding all indexing until measured avoids premature optimization.
    - _Cons_: As historical past events accumulate into tens/hundreds of thousands of rows, every `GET /api/events` will scan all past rows before discarding them.
- **Recommendation**: **Option A — Add `@@index([startsAt])` only (and defer all optional filter indexes `category`, `priceInPaise`, and `pg_trgm` GIN indexes on `name`/`venue` as premature optimization)**.

### Decision 12: Route Registration Order

- **Choice**: Register `GET /` and `GET /search` **before** all parameterized `/:id` routes (`PUT /:id`, `DELETE /:id`, and future `GET /:id`) inside `createEventsRouter` (`backend/src/routes/eventRoutes.ts`).
- **Why**: Express evaluates matching routes in registration order; placing `/search` before `/:id` guarantees `/api/events/search` is never parsed as an event `:id`.
- **Alternative**: Mount a separate `eventQueryRouter` before `eventsRouter` in `app.ts`. Functional, but spreads `/api/events` route precedence across two router mounts in `app.ts` instead of making ordering explicit in one file (`eventRoutes.ts`).

### Decision 13: Order of Checks

- **Choice**: Strictly enforce **`authenticate` (`401`) -> `validateQuery` (`400`) -> `EventQueryService` / `EventRepository.find` (`200` / `500`)**.
- **Why**: Unauthenticated callers must not probe query validation rules (`400`) or trigger database reads (`500`/`200`), and syntactically invalid queries must fail before reaching the service or PostgreSQL.
- **Alternative**: Validate query syntax before `authenticate`. Rejected because it leaks schema rules to unauthenticated callers and conflicts with M4's auth-first security boundary.

---

## 4. Acceptance Criteria

1. `GET /api/events` and `GET /api/events/search` require a valid unrevoked JWT (`USER` or `ADMIN` both receive `200`; missing/invalid/expired/revoked tokens return `401 UNAUTHORIZED` even when query parameters are invalid).
2. Both endpoints return only upcoming events (`startsAt > clock.now()`, excluding `startsAt === clock.now()` and including `clock.now() + 1ms`), include sold-out events (`seatsAvailable === 0`), sort deterministically by `(startsAt ASC, id ASC)`, apply the `500`-item safety cap with `{ events, truncated, limit }`, and perform zero database writes.
3. Each returned event contains strictly `{ id, code, name, venue, category, startsAt, priceInPaise, seatsAvailable }` with integer `priceInPaise`, ISO UTC `startsAt`, no `soldOut`, and no `createdAt`/`updatedAt`.
4. `GET /api/events/search` validates all 7 optional filters (`name`, `venue`, `category`, `from`, `to`, `minPrice`, `maxPrice`) strictly via Zod, rejects unknown keys, repeated keys (arrays), object-style keys (`?name[a]=b`), empty/blank values, un-timezoned or date-only timestamps, decimals/`"1e3"`/out-of-range prices, and `from > to` / `minPrice > maxPrice` with non-echoing `400 VALIDATION_ERROR` before calling the service/repository.
5. `name` and `venue` match trimmed, case-insensitive literal substrings (correctly handling `%`, `_`, `\`, `.*`, SQL strings like `' OR 1=1 --`, and Unicode letters) via parameterized Prisma queries.
6. Pure function `buildEventQuery(filters, clock)` is unit-tested without DB or HTTP, `EventQueryService` validates invariants and delegates to `EventRepository.find(query)` without touching Prisma/Express, `EventQueryController` never builds queries, and `/search` is registered before `/:id` routes.
7. `@@index([startsAt])` is migrated cleanly to `ticket_booking` and `ticket_booking_test`, `README.md` documents the `500`-result safety cap and `truncated` / `limit` fields, and failing tests (1–68) are shown before implementation followed by passing `typecheck`, `build`, `lint`, backend/frontend `test`, and `format:check` with zero `any` and zero `.env`/`.env.test` edits.

---

## 5. Test Plan & Required Test Cases

All 68 test cases below MUST be written failing first (TDD Red) before implementing M5 production code:

### Group A — `GET /api/events`: Listing

| #   | Test Case                                                                    | Verification                                                                                                                                |
| --- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Returns only upcoming events                                                 | Seed past and upcoming events; `GET /api/events` returns only upcoming ones.                                                                |
| 2   | Returns an empty result (not an error) when there are none                   | Empty `events` table (or only past events) -> `200`, `{ events: [], truncated: false, limit: 500 }`.                                        |
| 3   | An event that started a second ago is excluded                               | Seed event at `clock.now() - 1000ms` -> excluded from `GET /api/events`.                                                                    |
| 4   | An event starting exactly at the injected `now` is excluded                  | Seed event at `clock.now()` -> excluded from `GET /api/events`.                                                                             |
| 5   | An event starting one millisecond after `now` is included                    | Seed event at `clock.now() + 1ms` -> included in `GET /api/events`.                                                                         |
| 6   | Results are sorted by `startsAt` ascending                                   | Seed events out of chronological order -> returned in strictly ascending `startsAt` order.                                                  |
| 7   | Events with the same `startsAt` are ordered by `id` deterministically        | Seed multiple events with identical `startsAt`; verify ascending `id` tie-break and identical order across repeated calls.                  |
| 8   | Every returned event has exact contract fields in chosen envelope shape      | Assert `Object.keys(body).sort()` is `['events', 'limit', 'truncated']` and every item's keys equal the exact 8 public event keys.          |
| 9   | `priceInPaise` is an integer paise value and `startsAt` is an ISO UTC string | Verify `Number.isInteger(event.priceInPaise)` and `event.startsAt` ends with `'Z'` matching UTC ISO format (even if created with `+05:30`). |
| 10  | Sold-out events (`seatsAvailable === 0`) are included                        | Create event and decrement seats to `0`; assert it appears in `GET /api/events` (and `/search`) with `seatsAvailable: 0`.                   |
| 11  | Read-only idempotency: calling twice returns same result and writes nothing  | Call `GET /api/events` twice; assert identical responses and unchanged DB row count, `createdAt`, and `updatedAt`.                          |
| 12  | Both `USER` and `ADMIN` tokens are accepted                                  | Call `GET /api/events` (and `/search`) with valid `USER` and `ADMIN` tokens -> `200` with identical results.                                |

### Group B — Search: Each Filter Alone

| #   | Test Case                                                                    | Verification                                                                                                                                             |
| --- | ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 13  | `name` matches part of an event name, in any letter case                     | Seed `"Summer Rock Concert"`; search `name=rock`, `name=ROCK`, `name=SuMmEr` -> matches.                                                                 |
| 14  | `name` matches nothing returns empty result                                  | Search `name=nonexistent` -> `200`, `{ events: [], truncated: false, limit: 500 }`.                                                                      |
| 15  | `name` with surrounding spaces is trimmed                                    | Search `?name=%20%20rock%20%20` -> matches `"Summer Rock Concert"`.                                                                                      |
| 16  | `venue` matches part of a venue, in any letter case (and trims whitespace)   | Search `venue=dome`, `venue=DOME`, `venue=%20%20mumbai%20%20` -> matches `"NSCI Dome, Mumbai"`.                                                          |
| 17  | `category` returns only that category, for each of the four categories       | Seed all 4 categories; query each (`concert`, `conference`, `sports`, `theatre`, including mixed case like `Concert`) -> returns only matching category. |
| 18  | `from` returns events starting at or after `from`                            | Query `from=T2`; events before `T2` excluded, events `>= T2` included.                                                                                   |
| 19  | `to` returns events starting at or before `to`                               | Query `to=T2`; events `<= T2` included, events after `T2` excluded.                                                                                      |
| 20  | An event starting exactly at `from` is included                              | Seed event at `T2` (`T2 > now`), query `from=T2` -> included.                                                                                            |
| 21  | An event starting exactly at `to` is included                                | Seed event at `T2` (`T2 > now`), query `to=T2` -> included.                                                                                              |
| 22  | `minPrice` returns events costing at least that much                         | Seed events at `0`, `5000`, `10000`; `minPrice=5000` returns `5000` and `10000`.                                                                         |
| 23  | `maxPrice` returns events costing at most that much                          | Seed events at `0`, `5000`, `10000`; `maxPrice=5000` returns `0` and `5000`.                                                                             |
| 24  | Event costing exactly `minPrice` and one costing exactly `maxPrice` included | Query `minPrice=5000&maxPrice=10000`; events at `5000` and `10000` are both included, `4999` and `10001` excluded.                                       |
| 25  | Free events (`priceInPaise: 0`) included when range allows them              | Seed free (`0`) and paid (`5000`) events; test `minPrice=0`, `maxPrice=0`, and `minPrice=0&maxPrice=5000`.                                               |

### Group C — Search: Combined Filters

| #   | Test Case                                                                   | Verification                                                                                                                   |
| --- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| 26  | `name` and `category` together return only events matching both             | Seed concert `"Rock Night"` and conference `"Rock Tech"`; `name=rock&category=concert` returns only `"Rock Night"`.            |
| 27  | `venue` and price range (`minPrice` + `maxPrice`) together                  | Verify AND combination filters both venue substring and `[minPrice, maxPrice]`.                                                |
| 28  | `from`, `to` and `category` together                                        | Verify AND combination filters `[from, to]` window and exact category.                                                         |
| 29  | All seven filters at once                                                   | Send `name`, `venue`, `category`, `from`, `to`, `minPrice`, `maxPrice`; verify only events satisfying all 7 predicates return. |
| 30  | Individually matching filters with empty intersection return empty result   | Filter A matches event 1, Filter B matches event 2; combined `A & B` returns `{ events: [], truncated: false, limit: 500 }`.   |
| 31  | Filter combination never returns past events, even if `from` is in the past | Set `from` (and `to`) before `clock.now()` while past events exist in DB -> past events never returned.                        |
| 32  | `from` earlier than `now` and `to` later than `now` returns upcoming part   | Seed `past`, `now`, `now + 1h`, `now + 5h`; `from=now - 1h&to=now + 2h` returns only `now + 1h`.                               |
| 33  | Changing order of query parameters does not change the result               | Execute identical filter combinations in different parameter orders -> deep-equal responses.                                   |

### Group D — Search: Safe Text Matching

| #   | Test Case                                                                  | Verification                                                                                                                                             |
| --- | -------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 34  | `name=%` matches only names containing literal `%`, not everything         | Seed `"50% Off Show"` and `"Full Price Show"`; `name=%` (and `venue=%`) returns only the event with literal `%`.                                         |
| 35  | `name=_` matches only names containing literal `_`                         | Seed `"A_B Live"` and `"AXB Live"`; `name=_` (and `venue=_`) returns only `"A_B Live"` (never `"AXB Live"`).                                             |
| 36  | A backslash in `name` (and `venue`) is matched literally                   | Seed `"Part\\One"` and `"PartOne"`; `name=\` returns only `"Part\\One"`.                                                                                 |
| 37  | `name=' OR 1=1 --` returns empty result and no error (parameterized query) | HTTP test returns `200` empty result; repository unit test asserts parameterized Prisma call receives the string as a bound value, not concatenated SQL. |
| 38  | Text with Unicode letters (accented name) is matched correctly             | Seed `"Café Acoustic Night"`; search `name=café` and `name=CAFÉ` -> matches `"Café Acoustic Night"`.                                                     |
| 39  | Very long `name` / `venue` filter above maximum returns `400`              | Send `name` of `121` chars and `venue` of `201` chars -> `400 VALIDATION_ERROR` (verify `120` and `200` succeed with `200`).                             |
| 40  | Regex characters such as `.*` are matched literally                        | Seed `"Rock .* Live"` and `"Rock Show Live"`; search `name=.*` returns only `"Rock .* Live"`.                                                            |

### Group E — Search: Validation (Returns `400` in Unified Shape and Reads No Data)

| #   | Test Case                                                                      | Verification                                                                                                                                                         |
| --- | ------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 41  | `category` not in allowed list returns `400`                                   | Test `"music"`, `"workshop"`, `"concerts"`, `"123"` -> `400 VALIDATION_ERROR`, repo `find` not called. (Verify `CONCERT` is normalized to `concert` per Decision 8.) |
| 42  | `from` or `to` not a date returns `400`                                        | Send `"not-a-date"`, `"2027-02-30T10:00:00Z"` -> `400 VALIDATION_ERROR`, repo `find` not called.                                                                     |
| 43  | `from` or `to` without a timezone returns `400`                                | Send `"2027-01-15T10:00:00"` (and unencoded `+` turning into space) -> `400 VALIDATION_ERROR`, repo `find` not called.                                               |
| 44  | Date-only value follows Decision 7 (`400`)                                     | Send `from=2027-01-15` and `to=2027-01-15` -> `400 VALIDATION_ERROR`, repo `find` not called.                                                                        |
| 45  | `from` after `to` returns `400`                                                | Send `from=2027-06-02T00:00:00Z&to=2027-06-01T00:00:00Z` -> `400 VALIDATION_ERROR`, repo `find` not called (equal `from === to` succeeds `200`).                     |
| 46  | `minPrice` / `maxPrice` negative, decimal, `"abc"`, `"1e3"`, empty, or `> max` | Test `"-1"`, `"10.5"`, `"abc"`, `"1e3"`, `""`, `"10000001"` for both `minPrice` and `maxPrice` -> `400 VALIDATION_ERROR`, repo `find` not called.                    |
| 47  | `minPrice` greater than `maxPrice` returns `400`                               | Send `minPrice=5000&maxPrice=1000` -> `400 VALIDATION_ERROR`, repo `find` not called (equal `minPrice === maxPrice` succeeds `200`).                                 |
| 48  | Unknown query parameter returns `400`                                          | Send `?sort=desc` and `?page=2` on `/api/events/search` (and `?sort=desc` / `?name=rock` on `/api/events`) -> `400 VALIDATION_ERROR`, repo `find` not called.        |
| 49  | Repeated parameter (array) returns `400`                                       | Send `?category=sports&category=concert`, `?name=a&name=b`, `?minPrice=100&minPrice=200` -> `400 VALIDATION_ERROR`, repo `find` not called.                          |
| 50  | Empty parameter value follows Decision 9 (`400`)                               | Send `?name=`, `?name=%20%20%20`, `?venue=`, `?category=`, `?from=`, `?to=`, `?minPrice=`, `?maxPrice=` -> `400 VALIDATION_ERROR`, repo `find` not called.           |
| 51  | Object-style parameter `?name[a]=b` returns `400`                              | Send `GET /api/events/search?name[a]=b` (and direct schema check `{ name: { a: 'b' } }`) -> `400 VALIDATION_ERROR`, repo `find` not called.                          |
| 52  | `400` says which parameters failed and does not echo raw input back            | Send sentinel raw values (e.g. `"RAW_SECRET_999"`) across failing params -> `400` `message` names failing keys and contains zero sentinel strings.                   |

### Group F — Authentication & Route Precedence

| #   | Test Case                                                                  | Verification                                                                                                                                                                                      |
| --- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 53  | No token returns `401` on both endpoints                                   | `GET /api/events` and `GET /api/events/search` without `Authorization` -> `401 UNAUTHORIZED`.                                                                                                     |
| 54  | Invalid, expired, or revoked token returns `401`                           | Bad signature, expired (via `Clock`), and logged-out tokens -> `401 UNAUTHORIZED` on both endpoints.                                                                                              |
| 55  | Invalid query with no token returns `401`, not `400`                       | `GET /api/events/search?minPrice=abc&sort=desc` without token -> `401 UNAUTHORIZED` (auth runs before validation).                                                                                |
| 56  | `/api/events/search` is not captured by an `:id` route                     | App mounting both M4 (`EventsService`) and M5 (`EventQueryService`) routes serves `GET /api/events/search` with `200` (never `400`/`404` reading `"search"` as ID).                               |
| 57  | Other methods on these paths do not reach search and return M1 error shape | `POST /api/events/search` (`404 NOT_FOUND`), `PUT /api/events/search` (`401`/`403`/`400` via M4 `/:id`, zero `eventQueryService` calls), `PUT /api/events` (`404`), `DELETE /api/events` (`404`). |

### Group G — Unit Tests (No Database, No HTTP)

| #   | Test Case                                                                      | Verification                                                                                                                                                                          |
| --- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 58  | Filter-to-query function: each filter alone produces expected query object     | Test `buildEventQuery` with each of the 7 filters individually and all together; assert exact `EventQuery` shape, `orderBy`, and `limit`.                                             |
| 59  | `buildEventQuery` always includes `startsAfter` using injected `Clock`         | Verify `startsAfter` equals `clock.now()` both with `{}` and when `from` is present; mutate `Clock` and assert `startsAfter` tracks it.                                               |
| 60  | `buildEventQuery` normalizes `name`, `venue`, and `category`                   | Pass `"  Summer  "`, `"  Dome  "`, `"  CONCERT  "`; assert `nameContains === 'Summer'`, `venueContains === 'Dome'`, `category === 'concert'`.                                         |
| 61  | `buildEventQuery` leaves out filters that were not sent                        | Call `buildEventQuery({}, clock)` and single-filter inputs; assert omitted keys are absent (`'nameContains' in query === false`, etc.).                                               |
| 62  | `EventQueryService` passes built query to fake repo unchanged & returns result | Mock `EventRepository.find`; assert `find` receives exact `EventQuery` from `buildEventQuery` and service returns exact repo result object.                                           |
| 63  | `EventQueryService` never calls repository when validation fails               | Call `findUpcoming` directly with invalid inputs (`from > to`, `minPrice > maxPrice`, blank `name`, bad `category`, `-1`, `10.5`) -> rejects `ValidationError`, `find` calls `=== 0`. |
| 64  | `PrismaEventRepository` translates `EventQuery` into the right Prisma call     | Pass fake `PrismaClient`; assert `prisma.event.findMany` arguments (`where.AND`, `orderBy`, `take: query.limit + 1`, `select`, escaped literal `contains`, bound values).             |

### Group H — Data Safety & Contract

| #   | Test Case                                                                     | Verification                                                                                                                                                                                     |
| --- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 65  | Database failure returns generic `500` shape with no SQL/table/stack leaks    | Stub repo throwing `Error('SELECT * FROM events WHERE secret_col=1')` -> `500 INTERNAL_SERVER_ERROR`, no SQL, `"events"`, or `"stack"` in response body/text.                                    |
| 66  | Response never includes internal fields (`createdAt`, `updatedAt`, `soldOut`) | Assert `'createdAt' in item === false`, `'updatedAt' in item === false`, `'soldOut' in item === false` on every returned event object.                                                           |
| 67  | Very large result follows safety-cap rule (`500`, `truncated`, `limit`)       | Seed `501` upcoming events; assert `events.length === 500`, `truncated === true`, `limit === 500`. Seed `500`; assert `events.length === 500`, `truncated === false`.                            |
| 68  | Reasonable response time on a seeded set of a few thousand events             | Seed `2,500`–`3,000` events in `ticket_booking_test`, time `GET /api/events` and `GET /api/events/search`, and record elapsed milliseconds in test output without hard-failing on machine speed. |

### Planned Non-Weakening Update to M4 Test Fixture

- `backend/tests/eventsService.test.ts`: Update `createFakeRepo()` to add `find: jest.fn()` so M4's fake `EventRepository` satisfies the extended `EventRepository` interface without altering any M4 behavior or assertions.

---

## 6. Out of Scope

- **Pagination & Custom Sorting (`?page`, `?cursor`, `?sort`)**: rejected with `400 VALIDATION_ERROR` as unknown query parameters.
- **Full-Text Search, Fuzzy Matching & Caching**: out of scope.
- **Single Event Detail (`GET /api/events/:id`)**: out of scope.
- **Seat Additions (M6) & Bookings / Cancellations (M7–M8)**: out of scope.
- **Any Changes to M4 `POST`/`PUT`/`DELETE` Behavior**: out of scope.
- **Frontend Listing/Search UI**: deferred to frontend module(s).
- **Git Commits**: no commits created by the agent (`AGENTS.md`).

---

## 7. Dependencies

No new npm dependencies are required for M5 (reuses `express`, `zod`, `@prisma/client`, `prisma`, `typescript`, `jest`, `supertest`, and existing M1/M3/M4 modules).
