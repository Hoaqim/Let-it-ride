'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { shouldBid } = require('../housebot');

test('the house never bids when it already leads', () => {
  assert.equal(shouldBid({ leader: 'house', houseUserId: 'house', chance: 1, rng: () => 0 }), false);
});

test('the house bids against a human when the dice fall under chance', () => {
  assert.equal(shouldBid({ leader: 'alice', houseUserId: 'house', chance: 0.7, rng: () => 0.5 }), true);
});

test('the house holds back when the dice exceed chance', () => {
  assert.equal(shouldBid({ leader: 'alice', houseUserId: 'house', chance: 0.7, rng: () => 0.9 }), false);
});

test('chance 0 never bids; chance 1 always bids when not leading', () => {
  assert.equal(shouldBid({ leader: 'alice', houseUserId: 'house', chance: 0, rng: () => 0 }), false);
  assert.equal(shouldBid({ leader: null, houseUserId: 'house', chance: 1, rng: () => 0.999 }), true);
});
