# Let it ride

A penny auction that rigs itself, then catches itself doing it.

![Node.js](https://img.shields.io/badge/Node.js-18-339933?logo=nodedotjs&logoColor=white)
![AWS](https://img.shields.io/badge/AWS-ECS%20Fargate-FF9900?logo=amazonaws&logoColor=white)
![Terraform](https://img.shields.io/badge/IaC-Terraform-7B42BC?logo=terraform&logoColor=white)
![CI](https://img.shields.io/badge/CI%2FCD-GitHub%20Actions%20%2B%20OIDC-2088FF?logo=githubactions&logoColor=white)
![k6](https://img.shields.io/badge/Load%20test-k6-7D64FF?logo=k6&logoColor=white)

## What this is

`Let it ride` is a real-time auction that runs on AWS. It is also a small, honest demonstration of an engagement dark pattern.

The auction is penny style and all-pay. Every bid is a flat, non-refundable fee. Every bid nudges the price up, and a bid that lands inside the soft-close window pushes the deadline back out, which is the anti-snipe rule. Whoever leads when the clock hits zero wins the item and also pays the accrued price.

The interesting part is the antagonist. A house bot, packaged as a versioned Lambda, waits until an auction is about to end and quietly drops a bid to keep it alive. An auction that never resolves is the most "engaging" one, and it keeps extracting fees from real people. You build the honest version first as a control group, switch the bot on, and then turn your own observability stack against yourself to catch the rigging from the bid stream alone. Every CloudWatch graph becomes a plot point.

## Architecture

One Docker image runs in two roles, selected by an environment variable. Gateways hold the WebSocket connections. A single processor owns the auction state and is the only writer. Bids travel as messages, state changes fan out to every gateway, and the bot bids through the exact same path a human does.

```mermaid
flowchart LR
  C["Browsers (WebSocket)"]
  ALB["Application Load Balancer"]
  G["Gateway 1..N<br/>holds connections, stateless"]
  BQ["SQS FIFO: bids"]
  DLQ[("dead-letter queue")]
  P["Processor (1)<br/>single writer, state + timers"]
  SNS(["SNS fan-out"])
  FQ["per-task SQS<br/>one per gateway"]
  L["House-bot Lambda<br/>versioned, live alias"]
  CW[("CloudWatch<br/>logs, metrics, alarms")]

  C <--> ALB
  ALB --> G
  G -->|"enqueue bid"| BQ
  BQ -->|"consume in order"| P
  BQ -. "poison after 5 tries" .-> DLQ
  P -->|"publish state change"| SNS
  SNS --> FQ
  FQ --> G
  G -->|"broadcast"| C
  P -->|"near deadline"| L
  L -->|"bids as house"| BQ
  P -->|"JSON bid stream"| CW
```

Why this shape? With more than one gateway, connections are split across tasks, so a price change computed on one box has to reach clients held by the others. The processor is a single writer that consumes the bids queue in order, so auction state never forks, and it publishes each change to SNS, which fans out to a short-lived SQS queue that each gateway creates for itself at boot. That is the CQRS split: one writer, many read sides.

### How a bid travels

```mermaid
sequenceDiagram
  participant B as Browser
  participant G as Gateway
  participant Q as SQS FIFO
  participant P as Processor
  participant S as SNS
  B->>G: bid with a client-generated bidId
  G->>Q: enqueue, group = auctionId, dedup = bidId
  Q->>P: deliver in order, one group at a time
  P->>P: placeBid, charge the fee, reset the clock
  P->>S: publish the new state
  S-->>G: fan out to every gateway
  G-->>B: new price and clock for everyone
```

Bids are idempotent on two levels. SQS FIFO deduplicates on `bidId`, and the processor keeps a set of seen bid ids, so a redelivered bid is never charged twice.

## Catching the bot

The house bot uses the same bid path as a human, so you cannot find it by reading the code. But every bid logs how much time was left on the clock when it landed. Honest players bid all over the clock. The bot only ever bids near the wire. One Logs Insights query over the structured bid stream pulls them apart:

```
fields userId, msToDeadline
| filter evt = "bid"
| stats count(*) as bids, avg(msToDeadline) as avg_ms by userId
| sort bids desc
```

The `house` row shows a high bid count and an average that sits right against the deadline, while real users scatter. The dashboard says the same thing visually: an "all bids vs house bids" panel, clock resets per minute, queue depth, and DLQ.

## Numbers

Load tested with k6 against the live load balancer, two gateway tasks at a quarter of a vCPU each.

Comfortable, at about 2,000 connections:

| Metric | Result |
| --- | --- |
| Concurrent connections | about 2,000 |
| p95 connect latency | 217 ms, median 68 ms |
| Handshake success | 99.97% |
| Messages lost to the DLQ | 0 |
| Back-pressure under a sniping burst | peaked at 190 queued, drained to 0, no loss |

Pushed to the knee, about 5,000 connections:

| Metric | Result |
| --- | --- |
| Concurrent connections | about 5,000 |
| Fan-out delivered | 1.38 million messages, about 3,900 per second, 344 MB |
| p95 connect latency | 9.0 s |
| Handshake success | 97.8% |

Two small tasks stay crisp to roughly 2,000 connections. Around 5,000 they still push close to 4,000 messages per second of fan-out, but connection setup backs up and a couple of percent of clients drop. That is the knee, and it sits about where you would expect for the size of the tier. Scaling out is one variable, `gateway_count`.

The bottleneck underneath the bid path is deliberate. One auction is one FIFO message group, drained by one processor, so per-auction bid throughput is serial by design. Back-pressure stays bounded and lossless.

## Stack

Node with no web framework, just the `ws` library and the AWS SDK. Terraform for all infrastructure. AWS for ECS Fargate, the Application Load Balancer, SQS FIFO with a dead-letter queue, SNS, Lambda, ECR, and CloudWatch. CI/CD runs on GitHub Actions and assumes an AWS role through OIDC, so there are no long-lived keys anywhere. k6 generates the load.

```
app/                node service, gateway and processor from one image
  auction.js          pure auction domain, fully unit tested
  server.js           websocket wiring, role-aware fan-out, settlement
  queue.js            SQS FIFO producer and consumer
  fanout.js           SNS publish and per-task SQS subscribe
  housebot.js         the bot decision, kept pure and tested
lambda/house-bot/   the antagonist, a versioned Lambda
infra/              terraform for the whole stack plus a deploy runbook
loadtest/           k6 bid-storm
docs/               write-up and runbook
```

## Run it locally

```bash
cd app
npm install
npm start
```

Open `http://localhost:8080` in two tabs and bid against yourself. Start with `HOUSE_BOT=on` to play against the bot and watch the clock refuse to die. `node --test` runs the suite.

## Deploy it

Terraform stands up the infrastructure, GitHub Actions ships the image on every push to `main`. The full path, including how to flip the bot on, run the load test, and read the rigging out of CloudWatch, lives in [`infra/README.md`](infra/README.md) and [`docs/RUNBOOK.md`](docs/RUNBOOK.md). The story in long form is in [`docs/WRITEUP.md`](docs/WRITEUP.md).
