import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  HandleLookup,
  channelIdFrom,
  normaliseHandle,
} from '../../../src/adapters/youtube/handleLookup.ts';

const CHANNEL = 'UC1SPXR_C8x7TyspZNC1tvxQ';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

function setup(respond: () => Response, unitsLeft = 100) {
  const urls: URL[] = [];
  let clock = 0;
  let units = unitsLeft;
  const lookup = new HandleLookup({
    apiKey: 'secret-key',
    budget: {
      trySpend: (n) => (units >= n ? ((units -= n), true) : false),
    },
    fetchFn: (async (input: string | URL) => {
      urls.push(new URL(String(input)));
      return respond();
    }) as typeof fetch,
    now: () => clock,
  });
  return {
    lookup,
    urls,
    advance: (ms: number) => (clock += ms),
    unitsLeft: () => units,
  };
}

test('normaliseHandle tidies what a streamer types', () => {
  assert.equal(normaliseHandle(' @ScottishDex '), 'scottishdex');
  assert.equal(normaliseHandle('some.name-here_1'), 'some.name-here_1');
});

test('normaliseHandle rejects anything that cannot be a handle', () => {
  for (const bad of ['', '@', 'ab', 'a/b', 'a?b=c', 'x'.repeat(31)])
    assert.equal(normaliseHandle(bad), null, bad);
});

test('looks up a handle with one channels.list call and spends 1 unit', async () => {
  const { lookup, urls, unitsLeft } = setup(() =>
    json({ items: [{ id: CHANNEL }] }),
  );

  assert.deepEqual(await lookup.lookup('scottishdex'), {
    status: 'found',
    channelId: CHANNEL,
  });
  const [url] = urls;
  assert.equal(url?.pathname, '/youtube/v3/channels');
  assert.equal(url?.searchParams.get('forHandle'), '@scottishdex');
  assert.equal(url?.searchParams.get('part'), 'id');
  assert.equal(unitsLeft(), 99);
});

test('a found channel is remembered and costs nothing next time', async () => {
  const { lookup, urls, unitsLeft } = setup(() =>
    json({ items: [{ id: CHANNEL }] }),
  );

  await lookup.lookup('scottishdex');
  await lookup.lookup('scottishdex');

  assert.equal(urls.length, 1);
  assert.equal(unitsLeft(), 99);
});

test('a miss is remembered for 10 minutes, then asked again', async () => {
  const { lookup, urls, advance } = setup(() => json({ pageInfo: {} }));

  assert.deepEqual(await lookup.lookup('nobody'), { status: 'not-found' });
  advance(9 * 60_000);
  assert.deepEqual(await lookup.lookup('nobody'), { status: 'not-found' });
  assert.equal(urls.length, 1);

  advance(2 * 60_000);
  await lookup.lookup('nobody');
  assert.equal(urls.length, 2);
});

test('with the daily budget spent, it says so and calls nothing', async () => {
  const { lookup, urls } = setup(() => json({ items: [{ id: CHANNEL }] }), 0);

  assert.deepEqual(await lookup.lookup('scottishdex'), {
    status: 'over-budget',
  });
  assert.equal(urls.length, 0);
});

test('an HTTP error is thrown without the API key in the message', async () => {
  const { lookup } = setup(() => json({}, 403));

  await assert.rejects(lookup.lookup('scottishdex'), (err: Error) => {
    assert.match(err.message, /HTTP 403/);
    assert.doesNotMatch(err.message, /secret-key/);
    return true;
  });
});

test('channelIdFrom only accepts a real channel ID', () => {
  assert.equal(channelIdFrom({ items: [{ id: CHANNEL }] }), CHANNEL);
  assert.equal(channelIdFrom({}), null);
  assert.equal(channelIdFrom({ items: [] }), null);
  assert.equal(channelIdFrom({ items: [{ id: 'not-a-channel' }] }), null);
  assert.throws(() => channelIdFrom(null), /not an object/);
  assert.throws(() => channelIdFrom({ items: 'x' }), /not an array/);
});
