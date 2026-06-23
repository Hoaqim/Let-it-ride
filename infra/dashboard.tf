resource "aws_cloudwatch_dashboard" "main" {
  dashboard_name = var.project

  dashboard_body = jsonencode({
    widgets = [
      {
        type   = "metric"
        x      = 0
        y      = 0
        width  = 12
        height = 6
        properties = {
          title   = "Connections"
          region  = var.region
          view    = "timeSeries"
          stat    = "Maximum"
          metrics = [[local.metrics_namespace, "Connections", { label = "connections" }]]
        }
      },
      {
        type   = "metric"
        x      = 12
        y      = 0
        width  = 12
        height = 6
        properties = {
          title  = "Bid rate (all vs house) / min"
          region = var.region
          view   = "timeSeries"
          period = 60
          stat   = "Sum"
          metrics = [
            [local.metrics_namespace, "Bids", { label = "all bids" }],
            [".", "HouseBids", { label = "house bids" }],
          ]
        }
      },
      {
        type   = "metric"
        x      = 0
        y      = 6
        width  = 12
        height = 6
        properties = {
          title   = "Clock resets / min"
          region  = var.region
          view    = "timeSeries"
          period  = 60
          stat    = "Sum"
          metrics = [[local.metrics_namespace, "ClockResets", { label = "clock resets" }]]
        }
      },
      {
        type   = "metric"
        x      = 12
        y      = 6
        width  = 12
        height = 6
        properties = {
          title   = "Settlements / min"
          region  = var.region
          view    = "timeSeries"
          period  = 60
          stat    = "Sum"
          metrics = [[local.metrics_namespace, "Settlements", { label = "settlements" }]]
        }
      },
      {
        type   = "metric"
        x      = 0
        y      = 12
        width  = 12
        height = 6
        properties = {
          title  = "Queue depth"
          region = var.region
          view   = "timeSeries"
          stat   = "Maximum"
          metrics = [
            ["AWS/SQS", "ApproximateNumberOfMessagesVisible", "QueueName", aws_sqs_queue.bids.name, { label = "bids" }],
            [".", ".", ".", aws_sqs_queue.bids_dlq.name, { label = "DLQ" }],
          ]
        }
      },
      {
        type   = "metric"
        x      = 12
        y      = 12
        width  = 12
        height = 6
        properties = {
          title  = "House-bot Lambda / min"
          region = var.region
          view   = "timeSeries"
          period = 60
          stat   = "Sum"
          metrics = [
            ["AWS/Lambda", "Invocations", "FunctionName", aws_lambda_function.house_bot.function_name, { label = "invocations" }],
            [".", "Errors", ".", ".", { label = "errors" }],
          ]
        }
      },
    ]
  })
}

resource "aws_cloudwatch_metric_alarm" "dlq_not_empty" {
  alarm_name          = "${var.project}-dlq-not-empty"
  namespace           = "AWS/SQS"
  metric_name         = "ApproximateNumberOfMessagesVisible"
  dimensions          = { QueueName = aws_sqs_queue.bids_dlq.name }
  statistic           = "Maximum"
  period              = 60
  evaluation_periods  = 1
  threshold           = 0
  comparison_operator = "GreaterThanThreshold"
  treat_missing_data  = "notBreaching"
  alarm_description   = "Bids landed in the DLQ — bid processing is failing."
}

resource "aws_cloudwatch_metric_alarm" "house_bot_errors" {
  alarm_name          = "${var.project}-house-bot-errors"
  namespace           = "AWS/Lambda"
  metric_name         = "Errors"
  dimensions          = { FunctionName = aws_lambda_function.house_bot.function_name }
  statistic           = "Sum"
  period              = 60
  evaluation_periods  = 1
  threshold           = 0
  comparison_operator = "GreaterThanThreshold"
  treat_missing_data  = "notBreaching"
  alarm_description   = "The house-bot Lambda is erroring."
}
