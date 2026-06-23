'use strict';

function shouldBid({ leader, houseUserId, chance, rng = Math.random }) {
  if (leader === houseUserId) return false;
  return rng() < chance;
}

let _lambda = null;

async function invokeBot(functionArn, region, payload) {
  const { LambdaClient, InvokeCommand } = require('@aws-sdk/client-lambda');
  if (!_lambda) _lambda = new LambdaClient({ region });
  await _lambda.send(
    new InvokeCommand({
      FunctionName: functionArn,
      InvocationType: 'Event',
      Payload: Buffer.from(JSON.stringify(payload)),
    }),
  );
}

module.exports = { shouldBid, invokeBot };
