import { test } from 'node:test';
import assert from 'node:assert/strict';
import { QuotaBudget, quotaDay } from '../../../src/adapters/youtube/quota.ts';

// 07:59 UTC on 28 Nov is still 27 Nov in Los Angeles (UTC-8 in winter)
const BEFORE_PACIFIC_MIDNIGHT = Date.parse('2026-11-28T07:59:00Z');
const AFTER_PACIFIC_MIDNIGHT = Date.parse('2026-11-28T08:00:00Z');

test('the quota day follows Pacific time, not UTC', () => {
  assert.equal(quotaDay(BEFORE_PACIFIC_MIDNIGHT), '2026-11-27');
  assert.equal(quotaDay(AFTER_PACIFIC_MIDNIGHT), '2026-11-28');
});

test('spending is allowed up to the budget and refused beyond it', () => {
  const budget = new QuotaBudget({ dailyUnits: 10, now: () => 0 });
  assert.equal(budget.trySpend(5), true);
  assert.equal(budget.trySpend(5), true);
  assert.equal(budget.trySpend(1), false);
  assert.equal(budget.used, 10);
});

test('a refused spend records nothing', () => {
  const budget = new QuotaBudget({ dailyUnits: 10, now: () => 0 });
  budget.trySpend(8);
  assert.equal(budget.trySpend(5), false);
  assert.equal(budget.used, 8);
});

test('the budget resets at Pacific midnight', () => {
  let now = BEFORE_PACIFIC_MIDNIGHT;
  const budget = new QuotaBudget({ dailyUnits: 10, now: () => now });
  budget.trySpend(10);
  assert.equal(budget.trySpend(1), false);

  now = AFTER_PACIFIC_MIDNIGHT;
  assert.equal(budget.used, 0);
  assert.equal(budget.trySpend(1), true);
});

test('a budget that is not a positive whole number is refused at once', () => {
  for (const dailyUnits of [0, -5, 1.5, Number.NaN]) {
    assert.throws(
      () => new QuotaBudget({ dailyUnits }),
      /positive whole number/,
    );
  }
});
