# M3 Specification: Authorization (Middleware, RBAC, Admin Seed & Logout/Session Continuity)

## 1. Objective

Implement request authentication, role-based authorization, admin-only health protection, logout with persistent token revocation, session continuity across site revisits, and an idempotent admin seed script on top of M1's error handling (`{ statusCode, code, message }`) and M2's `User` model, `PasswordHasher`, and `TokenService`.

This module introduces:

- `authenticate(tokenVerifier, tokenRevocationStore?)` Express middleware extracting `Authorization: Bearer <token>` (case-insensitive `Bearer` scheme), verifying all JWT parameters through `TokenVerifier` (`HS256` pinned), checking that the token has not been logged out, and setting `req.user` to `{ id, role }` only.
- `requireRole(role)` Express middleware factory enforcing role-based access control (`401` if unauthenticated, `403` if authenticated without the required role).
- Strict TypeScript declaration merging on Express `Request` (`req.user?: AuthenticatedUser`) with zero `any`.
- Admin-only protection on `GET /api/health` (`authenticate` + `requireRole('ADMIN')`).
- `GET /api/auth/me` and `POST /api/auth/logout` backed by a PostgreSQL `RevokedToken` table (`TokenRevocationStore`), plus frontend `localStorage` session persistence/restoration and logout in `frontend/` so users who do not log out can revisit the site with their valid token without logging in again, while logged-out tokens are permanently rejected.
- An idempotent CLI admin seed (`backend/src/seed/seedAdmin.ts` + `backend/scripts/seedAdmin.ts`) reading `ADMIN_EMAIL` and `ADMIN_PASSWORD`, normalizing email, hashing the password with bcrypt, and enforcing that `ADMIN_EMAIL` can never belong to a normal `USER`.

Following `AGENTS.md`, M3 follows strict TDD (failing tests shown before implementing production code) and exercises generic middleware behavior via M1's test-only `deps.testRouter`.

---

## 2. Requirements

### R1. Token Verifier Interface & Full JWT Parameter Verification

- Extract a narrow `TokenVerifier` interface in `backend/src/auth/tokenService.ts`:
  ```ts
  export interface AuthenticatedUser {
    id: string;
    role: UserRole;
  }

  export interface TokenVerifier {
    verify(token: string): VerifiedAuthToken;
  }

  export interface TokenService extends TokenVerifier {
    sign(payload: AuthTokenPayload): string;
  }
  ```
- `JwtTokenService` (already implementing `TokenService`) automatically satisfies `TokenVerifier` without coupling `authenticate` to `jsonwebtoken` or `sign()`.
- Token generation in `JwtTokenService.sign(payload)`:
  - Continues signing `{ sub, role }` (with `iat` from injected `Clock` when provided and `expiresIn` from `JWT_EXPIRES_IN`) using `algorithm: 'HS256'`.
  - Attaches a unique `jwtid: randomUUID()` (`jti` claim) so repeated logins within the same second (or under a deterministic `Clock`) always produce distinct tokens that can be individually logged out.
- Full JWT parameter verification in `JwtTokenService.verify(token)`:
  - Calls `jwt.verify(token, this.secret, { algorithms: ['HS256'], complete: true, ... })` using `clockTimestamp = Math.floor(this.clock.now().getTime() / 1000)` when `Clock` is injected (deterministic expiry testing without `sleep`).
  - Validates **all** JWT header, signature, timing, and claim parameters:
    1. **Header**: `header.alg === 'HS256'` (pinned strictly, never read/trusted from token header; rejects `alg: "none"`, `HS384`, `HS512`, `RS256`, etc.) and `header.typ === undefined || header.typ === 'JWT'`.
    2. **Signature**: Valid HMAC-SHA256 signature verified against `JWT_SECRET`.
    3. **Timing claims**:
       - `iat`: required finite number (`typeof iat === 'number' && Number.isFinite(iat)`).
       - `exp`: required finite number (`typeof exp === 'number' && Number.isFinite(exp)`) with `exp > iat`, and not expired relative to `clockTimestamp` / current time.
       - `nbf`: if present, validated as finite number and `<= clockTimestamp` (handled by `jsonwebtoken` + explicit type check).
    4. **Identity & authorization claims**:
       - `sub`: required non-empty, non-whitespace string (`typeof sub === 'string' && sub.trim().length > 0`).
       - `role`: strictly `'USER'` or `'ADMIN'`.
       - `jti`: if present, must be a non-empty, non-whitespace string (`typeof jti === 'string' && jti.trim().length > 0`).
  - Returns `{ sub, role, iat, exp }` (preserving M2's `VerifiedAuthToken` contract) and throws `UnauthorizedError` on any invalid parameter.

---

### R2. Typed `req.user` via TypeScript Declaration Merging (No `any`)

- Extend Express's global `Express.Request` interface in `backend/src/types/express.d.ts`:
  ```ts
  import type { AuthenticatedUser } from '../auth/tokenService';

  declare global {
    namespace Express {
      interface Request {
        user?: AuthenticatedUser;
      }
    }
  }
  ```
- Both `tsconfig.json` (`src/**/*.ts`, `tests/**/*.ts`, `scripts/**/*.ts`) and `tsconfig.build.json` (`src/**/*.ts`) include this declaration, and middleware files import `AuthenticatedUser` so `req.user` is strictly typed as `AuthenticatedUser | undefined` across `src/` and `tests/` with zero `any` and zero type assertions.

---

### R3. Authentication Middleware (`authenticate`)

Implement `authenticate(tokenVerifier: TokenVerifier, tokenRevocationStore?: TokenRevocationStore): RequestHandler` in `backend/src/middleware/authenticate.ts`:

1. **Header & Bearer Token Extraction** (shared pure helper `extractBearerToken(header: string | undefined): string`):
   - Reads the `Authorization` header via `req.get('authorization')`.
   - Rejects missing or empty headers.
   - Splits strictly on a single ASCII space (`header.split(' ')`):
     - Must produce **exactly 2** segments `[scheme, token]` (rejects `"Bearer"`, `"Bearer "`, `"Bearer  <token>"`, `" Bearer <token>"`, `"Bearer <token> "`, `"Bearer <token> extra"`, and tab-separated headers).
     - `scheme` must match `'bearer'` **case-insensitively** (`scheme.toLowerCase() === 'bearer'`), accepting `Bearer`, `bearer`, `BEARER`, and rejecting `"Basic ..."` or other schemes.
     - `token` must contain no whitespace and consist of **exactly 3 non-empty dot-separated segments** (`token.split('.')` has length `3` and every segment has `length > 0`).
2. **Full Token & Revocation Verification**:
   - Calls `tokenVerifier.verify(token)` (validating all JWT header, signature, timing, and claim parameters without querying the `users` table).
   - If `tokenRevocationStore` is provided, computes `hashAuthToken(token)` (SHA-256 hex digest) and awaits `tokenRevocationStore.isRevoked(tokenHash)`; rejects if revoked (`true`).
3. **Minimal `req.user` Population**:
   - Sets `req.user` to a fresh object containing **only** `{ id: verified.sub, role: verified.role }`.
   - Never attaches `passwordHash`, `email`, `iat`, `exp`, `sub`, `jti`, or any other JWT claims onto `req.user`.
4. **Unified `401` Error on Every Failure**:
   - Define `export const UNAUTHENTICATED_MESSAGE = 'Unauthorized';`.
   - Every extraction error, JWT verification error, and token revocation hit MUST forward `new UnauthorizedError(UNAUTHENTICATED_MESSAGE)` (`statusCode: 401`, `code: 'UNAUTHORIZED'`, `message: 'Unauthorized'`) to `next(err)` without setting `req.user`.
   - Clients receive the exact same `{ statusCode: 401, code: 'UNAUTHORIZED', message: 'Unauthorized' }` response regardless of why a token was rejected.

---

### R4. Role Authorization Middleware Factory (`requireRole`)

Implement `requireRole(requiredRole: UserRole): RequestHandler` in `backend/src/middleware/requireRole.ts`:

1. **Missing `req.user` Guard (`401`, Not `500`)**:
   - If `!req.user`, forward `new UnauthorizedError(UNAUTHENTICATED_MESSAGE)` to `next(err)` (HTTP `401`, never throwing a `TypeError` `500` crash if `requireRole` is used without `authenticate`).
2. **Exact Role Check (`403`)**:
   - Compares `req.user.role === requiredRole`.
   - If `req.user.role !== requiredRole`, forwards `new ForbiddenError(FORBIDDEN_MESSAGE)` (`statusCode: 403`, `code: 'FORBIDDEN'`, `message: 'Forbidden'`) to `next(err)`.
   - The `403` message MUST NOT name the required role (`'ADMIN'` or `'USER'`) or the caller's role.
3. **Success**:
   - When `req.user.role === requiredRole`, calls `next()` with no arguments.

---

### R5. Admin-Only Health Endpoint (`GET /api/health`)

- Protect `GET /api/health` in `backend/src/app.ts` with `authenticate(tokenVerifier, deps.tokenRevocationStore)` followed by `requireRole('ADMIN')`:
  - Missing, invalid, expired, or logged-out token -> `401 UNAUTHORIZED`.
  - Valid `USER` token -> `403 FORBIDDEN`.
  - Valid `ADMIN` token -> `200 OK` with `{ status: 'ok', database: 'up', timestamp: deps.clock.now().toISOString() }` (still checks `deps.db.ping()` and isolates DB errors as `500` without leaking internals).
- Extend `AppDependencies` in `backend/src/app.ts` with optional `tokenVerifier?: TokenVerifier` and `tokenRevocationStore?: TokenRevocationStore`:
  - `server.ts` instantiates `JwtTokenService` and `PrismaTokenRevocationStore` and always injects both into `createApp(...)`.
  - When `deps.tokenVerifier` is omitted in legacy isolated tests that do not hit `/api/health`, `createApp` uses a fail-closed default `TokenVerifier` that throws `UnauthorizedError` on every call so `/api/health` is never accidentally exposed publicly.

---

### R6. Logout & Backend Session Continuity (`POST /api/auth/logout`, `GET /api/auth/me`)

#### 1. Prisma `RevokedToken` Model & `TokenRevocationStore`

- Add `RevokedToken` model to `backend/prisma/schema.prisma` and apply migration (`add_revoked_tokens`) to both `ticket_booking` and `ticket_booking_test`:
  ```prisma
  model RevokedToken {
    tokenHash String   @id @map("token_hash")
    expiresAt DateTime @map("expires_at")
    revokedAt DateTime @default(now()) @map("revoked_at")

    @@index([expiresAt])
    @@map("revoked_tokens")
  }
  ```
- Define `TokenRevocationStore` interface in `backend/src/auth/tokenRevocationStore.ts`:
  ```ts
  export interface TokenRevocationStore {
    revoke(tokenHash: string, expiresAt: Date): Promise<void>;
    isRevoked(tokenHash: string): Promise<boolean>;
  }
  ```
- Provide:
  - `hashAuthToken(token: string): string` (SHA-256 hex digest using Node `node:crypto`; raw JWTs are never persisted in DB).
  - `PrismaTokenRevocationStore` (`backend/src/repositories/prismaTokenRevocationStore.ts`): idempotent `upsert` on `revoke`, lookup via `findUnique` on `isRevoked` (survives server restarts).
  - `InMemoryTokenRevocationStore`: fast in-memory store implementing `TokenRevocationStore` for pure unit/HTTP tests without PostgreSQL.

#### 2. `GET /api/auth/me` (Session Continuity on Revisit)

- Mounted under `/api/auth/me` protected by `authenticate(tokenVerifier, tokenRevocationStore)`:
  - Allows a client returning to the site with an existing, unrevoked, unexpired JWT to verify its session without logging in again.
  - Relies on the verified JWT (`req.user`) and returns HTTP `200 OK`:
    ```json
    {
      "user": {
        "id": "550e8400-e29b-41d4-a716-446655440000",
        "role": "USER"
      }
    }
    ```
  - Returns `401 UNAUTHORIZED` (`Unauthorized`) if the token is missing, malformed, invalid, expired, or logged out.

#### 3. `POST /api/auth/logout` (Token Revocation)

- Mounted under `/api/auth/logout` protected by `authenticate(tokenVerifier, tokenRevocationStore)`:
  - Requires a valid, non-expired, non-revoked `Authorization: Bearer <token>` header (`401 UNAUTHORIZED` otherwise).
  - Extracts the Bearer token, verifies `exp` via `tokenVerifier`, computes `hashAuthToken(token)`, and calls `tokenRevocationStore.revoke(tokenHash, new Date(verified.exp * 1000))`.
  - Returns HTTP `200 OK` with `{ "message": "Logged out successfully" }`.
  - Any subsequent request using that logged-out token (on `GET /api/auth/me`, `GET /api/health`, `POST /api/auth/logout`, or any protected route—even across a fresh `createApp` / server restart) returns `401 UNAUTHORIZED`.
  - Logging in again (`POST /api/auth/login`) issues a new token with a distinct `jti`, which works independently and is not affected by the previously revoked token.

---

### R7. Frontend Token Persistence, Revisit Continuity & Logout (`frontend/`)

Implement frontend session persistence and logout in `frontend/src/` using strict TypeScript (`no any`):

1. **Persistent Token Storage (`frontend/src/auth/tokenStorage.ts`)**:
   - Stores the JWT in `window.localStorage` (key `'auth_token'`) rather than `sessionStorage` or memory-only state, so closing and revisiting the site preserves the session unless the user logs out or the token expires.
   - Exports `getStoredToken(): string | null`, `saveStoredToken(token: string): void`, and `clearStoredToken(): void`.
2. **Auth Session Client (`frontend/src/auth/authClient.ts`)**:
   - `restoreSession(token: string, fetchImpl?)`: calls `GET /api/auth/me` with `Authorization: Bearer <token>`.
     - On HTTP `200`, parses `{ user: { id, role } }` and returns the `AuthenticatedUser`.
     - On non-`200` (such as `401` when expired or logged out), clears the stored token from `localStorage` and returns `null`.
   - `logoutSession(token: string, fetchImpl?)`: calls `POST /api/auth/logout` with `Authorization: Bearer <token>` and always removes the token from `localStorage` (`finally { clearStoredToken(); }`).
3. **App Session Restoration & Logout UI (`frontend/src/App.tsx`)**:
   - On mount (initial visit or revisit), checks `getStoredToken()`. If a token exists, calls `restoreSession(token)` automatically so the user remains signed in without needing to log in again.
   - When authenticated (`user !== null`), renders active session status (role badge + a `"Log out"` button that executes `logoutSession(token)` and transitions back to the unauthenticated state).
   - When unauthenticated (`user === null`, or no token in storage, or `restoreSession` fails `401`), displays unauthenticated status (sign-in required notice) while keeping M0's `<main>` landmark and `<h1>Event Ticket Booking</h1>` intact.
   - Full interactive Login/Register forms remain deferred to the upcoming Frontend Auth UI module.

---

### R8. Error Types & Unified Response Shape

- Add `ForbiddenError` to `backend/src/errors/AppError.ts`:
  ```ts
  export class ForbiddenError extends AppError {
    constructor(message = 'Forbidden', code = 'FORBIDDEN') {
      super(403, code, message);
    }
  }
  ```
- Both `UnauthorizedError` (`401`, `'UNAUTHORIZED'`) and `ForbiddenError` (`403`, `'FORBIDDEN'`) flow through M1's `errorHandler` and strictly emit `{ statusCode, code, message }`.

---

### R9. Admin Seed Script & Strict `ADMIN_EMAIL` Protection

#### 1. Seed Configuration (`parseSeedConfig`) & Optional Runtime `adminEmail`

- Add `SeedConfig` and `parseSeedConfig(rawEnv: Record<string, string | undefined>): SeedConfig` in `backend/src/config/env.ts` (keeping `ADMIN_PASSWORD` out of server `AppConfig` so the HTTP server never requires `ADMIN_PASSWORD` at startup):
  - `nodeEnv`: optional `'development' | 'test' | 'production'`, defaults to `'development'`.
  - `databaseUrl`: required PostgreSQL URL (enforcing `assertTestDatabaseUrl` when `nodeEnv === 'test'`).
  - `adminEmail`: required, trimmed and lower-cased (`email.trim().toLowerCase()`), valid email format (`z.email()`, max `254` chars). Missing, empty, blank, or invalid email throws a clear error naming `ADMIN_EMAIL`.
  - `adminPassword`: required, non-empty and non-blank (`val.trim().length > 0`), **not trimmed** (preserving intentional leading/trailing spaces), and at most `72` UTF-8 bytes (`Buffer.byteLength(val, 'utf8') <= 72`). Missing, empty, blank, or over-72-byte value throws a clear error naming `ADMIN_PASSWORD`.
- Provide `loadSeedConfig()` loading `backend/.env.test` when `NODE_ENV === 'test'` and `backend/.env` otherwise.
- Extend `AppConfig` (`parseConfig`) with **optional** `adminEmail?: string`: if `ADMIN_EMAIL` is present and non-empty in the server environment, normalize (`trim().toLowerCase()`) and validate it as an email; if unset/blank, leave `undefined` so existing M1/M2 startup tests without `ADMIN_EMAIL` continue passing unchanged.

#### 2. Repository, Seed Logic & Registration Guard (`ADMIN_EMAIL` Cannot Exist for Normal Users)

- Define `SeedUserRepository` (`{ findByEmail(email: string): Promise<UserRecord | null>; createAdmin(input: CreateUserInput): Promise<UserRecord> }`) in `backend/src/repositories/userRepository.ts`, keeping `UserRepository` (`findByEmail`, `create`) unchanged so `AuthService` can never call `createAdmin`.
- `PrismaUserRepository` implements both `UserRepository` and `SeedUserRepository`: `create` omits `role` (default `'USER'`); `createAdmin` sets `role: 'ADMIN'`.
- **Registration Protection (`AuthService.register`)**:
  - `registerSchema` (`z.strictObject({ email, password })`) continues rejecting `role` with `400 VALIDATION_ERROR`.
  - `AuthServiceDependencies` accepts optional `reservedAdminEmail?: string` (injected by `bootstrapServer` from `config.adminEmail`).
  - When `reservedAdminEmail` is configured and `normalizeEmail(input.email) === normalizeEmail(reservedAdminEmail)`, `AuthService.register` throws `new ConflictError('An account with this email already exists')` (`409 CONFLICT`) before creating any record—so a normal `USER` can never be created with `ADMIN_EMAIL`, even before `seed:admin` runs, without leaking whether the admin account is already seeded.
  - Even without `reservedAdminEmail` set, `UserRepository.create` always creates `role: 'USER'` (never `'ADMIN'`).
- **Seed Logic (`backend/src/seed/seedAdmin.ts`)**:
  - `seedAdmin(deps: SeedAdminDependencies): Promise<SeedAdminResult>`:
    - Normalizes `email = adminEmail.trim().toLowerCase()`.
    - Looks up `existing = await userRepository.findByEmail(email)`:
      - If `existing` exists and `existing.role === 'ADMIN'`: returns `{ status: 'unchanged', user }` without hashing or modifying `passwordHash` (idempotent on repeat runs).
      - If `existing` exists and `existing.role !== 'ADMIN'` (`'USER'`): throws `AdminSeedConflictError` (`Cannot seed admin: a non-admin user already exists with email "${email}"`) and leaves the database untouched.
      - If `!existing`: hashes `adminPassword` with `passwordHasher.hash(adminPassword)` (bcrypt) and calls `userRepository.createAdmin({ email, passwordHash })`, returning `{ status: 'created', user }`.
      - Handles concurrent `ConflictError` (`P2002`) during `createAdmin` by re-reading `findByEmail(email)` and applying the same `ADMIN` -> `'unchanged'` vs `'USER'` -> throw rule.

#### 3. CLI Entrypoint & Environment Templates

- Create `backend/scripts/seedAdmin.ts`:
  - Loads and validates `SeedConfig` **before** connecting to PostgreSQL (so missing/invalid `ADMIN_EMAIL` or `ADMIN_PASSWORD` fails immediately and creates nothing).
  - Connects `PrismaClient`, runs `seedAdmin(...)`, logs outcome (`created` or `unchanged` without ever printing `ADMIN_PASSWORD` or `.env` contents), disconnects cleanly, and exits `0` on success or `1` with a clear stderr message on failure.
- Add npm script `"seed:admin": "tsx scripts/seedAdmin.ts"` in `backend/package.json`.
- Update `backend/.env.example` with non-secret placeholder entries `ADMIN_EMAIL` and `ADMIN_PASSWORD`. Never read or edit `.env` or `.env.test`.

---

### R10. Test-Only Routes, Public Routes & Code Quality (`AGENTS.md`)

- M3 adds **no** real domain/event endpoints (e.g. events/bookings) in `src/app.ts`.
- Generic `authenticate` and `requireRole` tests exercise middleware over HTTP via M1's optional `deps.testRouter` under `/api/_test/*` (e.g., `/api/_test/protected`, `/api/_test/admin`, `/api/_test/user-only`, `/api/_test/missing-auth-admin`).
- Public endpoints (`POST /api/auth/register`, `POST /api/auth/login`) and unmatched routes (`404 NOT_FOUND`) continue working with no token; `GET /api/health`, `GET /api/auth/me`, and `POST /api/auth/logout` require valid authentication (`GET /api/health` additionally requires `ADMIN`).
- Strict TypeScript (`typecheck`, `build`), ESLint (`--max-warnings=0`), Prettier (`format:check`), and all backend & frontend Jest tests pass with zero `any`; failing tests are shown first before implementation; no git commits are created.

---

## 3. Architectural Decisions, Trade-offs & Recommendations

### Decision 1: Stateless JWT Verification + Explicit Revocation Blacklist vs. Re-reading User Row per Request

- **Question**: Should `authenticate` re-read the user record from the `users` table on each request, or rely on verifying the JWT parameters until expiration (plus checking logout revocation)?
- **Options & Trade-offs**:
  - **Option A — Rely on full JWT parameter verification (stateless claims `sub`, `role`) + `RevokedToken` blacklist check for `logout`**:
    - _Pros_: Avoids querying the `users` table on every authenticated request while still supporting genuine server-side `POST /api/auth/logout` revocation across restarts; verifies every JWT header/signature/timing/claim parameter strictly (`alg: HS256`, signature, `iat`, `exp`, `nbf`, `sub`, `role`, `jti`); keeps `authenticate` cleanly decoupled via `TokenVerifier` and `TokenRevocationStore` interfaces.
    - _Cons_: If a user were deleted or demoted directly in the DB without logging out, their old token remains valid until `exp` (1h by default).
  - **Option B — Re-read the `User` row from PostgreSQL on every request**:
    - _Pros_: Immediately catches DB user deletions (`401`) and live role changes (`403`) on the next request.
    - _Cons_: Couples every request and middleware unit test to `UserRepository.findById` even though user-deletion and role-management endpoints are out of scope.
- **Decision / Recommendation**: **Option A — Rely on full JWT parameter verification plus `TokenRevocationStore` logout check.** Group C (cases 15–16 for deleted/demoted `users` rows) is therefore omitted in M3.

### Decision 2: Case Sensitivity of the `"Bearer"` Scheme

- **Question**: Is the `"Bearer"` scheme keyword in the `Authorization` header case-insensitive?
- **Options & Trade-offs**:
  - **Option A — Case-insensitive `"Bearer"` scheme (`scheme.toLowerCase() === 'bearer'`)**:
    - _Pros_: Complies with RFC 9110 §11.1 (HTTP auth scheme names are case-insensitive: `Bearer`, `bearer`, `BEARER`), while keeping single-space separation (`parts.length === 2`), whitespace checks, 3-segment JWT parsing, and case-sensitive token signature checks strict.
    - _Cons_: Slightly more permissive than literal `'Bearer'` matching.
  - **Option B — Case-sensitive literal `'Bearer'` match**:
    - _Pros_: Literal match of `'Bearer'`.
    - _Cons_: Rejects RFC 9110 compliant clients sending `bearer <token>`.
- **Decision / Recommendation**: **Option A — Case-insensitive `"Bearer"` scheme**, confirmed during spec review.

### Decision 3: Can an `ADMIN` Call a Route That Requires `USER`?

- **Question**: When a route uses `requireRole('USER')`, should an `ADMIN` be allowed (`200`) or rejected (`403`)?
- **Options & Trade-offs**:
  - **Option A — Exact role match (`req.user.role === requiredRole`; `ADMIN` receives `403` on `requireRole('USER')`)**:
    - _Pros_: With two roles (`USER`, `ADMIN`), if `ADMIN` satisfied `requireRole('USER')`, then `authenticate` + `requireRole('USER')` would be identical to `authenticate` alone. Strict equality gives three distinct tiers (`authenticate` = any authenticated account; `requireRole('USER')` = `USER` only; `requireRole('ADMIN')` = `ADMIN` only) and enforces least-privilege separation.
    - _Cons_: Shared routes intended for both roles must omit `requireRole` (using `authenticate` only).
  - **Option B — Hierarchical roles (`ADMIN` satisfies `USER`)**:
    - _Pros_: Lets `ADMIN` hit `requireRole('USER')` routes without changing route definitions.
    - _Cons_: Makes `requireRole('USER')` redundant with `authenticate` alone.
- **Decision / Recommendation**: **Option A — Strict exact role match (`ADMIN` gets `403` on `requireRole('USER')`).**

### Decision 4: Protecting `ADMIN_EMAIL` from Normal Users (Registration & Seed Conflict)

- **Question**: How should the system behave if `ADMIN_EMAIL` is used in public registration or already exists in the DB as a `USER` when running the seed?
- **Options & Trade-offs**:
  - **Option A — Forbid `ADMIN_EMAIL` for normal users in both places (reject `ADMIN_EMAIL` during `register` with `409` when `reservedAdminEmail` is configured, AND fail seed with `AdminSeedConflictError` if a `USER` already exists)**:
    - _Pros_: Enforces the invariant **"admin email cannot exist for a normal user"** proactively (preventing pre-registration squatting before `seed:admin` runs) AND defensively (if a `USER` row with `ADMIN_EMAIL` exists in DB, `seedAdmin` never promotes it to `ADMIN` or hijacks its password, eliminating privilege escalation). Returning `409 Conflict` avoids disclosing whether the admin email is reserved vs already registered.
    - _Cons_: Requires removing/changing any manually pre-existing `USER` with `ADMIN_EMAIL` before seeding.
  - **Option B — Allow registering `ADMIN_EMAIL` as `USER` or promote existing `USER` during seed**:
    - _Pros_: Convenient if someone created a `USER` with `ADMIN_EMAIL` in dev.
    - _Cons_: Violates the rule that admin email cannot exist for a normal user and risks pre-registration privilege escalation.
- **Decision / Recommendation**: **Option A — Reject `ADMIN_EMAIL` for normal users during registration and fail `seedAdmin` if a `USER` already exists with `ADMIN_EMAIL`.**

### Decision 5: Interface Segregation for `TokenVerifier` & `SeedUserRepository`

- **Choice**: Extract `TokenVerifier` (`{ verify }`) from `TokenService`, and define `SeedUserRepository` (`{ findByEmail, createAdmin }`) separately from `UserRepository` (`{ findByEmail, create }`).
- **Why**: `authenticate` never signs tokens, and `AuthService` can never call `createAdmin`; existing M2 mock `UserRepository` stubs stay valid without adding `createAdmin` to every mock.
- **Alternative**: Put `createAdmin` directly on `UserRepository` and inject `TokenService` into `authenticate`. Couples unrelated responsibilities and breaks minimal mocks.

### Decision 6: PostgreSQL `RevokedToken` Store (SHA-256 Digest + `jti`) vs. In-Memory Blacklist

- **Choice**: Persist SHA-256 digests of logged-out tokens (`tokenHash` + `expiresAt`) in PostgreSQL via `PrismaTokenRevocationStore` behind `TokenRevocationStore`, while adding `jti: randomUUID()` on `JwtTokenService.sign` and offering `InMemoryTokenRevocationStore` for isolated unit tests.
- **Why**: Logged-out tokens stay revoked across server restarts and multiple app instances, raw tokens are never stored in DB, and `jti` ensures logging out and immediately logging back in within the same second produces a distinct valid token.
- **Alternative**: In-memory `Set<string>` only. Simpler with no migration, but loses all logouts whenever the backend restarts—allowing a logged-out user revisiting the site after a restart to keep using their old token.

### Decision 7: Frontend `localStorage` + `/api/auth/me` Revisit Validation vs. `sessionStorage` or Unverified Client Decode

- **Choice**: Store the JWT in `localStorage`, validate it on mount/revisit against `GET /api/auth/me`, and clear it via `POST /api/auth/logout` + `localStorage.removeItem`.
- **Why**: `localStorage` survives tab/browser close and revisit when the user did not log out (whereas `sessionStorage` is wiped on tab close), and calling `GET /api/auth/me` verifies signature, expiry, and server-side logout revocation instead of blindly trusting decoded base64 JSON in the browser.
- **Alternative**: `sessionStorage` or client-side `atob` payload decode only. Either forces re-login on every new tab or fails to reject tokens logged out / expired server-side.

### Decision 8: Optional `tokenVerifier` with Fail-Closed Fallback on `AppDependencies`

- **Choice**: Make `tokenVerifier?: TokenVerifier` (and `tokenRevocationStore?: TokenRevocationStore`) optional on `AppDependencies`, defaulting to a fail-closed verifier that rejects all tokens on `/api/health` if omitted, while `server.ts` and health/auth tests pass real/stub instances.
- **Why**: Keeps `GET /api/health` admin-only and fail-closed without forcing unrelated isolated test files (`validation.test.ts`, `errorHandler.test.ts`, `authSchemas.test.ts`) to construct dummy verifiers.
- **Alternative**: Make `tokenVerifier` required on `AppDependencies`. Stricter signature, requiring updates across every M1/M2 test suite that constructs `createApp`.

---

## 4. Acceptance Criteria

1. `authenticate(tokenVerifier, tokenRevocationStore?)` extracts `Authorization: Bearer <token>` (case-insensitive scheme, strict single-space two-part syntax, 3 non-empty JWT segments), verifies all JWT parameters (`HS256` pinned, signature, `iat`, `exp`, `nbf`, `sub`, `role`, optional `jti`), verifies the token is not revoked, sets `req.user = { id, role }` only, and returns the exact same `401 UNAUTHORIZED` response for every failure.
2. `requireRole(role)` returns `401 UNAUTHORIZED` when `req.user` is missing (no `500` crash), `403 FORBIDDEN` in `{ statusCode, code, message }` without naming the required role when `req.user.role !== role`, and proceeds when `req.user.role === role`.
3. `req.user` is typed as `AuthenticatedUser | undefined` via TypeScript declaration merging with zero `any` anywhere in `src/` or `tests/`.
4. `GET /api/health` requires `authenticate` + `requireRole('ADMIN')` (`401` unauthenticated, `403` for `USER`, `200` for `ADMIN`).
5. `GET /api/auth/me` returns `200 { user: { id, role } }` for valid unrevoked tokens (allowing returning users who did not log out to visit without re-logging in), and `POST /api/auth/logout` revokes the token in PostgreSQL (`revoked_tokens`) so reuse returns `401` even across server restarts while re-login issues a working new token.
6. `frontend/` persists tokens in `localStorage`, restores session via `GET /api/auth/me` on revisit without requiring login again, clears invalid/logged-out tokens on `401`, and logs out via `POST /api/auth/logout` + clearing `localStorage`.
7. `npm --prefix backend run seed:admin` creates the admin from normalized `ADMIN_EMAIL` and bcrypt-hashed `ADMIN_PASSWORD`, is idempotent without duplicating or overwriting an existing admin's password, fails cleanly before creating anything if `ADMIN_EMAIL` or `ADMIN_PASSWORD` is missing/invalid, and fails cleanly if `ADMIN_EMAIL` belongs to a `USER`; `POST /api/auth/register` can never create an admin or register `ADMIN_EMAIL` as a normal user.
8. `backend/.env` and `backend/.env.test` are never read or edited; `backend/.env.example` documents `ADMIN_EMAIL` and `ADMIN_PASSWORD`.
9. Failing tests are demonstrated first (TDD Red), followed by passing `typecheck`, `build`, `lint`, backend `test`, frontend `test`, and root `format:check`.

---

## 5. Test Plan & Required Test Cases

All tests below MUST be written failing first before implementing M3 production modules:

### Group A — `authenticate`: Token Extraction

| #   | Test Case                                              | Verification                                                                                                           |
| --- | ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| 1   | Missing `Authorization` header returns `401`           | Request protected route without `Authorization` header -> `401`, `{ statusCode: 401, code: 'UNAUTHORIZED', message }`. |
| 2   | Header without `Bearer` scheme returns `401`           | Send `Authorization: Basic dXNlcjpwYXNz` and raw `Authorization: <jwt>` -> `401`.                                      |
| 3   | `"Bearer"` with no token returns `401`                 | Send `Authorization: Bearer` and `Authorization: "Bearer "` -> `401`.                                                  |
| 4   | Extra spaces or extra parts in header return `401`     | Send `"Bearer  <jwt>"`, `" Bearer <jwt>"`, `"Bearer <jwt> "`, `"Bearer <jwt> extra"`, and `"Bearer\t<jwt>"` -> `401`.  |
| 5   | Malformed token (not three segments) returns `401`     | Send `"Bearer not-a-jwt"`, `"Bearer a.b"`, `"Bearer a.b.c.d"`, and `"Bearer .."` -> `401`.                             |
| 5b  | Case-insensitive `Bearer` scheme succeeds (Decision 2) | Send `"bearer <validJwt>"` and `"BEARER <validJwt>"` -> `200` with expected `req.user`.                                |

### Group B — `authenticate`: Full JWT Parameter Validation

| #   | Test Case                                                        | Verification                                                                                                                                                                                                             |
| --- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 6   | Token signed with a different secret returns `401`               | Sign HS256 JWT with `'wrong-secret'` -> `401`.                                                                                                                                                                           |
| 7   | Expired token returns `401` using injected `Clock`               | Sign JWT at `T0` using mutable `Clock`, advance `Clock` past `exp` (no `sleep`) -> `401`.                                                                                                                                |
| 8   | Token with `alg: "none"` returns `401`                           | Craft `alg: "none"` unsigned JWT (`header.payload.`) and dummy-signature `alg: "none"` JWT (`header.payload.sig`) -> `401`.                                                                                              |
| 9   | Token signed with `HS512` returns `401`                          | Sign JWT with `HS512` and valid secret -> `401` (algorithm pinned to `HS256`).                                                                                                                                           |
| 10  | Token missing `sub` (user id) claim returns `401`                | Sign `{ role: 'USER' }` (and `{ sub: '   ', role: 'USER' }`) with valid secret & `HS256` -> `401`.                                                                                                                       |
| 11  | Token missing `role` claim returns `401`                         | Sign `{ sub: userId }` with valid secret & `HS256` -> `401`.                                                                                                                                                             |
| 12  | Token with unknown `role` value returns `401`                    | Sign `{ sub: userId, role: 'SUPERADMIN' }` (and numeric role) -> `401`.                                                                                                                                                  |
| 12b | Missing/invalid `exp`, `iat`, `nbf`, `jti`, or `typ` fails `401` | Sign HS256 JWTs missing `exp`, missing `iat`, with `exp <= iat`, future `nbf`, blank `jti`, or invalid header `typ` -> `401`.                                                                                            |
| 13  | Every `401` above returns the exact same message                 | Collect `response.body` from cases 1–12b and assert every single `statusCode`, `code`, and `message` is strictly identical.                                                                                              |
| 14  | Valid token sets `req.user` to `{ id, role }` only               | Sign JWT (including extra payload fields like `passwordHash: 'secret'`, `email`); assert `Object.keys(req.user).sort()` is `['id', 'role']` and `req.user` equals `{ id, role }` with no `passwordHash` or other fields. |

### Group C — `authenticate`: User-Table Database Check (Omitted under Decision 1)

Because **Decision 1** relies on full JWT verification plus `RevokedToken` logout checking (no `users` table query per request), cases **15** and **16** are **not implemented** in M3. If DB user re-read were chosen instead during review, tests 15 and 16 would verify deleted users (`401`) and demoted admins (`403`).

### Group D — `requireRole`

| #   | Test Case                                               | Verification                                                                                                                                                                         |
| --- | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 17  | No token on an admin route returns `401`, not `403`     | Call `GET /api/_test/admin` (`authenticate` + `requireRole('ADMIN')`) without `Authorization` header -> `401 UNAUTHORIZED`.                                                          |
| 18  | `USER` on an admin route returns `403`                  | Call `GET /api/_test/admin` with valid `USER` token -> `403 FORBIDDEN`.                                                                                                              |
| 19  | `ADMIN` on an admin route succeeds                      | Call `GET /api/_test/admin` with valid `ADMIN` token -> `200` with `req.user`.                                                                                                       |
| 19b | `ADMIN` on `requireRole('USER')` route returns `403`    | Verify Decision 3: `ADMIN` calling `GET /api/_test/user-only` receives `403`, while `USER` receives `200` and both succeed on `authenticate`-only route.                             |
| 20  | `requireRole` without `authenticate` returns `401`      | Call `GET /api/_test/missing-auth-admin` (`requireRole('ADMIN')` alone) -> `401 UNAUTHORIZED`, not a `500` crash.                                                                    |
| 21  | `403` response uses error shape and omits required role | Assert `Object.keys(body).sort()` is `['code', 'message', 'statusCode']`, `statusCode === 403`, `code === 'FORBIDDEN'`, and `body.message` matches neither `/admin/i` nor `/user/i`. |
| 22  | Pure unit tests for `authenticate` and `requireRole`    | Call `authenticate(fakeTokenVerifier)` and `requireRole(...)` directly with fake `req`/`res`/`next` objects (no DB, no Supertest/HTTP), verifying `next()` and `next(err)` calls.    |

### Group E — Public Routes Stay Public

| #   | Test Case                                                       | Verification                                                                                                                                                                                                                 |
| --- | --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 23  | `register`, `login`, and unknown route still work with no token | On an app mounting `authService` and protected routes, `POST /api/auth/register` (`201`), `POST /api/auth/login` (`200`), and `GET /api/unknown-route` (`404 NOT_FOUND`) all behave normally with no `Authorization` header. |

### Group F — Admin Seed & Strict `ADMIN_EMAIL` Protection

| #   | Test Case                                                             | Verification                                                                                                                                                                                                                                                                            |
| --- | --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 24  | Running the seed twice creates exactly one admin                      | Execute `seedAdmin` twice against `ticket_booking_test`; assert first returns `'created'`, second returns `'unchanged'`, and `prisma.user.count({ where: { email } }) === 1`.                                                                                                           |
| 25  | Seeded admin has `ADMIN`, hashed password, and can log in             | Seed admin, query DB (`role === 'ADMIN'`, `passwordHash` matches bcrypt format and `!== rawPassword`), call `POST /api/auth/login` (`200`, valid JWT), and use returned token on `GET /api/health` and `GET /api/_test/admin` (`200`).                                                  |
| 26  | `ADMIN_EMAIL` is trimmed and lower-cased                              | Run `parseSeedConfig` / `seedAdmin` with `"  Admin@Example.COM  "`; verify DB email is `'admin@example.com'` and login with mixed/lowercase succeeds (`200`).                                                                                                                           |
| 27  | Missing `ADMIN_EMAIL` or `ADMIN_PASSWORD` fails and creates none      | Test `parseSeedConfig` and CLI runner with missing/empty/blank `ADMIN_EMAIL`, invalid email, missing/empty/blank `ADMIN_PASSWORD`, and >72-byte `ADMIN_PASSWORD`; assert clear error naming the env var, non-zero exit in CLI runner, and `prisma.user.count() === 0`.                  |
| 28  | Re-running seed never overwrites an existing admin's password         | Seed with `PasswordA123!`, re-run seed with `PasswordB456!`; assert stored `passwordHash` is unchanged, login with `PasswordA123!` returns `200`, and login with `PasswordB456!` returns `401`.                                                                                         |
| 29  | Existing `USER` with `ADMIN_EMAIL` causes seed to fail (Decision 4)   | When a `USER` exists with `admin@example.com`, running `seedAdmin` throws `AdminSeedConflictError`, keeps `role === 'USER'`, and preserves original `passwordHash`.                                                                                                                     |
| 30  | Registering with `ADMIN_EMAIL` or `role` never produces an admin/user | With `reservedAdminEmail` configured (`ADMIN_EMAIL`), registering `{ email: ADMIN_EMAIL, password }` returns `409 CONFLICT` and creates no record (`0` users); registering without `reservedAdminEmail` never sets `role: 'ADMIN'`; `{ role: 'ADMIN' }` returns `400 VALIDATION_ERROR`. |

### Group G — Protected Health API (`GET /api/health`)

| #   | Test Case                                         | Verification                                                                                                                                                                    |
| --- | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 31  | `GET /api/health` without token returns `401`     | Call `GET /api/health` with no/invalid/logged-out token -> `401 UNAUTHORIZED`.                                                                                                  |
| 32  | `GET /api/health` with `USER` token returns `403` | Call `GET /api/health` with valid `USER` Bearer token -> `403 FORBIDDEN` (without naming `ADMIN`).                                                                              |
| 33  | `GET /api/health` with `ADMIN` token succeeds     | Update `health.test.ts` and `db.test.ts` to send a valid `ADMIN` token -> `200 { status: 'ok', database: 'up', timestamp }` (and `500` without DB detail leak when ping fails). |

### Group H — Session Continuity (`GET /api/auth/me`), Logout (`POST /api/auth/logout`) & Frontend Revisit

| #   | Test Case                                                           | Verification                                                                                                                                                                                                                                                                                                                                                                  |
| --- | ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 34  | Returning user with valid token visits without re-login (`me`)      | Login to get `token`; construct a fresh `createApp` instance sharing PostgreSQL (simulating revisit/restart) and call `GET /api/auth/me` with `Bearer <token>` -> `200 { user: { id, role } }`. Missing/invalid token -> `401 UNAUTHORIZED`.                                                                                                                                  |
| 35  | `POST /api/auth/logout` requires auth & revokes token               | `POST /api/auth/logout` without token -> `401`. With valid token -> `200 { message: 'Logged out successfully' }`, persists `SHA-256` digest in `revoked_tokens` (never plaintext token), and subsequent `GET /api/auth/me`, `GET /api/health`, `POST /api/auth/logout`, and `/api/_test/protected` calls with that token return `401` (even on a fresh `createApp` instance). |
| 36  | Logging out one token does not break a fresh login token            | Even at an identical fixed `Clock` timestamp, login twice (`token1`, `token2`); logout `token1` -> `token1` fails `401`, `token2` and a new login `token3` still succeed `200`.                                                                                                                                                                                               |
| 37  | Frontend revisit restores session from `localStorage` without login | Store token in `localStorage`, render `<App />` with mocked `GET /api/auth/me` (`200`) -> renders authenticated session + `"Log out"` button automatically without prompting to log in.                                                                                                                                                                                       |
| 38  | Frontend revisit with invalid/logged-out token clears storage       | Store token in `localStorage`, render `<App />` with mocked `GET /api/auth/me` returning `401` -> removes token from `localStorage` and shows unauthenticated state.                                                                                                                                                                                                          |
| 39  | Frontend `"Log out"` calls `/api/auth/logout` and clears storage    | When authenticated, clicking `"Log out"` sends `POST /api/auth/logout` with `Authorization: Bearer <token>`, removes token from `localStorage`, and switches UI to unauthenticated state.                                                                                                                                                                                     |

Note on `.env.example` test coverage:

- Extend `backend/tests/env.test.ts` to verify `parseSeedConfig` succeeds on placeholder values parsed from `backend/.env.example`, and verify `parseConfig` treats `ADMIN_EMAIL` as optional (`undefined` when omitted, normalized when present, rejected if malformed).

---

## 6. Out of Scope

- Real event, venue, or booking routes (deferred to M4+).
- Refresh tokens / rotating refresh token tables.
- Password change, password reset, or email verification flows.
- Full frontend Login / Registration forms (deferred to Frontend Auth UI module).
- Git commits (`AGENTS.md`).

---

## 7. Dependencies

No new npm dependencies are required for M3 (reuses existing `express`, `jsonwebtoken`, `bcrypt`, `zod`, `@prisma/client`, `dotenv`, `tsx`, Node `node:crypto`, `react`, `@testing-library/react`, and `@testing-library/user-event`).
