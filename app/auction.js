'use strict';
const config = require('./config');

let _seq = 0;
function nextId(prefix) {
  return `${prefix}_${Date.now().toString(36)}${(_seq++).toString(36)}`;
}

function createAuction({ id, item, now }, cfg = config) {
  return {
    id: id || nextId('auc'),
    item,
    status: 'open', // 'open' | 'settled'
    priceCents: cfg.startPriceCents,
    bidFeeCents: cfg.bidFeeCents,
    priceIncrementCents: cfg.priceIncrementCents,
    leader: null, 
    bidCount: 0,
    clockResets: 0, 
    createdAt: now,
    endsAt: now + cfg.durationMs,
    settledAt: null,
    winner: null,
    ledger: new Map(), 
    seenBids: new Set(), 
  };
}

function msRemaining(auction, now) {
  return Math.max(0, auction.endsAt - now);
}

function isExpired(auction, now) {
  return now >= auction.endsAt;
}

function placeBid(auction, { userId, bidId, now }, cfg = config) {
  if (auction.status !== 'open') return { ok: false, reason: 'auction_closed' };
  if (isExpired(auction, now)) return { ok: false, reason: 'auction_expired' };
  if (!userId) return { ok: false, reason: 'missing_user' };

  if (bidId && auction.seenBids.has(bidId)) {
    const seen = auction.ledger.get(userId);
    return { ok: true, duplicate: true, owedCents: seen ? seen.feesCents : 0 };
  }
  if (bidId) auction.seenBids.add(bidId);

  const entry = auction.ledger.get(userId) || { feesCents: 0, bids: 0 };
  entry.feesCents += auction.bidFeeCents;
  entry.bids += 1;
  auction.ledger.set(userId, entry);

  auction.priceCents += auction.priceIncrementCents;
  auction.leader = userId;
  auction.bidCount += 1;

  let clockReset = false;
  const extendedEndsAt = now + cfg.softCloseMs;
  if (extendedEndsAt > auction.endsAt) {
    auction.endsAt = extendedEndsAt;
    auction.clockResets += 1;
    clockReset = true;
  }

  return {
    ok: true,
    duplicate: false,
    clockReset,
    feeCents: auction.bidFeeCents,
    owedCents: entry.feesCents,
  };
}

function settle(auction, { now }) {
  if (auction.status === 'settled') return { ok: false, reason: 'already_settled' };
  auction.status = 'settled';
  auction.settledAt = now;
  auction.winner = auction.leader; 

  const bills = [];
  for (const [userId, entry] of auction.ledger) {
    const winsItem = userId === auction.winner;
    const priceCents = winsItem ? auction.priceCents : 0;
    bills.push({
      userId,
      bids: entry.bids,
      feesCents: entry.feesCents,
      winsItem,
      priceCents,
      totalCents: entry.feesCents + priceCents,
    });
  }
  bills.sort((a, b) => b.totalCents - a.totalCents);

  return { ok: true, winner: auction.winner, finalPriceCents: auction.priceCents, bills };
}

function snapshot(auction, now) {
  return {
    id: auction.id,
    item: auction.item,
    status: auction.status,
    priceCents: auction.priceCents,
    bidFeeCents: auction.bidFeeCents,
    priceIncrementCents: auction.priceIncrementCents,
    leader: auction.leader,
    bidCount: auction.bidCount,
    clockResets: auction.clockResets,
    endsAt: auction.endsAt,
    msRemaining: msRemaining(auction, now),
    winner: auction.winner,
  };
}

module.exports = { createAuction, placeBid, settle, snapshot, msRemaining, isExpired, nextId };
