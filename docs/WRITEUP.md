# Write-up

The README covers what this is and how it fits together. This is the part underneath it: the decisions, the thing that bit me, and what I would change next.

## Why one writer

The actually hard problem here is not the auction rules, it is that the second you run more than one gateway, the connections are split across boxes, and a price change computed on one of them has to reach clients held by the others.

I gave the state to a single processor and made it the only writer. It reads the bids queue in order, so the auction can never fork into two truths, and it publishes every change to SNS, which fans out to a small queue that each gateway creates for itself. One writer, many readers, which is the CQRS shape.

The other option was shared state in DynamoDB with conditional writes from any task. That kills the single writer, but it scatters the auction logic into a database and turns the settlement timers into scheduled jobs. For something meant to be read and understood, one writer won. It is also the first thing I would replace if a dying process was not allowed to drop the live auction.

## The bug that only existed in the cloud

The house bot was flawless on my laptop and did absolutely nothing once deployed. Locally the bot bids in process, so the bid lands the instant it decides to. In the cloud the bid goes from the processor to a Lambda to the bids queue and back to the processor, and with two seconds of lead that round trip finished after the auction had already closed. Every house bid came back rejected as auction_closed.

The fix was just more lead time. The lesson was sharper: the local path and the cloud path had nothing in common timing-wise, and the smoke test that passed was exercising the path that did not ship.

There is a real tension in it too. The bot is most damning when it bids at the very last instant, but a slower path forces it to fire earlier to land in time, which drags it away from the wire. So the deployed bot clusters in the final few seconds instead of exactly at zero. Against honest players who bid whenever they feel like it, that is still an obvious signature. Against the load test snipers, who also bid late, it blurs, so the detection is best shown against real browser play.

## What is rough on purpose

The processor is a single point for writes. If it dies, the in-memory auction goes with it and a fresh one starts. Real money would mean persisting state or electing a replacement writer.

Every tick sends the whole state to every connection. It is simple, and it is exactly what caps how many connections one gateway can hold. Sending only the diff, or ticking less often, would buy a lot of room.

CI owns the image deploys and terraform is told to leave the task definition alone, so the two never fight. The price is that anything inside the task definition, like the bot flag, needs a manual roll after a terraform apply.

The load balancer is plain HTTP. A real deployment wants TLS, which means a certificate and a domain.

