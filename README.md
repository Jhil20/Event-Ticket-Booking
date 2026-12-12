# Event Ticket Booking System

Express + TypeScript (strict), PostgreSQL + Prisma, Jest, React + Tailwind.

## Upcoming Events Listing & Search Safety Cap

Both `GET /api/events` and `GET /api/events/search` enforce a safety cap of **500** results per response (`limit: 500`, sorted deterministically by `startsAt` ascending then `id` ascending). Pagination is out of scope for M5; when more than 500 upcoming events match, the response returns the first 500 results with `"truncated": true` and `"limit": 500` so callers know to narrow search filters.

## My Bookings Listing Safety Cap

`GET /api/bookings/me` enforces a safety cap of **500** results per response (`limit: 500`, sorted deterministically by `bookedAt` descending then `id` descending). Pagination is out of scope for M8; when a user has more than 500 bookings, the response returns the newest 500 bookings with `"truncated": true` and `"limit": 500`.

## Frontend Setup & Development (`frontend/`)

1. Install dependencies:
   ```bash
   npm --prefix frontend install
   ```
2. Copy the public frontend environment template if you need a custom API prefix (no secrets belong here):
   ```bash
   cp frontend/.env.example frontend/.env
   ```
   By default `VITE_API_BASE_URL=/api`, and Vite proxies `/api` requests to `http://localhost:3000` (see `frontend/vite.config.ts`) so local development works without extra backend CORS changes.
3. Run quality checks and tests:
   ```bash
   npm --prefix frontend run typecheck
   npm --prefix frontend run lint
   npm --prefix frontend test
   npm --prefix frontend run build
   ```
4. Start the Vite dev server (alongside the backend server on port `3000`):
   ```bash
   npm --prefix frontend run dev
   ```

### Token Storage Trade-off (`localStorage`)

The frontend stores the JWT in `window.localStorage` under `auth_token` so authenticated sessions survive browser refreshes/revisits and logouts synchronize across tabs via the `storage` event. The trade-off is exposure if an XSS vulnerability executes JavaScript on the origin. To mitigate this, the frontend renders all server data strictly as plain text, forbids `dangerouslySetInnerHTML` via ESLint and automated tests, never places tokens in URLs, DOM attributes, or console logs, and relies on backend `POST /api/auth/logout` token revocation. In a production deployment with dedicated cookie infrastructure, migrating the JWT into an `HttpOnly`, `Secure`, `SameSite` cookie is recommended.
