-- Enforce event seat capacity bounds at the PostgreSQL layer (0..100000)
ALTER TABLE "events"
ADD CONSTRAINT "events_seats_available_range_check"
CHECK ("seats_available" >= 0 AND "seats_available" <= 100000);
