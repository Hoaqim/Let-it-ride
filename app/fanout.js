'use strict';

const crypto = require('crypto');
const { SNSClient, PublishCommand, SubscribeCommand, UnsubscribeCommand } = require('@aws-sdk/client-sns');
const {
  SQSClient,
  CreateQueueCommand,
  DeleteQueueCommand,
  GetQueueAttributesCommand,
  SetQueueAttributesCommand,
  ReceiveMessageCommand,
  DeleteMessageCommand,
} = require('@aws-sdk/client-sqs');

const config = require('./config');

const sns = new SNSClient({ region: config.region });
const sqs = new SQSClient({ region: config.region });

async function publish(envelope) {
  await sns.send(
    new PublishCommand({
      TopicArn: config.fanoutTopicArn,
      Message: JSON.stringify(envelope),
    }),
  );
}


async function subscribe(onEnvelope) {
  const name = `${config.fanoutQueuePrefix}-${crypto.randomUUID().slice(0, 12)}`;

  const { QueueUrl } = await sqs.send(new CreateQueueCommand({ QueueName: name }));
  const { Attributes } = await sqs.send(
    new GetQueueAttributesCommand({ QueueUrl, AttributeNames: ['QueueArn'] }),
  );
  const queueArn = Attributes.QueueArn;

  await sqs.send(
    new SetQueueAttributesCommand({
      QueueUrl,
      Attributes: {
        Policy: JSON.stringify({
          Version: '2012-10-17',
          Statement: [
            {
              Effect: 'Allow',
              Principal: { Service: 'sns.amazonaws.com' },
              Action: 'sqs:SendMessage',
              Resource: queueArn,
              Condition: { ArnEquals: { 'aws:SourceArn': config.fanoutTopicArn } },
            },
          ],
        }),
      },
    }),
  );

  const { SubscriptionArn } = await sns.send(
    new SubscribeCommand({
      TopicArn: config.fanoutTopicArn,
      Protocol: 'sqs',
      Endpoint: queueArn,
      Attributes: { RawMessageDelivery: 'true' },
      ReturnSubscriptionArn: true,
    }),
  );

  let running = true;
  (async () => {
    while (running) {
      let messages;
      try {
        const res = await sqs.send(
          new ReceiveMessageCommand({ QueueUrl, MaxNumberOfMessages: 10, WaitTimeSeconds: 20 }),
        );
        messages = res.Messages || [];
      } catch {
        await new Promise((r) => setTimeout(r, 1000));
        continue;
      }
      for (const m of messages) {
        try {
          onEnvelope(JSON.parse(m.Body));
        } catch {
          // ignore malformed
        }
        await sqs.send(new DeleteMessageCommand({ QueueUrl, ReceiptHandle: m.ReceiptHandle })).catch(() => {});
      }
    }
  })();

  return async function cleanup() {
    running = false;
    await sns.send(new UnsubscribeCommand({ SubscriptionArn })).catch(() => {});
    await sqs.send(new DeleteQueueCommand({ QueueUrl })).catch(() => {});
  };
}

module.exports = { publish, subscribe };
