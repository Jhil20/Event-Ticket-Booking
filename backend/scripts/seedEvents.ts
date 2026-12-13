import dotenv from 'dotenv';
import { createPrismaClient } from '../src/db/prisma';
import type { EventCategory } from '@prisma/client';

dotenv.config({ quiet: true });

interface SeedEventDefinition {
  code: string;
  name: string;
  venue: string;
  category: EventCategory;
  daysFromNow: number;
  hour: number;
  priceInPaise: number;
  seatsAvailable: number;
}

const SEED_EVENTS: readonly SeedEventDefinition[] = [
  {
    code: 'ENC-CON-001',
    name: 'Neon Parade Live',
    venue: 'Riverfront Arena',
    category: 'concert',
    daysFromNow: 7,
    hour: 20,
    priceInPaise: 240000,
    seatsAvailable: 120,
  },
  {
    code: 'ENC-CON-002',
    name: 'Jazz on the Terrace',
    venue: 'Skyline Rooftop',
    category: 'concert',
    daysFromNow: 3,
    hour: 19,
    priceInPaise: 120000,
    seatsAvailable: 48,
  },
  {
    code: 'ENC-CON-003',
    name: 'Symphony Under Stars',
    venue: 'Riverfront Arena',
    category: 'concert',
    daysFromNow: 26,
    hour: 19,
    priceInPaise: 320000,
    seatsAvailable: 210,
  },
  {
    code: 'ENC-CNF-001',
    name: 'Frontend Systems Summit',
    venue: 'Orbit Convention Hall',
    category: 'conference',
    daysFromNow: 6,
    hour: 10,
    priceInPaise: 150000,
    seatsAvailable: 90,
  },
  {
    code: 'ENC-CNF-002',
    name: 'Cloud Native Builders Day',
    venue: 'Civic Tech Centre',
    category: 'conference',
    daysFromNow: 11,
    hour: 9,
    priceInPaise: 45000,
    seatsAvailable: 140,
  },
  {
    code: 'ENC-CNF-003',
    name: 'AI & Product Design Forum',
    venue: 'Orbit Convention Hall',
    category: 'conference',
    daysFromNow: 17,
    hour: 11,
    priceInPaise: 90000,
    seatsAvailable: 5,
  },
  {
    code: 'ENC-THT-001',
    name: 'The Glass Courtyard',
    venue: 'The Basement Playhouse',
    category: 'theatre',
    daysFromNow: 8,
    hour: 19,
    priceInPaise: 99900,
    seatsAvailable: 36,
  },
  {
    code: 'ENC-THT-002',
    name: 'Monologues After Dark',
    venue: 'The Basement Playhouse',
    category: 'theatre',
    daysFromNow: 4,
    hour: 20,
    priceInPaise: 50000,
    seatsAvailable: 28,
  },
  {
    code: 'ENC-THT-003',
    name: 'Midnight Ensemble Showcase',
    venue: 'Civic Hall',
    category: 'theatre',
    daysFromNow: 34,
    hour: 20,
    priceInPaise: 150000,
    seatsAvailable: 64,
  },
  {
    code: 'ENC-SPT-001',
    name: 'City Derby Final',
    venue: 'Metro Stadium',
    category: 'sports',
    daysFromNow: 15,
    hour: 18,
    priceInPaise: 180000,
    seatsAvailable: 320,
  },
  {
    code: 'ENC-SPT-002',
    name: 'Finish Line Fest',
    venue: 'Riverside Park',
    category: 'sports',
    daysFromNow: 20,
    hour: 7,
    priceInPaise: 30000,
    seatsAvailable: 250,
  },
  {
    code: 'ENC-SPT-003',
    name: 'Kabaddi League Opener',
    venue: 'Metro Stadium',
    category: 'sports',
    daysFromNow: 29,
    hour: 19,
    priceInPaise: 70000,
    seatsAvailable: 0,
  },
];

const buildFutureDate = (daysFromNow: number, hour: number): Date => {
  const date = new Date();
  date.setDate(date.getDate() + daysFromNow);
  date.setHours(hour, 0, 0, 0);
  return date;
};

const runSeedEvents = async (): Promise<void> => {
  const databaseUrl = process.env['DATABASE_URL'];
  if (!databaseUrl) {
    throw new Error('DATABASE_URL environment variable is required');
  }

  const prisma = createPrismaClient(databaseUrl);

  try {
    await prisma.$connect();

    let createdCount = 0;
    let updatedCount = 0;

    for (const item of SEED_EVENTS) {
      const startsAt = buildFutureDate(item.daysFromNow, item.hour);
      const existing = await prisma.event.findUnique({ where: { code: item.code } });

      if (existing) {
        await prisma.event.update({
          where: { code: item.code },
          data: {
            name: item.name,
            venue: item.venue,
            category: item.category,
            startsAt,
            priceInPaise: item.priceInPaise,
            seatsAvailable: item.seatsAvailable,
          },
        });
        updatedCount += 1;
      } else {
        await prisma.event.create({
          data: {
            code: item.code,
            name: item.name,
            venue: item.venue,
            category: item.category,
            startsAt,
            priceInPaise: item.priceInPaise,
            seatsAvailable: item.seatsAvailable,
          },
        });
        createdCount += 1;
      }
    }

    console.log(
      `Events seed complete: ${createdCount} created, ${updatedCount} updated (${SEED_EVENTS.length} total).`,
    );
  } finally {
    await prisma.$disconnect().catch(() => undefined);
  }
};

if (require.main === module) {
  runSeedEvents().catch((err: unknown) => {
    const message = err instanceof Error ? err.message : 'Unknown seed failure';
    console.error(`Failed to seed events: ${message}`);
    process.exit(1);
  });
}
