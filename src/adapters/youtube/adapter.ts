import type { ChatEvent } from '../../types.ts';
import type { PlatformAdapter } from '../adapter.ts';
import { CapacityError } from '../../registry.ts';
import { LiveLookup, type LiveLookupResult } from './liveLookup.ts';
import { mapYouTubeChat } from './map.ts';
import { QuotaBudget } from './quota.ts';
import {
  STREAM_COST,
  createStreamClient,
  openStream,
  type StreamEnd,
  type StreamHandlers,
} from './stream.ts';

/** How often to check whether an offline channel has gone live. */
const WAIT_MS = 3 * 60_000;
/** After quota or key errors. */
const BACKOFF_MS = 5 * 60_000;
/** After any other stream error. */
const RETRY_MS = 10_000;
/** Delay before reopening a stream; grows while chat is quiet. */
const RECONNECT_STEPS_MS = [1_000, 5_000, 15_000, 30_000];
/** Each stream reopen costs quota, so only a few channels can be watched. */
const MAX_CHANNELS = 3;
/** Kept under Google's 10,000 so other calls (lookups) never hit the hard limit. */
const DAILY_BUDGET = 9_000;
const STREAM_DEADLINE_MS = 60_000;

export type OpenChatStream = (
  liveChatId: string,
  pageToken: string | null,
  handlers: StreamHandlers,
) => { cancel(): void };

export interface YouTubeAdapterOptions {
  lookup: { find(channelId: string): Promise<LiveLookupResult> };
  budget: { trySpend(units: number): boolean };
  openStream: OpenChatStream;
  isKnownBot: (name: string) => boolean;
  maxChannels?: number;
  now?: () => number;
}

/** Everything the adapter tracks for one channel it has joined. */
interface Watch {
  readonly channelId: string;
  liveChatId: string | null;
  pageToken: string | null;
  idleRounds: number;
  timer: NodeJS.Timeout | null;
  stream: { cancel(): void } | null;
  stopped: boolean;
}

/**
 * YouTube doesn't push chat to us, so each joined channel runs its own loop:
 * wait until it is live, open a chat stream, reopen it when it closes, and go
 * back to waiting when the broadcast ends.
 */
export class YouTubeAdapter implements PlatformAdapter {
  readonly platform = 'youtube';
  readonly #lookup: YouTubeAdapterOptions['lookup'];
  readonly #budget: YouTubeAdapterOptions['budget'];
  readonly #openStream: OpenChatStream;
  readonly #isKnownBot: (name: string) => boolean;
  readonly #maxChannels: number;
  readonly #now: () => number;
  readonly #handlers: ((event: ChatEvent) => void)[] = [];
  readonly #watches = new Map<string, Watch>();

  constructor(options: YouTubeAdapterOptions) {
    this.#lookup = options.lookup;
    this.#budget = options.budget;
    this.#openStream = options.openStream;
    this.#isKnownBot = options.isKnownBot;
    this.#maxChannels = options.maxChannels ?? MAX_CHANNELS;
    this.#now = options.now ?? Date.now;
  }

  async start(): Promise<void> {
    // Nothing to set up: each channel starts its own loop on join
  }

  async stop(): Promise<void> {
    for (const channel of [...this.#watches.keys()]) await this.leave(channel);
  }

  async join(channel: string): Promise<void> {
    if (this.#watches.has(channel)) return;
    if (this.#watches.size >= this.#maxChannels) {
      throw new CapacityError(this.#maxChannels);
    }
    const watch: Watch = {
      channelId: channel,
      liveChatId: null,
      pageToken: null,
      idleRounds: 0,
      timer: null,
      stream: null,
      stopped: false,
    };
    this.#watches.set(channel, watch);
    console.log(`[youtube] watching ${channel}`);
    void this.#run(watch);
  }

  async leave(channel: string): Promise<void> {
    const watch = this.#watches.get(channel);
    if (!watch) return;
    watch.stopped = true;
    if (watch.timer) clearTimeout(watch.timer);
    watch.stream?.cancel();
    this.#watches.delete(channel);
    console.log(`[youtube] stopped watching ${channel}`);
  }

  onEvent(handler: (event: ChatEvent) => void): void {
    this.#handlers.push(handler);
  }

  /** One step of the loop: find the live chat if needed, then open a stream. */
  async #run(watch: Watch): Promise<void> {
    watch.timer = null;
    if (watch.stopped) return;

    if (!watch.liveChatId) {
      const result = await this.#findLive(watch.channelId);
      if (watch.stopped) return;
      if (result?.status !== 'live') return this.#schedule(watch, WAIT_MS);
      watch.liveChatId = result.liveChatId;
      watch.pageToken = null;
      watch.idleRounds = 0;
      console.log(`[youtube] ${watch.channelId} is live`);
    }

    if (!this.#budget.trySpend(STREAM_COST)) {
      console.warn(`[youtube] daily quota used up; ${watch.channelId} waits`);
      return this.#schedule(watch, WAIT_MS);
    }
    watch.stream = this.#openStream(watch.liveChatId, watch.pageToken, {
      onItem: (item) => this.#deliver(watch, item),
      onEnd: (end) => this.#ended(watch, end),
    });
  }

  async #findLive(channelId: string): Promise<LiveLookupResult | null> {
    try {
      const result = await this.#lookup.find(channelId);
      if (result.status === 'over-budget') {
        console.warn(`[youtube] daily quota used up; ${channelId} waits`);
      }
      return result;
    } catch (err) {
      console.warn(`[youtube] ${channelId} live check failed:`, err);
      return null;
    }
  }

  #ended(watch: Watch, end: StreamEnd): void {
    watch.stream = null;
    if (watch.stopped) return;
    watch.pageToken = end.pageToken;

    switch (end.kind) {
      case 'reconnect': {
        watch.idleRounds = end.delivered > 0 ? 0 : watch.idleRounds + 1;
        const steps = RECONNECT_STEPS_MS;
        const delay = steps[Math.min(watch.idleRounds, steps.length - 1)];
        return this.#schedule(watch, delay ?? RETRY_MS);
      }
      case 'offline':
        console.log(`[youtube] ${watch.channelId} went offline`);
        watch.liveChatId = null;
        watch.pageToken = null;
        return this.#schedule(watch, WAIT_MS);
      case 'back-off':
        console.warn(
          `[youtube] ${watch.channelId} backing off: code=${end.status.code} ${end.status.details}`,
        );
        return this.#schedule(watch, BACKOFF_MS);
      case 'cancelled':
      case 'retry':
        console.warn(
          `[youtube] ${watch.channelId} stream error: code=${end.status.code} ${end.status.details}`,
        );
        return this.#schedule(watch, RETRY_MS);
    }
  }

  #deliver(watch: Watch, item: unknown): void {
    if (watch.stopped) return;
    const message = mapYouTubeChat(
      item,
      watch.channelId,
      this.#isKnownBot,
      this.#now(),
    );
    if (!message) return;
    for (const handler of this.#handlers) handler(message);
  }

  #schedule(watch: Watch, ms: number): void {
    if (watch.stopped) return;
    watch.timer = setTimeout(() => void this.#run(watch), ms);
  }
}

/** The connector's one YouTube quota budget, shared by chat and handle lookups. */
export function createYouTubeBudget(): QuotaBudget {
  return new QuotaBudget({ dailyUnits: DAILY_BUDGET });
}

export function createYouTubeAdapter(
  apiKey: string,
  isKnownBot: (name: string) => boolean,
  budget: QuotaBudget,
): YouTubeAdapter {
  const client = createStreamClient();
  return new YouTubeAdapter({
    lookup: new LiveLookup({ apiKey, budget }),
    budget,
    openStream: (liveChatId, pageToken, handlers) =>
      openStream(
        {
          client,
          apiKey,
          liveChatId,
          pageToken,
          deadlineMs: STREAM_DEADLINE_MS,
        },
        handlers,
      ),
    isKnownBot,
  });
}
