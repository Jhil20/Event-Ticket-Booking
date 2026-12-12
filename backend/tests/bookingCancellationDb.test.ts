import { createPrismaClient } from '../src/db/prisma';

describe('M8 Booking database constraints (cancelled_at & status)', () => {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL must be configured via .env.test for DB constraint tests');
  }

  const prisma = createPrismaClient(databaseUrl);

  const seedUserAndEvent = async () => {
    const user = await prisma.user.create({
      data: {
        email: `db-check-${Math.random().toString(36).slice(2)}@example.com`,
        passwordHash: '$2b$10$dummyhashvalueforintegrationtests123456789012345678',
        role: 'USER',
      },
    });
    const event = await prisma.event.create({
      data: {
        code: `DB-CHK-${Math.random().toString(36).slice(2, 8).toUpperCase()}`,
        name: 'Constraint Check Event',
        venue: 'Constraint Venue',
        category: 'concert',
        startsAt: new Date('2027-09-01T10:00:00.000Z'),
        priceInPaise: 10000,
        seatsAvailable: 50,
      },
    });
    return { user, event };
  };

  beforeEach(async () => {
    await prisma.booking.deleteMany();
    await prisma.event.deleteMany();
    await prisma.user.deleteMany();
  });

  afterAll(async () => {
    await prisma.booking.deleteMany();
    await prisma.event.deleteMany();
    await prisma.user.deleteMany();
    await prisma.$disconnect();
  });

  it('87: PostgreSQL refuses CANCELLED without cancelled_at and CONFIRMED with cancelled_at (INSERT & UPDATE)', async () => {
    const { user, event } = await seedUserAndEvent();
    const bookedAt = new Date('2026-12-12T10:00:00.000Z');
    const cancelledAt = new Date('2026-12-12T10:30:00.000Z');

    // Invalid INSERT: CANCELLED with NULL cancelled_at
    await expect(
      prisma.$executeRaw`
        INSERT INTO "bookings" ("id", "user_id", "event_id", "tickets", "total_in_paise", "status", "booked_at", "cancelled_at")
        VALUES ('21111111-1111-4111-8111-111111111111'::uuid, ${user.id}::uuid, ${event.id}::uuid, 2, 20000, 'CANCELLED'::"BookingStatus", ${bookedAt}, NULL)
      `,
    ).rejects.toThrow(/bookings_cancelled_at_status_check/);

    // Invalid INSERT: CONFIRMED with non-null cancelled_at
    await expect(
      prisma.$executeRaw`
        INSERT INTO "bookings" ("id", "user_id", "event_id", "tickets", "total_in_paise", "status", "booked_at", "cancelled_at")
        VALUES ('21111111-1111-4111-8111-111111111112'::uuid, ${user.id}::uuid, ${event.id}::uuid, 2, 20000, 'CONFIRMED'::"BookingStatus", ${bookedAt}, ${cancelledAt})
      `,
    ).rejects.toThrow(/bookings_cancelled_at_status_check/);

    // Valid INSERT: CONFIRMED with NULL cancelled_at
    const validConfirmedId = '21111111-1111-4111-8111-111111111113';
    await expect(
      prisma.$executeRaw`
        INSERT INTO "bookings" ("id", "user_id", "event_id", "tickets", "total_in_paise", "status", "booked_at", "cancelled_at")
        VALUES (${validConfirmedId}::uuid, ${user.id}::uuid, ${event.id}::uuid, 2, 20000, 'CONFIRMED'::"BookingStatus", ${bookedAt}, NULL)
      `,
    ).resolves.toBe(1);

    // Invalid UPDATE: flip status to CANCELLED while leaving cancelled_at NULL
    await expect(
      prisma.$executeRaw`
        UPDATE "bookings"
        SET "status" = 'CANCELLED'::"BookingStatus"
        WHERE "id" = ${validConfirmedId}::uuid
      `,
    ).rejects.toThrow(/bookings_cancelled_at_status_check/);

    // Invalid UPDATE: set cancelled_at while keeping status CONFIRMED
    await expect(
      prisma.$executeRaw`
        UPDATE "bookings"
        SET "cancelled_at" = ${cancelledAt}
        WHERE "id" = ${validConfirmedId}::uuid
      `,
    ).rejects.toThrow(/bookings_cancelled_at_status_check/);

    // Valid UPDATE: set both status = CANCELLED and non-null cancelled_at together
    await expect(
      prisma.$executeRaw`
        UPDATE "bookings"
        SET "status" = 'CANCELLED'::"BookingStatus", "cancelled_at" = ${cancelledAt}
        WHERE "id" = ${validConfirmedId}::uuid
      `,
    ).resolves.toBe(1);

    expect(await prisma.booking.count()).toBe(1);
  });

  it('88: PostgreSQL refuses a booking status outside the allowed enum list (INSERT & UPDATE)', async () => {
    const { user, event } = await seedUserAndEvent();
    const bookedAt = new Date('2026-12-12T10:00:00.000Z');
    const bookingId = '21111111-1111-4111-8111-111111111114';

    await expect(
      prisma.$executeRaw`
        INSERT INTO "bookings" ("id", "user_id", "event_id", "tickets", "total_in_paise", "status", "booked_at", "cancelled_at")
        VALUES (${bookingId}::uuid, ${user.id}::uuid, ${event.id}::uuid, 1, 10000, 'PENDING'::"BookingStatus", ${bookedAt}, NULL)
      `,
    ).rejects.toThrow();

    await prisma.$executeRaw`
      INSERT INTO "bookings" ("id", "user_id", "event_id", "tickets", "total_in_paise", "status", "booked_at")
      VALUES (${bookingId}::uuid, ${user.id}::uuid, ${event.id}::uuid, 1, 10000, 'CONFIRMED'::"BookingStatus", ${bookedAt})
    `;

    await expect(
      prisma.$executeRaw`
        UPDATE "bookings"
        SET "status" = 'REFUNDED'::"BookingStatus"
        WHERE "id" = ${bookingId}::uuid
      `,
    ).rejects.toThrow();

    expect(await prisma.booking.count()).toBe(1);
  });
});
