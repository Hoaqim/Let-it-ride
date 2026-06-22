'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const config = require('./config');
const model = require('./auction');
const queue = require('./queue');

function log(evt, fields = {}) {
  process.stdout.write(JSON.stringify({ ts: new Date().toISOString(), evt, ...fields }) + '\n');
}

const auctions = new Map(); 
const clients = new Map(); 
const timers = new Map(); 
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

function broadcastState(auction) {
  broadcast(auction.id, { type: 'state', auction: model.snapshot(auction, Date.now()) });
}

function scheduleSettlement(auction) {
  const prev = timers.get(auction.id);
  if (prev) clearTimeout(prev);
  const delay = Math.max(0, auction.endsAt - Date.now());
  timers.set(auction.id, setTimeout(() => settleAuction(auction), delay));
}

function settleAuction(auction) {
  const now = Date.now();
  if (auction.status === 'open' && !model.isExpired(auction, now)) {
    return scheduleSettlement(auction);
  }
  const result = model.settle(auction, { now });
  if (!result.ok) return;
  timers.delete(auction.id);

  log('settle', {
    auctionId: auction.id,
    winner: result.winner,
    finalPriceCents: result.finalPriceCents,
    bidCount: auction.bidCount,
    clockResets: auction.clockResets,
  });
  broadcast(auction.id, {
    type: 'settled',
    auctionId: auction.id,
    winner: result.winner,
    finalPriceCents: result.finalPriceCents,
    bills: result.bills,
  });
  broadcastState(auction);
}

function handleHello(ws, msg) {
  const c = clients.get(ws);
  c.userId = (msg.userId && String(msg.userId).slice(0, 40)) || 'u_' + crypto.randomBytes(4).toString('hex');
  c.name = msg.name ? String(msg.name).slice(0, 40) : c.userId;
  const first = auctions.values().next().value;
  c.auctionId = first ? first.id : null;
  log('hello', { userId: c.userId });
  send(ws, {
    type: 'welcome',
    userId: c.userId,
    config: { bidFeeCents: config.bidFeeCents, priceIncrementCents: config.priceIncrementCents },
    auctions: [...auctions.values()].map((a) => model.snapshot(a, Date.now())),
  });
}

function handleWatch(ws, msg) {
  const c = clients.get(ws);
  const auction = auctions.get(msg.auctionId);
  if (!auction) return send(ws, { type: 'error', message: 'no such auction' });
  c.auctionId = auction.id;
  send(ws, { type: 'state', auction: model.snapshot(auction, Date.now()) });
}

function applyBid({ auctionId, userId, bidId, now }) {
  const auction = auctions.get(auctionId);
  if (!auction) return;

  const msToDeadline = model.msRemaining(auction, now);
  const result = model.placeBid(auction, { userId, bidId, now });

  if (!result.ok) {
    log('bid_rejected', { auctionId, userId, reason: result.reason });
    return sendToUser(userId, { type: 'bid_rejected', auctionId, reason: result.reason });
  }
  if (result.duplicate) {
    return sendToUser(userId, { type: 'bid_accepted', auctionId, bidId, duplicate: true, owedCents: result.owedCents });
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
    broadcast(auction.id, { type: 'clock_reset', auctionId, endsAt: auction.endsAt });
  }
  sendToUser(userId, { type: 'bid_accepted', auctionId, bidId: bidId || null, owedCents: result.owedCents });
  broadcastState(auction);
}

function handleBid(ws, msg) {
  const c = clients.get(ws);
  if (!c.userId) return send(ws, { type: 'error', message: 'send hello first' });

  const auctionId = msg.auctionId || c.auctionId;
  if (!auctions.has(auctionId)) return send(ws, { type: 'error', message: 'no such auction' });

  if (queue.enabled) {
    return queue.sendBid({ auctionId, userId: c.userId, bidId: msg.bidId }).catch((err) => {
      log('bid_enqueue_error', { auctionId, userId: c.userId, error: String(err) });
      send(ws, { type: 'error', message: 'bid not accepted, please retry' });
    });
  }
  applyBid({ auctionId, userId: c.userId, bidId: msg.bidId, now: Date.now() });
}

const HANDLERS = { hello: handleHello, watch: handleWatch, bid: handleBid };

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
        uptimeSec: Math.round((Date.now() - startedAt) / 1000),
        connections: clients.size,
        auctions: auctions.size,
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
  ws.on('error', () => {
    /* client vanished mid-write; the close handler cleans up */
  });
});

setInterval(() => {
  const now = Date.now();
  for (const auction of auctions.values()) {
    if (auction.status !== 'open') continue;
    broadcast(auction.id, { type: 'tick', auctionId: auction.id, msRemaining: model.msRemaining(auction, now) });
  }
}, config.tickMs).unref();

function openAuction(item) {
  const a = model.createAuction({ item, now: Date.now() });
  auctions.set(a.id, a);
  scheduleSettlement(a);
  log('auction_open', { auctionId: a.id, item: a.item, endsAt: a.endsAt });
  return a;
}

openAuction(config.seedItem);

if (queue.enabled) {
  log('consumer_start', { queue: 'bids' });
  queue.startConsumer((bid) => applyBid({ ...bid, now: Date.now() }));
}

server.listen(config.port, () => {
  log('listening', { port: config.port, pid: process.pid });
  process.stderr.write(
    `\n  goingonce up → http://localhost:${config.port}  (health: /health)\n` +
      `  open that URL in two browser tabs and bid against yourself.\n\n`,
  );
});

module.exports = { server, auctions, clients }; 
