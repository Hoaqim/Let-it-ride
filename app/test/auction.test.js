'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const model = require('../auction');

// Explicit config so tests don't ride on env / default drift.
const cfg = {
  startPriceCents: 0,
  bidFeeCents: 60,
  priceIncrementCents: 1,
  durationMs: 30_000,
  softCloseMs: 10_000,
};

const fresh = (now = 0) => model.createAuction({ id: 'auc_test', item: 'gold coin', now }, cfg);

test('a bid charges the flat fee and raises the price', () => {
  const a = fresh(0);
  const r = model.placeBid(a, { userId: 'alice', bidId: 'b1', now: 1_000 }, cfg);
  assert.equal(r.ok, true);
  assert.equal(r.feeCents, 60);
  assert.equal(a.priceCents, 1);
  assert.equal(a.leader, 'alice');
  assert.equal(a.bidCount, 1);
  assert.equal(a.ledger.get('alice').feesCents, 60);
});

test('anti-snipe extends the clock only inside the soft-close window', () => {
  const a = fresh(0); // endsAt = 30_000
  // 25s left (> 10s window): no reset
  model.placeBid(a, { userId: 'alice', bidId: 'b1', now: 5_000 }, cfg);
  assert.equal(a.endsAt, 30_000);
  assert.equal(a.clockResets, 0);
  // 5s left (< 10s window): reset to now + softClose
  model.placeBid(a, { userId: 'bob', bidId: 'b2', now: 25_000 }, cfg);
  assert.equal(a.endsAt, 35_000);
  assert.equal(a.clockResets, 1);
});

test('a redelivered bid (same bidId) does not charge twice', () => {
  const a = fresh(0);
  model.placeBid(a, { userId: 'alice', bidId: 'dup', now: 1_000 }, cfg);
  const again = model.placeBid(a, { userId: 'alice', bidId: 'dup', now: 1_100 }, cfg);
  assert.equal(again.ok, true);
  assert.equal(again.duplicate, true);
  assert.equal(a.bidCount, 1);
  assert.equal(a.ledger.get('alice').feesCents, 60);
});

test('settlement: winner pays fees + price, losers pay fees only', () => {
  const a = fresh(0);
  model.placeBid(a, { userId: 'alice', bidId: 'b1', now: 1_000 }, cfg);
  model.placeBid(a, { userId: 'bob', bidId: 'b2', now: 2_000 }, cfg);
  model.placeBid(a, { userId: 'alice', bidId: 'b3', now: 3_000 }, cfg); // alice leads, price = 3
  const r = model.settle(a, { now: 40_000 });
  assert.equal(r.ok, true);
  assert.equal(r.winner, 'alice');
  assert.equal(r.finalPriceCents, 3);

  const alice = r.bills.find((b) => b.userId === 'alice');
  const bob = r.bills.find((b) => b.userId === 'bob');
  assert.deepEqual(
    { fees: alice.feesCents, price: alice.priceCents, total: alice.totalCents, wins: alice.winsItem },
    { fees: 120, price: 3, total: 123, wins: true },
  );
  assert.deepEqual(
    { fees: bob.feesCents, price: bob.priceCents, total: bob.totalCents, wins: bob.winsItem },
    { fees: 60, price: 0, total: 60, wins: false },
  );
});

test('settling with no bids has no winner', () => {
  const a = fresh(0);
  const r = model.settle(a, { now: 40_000 });
  assert.equal(r.winner, null);
  assert.equal(r.bills.length, 0);
});

test('bids are rejected once the clock has expired', () => {
  const a = fresh(0);
  const r = model.placeBid(a, { userId: 'late', bidId: 'b1', now: 30_001 }, cfg);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'auction_expired');
});
