# Event Ticket Booking System

Express + TypeScript (strict), PostgreSQL + Prisma, Jest, React + Tailwind.

## Upcoming Events Listing & Search Safety Cap

Both `GET /api/events` and `GET /api/events/search` enforce a safety cap of **500** results per response (`limit: 500`, sorted deterministically by `startsAt` ascending then `id` ascending). Pagination is out of scope for M5; when more than 500 upcoming events match, the response returns the first 500 results with `"truncated": true` and `"limit": 500` so callers know to narrow search filters.
