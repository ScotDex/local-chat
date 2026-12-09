import type { Platform } from './types.ts';

export interface Subscription {
  readonly platform: Platform;
  readonly channel: string;
}

export type SubscriptionResult =
  | { readonly ok: true; readonly value: Subscription }
  | { readonly ok: false; readonly error: string };

const TWITCH_CHANNEL = /^[a-z0-9_]{1,25}$/;
/** Kick broadcaster user ID: the setup page resolves the username to this. */
const KICK_BROADCASTER_ID = /^[1-9][0-9]{0,15}$/;
/** YouTube channel ID: the setup page resolves the @handle to this. */
export const YOUTUBE_CHANNEL_ID = /^UC[A-Za-z0-9_-]{22}$/;

function fail(error: string): SubscriptionResult {
  return { ok: false, error };
}

export function parseSubscription(input: unknown): SubscriptionResult {
  if (typeof input !== 'object' || input === null) {
    return fail('Expected { platform, channel }');
  }
  const { platform, channel } = input as Record<string, unknown>;
  if (typeof channel !== 'string') {
    return fail('channel must be a string');
  }

  switch (platform) {
    case 'twitch': {
      const name = channel.trim().toLowerCase();
      if (!TWITCH_CHANNEL.test(name))
        return fail('Invalid Twitch channel name');
      return { ok: true, value: { platform: 'twitch', channel: name } };
    }
    case 'kick': {
      const id = channel.trim();
      if (!KICK_BROADCASTER_ID.test(id) || !Number.isSafeInteger(Number(id)))
        return fail('Invalid Kick channel ID');
      return { ok: true, value: { platform: 'kick', channel: id } };
    }
    case 'youtube': {
      const id = channel.trim();
      if (!YOUTUBE_CHANNEL_ID.test(id))
        return fail('Invalid YouTube channel ID');
      return { ok: true, value: { platform: 'youtube', channel: id } };
    }
    default:
      return fail('Unknown platform');
  }
}
