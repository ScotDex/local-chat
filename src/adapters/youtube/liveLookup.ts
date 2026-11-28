const VIDEOS_URL = 'https://www.googleapis.com/youtube/v3/videos';
const VIDEO_LINK = /watch\?v=([A-Za-z0-9_-]{11})/g;
/** videos.list costs 1 unit for up to 50 IDs; 20 is plenty to include the live one. */
const MAX_CANDIDATES = 20;
const VIDEOS_LIST_COST = 1;
const PAGE_TIMEOUT_MS = 8_000;
const API_TIMEOUT_MS = 5_000;

export type LiveLookupResult =
  | { readonly status: 'live'; readonly liveChatId: string }
  | { readonly status: 'offline' }
  | { readonly status: 'over-budget' };

export interface LiveLookupOptions {
  apiKey: string;
  budget: { trySpend(units: number): boolean };
  fetchFn?: typeof fetch;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Video IDs linked from a channel's /live page, in page order, without repeats. */
export function candidateVideoIds(html: string): string[] {
  const ids = new Set<string>();
  for (const match of html.matchAll(VIDEO_LINK)) {
    if (match[1]) ids.add(match[1]);
    if (ids.size === MAX_CANDIDATES) break;
  }
  return [...ids];
}

/** The chat ID of this channel's broadcast that is live right now, or null if none is. */
export function pickLiveChatId(
  body: unknown,
  channelId: string,
): string | null {
  if (!isRecord(body) || !Array.isArray(body.items)) {
    throw new Error('YouTube videos response has no items array');
  }
  for (const item of body.items) {
    if (!isRecord(item) || !isRecord(item.snippet)) continue;
    const live = item.liveStreamingDetails;
    if (!isRecord(live)) continue;
    // The /live page also links other channels' videos
    if (item.snippet.channelId !== channelId) continue;
    // Started and not yet ended: scheduled streams have no start time
    if (typeof live.actualStartTime !== 'string') continue;
    if (live.actualEndTime !== undefined) continue;
    if (typeof live.activeLiveChatId === 'string' && live.activeLiveChatId) {
      return live.activeLiveChatId;
    }
  }
  return null;
}

/**
 * Finds a channel's live chat without search.list: the public /live page
 * (no quota) lists candidate videos, then one videos.list call (1 unit)
 * says which of them is live.
 */
export class LiveLookup {
  readonly #apiKey: string;
  readonly #budget: { trySpend(units: number): boolean };
  readonly #fetch: typeof fetch;

  constructor(options: LiveLookupOptions) {
    this.#apiKey = options.apiKey;
    this.#budget = options.budget;
    this.#fetch = options.fetchFn ?? fetch;
  }

  async find(channelId: string): Promise<LiveLookupResult> {
    const page = await this.#get(
      `https://www.youtube.com/channel/${channelId}/live`,
      PAGE_TIMEOUT_MS,
      'live page',
    );
    const ids = candidateVideoIds(await page.text());
    if (ids.length === 0) return { status: 'offline' };

    if (!this.#budget.trySpend(VIDEOS_LIST_COST)) {
      return { status: 'over-budget' };
    }
    const url = new URL(VIDEOS_URL);
    url.searchParams.set('part', 'snippet,liveStreamingDetails');
    url.searchParams.set('id', ids.join(','));
    url.searchParams.set('key', this.#apiKey);
    const videos = await this.#get(
      url.toString(),
      API_TIMEOUT_MS,
      'videos.list',
    );

    const liveChatId = pickLiveChatId(await videos.json(), channelId);
    return liveChatId ? { status: 'live', liveChatId } : { status: 'offline' };
  }

  async #get(url: string, timeoutMs: number, label: string): Promise<Response> {
    const response = await this.#fetch(url, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    // The label, not the URL, goes in the error: the videos.list URL carries the API key
    if (!response.ok) {
      throw new Error(`YouTube ${label} failed: HTTP ${response.status}`);
    }
    return response;
  }
}
