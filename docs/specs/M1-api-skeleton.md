# M1 Specification: API Skeleton & PostgreSQL/Prisma Foundation

## 1. Objective

Establish the backend API skeleton in `backend/` with dependency injection (`createApp(deps)` / `server.ts`), `/api` routing, strict Zod environment configuration, local PostgreSQL connectivity via Prisma (no Docker), strict test-database isolation (`*_test`), Zod request validation middleware rejecting unknown fields, centralized error handling (`{ statusCode, code, message }`), and an injectable `Clock`.

This module establishes the runtime and testing backbone for all subsequent backend modules without introducing authentication, Prisma schema models, or business endpoints.

---

## 2. Requirements

### R1. Application Factory (`createApp(deps)`) & Server Entrypoint (`server.ts`)

- `backend/src/app.ts` MUST export `createApp(deps: AppDependencies): Express` and `AppDependencies`.
- `createApp(deps)` MUST remain a pure factory:
  - It MUST NOT read `process.env` directly.
  - It MUST NOT load `.env` files or instantiate `PrismaClient`.
  - It MUST NOT call `app.listen(...)`.
- `AppDependencies` MUST accept:
  - `db`: database client dependency (providing health-check query execution via Prisma)
  - `clock`: injectable `Clock` dependency
  - `testRouter` (optional): Express `Router` for test-only routes mounted under `/api/_test` (see R9)
- `backend/src/server.ts` MUST serve as the composition root:
  - Loads and validates runtime configuration from environment variables (failing fast on missing/invalid config before creating the app or binding a port).
  - Instantiates the Prisma client (`DATABASE_URL`) and system `Clock`.
  - Passes dependencies into `createApp(deps)`.
  - Calls `app.listen(config.port, ...)` and registers graceful shutdown handlers (`SIGINT`, `SIGTERM`) to close the HTTP server and disconnect Prisma cleanly.

### R2. `/api` Routing Structure & Health Endpoint

- All application routes MUST be mounted under the `/api` prefix (e.g. via an `apiRouter` mounted at `app.use('/api', apiRouter)`).
- Expose a minimal infrastructure health endpoint under `/api`:
  - `GET /api/health`
  - Executes a lightweight read-only connectivity query against PostgreSQL via Prisma (`SELECT 1`).
  - Reads the current timestamp from the injected `Clock`.
  - Responds with HTTP `200` and JSON:
    ```json
    {
      "status": "ok",
      "database": "up",
      "timestamp": "2026-12-11T09:24:54.000Z"
    }
    ```
  - If the database query fails, forwards the error to the central error middleware (returning `500` without leaking database credentials, SQL, or internal stack traces).
- Because all routes live under `/api`, M0's root `GET /health` route is replaced by `GET /api/health`. Requests to `/health` or any other unmatched path MUST fall through to the 404 handler.
- Enable `express.json()` middleware prior to route matching.

### R3. Environment Configuration & Secret Hygiene

- Provide a pure configuration parser `parseConfig(rawEnv: Record<string, string | undefined>): AppConfig` validated with Zod, and a file-aware loader `loadConfig()` in `backend/src/config/env.ts`.
- Supported environment variables in M1:
  - `NODE_ENV`: optional, `'development' | 'test' | 'production'`, defaults to `'development'`.
  - `PORT`: optional integer in `1..65535`, defaults to `3000` when unset/empty; invalid values MUST fail validation.
  - `DATABASE_URL`: **required** non-empty PostgreSQL connection URL (`postgresql://` or `postgres://`) with a non-empty database name path segment. Startup MUST fail immediately with a clear error if `DATABASE_URL` is missing, empty, or malformed.
- Environment file loading behavior:
  - When `NODE_ENV === 'test'`, `loadConfig()` MUST load `backend/.env.test` (if present) and MUST NOT load `backend/.env`.
  - When `NODE_ENV !== 'test'`, `loadConfig()` MUST load `backend/.env` (if present).
  - Already-set process environment variables take precedence (standard `dotenv` non-override behavior).
- **Strict `.env` / `.env.test` non-interference rule**:
  - Implementation, tests, scripts, and tooling MUST NEVER read, print, log, or modify `backend/.env` or `backend/.env.test` directly (outside standard `dotenv` loading into `process.env` at runtime).
  - Update `backend/.env.example` (tracked in git) with non-secret placeholder values only:
    ```env
    # Backend server configuration
    # Copy to .env for local development and .env.test for automated tests.
    NODE_ENV=development
    PORT=3000

    # Local PostgreSQL connection string (locally installed PostgreSQL, no Docker).
    # Development database: ticket_booking
    # Test database (.env.test): ticket_booking_test
    DATABASE_URL="postgresql://YOUR_DB_USER:YOUR_DB_PASSWORD@localhost:5432/ticket_booking?schema=public"
    ```

### R4. Local PostgreSQL Integration via Prisma (No Docker, No Models)

- Use the developer's locally installed PostgreSQL server directly via `DATABASE_URL`:
  - Development database name: `ticket_booking`
  - Test database name: `ticket_booking_test`
- **No Docker**: Do NOT add `Dockerfile`, `docker-compose.yml`, Testcontainers, or any container dependency.
- Configure Prisma in `backend/prisma/schema.prisma`:
  - `datasource db` with `provider = "postgresql"` and `url = env("DATABASE_URL")`.
  - `generator client` with `provider = "prisma-client-js"`.
  - **Zero Prisma models** in M1 (`schema.prisma` contains no `model` blocks).
- Generate Prisma Client using `--allow-no-models` and add an npm script `"prisma:generate": "prisma generate --allow-no-models"` in `backend/package.json`.
- Provide a Prisma client lifecycle module (e.g. `backend/src/db/prisma.ts`) exporting:
  - `createPrismaClient(databaseUrl: string): PrismaClient`
  - `createDatabaseClient(prisma: PrismaClient): DatabaseClient` implementing `ping(): Promise<void>` via `await prisma.$queryRaw\`SELECT 1\``.
- Do NOT execute `prisma migrate` commands or create/drop databases programmatically during M1 since no models exist yet; the developer manages local PostgreSQL databases (`ticket_booking`, `ticket_booking_test`) and `.env` / `.env.test`.

### R5. Test Database Safety Guard (`_test` Enforcement)

- Tests MUST refuse to run against any database whose name does not end in `_test`.
- Provide a pure helper `extractDatabaseName(databaseUrl: string): string` and `assertTestDatabaseUrl(databaseUrl: string | undefined): string` (in `backend/src/config/env.ts` or `backend/src/db/testGuard.ts`):
  - Validates `databaseUrl` is present and parses as a valid `postgres://` or `postgresql://` URL.
  - Extracts the database name from `url.pathname` (stripping the leading `/`, trimming/decoding cleanly).
  - Throws an explicit error if the database name is empty or does not end with `_test`.
- Enforce the guard in **two places**:
  1. **Config parser (`parseConfig` / `loadConfig`)**: Whenever `nodeEnv === 'test'`, `assertTestDatabaseUrl(databaseUrl)` is executed automatically so any app startup in test mode fails against a non-`_test` DB.
  2. **Jest `globalSetup` (`backend/tests/setup/globalSetup.ts`, wired in `backend/jest.config.cjs`)**: Loads `backend/.env.test` (if present, never `backend/.env`) and runs `assertTestDatabaseUrl(process.env.DATABASE_URL)` before any test suite executes. If `DATABASE_URL` is missing or its database name does not end in `_test`, Jest aborts the entire test run immediately with a non-zero exit code.

### R6. Zod Validation Middleware (Rejecting Unknown Fields)

- Implement Zod request validation middleware in `backend/src/middleware/validate.ts` (e.g., `validateBody(schema)` and/or `validateRequest({ body?, query?, params? })`).
- **Unknown-field rejection guarantee**:
  - Object schemas MUST reject unrecognized keys (unknown fields).
  - If a caller passes a `z.ZodObject` schema without `.strict()`, the middleware MUST enforce `.strict()` automatically before parsing, in addition to supporting `z.strictObject(...)` schemas directly.
- Express 5 compatibility:
  - Validated `req.body` MAY be replaced with `result.data` (typed/trimmed/transformed output).
  - Because `req.query` is a read-only getter in Express 5, query/params validation (if supported) MUST NOT attempt direct reassignment of `req.query` (store validated query/params on `res.locals` if validated, or keep validation non-mutating for `req.query`).
- On validation failure, the middleware MUST forward a `ValidationError` (HTTP `400`, `code: 'VALIDATION_ERROR'`, concise descriptive `message` summarizing the issue(s), including unrecognized key names) to `next(err)` so the central error middleware formats the response.

### R7. Central Error Middleware & Unified Error Response Shape

- Implement an explicit application error class `AppError` (e.g. in `backend/src/errors/AppError.ts`) carrying:
  - `statusCode: number`
  - `code: string`
  - `message: string`
- Provide explicit helper subclasses/factories used in M1:
  - `ValidationError` (`400`, `'VALIDATION_ERROR'`)
  - `NotFoundError` (`404`, `'NOT_FOUND'`)
- Implement a catch-all 404 handler (`notFoundHandler`) mounted after all routes that calls `next(new NotFoundError('Route not found'))`.
- Implement a central Express error-handling middleware (`errorHandler` in `backend/src/middleware/errorHandler.ts`) mounted last with signature `(err: unknown, req: Request, res: Response, next: NextFunction): void`.
- Every error response produced by the API MUST share the **exact** 3-field JSON shape (no extra top-level properties such as `details`, `errors`, `stack`, or `error`):
  ```json
  {
    "statusCode": 400,
    "code": "VALIDATION_ERROR",
    "message": "Human-readable error description"
  }
  ```
- Error mapping rules in `errorHandler`:
  - `if (res.headersSent) { next(err); return; }`
  - `AppError` instances -> `err.statusCode`, `{ statusCode: err.statusCode, code: err.code, message: err.message }`.
  - Malformed JSON body errors from `express.json()` (`SyntaxError` with `status === 400` and `'body' in err`) -> `400`, `{ statusCode: 400, code: 'INVALID_JSON', message: 'Invalid JSON payload' }`.
  - Any other unexpected/unhandled error (sync throw, Express 5 rejected async promise, Prisma error, or non-`Error` value) -> `500`, `{ statusCode: 500, code: 'INTERNAL_SERVER_ERROR', message: 'An unexpected error occurred' }`.
  - Unexpected `500` responses MUST NEVER include internal error messages, SQL errors, connection strings, or stack traces.

### R8. Injectable `Clock`

- Define `Clock` interface in `backend/src/utils/clock.ts`:
  ```ts
  export interface Clock {
    now(): Date;
  }
  ```
- Export `systemClock: Clock = { now: () => new Date() }` for `server.ts`.
- Inject `clock` through `AppDependencies` into `createApp(deps)` and use it in `GET /api/health` (`timestamp: deps.clock.now().toISOString()`).

### R9. Test-Only Routes for Exercising Validation & Errors

- M1 MUST NOT contain authentication routes, domain models, or business endpoints.
- To exercise validation middleware and error handling through full Express HTTP requests without shipping test endpoints in production/development builds:
  - `AppDependencies` accepts an optional `testRouter?: Router` (never passed by `server.ts`).
  - When `deps.testRouter` is provided, `createApp` mounts it at `/api/_test` inside the `/api` router before the 404 handler and central error middleware.
  - Test suites mount test-only routes onto `testRouter` (e.g., `POST /api/_test/validate` with `validateBody(...)`, `GET /api/_test/error` throwing synchronously, `GET /api/_test/async-error` rejecting asynchronously).

### R10. Code Quality & Process Constraints (`AGENTS.md`)

- **Strict TypeScript**: `npm --prefix backend run typecheck` and `build` pass with zero errors; no `any` anywhere in `src/` or `tests/`.
- **ESLint & Prettier**: `npm --prefix backend run lint` (`--max-warnings=0`) and root Prettier check pass cleanly.
- **TDD Workflow**: Write failing automated tests first and demonstrate the failure output before writing implementation code.
- **No Commits**: Leave all changes uncommitted for user review.

---

## 3. Acceptance Criteria

1. **Pure App Factory & Composition Root**: `createApp(deps)` constructs and returns an `Express` app using injected `db` and `clock` without reading `process.env` or calling `listen`; `server.ts` loads env config, connects Prisma, and starts the server.
2. **Unified `/api` Routing**: `GET /api/health` returns `200` with `{ status: 'ok', database: 'up', timestamp }` using `clock.now().toISOString()`. Root `GET /health` and unknown `/api/*` paths return `404` in `{ statusCode, code, message }`.
3. **Fail-Fast Env Config**: `parseConfig` / `loadConfig` validates `PORT`, `NODE_ENV`, and required `DATABASE_URL` with Zod; missing or invalid `DATABASE_URL` throws immediately before server startup.
4. **Secret Isolation**: `backend/.env` and `backend/.env.test` are never read, printed, or edited by code changes or scripts; `backend/.env.example` contains valid placeholder config (`NODE_ENV`, `PORT`, `DATABASE_URL`).
5. **Local PostgreSQL + Prisma (Zero Models, No Docker)**: `backend/prisma/schema.prisma` defines PostgreSQL datasource and `prisma-client-js` generator with zero models; `prisma generate --allow-no-models` succeeds; `GET /api/health` executes a real query (`SELECT 1`) against `ticket_booking_test`.
6. **Test DB `_test` Guard**: Jest `globalSetup` loads `backend/.env.test` (never `.env`) and aborts the test run if `DATABASE_URL` is missing or its database name does not end in `_test`.
7. **Strict Validation Middleware**: Zod middleware rejects invalid bodies and unknown fields with `400` in `{ statusCode: 400, code: 'VALIDATION_ERROR', message }`.
8. **Central Error Handling**: Every error (400 validation, 400 invalid JSON, 404 not found, 500 unexpected sync/async) returns strictly `{ statusCode, code, message }`; 500 responses never leak internal error messages or stack traces.
9. **Injectable Clock**: Injecting a fixed `Clock` into `createApp(deps)` produces deterministic timestamps in `GET /api/health`.
10. **Checks Pass**: `npm --prefix backend run typecheck`, `build`, `lint`, `test`, and root `format:check` all pass with exit code `0`, and failing-first TDD output is shown prior to implementation.

---

## 4. Test Plan & Required Test Cases

All 7 required test cases MUST be implemented in `backend/tests/` (written failing first before implementation):

| #   | Test Case                                                 | Test Setup & Verification                                                                                                                                                                                                                                                                                                                                                                             |
| --- | --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | **Unknown route returns 404 in the error shape**          | Send `GET /api/unknown-route` and `GET /unknown-route` (and `GET /health`) to `createApp(deps)`. Assert HTTP `404` and exact keys `Object.keys(body)` equal `['statusCode', 'code', 'message']` with `statusCode: 404`, `code: 'NOT_FOUND'`, and non-empty `message`.                                                                                                                                 |
| 2   | **Invalid body returns 400**                              | Send `POST /api/_test/validate` (via test-only `testRouter` using `validateBody(strictSchema)`) with missing required fields, wrong field types, and malformed JSON. Assert HTTP `400` and exact `{ statusCode: 400, code, message }` shape (`VALIDATION_ERROR` / `INVALID_JSON`).                                                                                                                    |
| 3   | **Unknown fields are rejected**                           | Send `POST /api/_test/validate` with all valid expected fields PLUS an unrecognized extra property (`extraField: 'unexpected'`). Assert both `z.strictObject(...)` and plain `z.object(...)` passed to `validateBody` reject with HTTP `400` and `{ statusCode: 400, code: 'VALIDATION_ERROR', message }` mentioning the unrecognized field.                                                          |
| 4   | **Unexpected error returns 500 without internal details** | Hit test-only routes `GET /api/_test/error` (sync `throw new Error('SECRET_DB_PASSWORD_LEAK')`) and `GET /api/_test/async-error` (async rejection `throw new Error('INTERNAL_SQL_STACK')`). Assert HTTP `500`, exact `{ statusCode: 500, code: 'INTERNAL_SERVER_ERROR', message: 'An unexpected error occurred' }`, and verify neither the secret message nor `'stack'` appears in the response text. |
| 5   | **Missing `DATABASE_URL` stops startup**                  | Call `parseConfig({ PORT: '3000', NODE_ENV: 'development' })` (and `{ DATABASE_URL: '' }`) plus a `startServer` / bootstrap unit test with mocked config/env missing `DATABASE_URL`. Assert it throws a configuration error referencing `DATABASE_URL` and never calls `app.listen`.                                                                                                                  |
| 6   | **The app can query the test database**                   | Integration test constructing a real `PrismaClient` from `process.env.DATABASE_URL` (pointing to `ticket_booking_test` via `.env.test`), passing `createDatabaseClient(prisma)` and a deterministic `Clock` to `createApp(deps)`, calling `GET /api/health` via Supertest, asserting HTTP `200`, `{ status: 'ok', database: 'up', timestamp: ... }`, and disconnecting Prisma cleanly in `afterAll`.  |
| 7   | **A non-test database name stops the test run**           | Unit-test `assertTestDatabaseUrl` and the Jest `globalSetup` guard function with `postgresql://user:pass@localhost:5432/ticket_booking`, `.../ticket_booking_prod`, empty DB path `.../`, and missing `DATABASE_URL`. Assert each throws/aborts immediately, while `.../ticket_booking_test` succeeds.                                                                                                |

### Planned Updates to M0 Tests

- `backend/tests/health.test.ts`: Update M0's `GET /health` smoke test to `GET /api/health` (passing a stub `DatabaseClient` and deterministic `Clock`), assert the 404 response body matches `{ statusCode: 404, code: 'NOT_FOUND', message }`, and update the malformed JSON test to hit an `/api/*` route and assert `{ statusCode: 400, code: 'INVALID_JSON', message }`.
- `backend/tests/env.test.ts`: Remove the M0 test that called `loadEnv()` against `backend/.env` (to uphold the rule never to read `backend/.env` in tests and avoid failing the `_test` guard), expand tests to cover `parseConfig` with `DATABASE_URL`, missing `DATABASE_URL`, invalid `PORT`, `NODE_ENV=test` non-`_test` rejection, and parsing `backend/.env.example`.

---

## 5. Out of Scope (Deferred to M2 and Later)

- **Prisma Models & Migrations**: No `User`, `Event`, `Booking`, or dummy models; no `prisma migrate` scripts or SQL schema tables.
- **Authentication & Authorization**: `JWT_SECRET`, password hashing, auth middleware, `/api/auth/register`, `/api/auth/login`, role-based access control.
- **Business Endpoints**: Events listing/CRUD, ticket bookings, cancellations, seat availability logic.
- **Docker / Containerization**: No `Dockerfile` or `docker-compose.yml`.
- **Frontend Changes**: `frontend/` remains unchanged in M1.
- **Production Hardening Extras**: CORS policy tuning, rate limiting, Swagger/OpenAPI generation, structured logging libraries (e.g. `pino`/`winston`), request IDs, and deployment configs.
- **Git Commits**: No commits are created by the agent (`AGENTS.md`).

---

## 6. Design Decisions & Alternatives

### Decision 1: Prisma 6 (`prisma@^6`, `@prisma/client@^6`) with `--allow-no-models`

- **Choice**: Use Prisma ORM v6 with `prisma-client-js` and `prisma generate --allow-no-models`.
- **Why**: M1 explicitly prohibits defining models ("No auth, no models, no business endpoints"). Prisma 6 officially supports generating a raw-query-capable `PrismaClient` from a zero-model `schema.prisma` using `--allow-no-models`, writes generated artifacts into `node_modules/@prisma/client` without polluting `src/`, and works natively with CommonJS + `ts-jest` without extra driver-adapter dependencies.
- **Alternative**: Use Prisma ORM v7 (`prisma@^7`, `@prisma/client@^7`, `@prisma/adapter-pg`, `pg`, `@types/pg`) with `prisma.config.ts` and `moduleFormat = "cjs"`. Prisma 7 removed `--allow-no-models` and requires at least one model (e.g. a temporary `_Placeholder` model) in `schema.prisma`, plus extra `pg` adapter dependencies and generated `.ts` source output inside `src/`. Deferred unless the user explicitly prefers Prisma 7 with a placeholder model.

### Decision 2: Move Health Route Under `/api` (`GET /api/health`)

- **Choice**: Mount all routes under `/api` via `apiRouter`, moving M0's `GET /health` to `GET /api/health` and letting root `GET /health` return 404.
- **Why**: Directly satisfies the M1 requirement **"all routes under `/api`"** with zero exceptions and lets `GET /api/health` validate both `DatabaseClient` connectivity and `Clock` injection.
- **Alternative**: Keep M0's root `GET /health` as a standalone liveness probe outside `/api` while adding `/api/health` (or `/api/ready`). Rejected because it leaves a route outside `/api`, contradicting "all routes under `/api`".

### Decision 3: Test-Only Routes via Optional `deps.testRouter`

- **Choice**: Accept an optional `testRouter?: Router` in `AppDependencies` that `createApp` mounts at `/api/_test` only when provided by tests.
- **Why**: Keeps production `server.ts` and `src/` completely free of test endpoints while allowing integration/unit tests to exercise the exact `validateBody` middleware, 404 handler, and central `errorHandler` over real HTTP requests under `/api/_test/*`.
- **Alternative**: Include built-in `/api/_test/*` routes inside `src/app.ts` gated by an `enableTestRoutes: boolean` flag (or `NODE_ENV === 'test'`). Rejected so test route definitions never reside inside production `src/` bundles.

### Decision 4: Enforce `.strict()` Automatically in Validation Middleware

- **Choice**: `validateBody` accepts `z.ZodObject` (or any Zod schema) and automatically applies `.strict()` when given a `z.ZodObject`, while encouraging `z.strictObject(...)` in schema definitions.
- **Why**: Guarantees unknown fields are always rejected with `400` even if a future author writes `z.object(...)` without remembering `.strict()`.
- **Alternative**: Require callers to always use `z.strictObject(...)` or `.strict()` manually and pass generic `z.ZodType` straight to `safeParse`. Simpler middleware, but fails silently if a future schema omits strictness.

### Decision 5: Strictly 3-Field Error Shape (`statusCode`, `code`, `message`)

- **Choice**: Return `{ statusCode, code, message }` with no extra top-level fields (`details`, `errors`, `stack`), summarizing Zod validation failures into `message`.
- **Why**: Matches the M1 requirement **"central error middleware with one response shape: `statusCode`, `code`, `message`"** literally and prevents schema drift or accidental stack-trace leaks.
- **Alternative**: Add an optional `details?: string[]` field for validation errors. Rejected because it introduces two slightly different response shapes rather than one uniform shape.

### Decision 6: Dual-Layer Test Database Isolation (`globalSetup` + `parseConfig`)

- **Choice**: Load `backend/.env.test` and run `assertTestDatabaseUrl` in Jest `globalSetup` before any test file runs, AND enforce `assertTestDatabaseUrl` inside `parseConfig` whenever `nodeEnv === 'test'`.
- **Why**: Aborts the entire Jest run immediately if `.env.test` is missing or points to a non-`_test` database, while also preventing accidental execution against `ticket_booking` if `loadConfig` is invoked outside Jest with `NODE_ENV=test`.
- **Alternative**: Enforce the `_test` check only inside individual DB integration test files (`beforeAll`). Rejected because a failing/misconfigured DB check in one suite would not stop other test files from running.

### Decision 7: Fail Fast on Invalid `PORT`

- **Choice**: Validate `PORT` strictly via Zod in `parseConfig` (default `3000` when undefined/empty, throw on non-integer or out-of-range values like `'abc'` or `'0'`).
- **Why**: Prevents silent misconfiguration at startup ("config from environment variables; startup fails if a required one is missing") and treats malformed env vars consistently with `DATABASE_URL`.
- **Alternative**: Keep M0's `parsePort` fallback to `3000` for invalid `PORT` strings while failing only on missing/invalid `DATABASE_URL`. Retained easily if preferred, though fail-fast is safer.

### Decision 8: Narrow `DatabaseClient` Interface in `AppDependencies`

- **Choice**: Inject `db: DatabaseClient` (`{ ping(): Promise<void> }`) implemented by `createDatabaseClient(prisma)` in `backend/src/db/prisma.ts`, rather than typing `AppDependencies` directly to full `PrismaClient`.
- **Why**: Honors `AGENTS.md` **"No `any`"** cleanly: pure unit tests (for 404, validation, 500 errors, fixed clock) can construct a 1-method stub `{ ping: async () => {} }` with zero `any` and zero unsafe type casts, while DB integration tests pass `createDatabaseClient(realPrismaClient)`.
- **Alternative**: Pass `prisma: PrismaClient` directly in `AppDependencies`. Simpler for M2+ model queries, though unit tests that do not need DB must either instantiate `PrismaClient` or use mock wrappers. (M2 can expand `AppDependencies` with `prisma` or repositories cleanly.)

---

## 7. Proposed Dependencies (Pending User Approval)

Per `AGENTS.md` (_"Ask before adding a dependency"_), approval is requested before installing:

- **Runtime dependencies (`backend/package.json` `dependencies`)**:
  - `zod` (`^4.x`): schema validation for environment config and Express request validation middleware.
  - `@prisma/client` (`^6.x`): generated Prisma Client for PostgreSQL connectivity (`SELECT 1` health query in M1).
- **Development dependencies (`backend/package.json` `devDependencies`)**:
  - `prisma` (`^6.x`, matching `@prisma/client`): Prisma CLI for `prisma generate --allow-no-models` and future schema migrations.
