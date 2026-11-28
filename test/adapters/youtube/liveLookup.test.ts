import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  LiveLookup,
  candidateVideoIds,
  pickLiveChatId,
} from '../../../src/adapters/youtube/liveLookup.ts';

const CHANNEL = 'UCaaaaaaaaaaaaaaaaaaaaaa';
const OTHER_CHANNEL = 'UCbbbbbbbbbbbbbbbbbbbbbb';

/** An 11-character video ID made from a number. */
const vid = (n: number) => `video${String(n).padStart(6, '0')}`;

function video(
  id: string,
  channelId: string,
  live: Record<string, unknown> | undefined,
) {
  return { id, snippet: { channelId }, liveStreamingDetails: live };
}

const LIVE = {
  actualStartTime: '2026-11-28T20:00:00Z',
  activeLiveChatId: 'chat-123',
};

test('candidate IDs come from watch links, without repeats', () => {
  const html = `<a href="/watch?v=${vid(1)}"></a><a href="/watch?v=${vid(2)}"></a><a href="/watch?v=${vid(1)}"></a>`;
  assert.deepEqual(candidateVideoIds(html), [vid(1), vid(2)]);
});

test('candidate IDs are capped at 20', () => {
  const html = Array.from({ length: 30 }, (_, i) => `watch?v=${vid(i)}`).join(
    ' ',
  );
  assert.equal(candidateVideoIds(html).length, 20);
});

test('the live video owned by the channel gives the chat ID', () => {
  const body = {
    items: [
      video(vid(1), OTHER_CHANNEL, LIVE),
      video(vid(2), CHANNEL, {
        ...LIVE,
        actualEndTime: '2026-11-28T21:00:00Z',
      }),
      video(vid(3), CHANNEL, { activeLiveChatId: 'scheduled-chat' }),
      video(vid(4), CHANNEL, undefined),
      video(vid(5), CHANNEL, LIVE),
    ],
  };
  assert.equal(pickLiveChatId(body, CHANNEL), 'chat-123');
});

test('no live video gives null', () => {
  const body = { items: [video(vid(1), OTHER_CHANNEL, LIVE)] };
  assert.equal(pickLiveChatId(body, CHANNEL), null);
});

test('a response without items fails loudly', () => {
  assert.throws(() => pickLiveChatId({}, CHANNEL), /no items array/);
});

function fakeFetch(page: string, videos: unknown, videosStatus = 200) {
  const urls: string[] = [];
  const fetchFn = (async (input: string | URL) => {
    const url = String(input);
    urls.push(url);
    if (url.includes('/live')) return new Response(page);
    return new Response(JSON.stringify(videos), { status: videosStatus });
  }) as typeof fetch;
  return { urls, fetchFn };
}

function budget(allow: boolean) {
  const spent: number[] = [];
  return {
    spent,
    trySpend: (units: number) => {
      if (allow) spent.push(units);
      return allow;
    },
  };
}

test('find reports live with the chat ID and spends 1 unit', async () => {
  const { urls, fetchFn } = fakeFetch(`watch?v=${vid(5)}`, {
    items: [video(vid(5), CHANNEL, LIVE)],
  });
  const quota = budget(true);
  const lookup = new LiveLookup({ apiKey: 'k', budget: quota, fetchFn });

  assert.deepEqual(await lookup.find(CHANNEL), {
    status: 'live',
    liveChatId: 'chat-123',
  });
  assert.deepEqual(quota.spent, [1]);
  assert.equal(urls[0], `https://www.youtube.com/channel/${CHANNEL}/live`);
  const api = new URL(urls[1] ?? '');
  assert.equal(api.searchParams.get('id'), vid(5));
  assert.equal(api.searchParams.get('key'), 'k');
});

test('a /live page with no videos is offline and costs nothing', async () => {
  const { urls, fetchFn } = fakeFetch('<html>nothing here</html>', {});
  const quota = budget(true);
  const lookup = new LiveLookup({ apiKey: 'k', budget: quota, fetchFn });

  assert.deepEqual(await lookup.find(CHANNEL), { status: 'offline' });
  assert.deepEqual(quota.spent, []);
  assert.equal(urls.length, 1);
});

test('an exhausted budget stops before calling the API', async () => {
  const { urls, fetchFn } = fakeFetch(`watch?v=${vid(5)}`, {});
  const lookup = new LiveLookup({
    apiKey: 'k',
    budget: budget(false),
    fetchFn,
  });

  assert.deepEqual(await lookup.find(CHANNEL), { status: 'over-budget' });
  assert.equal(urls.length, 1);
});

test('an API error reports its status without leaking the key', async () => {
  const { fetchFn } = fakeFetch(`watch?v=${vid(5)}`, {}, 403);
  const lookup = new LiveLookup({
    apiKey: 'secret-key',
    budget: budget(true),
    fetchFn,
  });

  await assert.rejects(lookup.find(CHANNEL), (err: Error) => {
    assert.match(err.message, /videos\.list failed: HTTP 403/);
    assert.doesNotMatch(err.message, /secret-key/);
    return true;
  });
});
