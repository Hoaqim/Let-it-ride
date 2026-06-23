'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const config = require('./config');
const model = require('./auction');
const queue = require('./queue');
const fanout = require('./fanout');
const housebot = require('./housebot');

const role = config.role; // 'all' | 'processor' | 'gateway'
const isProcessor = role === 'processor';
const isGateway = role === 'gateway';
const ownsState = role === 'all' || isProcessor;
const runsConsumer = queue.enabled && ownsState;

function log(evt, fields = {}) {
  process.stdout.write(JSON.stringify({ ts: new Date().toISOString(), evt, role, ...fields }) + '\n');
}

const auctions = new Map(); // authoritative state (all, processor)
const clients = new Map(); // WS connections (all, gateway)
const timers = new Map();
const botTimers = new Map();
const latestState = new Map(); // gateway cache of snapshots from fan-out
const startedAt = Date.now();

function send(ws, msg) {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
}

function sendToUser(userId, msg) {
  const data = JSON.stringify(msg);
  for (const [ws, c] of clients) {
    if (c.userId === userId && ws.readyState === ws.OPEN) ws.send(data);
  }
}

function broadcast(auctionId, msg) {
  const data = JSON.stringify(msg);
  for (const [ws, c] of clients) {
    if (c.auctionId === auctionId && ws.readyState === ws.OPEN) ws.send(data);
  }
}

// State owners either deliver locally (all) or fan out to every gateway (processor).
function publishAuction(auctionId, msg) {
  if (isProcessor) {
    fanout.publish({ scope: 'auction', auctionId, msg }).catch((e) => log('publish_error', { error: String(e) }));
    return;
  }
  broadcast(auctionId, msg);
}

function publishUser(userId, msg) {
  if (isProcessor) {
    fanout.publish({ scope: 'user', userId, msg }).catch((e) => log('publish_error', { error: String(e) }));
    return;
  }
  sendToUser(userId, msg);
}

function publishState(auction) {
  publishAuction(auction.id, { type: 'state', auction: model.snapshot(auction, Date.now()) });
}

// New connections read live state (all) or the fan-out cache (gateway).
function getStates() {
  const all = isGateway ? [...latestState.values()] : [...auctions.values()].map((a) => model.snapshot(a, Date.now()));
  const open = all.filter((a) => a.status === 'open');
  return open.length ? open : all;
}

function getState(auctionId) {
  if (isGateway) return latestState.get(auctionId) || null;
  const a = auctions.get(auctionId);
  return a ? model.snapshot(a, Date.now()) : null;
}

function scheduleSettlement(auction) {
  const prev = timers.get(auction.id);
  if (prev) clearTimeout(prev);
  const delay = Math.max(0, auction.endsAt - Date.now());
  timers.set(auction.id, setTimeout(() => settleAuction(auction), delay));
  scheduleBotNudge(auction);
}

function scheduleBotNudge(auction) {
  if (!config.houseBot || !ownsState) return;
  const prev = botTimers.get(auction.id);
  if (prev) clearTimeout(prev);
  const delay = Math.max(0, auction.endsAt - config.houseBotLeadMs - Date.now());
  botTimers.set(auction.id, setTimeout(() => houseNudge(auction), delay));
}

function houseNudge(auction) {
  if (auction.status !== 'open') return;
  if (!housebot.shouldBid({ leader: auction.leader, houseUserId: config.houseUserId, chance: config.houseBidChance })) {
    return;
  }
  const msRemaining = model.msRemaining(auction, Date.now());
  log('house_nudge', { auctionId: auction.id, msRemaining });
  if (config.houseBotFunction) {
    housebot
      .invokeBot(config.houseBotFunction, config.region, { auctionId: auction.id, leader: auction.leader, msRemaining })
      .catch((e) => log('house_invoke_error', { error: String(e) }));
    return;
  }
  applyBid({ auctionId: auction.id, userId: config.houseUserId, bidId: crypto.randomUUID(), now: Date.now() });
}

function settleAuction(auction) {
  const now = Date.now();
  if (auction.status === 'open' && !model.isExpired(auction, now)) {
    return scheduleSettlement(auction);
  }
  const result = model.settle(auction, { now });
  if (!result.ok) return;
  timers.delete(auction.id);
  const botTimer = botTimers.get(auction.id);
  if (botTimer) clearTimeout(botTimer);
  botTimers.delete(auction.id);

  log('settle', {
    auctionId: auction.id,
    winner: result.winner,
    finalPriceCents: result.finalPriceCents,
    bidCount: auction.bidCount,
    clockResets: auction.clockResets,
  });
  publishAuction(auction.id, {
    type: 'settled',
    auctionId: auction.id,
    winner: result.winner,
    finalPriceCents: result.finalPriceCents,
    bills: result.bills,
  });
  publishState(auction);

  if (ownsState) openAuction(config.seedItem);
}

// Authoritative bid path (all + processor). The future house bot will call this too.
function applyBid({ auctionId, userId, bidId, now }) {
  const auction = auctions.get(auctionId);
  if (!auction) return;

  const msToDeadline = model.msRemaining(auction, now);
  const result = model.placeBid(auction, { userId, bidId, now });

  if (!result.ok) {
    log('bid_rejected', { auctionId, userId, reason: result.reason });
    return publishUser(userId, { type: 'bid_rejected', auctionId, reason: result.reason });
  }
  if (result.duplicate) {
    return publishUser(userId, { type: 'bid_accepted', auctionId, bidId, duplicate: true, owedCents: result.owedCents });
  }

  log('bid', {
    auctionId,
    userId,
    bidId: bidId || null,
    priceCents: auction.priceCents,
    feeCents: result.feeCents,
    msToDeadline,
    clockReset: result.clockReset,
  });

  if (result.clockReset) {
    scheduleSettlement(auction);
    publishAuction(auction.id, { type: 'clock_reset', auctionId, endsAt: auction.endsAt });
  }
  publishUser(userId, { type: 'bid_accepted', auctionId, bidId: bidId || null, owedCents: result.owedCents });
  publishState(auction);
}

function handleHello(ws, msg) {
  const c = clients.get(ws);
  c.userId = (msg.userId && String(msg.userId).slice(0, 40)) || 'u_' + crypto.randomBytes(4).toString('hex');
  c.name = msg.name ? String(msg.name).slice(0, 40) : c.userId;
  const states = getStates();
  c.auctionId = states[0] ? states[0].id : null;
  log('hello', { userId: c.userId });
  send(ws, {
    type: 'welcome',
    userId: c.userId,
    config: { bidFeeCents: config.bidFeeCents, priceIncrementCents: config.priceIncrementCents },
    auctions: states,
  });
}

function handleWatch(ws, msg) {
  const c = clients.get(ws);
  const state = getState(msg.auctionId);
  if (!state) return send(ws, { type: 'error', message: 'no such auction' });
  c.auctionId = state.id;
  send(ws, { type: 'state', auction: state });
}

function handleBid(ws, msg) {
  const c = clients.get(ws);
  if (!c.userId) return send(ws, { type: 'error', message: 'send hello first' });

  const auctionId = msg.auctionId || c.auctionId;
  if (!auctionId) return send(ws, { type: 'error', message: 'no such auction' });
  if (!queue.enabled && !auctions.has(auctionId)) {
    return send(ws, { type: 'error', message: 'no such auction' });
  }

  if (queue.enabled) {
    return queue.sendBid({ auctionId, userId: c.userId, bidId: msg.bidId }).catch((err) => {
      log('bid_enqueue_error', { auctionId, userId: c.userId, error: String(err) });
      send(ws, { type: 'error', message: 'bid not accepted, please retry' });
    });
  }
  applyBid({ auctionId, userId: c.userId, bidId: msg.bidId, now: Date.now() });
}

const HANDLERS = { hello: handleHello, watch: handleWatch, bid: handleBid };

// Gateway: deliver each fan-out envelope to local connections, keep the cache warm.
function onFanout(env) {
  if (env.scope === 'user') return sendToUser(env.userId, env.msg);
  if (env.scope === 'auction') {
    if (env.msg.type === 'state') latestState.set(env.auctionId, env.msg.auction);
    broadcast(env.auctionId, env.msg);
  }
}

const PUBLIC_DIR = path.join(__dirname, 'public');

function serveFile(res, file, type) {
  fs.readFile(file, (err, data) => {
    if (err) {
      res.writeHead(404);
      return res.end('not found');
    }
    res.writeHead(200, { 'content-type': type });
    res.end(data);
  });
}

const server = http.createServer((req, res) => {
  const url = (req.url || '/').split('?')[0];
  if (url === '/health') {
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(
      JSON.stringify({
        status: 'ok',
        role,
        uptimeSec: Math.round((Date.now() - startedAt) / 1000),
        connections: clients.size,
        auctions: ownsState ? auctions.size : latestState.size,
      }),
    );
  }
  if (url === '/' || url === '/index.html') {
    return serveFile(res, path.join(PUBLIC_DIR, 'index.html'), 'text/html; charset=utf-8');
  }
  res.writeHead(404);
  res.end('not found');
});

const wss = new WebSocketServer({ server });

wss.on('connection', (ws) => {
  clients.set(ws, { userId: null, name: null, auctionId: null });
  log('connect', { connections: clients.size });

  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return send(ws, { type: 'error', message: 'bad json' });
    }
    const handler = HANDLERS[msg && msg.type];
    if (!handler) return send(ws, { type: 'error', message: 'unknown type: ' + (msg && msg.type) });
    handler(ws, msg);
  });

  ws.on('close', () => {
    clients.delete(ws);
    log('disconnect', { connections: clients.size });
  });
  ws.on('error', () => {});
});

// State owners publish a fresh snapshot each tick (keeps gateway caches + clocks warm).
if (ownsState) {
  setInterval(() => {
    const now = Date.now();
    for (const auction of auctions.values()) {
      if (auction.status !== 'open') continue;
      publishState(auction);
    }
  }, config.tickMs).unref();
}

function openAuction(item) {
  const a = model.createAuction({ item, now: Date.now() });
  auctions.set(a.id, a);
  scheduleSettlement(a);
  log('auction_open', { auctionId: a.id, item: a.item, endsAt: a.endsAt });
  return a;
}

if (ownsState) openAuction(config.seedItem);

if (runsConsumer) {
  log('consumer_start', { queue: 'bids' });
  queue.startConsumer((bid) => applyBid({ ...bid, now: Date.now() }));
}

let fanoutCleanup = null;
if (isGateway) {
  fanout
    .subscribe(onFanout)
    .then((cleanup) => {
      fanoutCleanup = cleanup;
      log('fanout_subscribed', {});
    })
    .catch((e) => log('subscribe_error', { error: String(e) }));
}

async function shutdown() {
  try {
    if (fanoutCleanup) await fanoutCleanup();
  } finally {
    process.exit(0);
  }
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

server.listen(config.port, () => {
  log('listening', { port: config.port, pid: process.pid });
  process.stderr.write(`\n  goingonce [${role}] up → http://localhost:${config.port}  (health: /health)\n\n`);
});

module.exports = { server, auctions, clients };
