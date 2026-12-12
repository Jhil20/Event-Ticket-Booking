import { Prisma } from '@prisma/client';

/**
 * Checks whether an unknown error is a Prisma unique-constraint violation (P2002).
 */
export const isUniqueConstraintError = (err: unknown): boolean =>
  err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';

/**
 * Checks whether an unknown error is a Prisma record-not-found error (P2025).
 */
export const isRecordNotFoundError = (err: unknown): boolean =>
  err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2025';

/**
 * Checks whether an unknown error is a Prisma foreign-key violation (P2003) matching a constraint name.
 */
export const isForeignKeyConstraintError = (err: unknown, constraintName: string): boolean => {
  if (!(err instanceof Prisma.PrismaClientKnownRequestError) || err.code !== 'P2003') {
    return false;
  }

  const fieldName = typeof err.meta?.field_name === 'string' ? err.meta.field_name : '';
  const constraint = typeof err.meta?.constraint === 'string' ? err.meta.constraint : '';
  return (
    fieldName.includes(constraintName) ||
    constraint.includes(constraintName) ||
    err.message.includes(constraintName)
  );
};
