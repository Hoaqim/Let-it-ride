'use strict';

const crypto = require('crypto');
const { SQSClient, SendMessageCommand } = require('@aws-sdk/client-sqs');

const sqs = new SQSClient({});
const QUEUE_URL = process.env.BID_QUEUE_URL;
const HOUSE_USER_ID = process.env.HOUSE_USER_ID || 'house';

exports.handler = async (event) => {
  const auctionId = event && event.auctionId;
  if (!auctionId) return { ok: false, reason: 'no_auction' };

  const bidId = crypto.randomUUID();
  await sqs.send(
    new SendMessageCommand({
      QueueUrl: QUEUE_URL,
      MessageBody: JSON.stringify({ auctionId, userId: HOUSE_USER_ID, bidId }),
      MessageGroupId: auctionId,
      MessageDeduplicationId: bidId,
    }),
  );

  console.log(JSON.stringify({ evt: 'house_bid', auctionId, userId: HOUSE_USER_ID, bidId, msRemaining: event.msRemaining ?? null }));
  return { ok: true, bidId };
};
