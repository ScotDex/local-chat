import { YOUTUBE_CHANNEL_ID } from '../../subscription.ts';

const CHANNELS_URL = 'https://www.googleapis.com/youtube/v3/channels';
/** channels.list costs 1 unit, from the same daily budget as chat. */
const CHANNELS_LIST_COST = 1;
const TIMEOUT_MS = 5_000;
/** A missing handle may be registered later, so a miss is only remembered briefly. */
const MISS_TTL_MS = 10 * 60_000;
/** Cleared, not evicted, past this. */
const MAX_CACHED = 1_000;

/** A YouTube handle without its @, lowercase. */
const YOUTUBE_HANDLE = /^[a-z0-9._-]{3,30}$/;

/** Tidies what a streamer typed ("@Name ", "name") into a handle, or null if it can't be one. */
export function normaliseHandle(raw: string): string | null {
  const handle = raw.trim().replace(/^@/, '').toLowerCase();
  return YOUTUBE_HANDLE.test(handle) ? handle : null;
}

export type HandleLookupResult =
  | { readonly status: 'found'; readonly channelId: string }
  | { readonly status: 'not-found' }
  | { readonly status: 'over-budget' };

export interface HandleLookupOptions {
  apiKey: string;
  budget: { trySpend(units: number): boolean };
  fetchFn?: typeof fetch;
  now?: () => number;
}

/** The channel ID from a channels.list reply, or null when YouTube found none. */
export function channelIdFrom(body: unknown): string | null {
  if (typeof body !== 'object' || body === null) {
    throw new Error('YouTube channels response was not an object');
  }
  const { items } = body as Record<string, unknown>;
  // YouTube leaves items out entirely when nothing matches
  if (items === undefined) return null;
  if (!Array.isArray(items)) {
    throw new Error('YouTube channels response items is not an array');
  }
  const first: unknown = items[0];
  const id =
    typeof first === 'object' && first !== null
      ? (first as Record<string, unknown>).id
      : undefined;
  return typeof id === 'string' && YOUTUBE_CHANNEL_ID.test(id) ? id : null;
}

/** Turns a YouTube @handle into the channel ID the connector subscribes with. */
export class HandleLookup {
  readonly #apiKey: string;
  readonly #budget: { trySpend(units: number): boolean };
  readonly #fetch: typeof fetch;
  readonly #now: () => number;
  /** Handle → channel ID. A channel's ID never changes, so hits are kept. */
  readonly #found = new Map<string, string>();
  /** Handle → when to ask again. */
  readonly #missUntil = new Map<string, number>();

  constructor(options: HandleLookupOptions) {
    this.#apiKey = options.apiKey;
    this.#budget = options.budget;
    this.#fetch = options.fetchFn ?? fetch;
    this.#now = options.now ?? Date.now;
  }

  /**
   * @param handle from normaliseHandle
   * @throws when YouTube can't be reached or answers with an error
   */
  async lookup(handle: string): Promise<HandleLookupResult> {
    const known = this.#found.get(handle);
    if (known) return { status: 'found', channelId: known };
    if (this.#now() < (this.#missUntil.get(handle) ?? 0)) {
      return { status: 'not-found' };
    }

    if (!this.#budget.trySpend(CHANNELS_LIST_COST)) {
      return { status: 'over-budget' };
    }
    const url = new URL(CHANNELS_URL);
    url.searchParams.set('part', 'id');
    url.searchParams.set('forHandle', `@${handle}`);
    url.searchParams.set('key', this.#apiKey);
    const response = await this.#fetch(url, {
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    // No URL in the error: it carries the API key
    if (!response.ok) {
      throw new Error(`YouTube channels.list failed: HTTP ${response.status}`);
    }

    const channelId = channelIdFrom(await response.json());
    if (channelId) {
      if (this.#found.size >= MAX_CACHED) this.#found.clear();
      this.#found.set(handle, channelId);
      this.#missUntil.delete(handle);
      return { status: 'found', channelId };
    }
    if (this.#missUntil.size >= MAX_CACHED) this.#missUntil.clear();
    this.#missUntil.set(handle, this.#now() + MISS_TTL_MS);
    return { status: 'not-found' };
  }
}
