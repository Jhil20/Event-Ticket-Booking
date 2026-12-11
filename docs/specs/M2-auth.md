# M2 Specification: Authentication (Register & Login)

## 1. Objective

Implement user registration (`POST /api/auth/register`) and user login (`POST /api/auth/login`) in `backend/` on top of M1's Express + PostgreSQL/Prisma + Zod + error-handling foundation.

This module introduces the Prisma `User` model (`Role` enum `USER | ADMIN`, UUID primary keys), strict email normalization and password validation (`>= 8` characters, `<= 72` UTF-8 bytes, at least one uppercase letter, one numeric digit, and one special character), bcrypt password hashing (`bcrypt` only), HS256 JWT generation and validation (`jsonwebtoken` via `TokenService`) containing user `id` (`sub`) and `role` with expiration, required `JWT_SECRET` and `JWT_EXPIRES_IN` startup configuration, and clean layered dependencies (`AuthController` -> `AuthService` -> `UserRepository`, `PasswordHasher`, and `TokenService` interfaces).

Following `AGENTS.md`, M2 strictly uses the **TDD workflow** (failing tests written first before implementation) and implements **backend registration and login only**; frontend signup UI (including `Confirm Email Address` and `Confirm Password` fields) is documented as a future frontend requirement and is not implemented in M2.

---

## 2. Requirements

### R1. Prisma `User` Model & Database Schema

Update `backend/prisma/schema.prisma` to define the `Role` enum and `User` model:

```prisma
enum Role {
  USER
  ADMIN
}

model User {
  id           String   @id @default(uuid()) @db.Uuid
  email        String   @unique
  passwordHash String   @map("password_hash")
  role         Role     @default(USER)
  createdAt    DateTime @default(now()) @map("created_at")

  @@map("users")
}
```

- **Fields**:
  - `id`: UUID primary key exclusively (`String @id @default(uuid()) @db.Uuid`).
  - `email`: unique string (`@unique`), always persisted in trimmed, lower-cased form.
  - `passwordHash`: bcrypt password hash stored in column `password_hash`; **never** returned in any API response.
  - `role`: `Role` enum (`USER` or `ADMIN`), defaulting to `USER`.
  - `createdAt`: UTC timestamp (`@default(now())`), stored in column `created_at`.
- **Migrations**:
  - Track SQL migrations under `backend/prisma/migrations/` and apply them to both the development database (`ticket_booking`) and test database (`ticket_booking_test`).
  - Update `backend/package.json` `"prisma:generate"` from `prisma generate --allow-no-models` to `prisma generate`.

---

### R2. Environment Configuration (`JWT_SECRET` & `JWT_EXPIRES_IN`)

Extend `AppConfig` and `parseConfig` in `backend/src/config/env.ts` to require JWT settings at startup:

- `JWT_SECRET`: **required**, non-empty string (after trimming outer whitespace). Missing, empty (`""`), or whitespace-only values MUST fail validation immediately at startup before connecting or calling `app.listen(...)`.
- `JWT_EXPIRES_IN`: **required**, non-empty positive duration string.
  - Accepted formats: positive integer with unit suffix `s`, `m`, `h`, or `d` (e.g., `"60s"`, `"15m"`, `"1h"`, `"7d"`), or positive integer seconds string (e.g., `"3600"`, parsed as seconds).
  - Missing, empty, zero (`"0s"`), negative (`"-1h"`), or malformed (`"forever"`) values MUST fail validation immediately at startup.
- `AppConfig` becomes:
  ```ts
  export interface AppConfig {
    nodeEnv: NodeEnv;
    port: number;
    databaseUrl: string;
    jwtSecret: string;
    jwtExpiresIn: string;
  }
  ```
- **`.env` / `.env.test` Non-Interference**:
  - Implementation, tests, and agent tasks MUST NEVER read, print, or edit `backend/.env` or `backend/.env.test` directly (outside standard `dotenv` loading in `loadConfig()` / Jest `globalSetup`).
  - `backend/.env.example` MUST document placeholder values for `JWT_SECRET` and `JWT_EXPIRES_IN` alongside `NODE_ENV`, `PORT`, and `DATABASE_URL`.

---

### R3. Request Validation & Normalization

All auth endpoints use M1's `validateBody(schema)` middleware with `z.strictObject(...)`, guaranteeing unknown fields (including `role`) are rejected with `400 VALIDATION_ERROR`.

#### Registration Body (`registerSchema`)

- `email`:
  - Must be a string.
  - Trimmed (`.trim()`) and lower-cased (`.toLowerCase()`) **before** email format validation and before passing to the service/repository.
  - Must match valid email format (e.g. Zod `z.email()`, max 254 characters).
- `password`:
  - Must be a string.
  - **MUST NOT be trimmed** (leading/trailing spaces are part of the user's password).
  - Minimum length: **8 characters** (`password.length >= 8`).
  - Maximum byte length: **72 UTF-8 bytes** (`Buffer.byteLength(password, 'utf8') <= 72`) so bcrypt never silently truncates multi-byte or overlong passwords.
  - Complexity rules (each producing a clear, descriptive validation error message on failure):
    - Must contain at least one uppercase letter (`/[A-Z]/`).
    - Must contain at least one numeric digit (`/[0-9]/`).
    - Must contain at least one special character (`/[^A-Za-z0-9\s]/`).
- `role`, `confirmEmail`, `confirmPassword`, or any extra property:
  - Rejected strictly with HTTP `400` (`VALIDATION_ERROR`) naming the unrecognized key (e.g. `role`). Email and password confirmation matching belongs strictly to the frontend signup form (see Section 5) and is not accepted by the backend API.

#### Login Body (`loginSchema`)

- `email`:
  - Must be a string, trimmed and lower-cased, valid email format.
- `password`:
  - Must be a non-empty string (`password.length >= 1`), **not trimmed**.
- Any extra property (including `role`):
  - Rejected strictly with HTTP `400` (`VALIDATION_ERROR`).

---

### R4. Password Hashing (`PasswordHasher`)

- Define `PasswordHasher` interface in `backend/src/auth/passwordHasher.ts`:
  ```ts
  export interface PasswordHasher {
    hash(plainText: string): Promise<string>;
    verify(plainText: string, hash: string): Promise<boolean>;
  }
  ```
- Implement `BcryptPasswordHasher` in `backend/src/auth/bcryptPasswordHasher.ts` using **BCrypt only** (`bcrypt` package):
  - Configurable `saltRounds` (default `10`).
  - `hash(plainText)`: asserts `Buffer.byteLength(plainText, 'utf8') <= 72` as a defense-in-depth invariant guard, then hashes via `bcrypt.hash(plainText, this.saltRounds)`.
  - `verify(plainText, hash)`: returns `false` immediately if `Buffer.byteLength(plainText, 'utf8') > 72` (preventing bcrypt's 72-byte truncation from falsely matching an overlong password against a 72-byte password hash), otherwise calls `bcrypt.compare(plainText, hash)`.

---

### R5. JWT Generation & Validation (`TokenService`)

- Define `TokenService` interface in `backend/src/auth/tokenService.ts`:
  ```ts
  export type UserRole = 'USER' | 'ADMIN';

  export interface AuthTokenPayload {
    sub: string;
    role: UserRole;
  }

  export interface VerifiedAuthToken extends AuthTokenPayload {
    iat: number;
    exp: number;
  }

  export interface TokenService {
    sign(payload: AuthTokenPayload): string;
    verify(token: string): VerifiedAuthToken;
  }
  ```
- Implement `JwtTokenService` in `backend/src/auth/jwtTokenService.ts` using `jsonwebtoken` exclusively:
  - Constructed with `{ secret: string; expiresIn: string; clock?: Clock }`.
  - `sign(payload)`: signs with explicit algorithm `'HS256'` and `expiresIn` from `JWT_EXPIRES_IN` (pure integer strings such as `"3600"` are converted to numeric seconds so `jsonwebtoken` does not treat them as milliseconds).
  - `verify(token)`: verifies signature and expiration with `jwt.verify(token, secret, { algorithms: ['HS256'] })`, validates `sub` and `role` claims, and throws `UnauthorizedError` if the token is missing, invalid, malformed, or expired.
  - Token claims include:
    - `sub`: user `id` (UUID string)
    - `role`: user `role` (`'USER'` or `'ADMIN'`)
    - `iat`: issued-at Unix timestamp in seconds (derived from injected `Clock` when provided, or current time)
    - `exp`: expiration Unix timestamp in seconds computed from `iat` + `expiresIn`

---

### R6. Layered Architecture (`UserRepository`, `AuthService`, `AuthController`)

All layers avoid `any` completely and adhere to strict TypeScript:

1. **`UserRepository` (`backend/src/repositories/userRepository.ts`) & `PrismaUserRepository` (`backend/src/repositories/prismaUserRepository.ts`)**:
   - Domain types:
     ```ts
     export interface UserRecord {
       id: string;
       email: string;
       passwordHash: string;
       role: UserRole;
       createdAt: Date;
     }

     export interface PublicUser {
       id: string;
       email: string;
       role: UserRole;
       createdAt: Date;
     }

     export interface CreateUserInput {
       email: string;
       passwordHash: string;
     }

     export interface UserRepository {
       findByEmail(email: string): Promise<UserRecord | null>;
       create(input: CreateUserInput): Promise<UserRecord>;
     }
     ```
   - Notice `CreateUserInput` accepts only `email` and `passwordHash`; `role` always defaults to `USER` at the database level.
   - `PrismaUserRepository` wraps `PrismaClient`:
     - `findByEmail(email)` queries `prisma.user.findUnique({ where: { email } })`.
     - `create(input)` calls `prisma.user.create({ data: { email: input.email, passwordHash: input.passwordHash } })`.
     - If Prisma throws `PrismaClientKnownRequestError` with `code === 'P2002'` (unique constraint violation, including concurrent race conditions), `PrismaUserRepository` translates it into `new ConflictError('An account with this email already exists')`.

2. **`AuthService` (`backend/src/auth/authService.ts`)**:
   - Depends **only on interfaces**:
     ```ts
     export interface AuthServiceDependencies {
       userRepository: UserRepository;
       passwordHasher: PasswordHasher;
       tokenService: TokenService;
     }
     ```
   - `register(input: { email: string; password: string }): Promise<PublicUser>`:
     - Normalizes `email = input.email.trim().toLowerCase()` defensively.
     - Checks `userRepository.findByEmail(email)`; if found, throws `ConflictError('An account with this email already exists')`.
     - Hashes `input.password` using `passwordHasher.hash(input.password)`.
     - Persists user via `userRepository.create({ email, passwordHash })` (which also throws `ConflictError` if a simultaneous request inserted the same email first).
     - Maps result to `PublicUser` (`{ id, email, role, createdAt }`), stripping `passwordHash`.
   - `login(input: { email: string; password: string }): Promise<{ token: string; user: PublicUser }>`:
     - Normalizes `email = input.email.trim().toLowerCase()` defensively.
     - Fetches `user = await userRepository.findByEmail(email)`.
     - If `!user`, runs `passwordHasher.verify(input.password, DUMMY_BCRYPT_HASH)` to reduce user-enumeration timing differences, then throws `new UnauthorizedError('Invalid email or password', 'INVALID_CREDENTIALS')`.
     - Verifies `await passwordHasher.verify(input.password, user.passwordHash)`; if `false`, throws the exact same `new UnauthorizedError('Invalid email or password', 'INVALID_CREDENTIALS')`.
     - Signs JWT via `tokenService.sign({ sub: user.id, role: user.role })`.
     - Returns `{ token, user: toPublicUser(user) }`.

3. **`AuthController` (`backend/src/controllers/authController.ts`) & Router (`backend/src/routes/authRoutes.ts`)**:
   - `AuthController` accepts `AuthService` (or a structural `AuthUseCases` interface `{ register(...); login(...) }`).
   - `register(req, res)`: calls `authService.register(req.body)`, returns HTTP `201` with `{ user: serializeUser(user) }`.
   - `login(req, res)`: calls `authService.login(req.body)`, returns HTTP `200` with `{ token, user: serializeUser(user) }`.
   - `serializeUser(user)` returns `{ id: user.id, email: user.email, role: user.role, createdAt: user.createdAt.toISOString() }` — never exposing `passwordHash`.
   - `createAuthRouter(controller: AuthController): Router` wires:
     - `POST /register` -> `validateBody(registerSchema)` -> `controller.register`
     - `POST /login` -> `validateBody(loginSchema)` -> `controller.login`

4. **Application Wiring (`backend/src/app.ts` & `backend/src/server.ts`)**:
   - Extend `AppDependencies` in `backend/src/app.ts` with `authService?: AuthService` (optional so existing M1 isolated tests stay untouched). When provided, `createApp` instantiates `new AuthController(deps.authService)` and mounts `apiRouter.use('/auth', createAuthRouter(authController))`.
   - `bootstrapServer` in `backend/src/server.ts` loads/validates `AppConfig` (requiring `JWT_SECRET` and `JWT_EXPIRES_IN`), instantiates `PrismaUserRepository(prisma)`, `BcryptPasswordHasher()`, `JwtTokenService({ secret: config.jwtSecret, expiresIn: config.jwtExpiresIn, clock: systemClock })`, and `AuthService`, and passes `authService` to `createApp(...)`.

---

### R7. Error Types & Unified Response Shape

Add explicit `AppError` subclasses in `backend/src/errors/AppError.ts`:

- `UnauthorizedError`: `statusCode = 401`, `code = 'UNAUTHORIZED'` (default, overridable to `'INVALID_CREDENTIALS'`).
- `ConflictError`: `statusCode = 409`, `code = 'CONFLICT'`.

All error responses continue to use M1's central `errorHandler` and strictly return `{ statusCode, code, message }`.

---

### R8. HTTP API Contract (Request/Response Examples & Status Codes)

#### 1. `POST /api/auth/register`

Creates a new user account with default role `USER`.

- **Request Body (`application/json`)**:

  ```json
  {
    "email": "  Alice@Example.COM ",
    "password": "StrongPassword123!"
  }
  ```

- **Status `201 Created` — Registration succeeded**:

  ```json
  {
    "user": {
      "id": "550e8400-e29b-41d4-a716-446655440000",
      "email": "alice@example.com",
      "role": "USER",
      "createdAt": "2026-12-11T12:30:00.000Z"
    }
  }
  ```

- **Status `400 Bad Request` — Validation failure** (invalid email, password < 8 chars, password > 72 UTF-8 bytes, missing uppercase/digit/special character, missing field, `role` in body, or unknown field):

  ```json
  {
    "statusCode": 400,
    "code": "VALIDATION_ERROR",
    "message": "Unrecognized key: \"role\""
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

- **Status `409 Conflict` — Duplicate email (case-insensitive)**:

  ```json
  {
    "statusCode": 409,
    "code": "CONFLICT",
    "message": "An account with this email already exists"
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

#### 2. `POST /api/auth/login`

Authenticates an existing user and issues a signed JWT.

- **Request Body (`application/json`)**:

  ```json
  {
    "email": "ALICE@example.com",
    "password": "StrongPassword123!"
  }
  ```

- **Status `200 OK` — Authentication succeeded**:

  ```json
  {
    "token": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
    "user": {
      "id": "550e8400-e29b-41d4-a716-446655440000",
      "email": "alice@example.com",
      "role": "USER",
      "createdAt": "2026-12-11T12:30:00.000Z"
    }
  }
  ```

  Decoded JWT payload contains:

  ```json
  {
    "sub": "550e8400-e29b-41d4-a716-446655440000",
    "role": "USER",
    "iat": 1796992200,
    "exp": 1796995800
  }
  ```

- **Status `400 Bad Request` — Validation failure** (invalid email format, missing/empty password, or unknown fields):

  ```json
  {
    "statusCode": 400,
    "code": "VALIDATION_ERROR",
    "message": "email: Invalid email address"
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

- **Status `401 Unauthorized` — Unknown email OR wrong password** (identical response):

  ```json
  {
    "statusCode": 401,
    "code": "INVALID_CREDENTIALS",
    "message": "Invalid email or password"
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

_(Requests to unsupported methods/sub-paths under `/api/auth/*` fall through to M1's `notFoundHandler` and return `404 NOT_FOUND`.)_

---

### R9. Code Quality, TDD Workflow & Implementation Sequence (`AGENTS.md`)

- **Strict TypeScript**: `npm --prefix backend run typecheck` and `build` pass with zero errors; zero `any` anywhere in `src/` or `tests/`.
- **ESLint & Prettier**: `npm --prefix backend run lint` (`--max-warnings=0`) and root `npm run format:check` pass cleanly.
- **TDD Workflow**: Write failing automated tests **first** and show the failure output before implementing M2 production modules.
- **Do Not Commit**: Leave changes uncommitted for user review.

#### Planned M2 Implementation Sequence

1. Obtain user approval of `docs/specs/M2-auth.md` and the proposed dependencies in Section 7.
2. Install approved dependencies (`bcrypt`, `jsonwebtoken`, `@types/bcrypt`, `@types/jsonwebtoken`) in `backend/`.
3. Update `backend/prisma/schema.prisma` (`Role` enum and `User` model with UUID PK), run `prisma generate`, and apply database migrations to `ticket_booking` and `ticket_booking_test`.
4. **TDD Red**: Write failing unit and integration tests for M2 requirements (config validation, password complexity/hashing, JWT generation/validation via `TokenService`, `AuthService` interface decoupling, and all 9 required endpoint/DB cases) and demonstrate the failure output.
5. **TDD Green**: Implement `AppError` additions, `env.ts` JWT config parsing, `authSchemas.ts`, `PasswordHasher` / `BcryptPasswordHasher`, `TokenService` / `JwtTokenService`, `UserRepository` / `PrismaUserRepository`, `AuthService`, `AuthController`, `authRoutes.ts`, `app.ts`, and `server.ts` until all tests pass.
6. Run full checks (`typecheck`, `build`, `lint`, `test`, `format:check`) and stop for user review without committing.

---

## 3. Acceptance Criteria

1. Prisma `schema.prisma` defines `Role` (`USER`, `ADMIN`, default `USER`) and `User` (`id` UUID exclusively, `email` unique, `passwordHash`, `role`, `createdAt`), and migrations apply cleanly to `ticket_booking` and `ticket_booking_test`.
2. `POST /api/auth/register` trims and lower-cases `email`, enforces password bounds (`>= 8` chars, `<= 72` UTF-8 bytes, no trimming) and complexity (at least one uppercase letter, one digit, and one special character with clear validation messages), rejects `role` and unknown fields with `400`, hashes passwords with bcrypt only, persists `role = USER`, returns `201` without `passwordHash`, and returns `409` on duplicate email (case-insensitive and under concurrent requests).
3. `POST /api/auth/login` verifies credentials using `AuthService`, returns identical `401 INVALID_CREDENTIALS` for unknown email and wrong password, and returns `200` with `{ token, user }` where `token` is a valid HS256 JWT generated via `TokenService` (`jsonwebtoken`) containing `sub` (user id), `role`, `iat`, and `exp`.
4. `AuthService` depends strictly on `UserRepository`, `PasswordHasher`, and `TokenService` interfaces (no direct Prisma, bcrypt, or `jsonwebtoken` imports inside `AuthService`).
5. `JWT_SECRET` and `JWT_EXPIRES_IN` are strictly required in `parseConfig` / `loadConfig`; missing `JWT_SECRET` or `JWT_EXPIRES_IN` fails startup before `app.listen(...)` is called.
6. `backend/.env` and `backend/.env.test` are never read, printed, or edited directly; `backend/.env.example` documents `JWT_SECRET` and `JWT_EXPIRES_IN`.
7. Failing tests are demonstrated before implementation (TDD), and all 19 test cases (the 9 core requirements plus the 10 additional unit/edge-case suites) pass alongside `typecheck`, `build`, `lint`, and `format:check`.

---

## 4. Test Plan & Required Test Cases

All 19 test cases (core cases 1–9 and extended edge/unit suites 10–19) MUST be written failing first before implementing M2 production code:

| #   | Test Case                                                                | Test Setup & Verification                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| --- | ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | **Valid registration returns 201 without any password hash**             | `POST /api/auth/register` with `{ email: "  Alice@Example.COM ", password: "Password123!" }` against `ticket_booking_test`. Assert HTTP `201`, `body.user` has exact keys `['id', 'email', 'role', 'createdAt']`, `email === 'alice@example.com'`, `role === 'USER'`, and neither `passwordHash` nor raw password appears anywhere in response body.                                                                                                                                                                                                                                                                                                                                                                                                       |
| 2   | **Duplicate email, in any letter case, returns 409**                     | Register `"Alice@Example.com"` (`201`), then attempt `"alice@example.com"`, `"ALICE@EXAMPLE.COM"`, and `"  aLiCe@eXaMpLe.CoM  "`. Assert HTTP `409` and `{ statusCode: 409, code: 'CONFLICT', message }`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| 3   | **Two simultaneous registrations create only one user**                  | Execute two concurrent `POST /api/auth/register` requests via `Promise.all` for `"RaceUser@Example.com"` and `"raceuser@example.com"` against real PostgreSQL (`ticket_booking_test`). Assert sorted statuses equal `[201, 409]` and `prisma.user.count({ where: { email: 'raceuser@example.com' } }) === 1`.                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 4   | **Invalid email or password returns 400**                                | Test `register` with invalid emails (`"bad-email"`, `"a@"`, `""`, `"   "`), missing fields, short passwords (`"Ab1!567"` = 7 chars), missing uppercase (`"password123!"`), missing digit (`"Password!@#"`), missing special character (`"Password123"`), and over-72-byte passwords (`"Ab1!" + "a".repeat(69)` = 73 bytes, `"Ab1!" + "é".repeat(35)` = 74 UTF-8 bytes, `"Ab1!" + "🔒".repeat(18)` = 76 UTF-8 bytes) -> `400 VALIDATION_ERROR` with descriptive validation messages. Verify boundary acceptance: 8-char valid password (`"Abcd123!"`) and 72-byte valid passwords (`"Ab1!" + "a".repeat(68)`, `"Ab1!" + "é".repeat(34)` = 72 bytes) return `201`. Also test `login` with invalid email or empty/missing password -> `400 VALIDATION_ERROR`. |
| 5   | **`role` in the request body returns 400**                               | `POST /api/auth/register` with `{ email: "admin@example.com", password: "Password123!", role: "ADMIN" }` (and `role: "USER"`). Assert HTTP `400`, `{ statusCode: 400, code: 'VALIDATION_ERROR', message }` mentioning `role`, and verify `prisma.user.count()` remains `0`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| 6   | **The stored password is hashed**                                        | Register user with `"Password123!"`, query `prisma.user.findUnique({ where: { email } })`, assert `passwordHash !== "Password123!"`, matches bcrypt pattern `/^\$2[aby]\$\d{2}\$.{53}$/`, and `await bcrypt.compare("Password123!", stored.passwordHash)` is `true`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 7   | **Correct login returns 200 and a valid token**                          | Register user, `POST /api/auth/login` with matching credentials (including mixed-case/whitespace email). Assert HTTP `200`, `body.user` omits `passwordHash`, and `jwt.verify(body.token, jwtSecret, { algorithms: ['HS256'] })` succeeds with `sub === user.id`, `role === 'USER'`, numeric `iat`, and `exp > iat` matching `JWT_EXPIRES_IN` (plus verifying expired token rejection).                                                                                                                                                                                                                                                                                                                                                                    |
| 8   | **Unknown email and wrong password give the same 401**                   | Send `POST /api/auth/login` with unknown email (`"nobody@example.com"`) and with registered email + wrong password (`"WrongPassword123!"`). Assert both return HTTP `401` and exact identical body `{ statusCode: 401, code: 'INVALID_CREDENTIALS', message: 'Invalid email or password' }`.                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 9   | **Missing `JWT_SECRET` stops startup**                                   | Unit-test `parseConfig` and `bootstrapServer({ rawEnv, listen })` with missing/empty/whitespace `JWT_SECRET` (and also missing/invalid `JWT_EXPIRES_IN`). Assert error referencing `JWT_SECRET` (or `JWT_EXPIRES_IN`) is thrown and `listen` is never called.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 10  | **Per-rule password complexity validation messages**                     | Test `register` individually with: no uppercase (`"password123!"`), no digit (`"Password!@#"`), no special character (`"Password123"`), space instead of symbol (`"Password 123"`), and multiple unmet rules (`"short"`). Assert HTTP `400 VALIDATION_ERROR` and specific descriptive messages naming each violated rule.                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| 11  | **Password whitespace is preserved (never trimmed)**                     | Register with `"  Passw0rd!  "` (`201`), verify login with exact `"  Passw0rd!  "` succeeds (`200`), and verify login with trimmed `"Passw0rd!"` returns `401 INVALID_CREDENTIALS`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| 12  | **`confirmEmail`, `confirmPassword`, and extra fields rejected**         | Send `POST /api/auth/register` with `confirmEmail`, `confirmPassword`, or arbitrary extra properties (e.g., `isAdmin: true`). Assert HTTP `400 VALIDATION_ERROR` naming the unrecognized field(s) and verify no user is created in DB.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| 13  | **Login validation, malformed JSON, and policy non-leakage**             | Send `POST /api/auth/login` with invalid email (`"bad-email"`), missing/empty password (`""`), extra field (`role: "ADMIN"`), or malformed JSON (`400 INVALID_JSON`); verify mixed-case/whitespace email (`"  ALICE@Example.COM  "`) logs in (`200`); verify short wrong password (`"bad"`) gives the identical `401 INVALID_CREDENTIALS` response as an unknown email.                                                                                                                                                                                                                                                                                                                                                                                    |
| 14  | **`TokenService` (`JwtTokenService`) signing, verification & tampering** | Unit-test `JwtTokenService.sign` and `verify` with `jsonwebtoken`: deterministic `iat`/`exp` from injected `Clock`, unit-suffixed (`"15m"`, `"1h"`) and numeric-second (`"3600"`) `JWT_EXPIRES_IN`, and `UnauthorizedError` (`401`) on expired tokens, wrong secret, malformed JWT string, unsupported algorithm (`alg: "none"` / `"HS512"`), or missing/invalid `sub` / `role` claims.                                                                                                                                                                                                                                                                                                                                                                    |
| 15  | **`BcryptPasswordHasher` hashing & 72-byte boundary guards**             | Unit-test `BcryptPasswordHasher`: verifies `$2b$` hash format, distinct salts per call, `verify` true/false results, `hash()` throwing above 72 UTF-8 bytes, and `verify()` returning `false` (no bcrypt truncation false positive) when comparing `"Ab1!" + "a".repeat(69)` (73 bytes) against hash of `"Ab1!" + "a".repeat(68)` (72 bytes).                                                                                                                                                                                                                                                                                                                                                                                                              |
| 16  | **`AuthService` unit tests with mocked interfaces**                      | Unit-test `AuthService` with pure mock `UserRepository`, `PasswordHasher`, and `TokenService` interfaces: verifies email normalization inside `AuthService`, duplicate rejection via both `findByEmail` and concurrent `create` `ConflictError`, dummy hash check on unknown email (constant-time defense), no `tokenService.sign` call on bad credentials, and `passwordHash` stripping in returned `PublicUser`.                                                                                                                                                                                                                                                                                                                                         |
| 17  | **`AuthController` & unexpected 500 error isolation**                    | Unit-test `AuthController` HTTP `201` / `200` serialization (`createdAt` ISO string, no `passwordHash`) and verify unexpected repository/DB errors pass through M1's `errorHandler` returning `{ statusCode: 500, code: 'INTERNAL_SERVER_ERROR', message: 'An unexpected error occurred' }` without leaking SQL/Prisma internals.                                                                                                                                                                                                                                                                                                                                                                                                                          |
| 18  | **`JWT_EXPIRES_IN` & `.env.example` startup config tests**               | Update `env.test.ts`: validate valid `JWT_EXPIRES_IN` formats (`"60s"`, `"15m"`, `"1h"`, `"7d"`, `"3600"`), reject invalid values (`""`, `"0s"`, `"-1h"`, `"1.5h"`, `"forever"`), verify `bootstrapServer` aborts before `app.listen` when `JWT_EXPIRES_IN` is missing, and verify `backend/.env.example` passes `parseConfig`.                                                                                                                                                                                                                                                                                                                                                                                                                            |
| 19  | **`PrismaUserRepository` persistence defaults & queries**                | Integration-test `PrismaUserRepository` against `ticket_booking_test`: verifies generated `id` matches UUID v4 format, `role` defaults to `'USER'`, `createdAt` is a valid `Date`, `findByEmail` returns `null` when missing and `UserRecord` when present.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |

Note on existing test suite updates:

- **`backend/tests/env.test.ts`**: update existing M1 `parseConfig` and `.env.example` test fixtures to supply required `JWT_SECRET` and `JWT_EXPIRES_IN`.

---

## 5. Out of Scope (Deferred to M3 and Later)

- **Route Protection & Auth Middleware**: `Authorization: Bearer` extraction/verification middleware protecting private routes.
- **Roles Middleware**: `ADMIN` / `USER` authorization guards on protected routes.
- **Admin Seed**: CLI or script seeding an initial `ADMIN` user.
- **Refresh Tokens / Token Revocation**: refresh token rotation, logout/blacklist, or session storage.
- **Password Reset / Email Verification**: forgot-password tokens, email sending, account verification.
- **Frontend Auth UI & Signup Form Enhancements (Not Implemented in M2)**: React login and signup forms are deferred to the Frontend module. When implemented in `frontend/`, the signup form MUST include **Confirm Email Address** and **Confirm Password** fields, validate client-side that email/confirm-email match (case-insensitively after trim) and password/confirm-password match (plus the password rules from R3) with clear error messages, and submit only `{ email, password }` to `POST /api/auth/register`.
- **Git Commits**: No commits created by the agent (`AGENTS.md`).

---

## 6. Design Decisions & Alternatives

### Decision 1: Password Hashing Library (`bcrypt` vs `bcryptjs`)

- **Choice**: Use native `bcrypt` (`^5.x` / `^6.x`) behind the `PasswordHasher` interface.
- **Why**: Runs password hashing off the Node.js event loop via libuv worker threads and provides standard `$2b$` bcrypt hashes cleanly.
- **Alternative**: `bcryptjs` (pure JavaScript implementation). Requires no native bindings if prebuilt binaries fail on an environment, at the cost of slower CPU-bound hashing on the main JS thread. Swappable anytime because `AuthService` depends only on `PasswordHasher`.

### Decision 2: JWT Library (`jsonwebtoken` vs `jose`)

- **Choice**: Use `jsonwebtoken` (`^9.x`) behind `TokenService`.
- **Why**: Works natively with CommonJS (`backend/tsconfig.json`) and `ts-jest`, supports standard duration strings (`"1h"`, `"15m"`) and HS256 signing/verification out of the box.
- **Alternative**: `jose` (ESM/WebCrypto-first). Modern and dependency-free, but ESM-only packaging in current releases adds friction to CommonJS TypeScript + Jest builds.

### Decision 3: `User.id` Primary Key (`UUID` vs Auto-Increment `Int`)

- **Choice**: `String @id @default(uuid()) @db.Uuid`.
- **Why**: Uses native PostgreSQL `uuid` storage, avoids sequential user-count enumeration, and maps directly to string JWT `sub` claims.
- **Alternative**: `Int @id @default(autoincrement())`. Slightly smaller index size, but reveals sequential registration counts and requires string formatting for `sub`.

### Decision 4: Dedicated `TokenService` Interface vs Direct Signing in `AuthService`

- **Choice**: Extract `TokenService` (`sign(payload: AuthTokenPayload): string` and `verify(token: string): VerifiedAuthToken`) implemented by `JwtTokenService`.
- **Why**: Keeps `AuthService` 100% free of concrete dependencies (`PrismaClient`, `bcrypt`, `jsonwebtoken`), depending solely on `UserRepository`, `PasswordHasher`, and `TokenService` interfaces, while encapsulating both JWT generation and validation via `jsonwebtoken` for tests and future M3 auth middleware.
- **Alternative**: Pass `jwtSecret` and `jwtExpiresIn` directly into `AuthService` and call `jsonwebtoken.sign` inside `AuthService.login`. Fewer files, but couples service logic to `jsonwebtoken`.

### Decision 5: Email Normalization & Uniqueness (`@unique` + Lower-Casing vs `citext`)

- **Choice**: Trim and lower-case `email` in Zod validation (and defensively in `AuthService`) combined with PostgreSQL `@unique` on `users.email`.
- **Why**: Canonicalizes emails cleanly without requiring PostgreSQL `citext` extensions or custom raw SQL migration edits, and guarantees concurrent mixed-case duplicate inserts trigger Prisma `P2002` -> `409 CONFLICT`.
- **Alternative**: PostgreSQL `citext` column or functional `LOWER(email)` index in custom SQL migrations. Preserves user-supplied letter casing on storage, at the cost of database-specific migration SQL.

### Decision 6: 72-Byte Password Cap (`Buffer.byteLength` vs `.max(72)`)

- **Choice**: Validate minimum 8 characters (`.min(8)`) and maximum 72 UTF-8 bytes (`Buffer.byteLength(password, 'utf8') <= 72`) without trimming passwords; also return `false` in `BcryptPasswordHasher.verify` for passwords > 72 bytes.
- **Why**: Multi-byte UTF-8 characters (e.g., `"é"`, `"🔒"`) exceed 72 bytes with fewer than 72 characters; checking UTF-8 byte length avoids silent bcrypt truncation on both registration and verification.
- **Alternative**: Use `.max(72)` on string `.length`. Simpler, but allows silent truncation of multi-byte passwords.

### Decision 7: Login Password Validation (`min(1)` vs Full Registration Policy)

- **Choice**: On `POST /api/auth/login`, validate `email` format and require `password` to be a non-empty string (`min(1)`), letting `AuthService.login` reject mismatches with `401 INVALID_CREDENTIALS`.
- **Why**: Prevents leaking password length policy on login and ensures any wrong password (even a short string like `"wrong"`) returns the exact same `401` response as an unknown email.
- **Alternative**: Enforce the 8-char / 72-byte registration rules on `login`. Would reject short wrong passwords with `400` instead of `401`.

### Decision 8: JWT Payload Claims (`{ sub, role }` vs `{ userId, role }`)

- **Choice**: Sign `{ sub: user.id, role: user.role }` with `HS256` and `expiresIn` (producing standard `sub`, `role`, `iat`, `exp`), returning `{ token, user }` from login.
- **Why**: Uses standard RFC 7519 `sub` claim for user identity without redundant fields, ready for M3 auth middleware.
- **Alternative**: Custom `{ userId, role }` or `{ id, role }` claim and returning `{ accessToken, user }`. Equivalent functionally if documented consistently, though `sub` + `token` is clean and idiomatic without refresh tokens.

### Decision 9: Optional `authService` on `AppDependencies` vs Required Field

- **Choice**: Add `authService?: AuthService` to `AppDependencies` in `createApp`, always passing it from `server.ts` and auth tests.
- **Why**: Mirrors M1's optional `testRouter?: Router` pattern and keeps M1's isolated tests (`health.test.ts`, `db.test.ts`, `validation.test.ts`, `errorHandler.test.ts`) passing without dummy auth stubs.
- **Alternative**: Make `authService: AuthService` required on `AppDependencies` and update all M1 test suites to supply a mock. Stricter factory signature, at the cost of touching M1 test files.

### Decision 10: `JWT_SECRET` Startup Validation (Non-Empty vs Hard 32-Char Minimum)

- **Choice**: Require `JWT_SECRET` and `JWT_EXPIRES_IN` to be present and non-empty at startup (plus positive duration format for `JWT_EXPIRES_IN`), recommending a strong 32+ character secret in `.env.example`.
- **Why**: Fails fast when `JWT_SECRET` or `JWT_EXPIRES_IN` is missing, blank, or malformed while avoiding unexpected breakage for concise local test secrets (e.g. `'test-secret'`).
- **Alternative**: Enforce `JWT_SECRET.length >= 32` in `parseConfig` (or when `NODE_ENV === 'production'`). Stronger secret-strength guard; straightforward to add if desired.

### Decision 11: Per-Rule Password Complexity Errors & Frontend-Only Confirmation Fields

- **Choice**: Validate password length (`>= 8` chars, `<= 72` UTF-8 bytes) and complexity (uppercase, digit, special character) via individual Zod checks producing specific failure messages on `POST /api/auth/register`, while keeping `confirmEmail` and `confirmPassword` purely on the frontend signup form (not accepted by the backend API).
- **Why**: Individual checks tell users/clients exactly which password rule failed (rather than a vague single regex error), and keeping confirmation fields out of the backend payload avoids redundant API contract bloat while upholding `z.strictObject` unknown-field rejection.
- **Alternative**: Validate with a single opaque regex on the backend, or accept `confirmEmail` / `confirmPassword` in `POST /api/auth/register`. Rejected because a single regex hides which constraint failed and confirmation fields are a UI input-mistake safeguard rather than a server resource attribute.

---

## 7. Proposed Dependencies (Pending User Approval)

Per `AGENTS.md` (_"Ask before adding a dependency"_), approval is requested before installing in `backend/package.json`:

- **Runtime dependencies (`dependencies`)**:
  - `bcrypt`: password hashing and constant-time comparison with bcrypt.
  - `jsonwebtoken`: HS256 JWT signing and verification.
- **Development dependencies (`devDependencies`)**:
  - `@types/bcrypt`: TypeScript type definitions for `bcrypt`.
  - `@types/jsonwebtoken`: TypeScript type definitions for `jsonwebtoken`.
