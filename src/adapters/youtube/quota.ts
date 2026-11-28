const QUOTA_TIME_ZONE = 'America/Los_Angeles';

/** YouTube's quota day, which resets at midnight Pacific time. */
export function quotaDay(at: number): string {
  return new Date(at).toLocaleDateString('en-CA', {
    timeZone: QUOTA_TIME_ZONE,
  });
}

export interface QuotaBudgetOptions {
  dailyUnits: number;
  now?: () => number;
}

/** Tracks YouTube API units spent today, so the connector stops before Google's own limit. */
export class QuotaBudget {
  readonly #dailyUnits: number;
  readonly #now: () => number;
  #day: string;
  #used = 0;

  constructor(options: QuotaBudgetOptions) {
    if (!Number.isInteger(options.dailyUnits) || options.dailyUnits <= 0) {
      throw new Error('dailyUnits must be a positive whole number');
    }
    this.#dailyUnits = options.dailyUnits;
    this.#now = options.now ?? Date.now;
    this.#day = quotaDay(this.#now());
  }

  /** Records the spend and returns true, or returns false and records nothing if it would go over today's budget. */
  trySpend(units: number): boolean {
    this.#rollOver();
    if (this.#used + units > this.#dailyUnits) return false;
    this.#used += units;
    return true;
  }

  get used(): number {
    this.#rollOver();
    return this.#used;
  }

  #rollOver(): void {
    const today = quotaDay(this.#now());
    if (today !== this.#day) {
      this.#day = today;
      this.#used = 0;
    }
  }
}
