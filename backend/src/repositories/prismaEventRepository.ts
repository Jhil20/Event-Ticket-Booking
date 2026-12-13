import { Prisma, type Event as PrismaEvent, type PrismaClient } from '@prisma/client';
import {
  DuplicateEventCodeError,
  EventAlreadyStartedError,
  EventHasBookingsError,
  EventNotFoundError,
  SeatLimitExceededError,
} from '../errors/domainErrors';
import type { EventQuery, PaginatedEventQuery } from '../events/eventQueryBuilder';
import type {
  CreateEventRepositoryInput,
  EventListItem,
  EventQueryResult,
  EventRecord,
  EventRepository,
  EventSeatMutationRepository,
  PaginatedEventQueryRepository,
  PaginatedEventQueryResult,
  UpdateEventRepositoryInput,
} from './eventRepository';
import {
  isForeignKeyConstraintError,
  isRecordNotFoundError,
  isUniqueConstraintError,
} from './prismaErrors';

const toEventRecord = (event: PrismaEvent): EventRecord => ({
  id: event.id,
  code: event.code,
  name: event.name,
  venue: event.venue,
  category: event.category,
  startsAt: event.startsAt,
  priceInPaise: event.priceInPaise,
  seatsAvailable: event.seatsAvailable,
  createdAt: event.createdAt,
  updatedAt: event.updatedAt,
});

const SEAT_RANGE_CHECK_CONSTRAINT = 'events_seats_available_range_check';
const EVENT_BOOKINGS_FOREIGN_KEY = 'bookings_event_id_fkey';

const isSeatCheckConstraintError = (err: unknown): boolean => {
  if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2004') {
    const databaseError =
      typeof err.meta?.database_error === 'string' ? err.meta.database_error : '';
    return (
      err.message.includes(SEAT_RANGE_CHECK_CONSTRAINT) ||
      databaseError.includes(SEAT_RANGE_CHECK_CONSTRAINT)
    );
  }

  if (err instanceof Prisma.PrismaClientUnknownRequestError) {
    return (
      err.message.includes('code: "23514"') && err.message.includes(SEAT_RANGE_CHECK_CONSTRAINT)
    );
  }

  return false;
};

const buildUpdateData = (input: UpdateEventRepositoryInput): Prisma.EventUpdateInput => ({
  ...(input.code !== undefined ? { code: input.code } : {}),
  ...(input.name !== undefined ? { name: input.name } : {}),
  ...(input.venue !== undefined ? { venue: input.venue } : {}),
  ...(input.category !== undefined ? { category: input.category } : {}),
  ...(input.startsAt !== undefined ? { startsAt: input.startsAt } : {}),
  ...(input.priceInPaise !== undefined ? { priceInPaise: input.priceInPaise } : {}),
});

const escapeLikeLiteral = (value: string): string => value.replace(/[\\%_]/g, (ch) => `\\${ch}`);

const toOrderByClause = (orderBy: EventQuery['orderBy']): Prisma.EventOrderByWithRelationInput[] =>
  orderBy.map((entry) =>
    entry.field === 'startsAt' ? { startsAt: entry.direction } : { id: entry.direction },
  );

const PUBLIC_EVENT_SELECT = {
  id: true,
  code: true,
  name: true,
  venue: true,
  category: true,
  startsAt: true,
  priceInPaise: true,
  seatsAvailable: true,
} as const;

const toPublicEventItem = (row: EventListItem): EventListItem => ({
  id: row.id,
  code: row.code,
  name: row.name,
  venue: row.venue,
  category: row.category,
  startsAt: row.startsAt,
  priceInPaise: row.priceInPaise,
  seatsAvailable: row.seatsAvailable,
});

const buildUpcomingConditions = (query: EventQuery): Prisma.EventWhereInput[] => [
  { startsAt: { gt: query.startsAfter } },
  ...(query.startsFrom !== undefined ? [{ startsAt: { gte: query.startsFrom } }] : []),
  ...(query.startsTo !== undefined ? [{ startsAt: { lte: query.startsTo } }] : []),
  ...(query.nameContains !== undefined
    ? [
        {
          name: {
            contains: escapeLikeLiteral(query.nameContains),
            mode: 'insensitive' as const,
          },
        },
      ]
    : []),
  ...(query.venueContains !== undefined
    ? [
        {
          venue: {
            contains: escapeLikeLiteral(query.venueContains),
            mode: 'insensitive' as const,
          },
        },
      ]
    : []),
  ...(query.category !== undefined ? [{ category: query.category }] : []),
  ...(query.minPriceInPaise !== undefined
    ? [{ priceInPaise: { gte: query.minPriceInPaise } }]
    : []),
  ...(query.maxPriceInPaise !== undefined
    ? [{ priceInPaise: { lte: query.maxPriceInPaise } }]
    : []),
];

/**
 * PostgreSQL-backed EventRepository implemented via PrismaClient.
 */
export class PrismaEventRepository
  implements EventRepository, EventSeatMutationRepository, PaginatedEventQueryRepository
{
  constructor(private readonly prisma: PrismaClient) {}

  async create(input: CreateEventRepositoryInput): Promise<EventRecord> {
    try {
      const created = await this.prisma.event.create({
        data: {
          code: input.code,
          name: input.name,
          venue: input.venue,
          category: input.category,
          startsAt: input.startsAt,
          priceInPaise: input.priceInPaise,
          seatsAvailable: input.seatsAvailable,
        },
      });
      return toEventRecord(created);
    } catch (err: unknown) {
      if (isUniqueConstraintError(err)) {
        throw new DuplicateEventCodeError(input.code);
      }
      throw err;
    }
  }

  async findById(id: string): Promise<EventRecord | null> {
    const found = await this.prisma.event.findUnique({
      where: { id },
    });
    return found ? toEventRecord(found) : null;
  }

  async find(query: EventQuery): Promise<EventQueryResult> {
    const conditions = buildUpcomingConditions(query);

    const rows = await this.prisma.event.findMany({
      where: { AND: conditions },
      orderBy: toOrderByClause(query.orderBy),
      take: query.limit + 1,
      select: PUBLIC_EVENT_SELECT,
    });

    const truncated = rows.length > query.limit;
    const events: EventListItem[] = (truncated ? rows.slice(0, query.limit) : rows).map(
      toPublicEventItem,
    );

    return { events, truncated };
  }

  async findPaginated(query: PaginatedEventQuery): Promise<PaginatedEventQueryResult> {
    const conditions: Prisma.EventWhereInput[] = [
      ...buildUpcomingConditions(query),
      ...(query.searchContains !== undefined
        ? [
            {
              OR: [
                {
                  name: {
                    contains: escapeLikeLiteral(query.searchContains),
                    mode: 'insensitive' as const,
                  },
                },
                {
                  code: {
                    contains: escapeLikeLiteral(query.searchContains),
                    mode: 'insensitive' as const,
                  },
                },
                {
                  venue: {
                    contains: escapeLikeLiteral(query.searchContains),
                    mode: 'insensitive' as const,
                  },
                },
              ],
            },
          ]
        : []),
      ...(query.availabilityStatus === 'on-sale'
        ? [{ seatsAvailable: { gt: 0 } }]
        : query.availabilityStatus === 'sold-out'
          ? [{ seatsAvailable: 0 }]
          : []),
    ];

    const filteredWhere: Prisma.EventWhereInput = { AND: conditions };
    const upcomingWhere: Prisma.EventWhereInput = { startsAt: { gt: query.startsAfter } };
    const skip = (query.page - 1) * query.limit;

    const [totalItems, rows, totalEvents, onSaleCount, seatSum] = await this.prisma.$transaction([
      this.prisma.event.count({ where: filteredWhere }),
      this.prisma.event.findMany({
        where: filteredWhere,
        orderBy: toOrderByClause(query.orderBy),
        skip,
        take: query.limit,
        select: PUBLIC_EVENT_SELECT,
      }),
      this.prisma.event.count({ where: upcomingWhere }),
      this.prisma.event.count({ where: { ...upcomingWhere, seatsAvailable: { gt: 0 } } }),
      this.prisma.event.aggregate({
        where: upcomingWhere,
        _sum: { seatsAvailable: true },
      }),
    ]);

    const totalPages = Math.max(1, Math.ceil(totalItems / query.limit));

    return {
      events: rows.map(toPublicEventItem),
      pagination: {
        page: query.page,
        limit: query.limit,
        totalItems,
        totalPages,
        hasNextPage: query.page < totalPages,
        hasPreviousPage: query.page > 1,
      },
      stats: {
        totalEvents,
        onSaleCount,
        soldOutCount: Math.max(0, totalEvents - onSaleCount),
        totalSeatsAvailable: seatSum._sum.seatsAvailable ?? 0,
      },
    };
  }

  async update(id: string, input: UpdateEventRepositoryInput): Promise<EventRecord | null> {
    try {
      const updated = await this.prisma.event.update({
        where: { id },
        data: buildUpdateData(input),
      });
      return toEventRecord(updated);
    } catch (err: unknown) {
      if (isUniqueConstraintError(err)) {
        throw new DuplicateEventCodeError(input.code);
      }
      if (isRecordNotFoundError(err)) {
        return null;
      }
      throw err;
    }
  }

  async delete(id: string): Promise<boolean> {
    try {
      await this.prisma.event.delete({
        where: { id },
      });
      return true;
    } catch (err: unknown) {
      if (isRecordNotFoundError(err)) {
        return false;
      }
      if (isForeignKeyConstraintError(err, EVENT_BOOKINGS_FOREIGN_KEY)) {
        throw new EventHasBookingsError(id);
      }
      throw err;
    }
  }

  async addSeats(id: string, seats: number, startsAfter: Date): Promise<EventRecord> {
    if (!Number.isSafeInteger(seats) || seats < 1) {
      throw new Error('seats increment must be a positive safe integer');
    }

    try {
      const updated = await this.prisma.event.update({
        where: {
          id,
          startsAt: { gt: startsAfter },
        },
        data: {
          seatsAvailable: {
            increment: seats,
          },
        },
      });
      return toEventRecord(updated);
    } catch (err: unknown) {
      if (isSeatCheckConstraintError(err)) {
        throw new SeatLimitExceededError(id);
      }
      if (isRecordNotFoundError(err)) {
        const existing = await this.prisma.event.findUnique({
          where: { id },
          select: { id: true },
        });
        if (existing) {
          throw new EventAlreadyStartedError(id);
        }
        throw new EventNotFoundError(id);
      }
      throw err;
    }
  }

  async decrementSeats(id: string, quantity: number): Promise<EventRecord> {
    const updated = await this.prisma.event.update({
      where: { id },
      data: {
        seatsAvailable: {
          decrement: quantity,
        },
      },
    });
    return toEventRecord(updated);
  }
}
