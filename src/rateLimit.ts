export interface RateLimiterOptions {
  /** Requests allowed per key in each window. */
  limit: number;
  windowMs: number;
  /** Keys remembered at once; past this the oldest windows are dropped. */
  maxKeys?: number;
  now?: () => number;
}

const DEFAULT_MAX_KEYS = 10_000;

/** Fixed-window request counter, one window per key (e.g. per client IP). */
export class RateLimiter {
  readonly #limit: number;
  readonly #windowMs: number;
  readonly #maxKeys: number;
  readonly #now: () => number;
  /** Key → { window start, requests so far }. Map order is insertion order, so the first entry is the oldest. */
  readonly #windows = new Map<string, { start: number; count: number }>();

  constructor(options: RateLimiterOptions) {
    if (!Number.isInteger(options.limit) || options.limit <= 0) {
      throw new Error('limit must be a positive whole number');
    }
    if (!(options.windowMs > 0)) throw new Error('windowMs must be positive');
    this.#limit = options.limit;
    this.#windowMs = options.windowMs;
    this.#maxKeys = options.maxKeys ?? DEFAULT_MAX_KEYS;
    this.#now = options.now ?? Date.now;
  }

  /** Counts one request for the key; false means it is over the limit and should be refused. */
  tryTake(key: string): boolean {
    const now = this.#now();
    let window = this.#windows.get(key);
    if (!window || now - window.start >= this.#windowMs) {
      this.#windows.delete(key);
      if (this.#windows.size >= this.#maxKeys) {
        const oldest = this.#windows.keys().next().value;
        if (oldest !== undefined) this.#windows.delete(oldest);
      }
      window = { start: now, count: 0 };
      this.#windows.set(key, window);
    }
    if (window.count >= this.#limit) return false;
    window.count += 1;
    return true;
  }
}
