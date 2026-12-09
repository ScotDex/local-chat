import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  KICK_CHANNELS_URL,
  KICK_SLUG,
  KickChannelLookup,
  broadcasterIdFrom,
} from '../../../src/adapters/kick/channelLookup.ts';

interface Call {
  url: string;
  headers: Record<string, string>;
}

function fakeFetch(respond: () => Response) {
  const calls: Call[] = [];
  const fetchFn = (async (input: string | URL, init?: RequestInit) => {
    calls.push({
      url: String(input),
      headers: (init?.headers ?? {}) as Record<string, string>,
    });
    return respond();
  }) as typeof fetch;
  return { calls, fetchFn };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

const lookupWith = (fetchFn: typeof fetch) =>
  new KickChannelLookup({ getToken: async () => 'tok', fetchFn });

test('looks up a username and returns its broadcaster ID', async () => {
  const { calls, fetchFn } = fakeFetch(() =>
    json({ data: [{ broadcaster_user_id: 90606865, slug: 'scottish_dex' }] }),
  );

  assert.equal(await lookupWith(fetchFn).lookup('scottish_dex'), 90606865);

  const [call] = calls;
  assert.equal(call?.url, `${KICK_CHANNELS_URL}?slug=scottish_dex`);
  assert.equal(call?.headers.Authorization, 'Bearer tok');
});

test('a found channel is remembered, so Kick is asked once', async () => {
  const { calls, fetchFn } = fakeFetch(() =>
    json({ data: [{ broadcaster_user_id: 7 }] }),
  );
  const lookup = lookupWith(fetchFn);

  await lookup.lookup('limmy');
  await lookup.lookup('limmy');

  assert.equal(calls.length, 1);
});

test('an unknown channel is null and is asked again next time', async () => {
  const { calls, fetchFn } = fakeFetch(() => json({ data: [] }));
  const lookup = lookupWith(fetchFn);

  assert.equal(await lookup.lookup('nobody'), null);
  assert.equal(await lookup.lookup('nobody'), null);
  assert.equal(calls.length, 2);
});

test('an HTTP error from Kick is thrown, not reported as not found', async () => {
  const { fetchFn } = fakeFetch(() => json({}, 503));

  await assert.rejects(lookupWith(fetchFn).lookup('limmy'), /HTTP 503/);
});

test('broadcasterIdFrom rejects replies that are not Kick channel lists', () => {
  assert.throws(() => broadcasterIdFrom(null), /not an object/);
  assert.throws(() => broadcasterIdFrom({}), /no data array/);
});

test('broadcasterIdFrom treats a missing or odd ID as not found', () => {
  for (const id of [undefined, '123', 0, -5, 1.5]) {
    assert.equal(
      broadcasterIdFrom({ data: [{ broadcaster_user_id: id }] }),
      null,
    );
  }
});

test('KICK_SLUG accepts Kick usernames and nothing that could bend a URL', () => {
  for (const ok of ['scottish_dex', 'a', 'x-y_z9']) assert.match(ok, KICK_SLUG);
  for (const bad of ['', 'UPPER', 'a/b', 'a?b', 'a b', 'x'.repeat(26)])
    assert.doesNotMatch(bad, KICK_SLUG);
});
