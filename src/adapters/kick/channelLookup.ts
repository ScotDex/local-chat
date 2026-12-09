export const KICK_CHANNELS_URL = 'https://api.kick.com/public/v1/channels';
const TIMEOUT_MS = 5_000;
/** Plenty for every streamer who'll ever use the setup page; cleared, not evicted, past this. */
const MAX_CACHED = 1_000;

/** A Kick username as it appears in kick.com/<slug>, lowercase. Check input against this at the edge. */
export const KICK_SLUG = /^[a-z0-9_-]{1,25}$/;

export interface KickChannelLookupOptions {
  getToken: () => Promise<string>;
  fetchFn?: typeof fetch;
}

/** The broadcaster ID from a channels reply, or null when Kick found no such channel. */
export function broadcasterIdFrom(body: unknown): number | null {
  if (typeof body !== 'object' || body === null) {
    throw new Error('Kick channels response was not an object');
  }
  const { data } = body as Record<string, unknown>;
  if (!Array.isArray(data)) {
    throw new Error('Kick channels response has no data array');
  }
  const first: unknown = data[0];
  if (first === undefined) return null;
  const id =
    typeof first === 'object' && first !== null
      ? (first as Record<string, unknown>).broadcaster_user_id
      : undefined;
  return Number.isSafeInteger(id) && (id as number) > 0 ? (id as number) : null;
}

/** Turns a Kick username into the broadcaster ID the connector subscribes with. */
export class KickChannelLookup {
  readonly #getToken: () => Promise<string>;
  readonly #fetch: typeof fetch;
  /** Found IDs only: a channel's ID never changes, but a missing name may be registered later. */
  readonly #cache = new Map<string, number>();

  constructor(options: KickChannelLookupOptions) {
    this.#getToken = options.getToken;
    this.#fetch = options.fetchFn ?? fetch;
  }

  /**
   * @param slug already checked against KICK_SLUG
   * @returns the broadcaster ID, or null if Kick has no such channel
   * @throws when Kick can't be reached or answers with an error
   */
  async lookup(slug: string): Promise<number | null> {
    const cached = this.#cache.get(slug);
    if (cached !== undefined) return cached;

    const url = `${KICK_CHANNELS_URL}?${new URLSearchParams({ slug })}`;
    const response = await this.#fetch(url, {
      headers: { Authorization: `Bearer ${await this.#getToken()}` },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) {
      throw new Error(`Kick channel lookup failed: HTTP ${response.status}`);
    }

    const id = broadcasterIdFrom(await response.json());
    if (id !== null) {
      if (this.#cache.size >= MAX_CACHED) this.#cache.clear();
      this.#cache.set(slug, id);
    }
    return id;
  }
}
