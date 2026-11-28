import { test, mock, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { CapacityError } from '../../../src/registry.ts';
import {
  YouTubeAdapter,
  type OpenChatStream,
} from '../../../src/adapters/youtube/adapter.ts';
import type { LiveLookupResult } from '../../../src/adapters/youtube/liveLookup.ts';
import type {
  StreamEnd,
  StreamHandlers,
} from '../../../src/adapters/youtube/stream.ts';
import type { ChatEvent } from '../../../src/types.ts';

const CHANNEL = 'UCaaaaaaaaaaaaaaaaaaaaaa';
const MINUTE = 60_000;

beforeEach(() => mock.timers.enable({ apis: ['setTimeout'] }));
afterEach(() => mock.timers.reset());

/** Lets pending promises (the async live check) settle. */
const settle = () => new Promise((resolve) => setImmediate(resolve));

/** Moves the fake clock on, then lets whatever it started settle. */
async function advance(ms: number) {
  mock.timers.tick(ms);
  await settle();
}

interface OpenedStream {
  liveChatId: string;
  pageToken: string | null;
  handlers: StreamHandlers;
  cancelled: boolean;
}

function setup(
  options: { lookups?: LiveLookupResult[]; budget?: boolean } = {},
) {
  const lookups = [...(options.lookups ?? [])];
  let lookupCount = 0;
  const streams: OpenedStream[] = [];
  const openStream: OpenChatStream = (liveChatId, pageToken, handlers) => {
    const stream = { liveChatId, pageToken, handlers, cancelled: false };
    streams.push(stream);
    return {
      cancel: () => {
        stream.cancelled = true;
      },
    };
  };
  const adapter = new YouTubeAdapter({
    lookup: {
      find: async () => {
        lookupCount++;
        return lookups.shift() ?? { status: 'offline' };
      },
    },
    budget: { trySpend: () => options.budget ?? true },
    openStream,
    isKnownBot: () => false,
    maxChannels: 2,
    now: () => 0,
  });
  const events: ChatEvent[] = [];
  adapter.onEvent((event) => events.push(event));
  return { adapter, streams, events, lookups: () => lookupCount };
}

const live = (liveChatId = 'chat-1'): LiveLookupResult => ({
  status: 'live',
  liveChatId,
});

function end(
  kind: StreamEnd['kind'],
  extra: Partial<StreamEnd> = {},
): StreamEnd {
  return {
    kind,
    status: { code: 0, details: '' },
    pageToken: 't1',
    delivered: 0,
    ...extra,
  };
}

const textItem = (id: string) => ({
  id,
  snippet: { type: 'TEXT_MESSAGE_EVENT', display_message: 'hi' },
  author_details: { channel_id: 'UCviewer', display_name: '@viewer' },
});

test('an offline channel is checked again every 3 minutes', async () => {
  const { adapter, streams, lookups } = setup();
  await adapter.join(CHANNEL);
  await settle();
  assert.equal(lookups(), 1);
  assert.equal(streams.length, 0);

  await advance(3 * MINUTE - 1);
  assert.equal(lookups(), 1);
  await advance(1);
  assert.equal(lookups(), 2);
  await adapter.leave(CHANNEL);
});

test('a live channel gets a fresh stream, and its chat becomes events', async () => {
  const { adapter, streams, events } = setup({ lookups: [live()] });
  await adapter.join(CHANNEL);
  await settle();

  assert.equal(streams.length, 1);
  assert.equal(streams[0]?.liveChatId, 'chat-1');
  assert.equal(streams[0]?.pageToken, null);

  streams[0]?.handlers.onItem(textItem('m1'));
  assert.equal(events.length, 1);
  assert.equal(events[0]?.type === 'chat' && events[0].channel, CHANNEL);
  await adapter.leave(CHANNEL);
});

test('a closed stream reopens from its token, slower while chat is quiet', async () => {
  const { adapter, streams } = setup({ lookups: [live()] });
  await adapter.join(CHANNEL);
  await settle();

  streams[0]?.handlers.onEnd(
    end('reconnect', { delivered: 3, pageToken: 'a' }),
  );
  await advance(1_000);
  assert.equal(streams.length, 2);
  assert.equal(streams[1]?.pageToken, 'a');

  streams[1]?.handlers.onEnd(end('reconnect', { delivered: 0 }));
  await advance(1_000);
  assert.equal(streams.length, 2, 'a quiet chat waits longer than 1 s');
  await advance(4_000);
  assert.equal(streams.length, 3);
  await adapter.leave(CHANNEL);
});

test('when the broadcast ends it goes back to waiting for live', async () => {
  const { adapter, streams, lookups } = setup({
    lookups: [live('chat-1'), live('chat-2')],
  });
  await adapter.join(CHANNEL);
  await settle();

  streams[0]?.handlers.onEnd(end('offline'));
  await advance(3 * MINUTE);
  assert.equal(lookups(), 2);
  assert.equal(streams[1]?.liveChatId, 'chat-2');
  assert.equal(streams[1]?.pageToken, null);
  await adapter.leave(CHANNEL);
});

test('quota or key errors back off for 5 minutes', async () => {
  const { adapter, streams } = setup({ lookups: [live()] });
  await adapter.join(CHANNEL);
  await settle();

  streams[0]?.handlers.onEnd(end('back-off'));
  await advance(5 * MINUTE - 1);
  assert.equal(streams.length, 1);
  await advance(1);
  assert.equal(streams.length, 2);
  await adapter.leave(CHANNEL);
});

test('no stream is opened when the daily budget is used up', async () => {
  const { adapter, streams } = setup({ lookups: [live()], budget: false });
  await adapter.join(CHANNEL);
  await settle();
  assert.equal(streams.length, 0);
  await adapter.leave(CHANNEL);
});

test('a failing live check is retried later rather than crashing', async () => {
  let calls = 0;
  const adapter = new YouTubeAdapter({
    lookup: {
      find: async () => {
        calls++;
        throw new Error('network down');
      },
    },
    budget: { trySpend: () => true },
    openStream: () => ({ cancel() {} }),
    isKnownBot: () => false,
  });
  await adapter.join(CHANNEL);
  await settle();
  await advance(3 * MINUTE);
  assert.equal(calls, 2);
  await adapter.leave(CHANNEL);
});

test('leave cancels the stream, stops the loop and drops late chat', async () => {
  const { adapter, streams, events, lookups } = setup({ lookups: [live()] });
  await adapter.join(CHANNEL);
  await settle();

  await adapter.leave(CHANNEL);
  assert.equal(streams[0]?.cancelled, true);
  streams[0]?.handlers.onItem(textItem('late'));
  streams[0]?.handlers.onEnd(end('cancelled'));
  await advance(10 * MINUTE);
  assert.equal(events.length, 0);
  assert.equal(streams.length, 1);
  assert.equal(lookups(), 1);
});

test('joining twice watches once; past the limit it refuses', async () => {
  const { adapter, lookups } = setup();
  await adapter.join(CHANNEL);
  await adapter.join(CHANNEL);
  await settle();
  assert.equal(lookups(), 1);

  await adapter.join('UCbbbbbbbbbbbbbbbbbbbbbb');
  await assert.rejects(adapter.join('UCcccccccccccccccccccccc'), CapacityError);
  await adapter.stop();
});
