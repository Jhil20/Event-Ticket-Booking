# M11 Specification: Real Backend-Persisted Seat Selection

## 1. Objective

Replace frontend-only visual seat placeholders with **true PostgreSQL-backed seat reservation** across backend and frontend so that:

- Every booked seat is persisted in PostgreSQL with a database-level uniqueness guarantee against double-booking.
- `EventDetailPage` displays **live booked seats** (`takenSeats` and `mySeats`) directly from the backend.
- Booking sends the exact chosen seats to `POST /api/events/:id/book` and stores them on the booking.
- Cancelling a booking releases those exact seats back to availability immediately while keeping the seat labels on the cancelled booking record.
- `MyTicketsPage` displays the real booked seats returned by `GET /api/bookings/me`.

Following `AGENTS.md`:

- **No production or test code is written before this spec (`docs/specs/M11-backend-seat-selection.md`) is approved.**
- Strict TDD: write failing tests first and show the failure.
- Zero `any`, zero new dependencies, no `.env` edits, no commits.
- Backward-compatible with existing M7/M8 tests (`seats` is optional on `POST /api/events/:id/book`).

---

## 2. Database Schema & Migration (`backend/prisma/`)

Add two minimal schema additions (no destructive changes):

1. On `Booking`:

   ```prisma
   seats String[] @default([])
   bookingSeats BookingSeat[]
   ```

   Stores the historical uppercase seat labels (e.g. `["A1", "A2"]`) even after cancellation.

2. New `BookingSeat` table enforcing live uniqueness per event:
   ```prisma
   model BookingSeat {
     id        String   @id @default(uuid()) @db.Uuid
     eventId   String   @map("event_id") @db.Uuid
     bookingId String   @map("booking_id") @db.Uuid
     seatLabel String   @map("seat_label")
     createdAt DateTime @default(now()) @map("created_at") @db.Timestamptz(3)

     event   Event   @relation(fields: [eventId], references: [id], onDelete: Cascade)
     booking Booking @relation(fields: [bookingId], references: [id], onDelete: Cascade)

     @@unique([eventId, seatLabel])
     @@index([bookingId])
     @@map("booking_seats")
   }
   ```
   - `@@unique([eventId, seatLabel])` prevents two concurrent transactions from ever booking the same seat.
   - Cancelling a booking deletes its `booking_seats` rows inside the same transaction, immediately freeing those exact seats.

---

## 3. Backend API Contract Changes

### 3.1 New Endpoint: `GET /api/events/:id/seats` (authenticated `USER` or `ADMIN`)

- Validates `:id` as UUID (`400` if invalid), checks event exists (`404` if not found).
- Returns:
  ```json
  {
    "eventId": "uuid",
    "seatsAvailable": 48,
    "takenSeats": ["A3", "B4"],
    "mySeats": ["A1", "A2"]
  }
  ```
  - `mySeats`: active `booking_seats` rows belonging to `req.user.id` for this event.
  - `takenSeats`: active `booking_seats` rows belonging to other users for this event.

### 3.2 Updated Endpoint: `POST /api/events/:id/book`

- Body schema (`bookTicketsSchema`):
  ```ts
  {
    tickets: number,        // int 1..10
    seats?: string[],       // optional, unique uppercase seat labels matching /^[A-Z][1-9]\d{0,2}$/
  }
  ```
- If `seats` is provided:
  - Must satisfy `seats.length === tickets` and have no duplicates (case-normalized to uppercase).
  - Inside the existing `$transaction`: decrement `event.seatsAvailable`, create `Booking` with `seats`, insert `BookingSeat` rows.
  - If PostgreSQL raises unique constraint violation (`P2002`) on `(event_id, seat_label)`, roll back transaction and return **`409 Conflict`** with code **`SEAT_ALREADY_TAKEN`**.
- If `seats` is omitted: existing M7 ticket-count-only behavior continues unchanged with `seats: []`.
- Response `201 { booking }` now includes `seats: string[]`.

### 3.3 Updated Endpoints: `GET /api/bookings/me` and `POST /api/bookings/:id/cancel`

- `cancelBooking`: inside the existing `$transaction`, deletes `booking_seats` rows for `bookingId` so those exact seats are freed immediately, increments `event.seatsAvailable`, sets `status = 'CANCELLED'`, and preserves `booking.seats` for display.
- Serialized `MyBookingItem` response includes `seats: string[]`.

---

## 4. Frontend Integration (`frontend/src/`)

1. **`eventsApi.ts`**: add `getEventSeats(client, eventId)` calling `GET /api/events/:id/seats`.
2. **`bookingsApi.ts`**: update `bookTickets(client, eventId, tickets, seats?)` to send `{ tickets, seats }`; add `seats: string[]` to booking response types.
3. **`seatLayout.ts`**: remove all random/fake taken seat generation — only compute the clean row/column grid layout and aisles from event capacity (`seatsAvailable + takenSeats.length + mySeats.length`).
4. **`SeatMap.tsx`**: render real backend seat states matching `Encore_ events (1).html`:
   - Free (selectable)
   - Yours now (selected, category accent)
   - Taken (from `takenSeats`, disabled)
   - Already booked by you (from `mySeats`, green `--ok`, disabled)
5. **`EventDetailPage.tsx`**:
   - Fetches real seat occupancy from `GET /api/events/:id/seats`.
   - Sends exact selected `seats` array on booking (`{ tickets: selectedSeats.length, seats: selectedSeats }`).
   - On `409 SEAT_ALREADY_TAKEN`, displays an alert and immediately re-fetches `GET /api/events/:id/seats`.
   - Keeps the visible Encore thermal ticket-printer loader animation.
6. **`BookingStubCard.tsx` / `MyTicketsPage.tsx`**: displays real booked seats (e.g. `Seats A1, A2`) returned from PostgreSQL when present.

---

## 5. Design Decisions & Alternatives

1. **Dedicated `booking_seats` join table with `UNIQUE (event_id, seat_label)`**
   - _Decision_: Store active reservations in `booking_seats` with a DB unique constraint and keep `seats String[]` on `bookings` for history.
   - _Alternative_: Store seats only as a JSON/array column on `bookings` and check availability in application code. Rejected because it cannot prevent concurrent double-booking race conditions without heavy table locks.
2. **Keep `seats` optional in `POST /api/events/:id/book`**
   - _Decision_: Allow existing callers/tests to omit `seats` while frontend always sends exact `seats`.
   - _Alternative_: Make `seats` mandatory. Rejected because it would break backward compatibility with the existing M7 API contract and tests.
3. **No fake taken seats in the frontend**
   - _Decision_: Every `taken` and `mine` indicator on the seat map comes strictly from `GET /api/events/:id/seats`.
   - _Alternative_: Seed visual filler taken seats on the client. Rejected because it contradicts real backend persistence and misleads users.

---

## 6. Verification & TDD Plan

1. Apply Prisma migration (`npx prisma migrate dev --name add_booking_seats` + test DB migration).
2. **Backend failing tests first → implement**:
   - `GET /api/events/:id/seats` returns empty, `takenSeats`, and `mySeats` accurately.
   - `POST /api/events/:id/book` persists chosen seats, rejects duplicate/mismatched seats (`400`), rejects already-taken seats (`409 SEAT_ALREADY_TAKEN`) including concurrent race test.
   - `POST /api/bookings/:id/cancel` deletes `booking_seats` so the exact same seats can be re-booked while keeping `booking.seats` on the cancelled record.
3. **Frontend failing tests first → implement**:
   - `SeatMap` renders real `takenSeats` and `mySeats` (no fake random taken seats).
   - `EventDetailPage` fetches `/api/events/:id/seats`, sends `{ tickets, seats }` on book, handles `SEAT_ALREADY_TAKEN` by refreshing seats.
   - `MyTicketsPage` displays `Seats A1, A2` from backend response.
4. Run full `typecheck`, `lint`, `test`, and `build` for both backend and frontend.
