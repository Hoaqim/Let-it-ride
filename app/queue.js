'use strict';

const crypto = require('crypto');
const {
  SQSClient,
  SendMessageCommand,
  ReceiveMessageCommand,
  DeleteMessageCommand,
} = require('@aws-sdk/client-sqs');

const config = require('./config');

const enabled = Boolean(config.bidQueueUrl);
const client = enabled ? new SQSClient({ region: config.region }) : null;

async function sendBid({ auctionId, userId, bidId }) {
  await client.send(
    new SendMessageCommand({
      QueueUrl: config.bidQueueUrl,
      MessageBody: JSON.stringify({ auctionId, userId, bidId }),
      MessageGroupId: auctionId,
      MessageDeduplicationId: bidId || crypto.randomUUID(),
    }),
  );
}

async function startConsumer(onBid) {
  for (;;) {
    let messages;
    try {
      const res = await client.send(
        new ReceiveMessageCommand({
          QueueUrl: config.bidQueueUrl,
          MaxNumberOfMessages: 10,
          WaitTimeSeconds: 20,
        }),
      );
      messages = res.Messages || [];
    } catch {
      await new Promise((r) => setTimeout(r, 1000));
      continue;
    }
    for (const m of messages) {
      try {
        onBid(JSON.parse(m.Body));
        await client.send(
          new DeleteMessageCommand({ QueueUrl: config.bidQueueUrl, ReceiptHandle: m.ReceiptHandle }),
        );
      } catch {
        // SQS redelivers, then DLQ after maxReceiveCount
      }
    }
  }
}

module.exports = { enabled, sendBid, startConsumer };
