'use strict';



function int(name, def) {
  const v = process.env[name];
  if (v === undefined || v === '') return def;
  const n = Number(v);
  if (!Number.isInteger(n)) throw new Error(`env ${name} must be an integer, got "${v}"`);
  return n;
}

module.exports = {
  port: int('PORT', 8080),

  startPriceCents: int('START_PRICE_CENTS', 0),
  bidFeeCents: int('BID_FEE_CENTS', 60), 
  priceIncrementCents: int('PRICE_INCREMENT_CENTS', 1), 

  durationMs: int('AUCTION_DURATION_MS', 30000), 
  softCloseMs: int('SOFT_CLOSE_MS', 10000), 
  tickMs: int('TICK_MS', 1000), 

  seedItem: process.env.SEED_ITEM || 'A genuine 1g gold coin',

  region: process.env.AWS_REGION || 'eu-central-1',
  bidQueueUrl: process.env.BID_QUEUE_URL || '',

  role: process.env.ROLE || 'all',
  fanoutTopicArn: process.env.FANOUT_TOPIC_ARN || '',
  fanoutQueuePrefix: process.env.FANOUT_QUEUE_PREFIX || 'letitride-fanout',

  houseBot: (process.env.HOUSE_BOT || 'off') === 'on',
  houseUserId: process.env.HOUSE_USER_ID || 'house',
  houseBidChance: Number(process.env.HOUSE_BID_CHANCE || '0.7'),
  houseBotLeadMs: int('HOUSE_BOT_LEAD_MS', 2000),
  houseBotFunction: process.env.HOUSE_BOT_FUNCTION || '',
};
