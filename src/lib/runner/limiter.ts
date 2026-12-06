/** A tiny concurrency gate: acquire a slot, release it when the work finishes. */
export interface Limiter {
  tryAcquire(): boolean;
  release(): void;
  readonly active: number;
}

export function createLimiter(max: number): Limiter {
  if (!Number.isInteger(max) || max < 1) throw new Error("max must be a positive integer");
  let active = 0;
  return {
    tryAcquire() {
      if (active >= max) return false;
      active++;
      return true;
    },
    release() {
      active = Math.max(0, active - 1);
    },
    get active() {
      return active;
    },
  };
}
