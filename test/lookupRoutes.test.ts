import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { createHttpApp } from '../src/http.ts';
import {
  createLookupRouter,
  type LookupRoutesOptions,
} from '../src/lookupRoutes.ts';

const CHANNEL = 'UC1SPXR_C8x7TyspZNC1tvxQ';
const SETUP_PAGE = 'https://socketkill.com';

async function start(overrides: Partial<LookupRoutesOptions> = {}) {
  const asked: string[] = [];
  const clients: string[] = [];
  const lookups = createLookupRouter({
    kick: async (slug) => {
      asked.push(slug);
      return slug === 'scottish_dex' ? 90606865 : null;
    },
    youtube: async (handle) => {
      asked.push(handle);
      return handle === 'scottishdex'
        ? { status: 'found', channelId: CHANNEL }
        : { status: 'not-found' };
    },
    allowedOrigins: [SETUP_PAGE],
    allow: (key) => (clients.push(key), true),
    ...overrides,
  });
  const server = createHttpApp({ startedAt: 0, lookups }).listen(0);
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  const get = (path: string, headers: Record<string, string> = {}) =>
    fetch(`http://127.0.0.1:${port}/lookup${path}`, { headers });
  return { get, asked, clients, close: () => server.close() };
}

test('a Kick username resolves to its broadcaster ID', async (t) => {
  const app = await start();
  t.after(app.close);

  const res = await app.get('/kick?slug=Scottish_Dex');
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { id: 90606865 });
  assert.deepEqual(app.asked, ['scottish_dex']);
});

test('a YouTube handle resolves to its channel ID, with or without @', async (t) => {
  const app = await start();
  t.after(app.close);

  const res = await app.get('/youtube?handle=%40ScottishDex');
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { id: CHANNEL });
});

test('unknown channels are 404', async (t) => {
  const app = await start();
  t.after(app.close);

  assert.equal((await app.get('/kick?slug=nobody')).status, 404);
  assert.equal((await app.get('/youtube?handle=nobody')).status, 404);
});

test('bad input is 400 and never reaches Kick or YouTube', async (t) => {
  const app = await start();
  t.after(app.close);

  for (const path of [
    '/kick',
    '/kick?slug=a%2Fb',
    '/kick?slug=' + 'x'.repeat(26),
    '/youtube?handle=ab',
    '/youtube?handle=a%3Fb',
  ]) {
    assert.equal((await app.get(path)).status, 400, path);
  }
  assert.deepEqual(app.asked, []);
});

test('a platform failure is 502, without the detail', async (t) => {
  const app = await start({
    kick: async () => {
      throw new Error('HTTP 500 with internals');
    },
  });
  t.after(app.close);
  t.mock.method(console, 'warn', () => undefined);

  const res = await app.get('/kick?slug=limmy');
  assert.equal(res.status, 502);
  assert.deepEqual(await res.json(), { error: 'Lookup failed' });
});

test('with the YouTube budget spent, lookups are 503', async (t) => {
  const app = await start({ youtube: async () => ({ status: 'over-budget' }) });
  t.after(app.close);

  assert.equal((await app.get('/youtube?handle=scottishdex')).status, 503);
});

test('too many lookups from one client are 429, before any platform call', async (t) => {
  const app = await start({ allow: () => false });
  t.after(app.close);

  assert.equal((await app.get('/kick?slug=limmy')).status, 429);
  assert.deepEqual(app.asked, []);
});

test("the visitor's Cloudflare address is used for rate limiting", async (t) => {
  const app = await start();
  t.after(app.close);

  await app.get('/kick?slug=limmy', { 'CF-Connecting-IP': '203.0.113.7' });
  await app.get('/kick?slug=limmy', { 'CF-Connecting-IP': 'not an ip!' });

  assert.equal(app.clients[0], '203.0.113.7');
  assert.notEqual(app.clients[1], 'not an ip!');
});

test('only the listed setup pages may read the answer from a browser', async (t) => {
  const app = await start();
  t.after(app.close);

  const allowed = await app.get('/kick?slug=limmy', { Origin: SETUP_PAGE });
  assert.equal(allowed.headers.get('access-control-allow-origin'), SETUP_PAGE);

  const other = await app.get('/kick?slug=limmy', {
    Origin: 'https://evil.example',
  });
  assert.equal(other.headers.get('access-control-allow-origin'), null);
  assert.match(other.headers.get('vary') ?? '', /Origin/);
});

test('without lookups configured, the routes do not exist', async (t) => {
  const server = createHttpApp({ startedAt: 0 }).listen(0);
  await once(server, 'listening');
  t.after(() => server.close());
  const { port } = server.address() as AddressInfo;

  const res = await fetch(`http://127.0.0.1:${port}/lookup/kick?slug=limmy`);
  assert.equal(res.status, 404);
});
