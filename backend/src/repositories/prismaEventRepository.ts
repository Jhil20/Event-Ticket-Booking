import { Prisma, type Event as PrismaEvent, type PrismaClient } from '@prisma/client';
import { DuplicateEventCodeError } from '../errors/domainErrors';
import type {
  CreateEventRepositoryInput,
  EventRecord,
  EventRepository,
  EventSeatMutationRepository,
  UpdateEventRepositoryInput,
} from './eventRepository';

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

const isUniqueConstraintError = (err: unknown): boolean =>
  err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';

const isRecordNotFoundError = (err: unknown): boolean =>
  err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2025';

const buildUpdateData = (input: UpdateEventRepositoryInput): Prisma.EventUpdateInput => ({
  ...(input.code !== undefined ? { code: input.code } : {}),
  ...(input.name !== undefined ? { name: input.name } : {}),
  ...(input.venue !== undefined ? { venue: input.venue } : {}),
  ...(input.category !== undefined ? { category: input.category } : {}),
  ...(input.startsAt !== undefined ? { startsAt: input.startsAt } : {}),
  ...(input.priceInPaise !== undefined ? { priceInPaise: input.priceInPaise } : {}),
});

/**
 * PostgreSQL-backed EventRepository implemented via PrismaClient.
 */
export class PrismaEventRepository implements EventRepository, EventSeatMutationRepository {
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
