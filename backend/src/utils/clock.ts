/**
 * Time source abstraction for deterministic testing and dependency injection.
 */
export interface Clock {
  now(): Date;
}

/**
 * Default production clock backed by the system wall clock.
 */
export const systemClock: Clock = {
  now: () => new Date(),
};
