import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RateLimiter } from '../src/rateLimit.ts';

function limiter(options: { limit: number; maxKeys?: number }) {
  let clock = 0;
  const limit = new RateLimiter({
    ...options,
    windowMs: 60_000,
    now: () => clock,
  });
  return { limit, advance: (ms: number) => (clock += ms) };
}

test('allows up to the limit in a window, then refuses', () => {
  const { limit } = limiter({ limit: 3 });
  assert.deepEqual(
    [1, 2, 3, 4].map(() => limit.tryTake('a')),
    [true, true, true, false],
  );
});

test('a new window starts fresh', () => {
  const { limit, advance } = limiter({ limit: 1 });
  assert.equal(limit.tryTake('a'), true);
  assert.equal(limit.tryTake('a'), false);
  advance(60_000);
  assert.equal(limit.tryTake('a'), true);
});

test('each key has its own count', () => {
  const { limit } = limiter({ limit: 1 });
  assert.equal(limit.tryTake('a'), true);
  assert.equal(limit.tryTake('b'), true);
  assert.equal(limit.tryTake('a'), false);
});

test('past maxKeys the oldest key is forgotten, so memory stays bounded', () => {
  const { limit } = limiter({ limit: 1, maxKeys: 2 });
  limit.tryTake('a');
  limit.tryTake('b');
  limit.tryTake('c'); // forgets 'a'
  assert.equal(limit.tryTake('a'), true);
  assert.equal(limit.tryTake('c'), false);
});

test('bad settings fail at start-up', () => {
  assert.throws(() => new RateLimiter({ limit: 0, windowMs: 1 }), /limit/);
  assert.throws(() => new RateLimiter({ limit: 1, windowMs: 0 }), /windowMs/);
});
