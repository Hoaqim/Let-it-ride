// Run against a deployed ALB:  WS_URL=ws://<alb-dns> k6 run loadtest/bid-storm.js
import ws from 'k6/ws';
import { check } from 'k6';
import { Counter, Trend, Rate } from 'k6/metrics';

const WS_URL = __ENV.WS_URL || 'ws://localhost:8080';
const WATCHERS = Number(__ENV.WATCHERS || 2000);
const SNIPERS = Number(__ENV.SNIPERS || 50);
const RAMP = __ENV.RAMP || '1m';
const STEADY = __ENV.STEADY || '1m';
const RAMPDOWN = __ENV.RAMPDOWN || '15s';
const SNIPER_START = __ENV.SNIPER_START || '15s';
const SNIPER_DURATION = __ENV.SNIPER_DURATION || '2m30s';
const HOLD_MS = Number(__ENV.HOLD_MS || 30000);
const SNIPE_UNDER_MS = Number(__ENV.SNIPE_UNDER_MS || 3000);

const wsMessages = new Counter('ws_messages');
const bidsSent = new Counter('bids_sent');
const settlements = new Counter('settlements_seen');
const connectMs = new Trend('ws_connect_ms', true);
const wsErrors = new Rate('ws_errors');

export const options = {
  scenarios: {
    watchers: {
      executor: 'ramping-vus',
      exec: 'watcher',
      startVUs: 0,
      stages: [
        { duration: RAMP, target: WATCHERS },
        { duration: STEADY, target: WATCHERS },
        { duration: RAMPDOWN, target: 0 },
      ],
    },
    snipers: {
      executor: 'constant-vus',
      exec: 'sniper',
      vus: SNIPERS,
      duration: SNIPER_DURATION,
      startTime: SNIPER_START,
    },
  },
  thresholds: {
    ws_errors: ['rate<0.05'],
    ws_connect_ms: ['p(95)<2000'],
  },
};

function run(onOpen, onMessage) {
  const start = Date.now();
  const res = ws.connect(WS_URL, {}, (socket) => {
    connectMs.add(Date.now() - start);
    socket.on('open', () => onOpen(socket));
    socket.on('message', (data) => {
      wsMessages.add(1);
      let m;
      try {
        m = JSON.parse(data);
      } catch {
        return;
      }
      if (m.type === 'settled') settlements.add(1);
      if (onMessage) onMessage(socket, m);
    });
    socket.on('error', () => wsErrors.add(1));
    socket.setTimeout(() => socket.close(), HOLD_MS);
  });
  check(res, { 'handshake 101': (r) => r && r.status === 101 });
}

export function watcher() {
  run((socket) => socket.send(JSON.stringify({ type: 'hello' })));
}

export function sniper() {
  let auctionId = null;
  run(
    (socket) => socket.send(JSON.stringify({ type: 'hello' })),
    (socket, m) => {
      if (m.type === 'welcome' && m.auctions && m.auctions[0]) auctionId = m.auctions[0].id;
      if (m.type === 'state' && m.auction) {
        auctionId = m.auction.id;
        if (m.auction.status === 'open' && m.auction.msRemaining < SNIPE_UNDER_MS) {
          socket.send(JSON.stringify({ type: 'bid', auctionId, bidId: `${__VU}-${Date.now()}` }));
          bidsSent.add(1);
        }
      }
    },
  );
}
