# Runbook

Operating the stack once it is up. Standing it up and tearing it down live in infra/README.md.

## Turn the rigging on or off

The bot is off by default, which is the honest control. Turning it on is two steps, and the second one is the one people forget.

    cd infra
    terraform apply -var image_tag=<sha> -var house_bot=on
    aws ecs update-service --cluster letitride --service letitride-processor --task-definition letitride-processor --force-new-deployment

The apply registers a new processor task definition with the flag set. The running service ignores task definition changes by design, so it will not pick that up until you force the roll on the second line. Same dance with house_bot=off to go back to honest.

## Run the load test

bid-storm.js ramps a wall of watchers that just hold connections, plus a smaller group of snipers that bid whenever the clock drops under a few seconds.

    ALB=$(cd infra && terraform output -raw alb_dns_name)
    WS_URL="ws://$ALB" WATCHERS=2000 SNIPERS=50 RAMP=2m STEADY=3m k6 run loadtest/bid-storm.js

Off the summary, the numbers that matter are peak ws_sessions, ws_connect_ms p95, and the ws_errors rate. Push WATCHERS up until connect latency and handshake failures start climbing, and that is roughly the ceiling for the current gateway_count. Watch the dashboard while it runs.

One warning from doing this for real. A single load box runs out of sockets long before the service does, so a number like 50k from one machine is the client falling over, not the server. The honest figures are the ones where the client still looks healthy, or you spread the load across several machines.

## See the bot in the data

Open CloudWatch, go to Logs Insights, select the /letitride/app log group, set the time range over a run that had the bot on, and run the saved query named letitride/unmask-house-bot. The house row gives it away: a high bid count and an average time left on the clock that sits much closer to zero than real players, who scatter all over it. The dashboard tells the same story in the all bids versus house bids panel and the clock resets per minute.

If there is no house row, either the bot was off for that window, or it was on but its bids landed after the deadline. The bot bids through a Lambda and the bids queue, so the round trip needs enough lead to beat the clock. That lead is the HOUSE_BOT_LEAD_MS setting.

## When something breaks

DLQ alarm fired. A bid failed five times and went to the dead-letter queue. Pull one and read it.

    aws sqs receive-message --queue-url <dlq-url>

It is usually a processor that crash-looped or a bad message.

House-bot errors alarm fired. Check the Lambda log group. Usually a missing BID_QUEUE_URL or an SQS permission.

Processor restarted. State lives in memory, so the live auction resets to a fresh one and the gateways pick it up on the next publish. Known trade, not a bug.

A gateway lost the fan-out. It logs subscribe_error, ECS replaces the task, and the replacement subscribes with a new queue. A clean stop deletes the old one, an unclean kill can leave an empty queue behind.
