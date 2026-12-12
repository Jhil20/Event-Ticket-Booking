-- Add nullable cancelled_at timestamp for M8 booking cancellation
ALTER TABLE "bookings"
ADD COLUMN "cancelled_at" TIMESTAMPTZ(3);

-- Enforce status/cancelled_at consistency at the PostgreSQL layer
ALTER TABLE "bookings"
ADD CONSTRAINT "bookings_cancelled_at_status_check"
CHECK (
  ("status" = 'CONFIRMED' AND "cancelled_at" IS NULL) OR
  ("status" = 'CANCELLED' AND "cancelled_at" IS NOT NULL)
);
