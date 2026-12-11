# M0 Specification: Repository Foundation, Backend & Frontend Skeletons

## 1. Objective

Establish the repository structure, strict TypeScript + Express backend skeleton in `backend/` (with `.env` and `.env.example`), React + TypeScript + Tailwind frontend skeleton in `frontend/`, code quality tooling (ESLint, Prettier), automated tests, automated Git pre-commit hook, and `.gitignore` hygiene rules.

This module provides the foundation and TDD verification loop for all subsequent modules without introducing database, authentication, or domain logic.

---

## 2. Requirements

### R1. Repository & Directory Layout

- All backend source code, configuration, and backend tests MUST live inside `backend/`:
  - `backend/package.json` & `backend/package-lock.json`
  - `backend/tsconfig.json`
  - `backend/src/` (application source files)
  - `backend/tests/` (automated test files)
- Repository root (`./`) holds shared repository-level files only:
  - `AGENTS.md`
  - `.gitignore`
  - Prettier configuration (`.prettierrc`, `.prettierignore`) so formatting rules apply consistently across future modules (`backend/`, `frontend/`, `docs/`)
  - Git pre-commit hook configuration (tracked in the repo, e.g., `.husky/` and root hook script/config if root tooling is used)
  - `docs/specs/` for module specifications
- Note on current workspace state: existing root `package.json`, `package-lock.json`, `node_modules/`, and `tsconfig.json` will be relocated into `backend/` (with root `package.json` used solely for repository-level pre-commit hook tooling), and currently staged IDE metadata (`.idea/`, `Event_Ticket_Booking.iml`) will be unstaged and excluded via `.gitignore`.

### R2. Express + TypeScript (Strict) Backend Skeleton (`backend/`)

- Express application construction MUST be separated from server startup (`backend/src/app.ts` creates and exports the Express app; `backend/src/server.ts` reads `PORT` from environment with a default such as `3000` and calls `app.listen(...)`). This allows tests to exercise the HTTP app directly without leaving open server sockets.
- Expose a single minimal smoke endpoint for foundation verification:
  - `GET /health` → HTTP `200`, JSON `{ "status": "ok" }`
- Enable JSON request parsing middleware (`express.json()`).
- TypeScript compiler (`backend/tsconfig.json`) MUST enforce strict typing consistent with `AGENTS.md`:
  - `"strict": true`
  - `"noImplicitAny": true`
  - `"noUnusedLocals": true`
  - `"noUnusedParameters": true`
  - `"forceConsistentCasingInFileNames": true`
- Provide npm scripts in `backend/package.json`:
  - `dev`: run development server (e.g., via `tsx`)
  - `build`: compile TypeScript (`tsc`) to `backend/dist/`
  - `typecheck`: run type checking without emitting files (`tsc --noEmit`)

### R3. ESLint Configuration

- Configure ESLint for TypeScript across `backend/src/` and `backend/tests/`.
- Enforce `AGENTS.md` rule **"No `any`"** via `@typescript-eslint/no-explicit-any` set to `"error"`.
- Enforce unused-variable/import checks and standard recommended TypeScript + JS rules.
- Integrate with Prettier (`eslint-config-prettier`) so formatting rules do not conflict with ESLint rules.
- Provide `lint` and `lint:fix` scripts in `backend/package.json`.

### R4. Prettier Configuration

- Configure Prettier at repository root (`.prettierrc` and `.prettierignore`) so all TypeScript, JSON, and Markdown files share consistent formatting rules (e.g., semicolons, quotes, indentation, trailing commas, line endings).
- `.prettierignore` MUST ignore generated and third-party paths (`node_modules/`, `dist/`, `coverage/`, `package-lock.json`, `.git/`).
- Provide `format` and `format:check` scripts.

### R5. Jest Test Runner (`backend/`)

- Configure Jest to execute TypeScript tests in `backend/tests/` under strict TypeScript settings.
- Provide `test`, `test:watch`, and `test:coverage` scripts in `backend/package.json`.
- Follow TDD strictly (`AGENTS.md`):
  - Write failing test(s) for the foundation app (`GET /health` returning `200` and `{ "status": "ok" }`, plus basic Express JSON handling / unknown route `404` behavior) and demonstrate the failure before writing `app.ts`.

### R6. Pre-commit Hook

- Track a pre-commit hook configuration in the repository so every contributor/submission environment enforces checks automatically on `git commit`.
- Hook MUST run on commit (and work reliably on Windows as well as POSIX shells):
  - ESLint + Prettier formatting check on staged files (`backend/` and `frontend/`)
  - TypeScript typecheck (`typecheck`) for `backend/` and `frontend/`
  - Test suites (`test`) for `backend/` and `frontend/`
- Hook MUST abort the commit with a non-zero exit code if any check fails.
- Hook MUST NOT auto-stage or create commits automatically.

### R7. `.gitignore` & Repository Hygiene

- Create a root `.gitignore` covering:
  - Dependencies: `node_modules/`
  - Build outputs: `dist/`, `build/`, `*.tsbuildinfo`
  - Test & coverage outputs: `coverage/`, `.nyc_output/`
  - Environment & secret files: `.env`, `.env.*` (except explicit templates like `.env.example`)
  - IDE & editor files: `.idea/`, `*.iml`, `.vscode/*` (except optional shared settings if explicitly desired later)
  - OS & log artifacts: `.DS_Store`, `Thumbs.db`, `*.log`, `npm-debug.log*`

### R8. Process & Constraints (`AGENTS.md`)

- Ask for user approval before installing or adding any npm dependencies.
- Never use `any` in source, test, or config TypeScript files.
- Explain each key design decision and at least one alternative before/during implementation.
- Do not commit changes; stop after M0 verification for user review and commit.

### R9. Backend Environment Files (`backend/`)

- Add `backend/.env.example` (tracked in git) documenting non-secret defaults required for M0 (`PORT=3000`).
- Add `backend/.env` (gitignored via root `.gitignore`) with local defaults (`PORT=3000`) so the backend starts out of the box.
- Ensure `backend/` loads `backend/.env` automatically when running `npm run dev` / `npm start` without hardcoding secrets or breaking existing `process.env.PORT` test behavior.

### R10. Frontend Foundation (`frontend/`)

- Initialize a React + TypeScript (strict) + Tailwind CSS SPA skeleton inside `frontend/`:
  - `frontend/package.json` & `frontend/package-lock.json`
  - `frontend/tsconfig.json` (and app/node tsconfig split if using Vite) enforcing `"strict": true`, `"noImplicitAny": true`, `"noUnusedLocals": true`, `"noUnusedParameters": true`
  - `frontend/index.html`, `frontend/src/main.tsx`, `frontend/src/App.tsx`, `frontend/src/index.css` (Tailwind CSS wired up)
  - Minimal foundation shell UI in `App.tsx` (e.g., application title styled with Tailwind classes) — no Auth, Events, or Bookings features yet.
- Configure ESLint in `frontend/` matching `AGENTS.md` (`@typescript-eslint/no-explicit-any: "error"`, React hooks/refresh rules, `eslint-config-prettier` integration).
- Configure frontend test runner (`Jest` or `Vitest` — pending approval in Section 5) with React Testing Library, and write a failing test first (TDD Red-Green) verifying `App` renders cleanly before implementing `App.tsx`.
- Provide `dev`, `build`, `typecheck`, `lint`, `lint:fix`, `test`, and `test:coverage` scripts in `frontend/package.json`.

---

## 3. Acceptance Criteria

1. **Workspace Layout**: `backend/` contains `package.json`, `tsconfig.json`, `src/`, and `tests/`. No stray `src/` or `tsconfig.json` remains at repository root.
2. **Strict TypeScript Build**: Running `npm run typecheck` and `npm run build` in `backend/` exits with code `0`, producing compiled JS in `backend/dist/` with `strict` and `noImplicitAny` enabled.
3. **Express Smoke Endpoint**: `GET /health` responds with HTTP status `200` and JSON body `{ "status": "ok" }` (`Content-Type: application/json`), tested without binding a live network port in Jest.
4. **ESLint Enforcement**:
   - `npm run lint` in `backend/` exits with code `0` (`0` errors, `0` warnings).
   - Temporarily introducing `const x: any = 1;` in a `.ts` file causes `npm run lint` (and `npm run typecheck`) to fail.
5. **Prettier Enforcement**:
   - Running Prettier check exits with code `0` across repository files.
   - An unformatted file fails the Prettier check.
6. **Jest & TDD Evidence**:
   - Failing test output is demonstrated prior to implementing `backend/src/app.ts`.
   - Running `npm test` in `backend/` passes all tests with exit code `0`.
7. **Pre-commit Hook**:
   - Hook configuration is tracked in the repo and triggers on commit attempts on Windows.
   - Verified (via hook dry run or staged violation test without leaving a commit) that failing lint, format, or typecheck blocks commit creation.
8. **Git Ignore Hygiene**:
   - `git status` does not show `node_modules/`, `backend/dist/`, `backend/coverage/`, `frontend/dist/`, `frontend/coverage/`, `backend/.env`, `.idea/`, `Event_Ticket_Booking.iml`, or `*.log` as untracked or staged files, while `backend/.env.example` IS trackable.
9. **Backend Environment Configuration**:
   - `backend/.env.example` and `backend/.env` exist with `PORT=3000`, `git check-ignore backend/.env` ignores `.env` while `backend/.env.example` is unignored, and starting `backend/` loads `PORT` from `.env`.
10. **Frontend Foundation & TDD Evidence**:
    - `frontend/` contains `package.json`, strict `tsconfig`, Vite + Tailwind configuration, ESLint configuration, `src/`, and tests.
    - Failing frontend test output is demonstrated prior to implementing `frontend/src/App.tsx`.
    - `npm --prefix frontend run typecheck`, `build`, `lint`, and `test` all pass with exit code `0`, and `frontend/` is covered by root Prettier and pre-commit hooks.

---

## 4. Out of Scope (Deferred to M1 and Later)

- **Database & ORM (M1)**: PostgreSQL setup, Docker Compose, Prisma installation, `schema.prisma`, migrations, database connection lifecycle, and full environment schema validation (e.g. `DATABASE_URL`, `JWT_SECRET`).
- **Authentication & Authorization**: User model, password hashing, JWT generation/verification, `POST /api/auth/register`, `POST /api/auth/login`, role-based access control.
- **Domain Endpoints & Business Logic**: Events CRUD/search, ticket booking, seat additions, booking listing, cancellations, concurrency locking.
- **Frontend Domain UI & Routing**: Login/registration forms, events dashboard, search/filters, booking flow, My Bookings page, Admin UI, and backend API client integration.
- **Submission Deliverables**: Full `README.md` setup instructions, screenshots, test report export, `prompts/` AI chat log export, CI/CD workflows, deployment config, and creating git commits or `.bundle` files.

---

## 5. Decisions

### 5.1 Approved Baseline Decisions

1. **Existing Root Project Files:** Relocate existing root `package.json`, `package-lock.json`, `node_modules/`, and `tsconfig.json` into `backend/` (retaining a minimal root `package.json` solely for repository-level pre-commit hook tooling), and unstage `.idea/` + `Event_Ticket_Booking.iml` so `.gitignore` excludes them.
2. **Existing Packages (`express@^5.3.0`, `typescript`):** Switched `typescript` in `backend/` to `~6.0.3` (Option A) for `ts-jest` and `typescript-eslint` compatibility.
3. **Health Endpoint Path:** `GET /health` (not `/api/health`).
4. **Pre-commit Hook Scope:** Run `lint-staged` (ESLint + Prettier check on staged files), `typecheck`, and tests on every commit.

### 5.2 Approved Decisions (Backend `.env` & Frontend Foundation)

5. **Backend `.env` Loading:** Load `backend/.env` via `dotenv` (`import 'dotenv/config'` in `backend/src/server.ts`).
6. **Frontend Stack & Test Runner:** React SPA powered by Vite (not Next.js), tested with `Jest` + `ts-jest` + `jest-environment-jsdom` + `@testing-library/react` + `@testing-library/jest-dom` (Option A).
7. **Tailwind CSS Version:** Tailwind v4 (`tailwindcss` + `@tailwindcss/vite`).
