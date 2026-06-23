locals {
  metrics_namespace = "${var.project}/auction"
}

resource "aws_cloudwatch_log_metric_filter" "bids" {
  name           = "${var.project}-bids"
  log_group_name = aws_cloudwatch_log_group.app.name
  pattern        = "{ $.evt = \"bid\" }"

  metric_transformation {
    name          = "Bids"
    namespace     = local.metrics_namespace
    value         = "1"
    default_value = "0"
    unit          = "Count"
  }
}

resource "aws_cloudwatch_log_metric_filter" "clock_resets" {
  name           = "${var.project}-clock-resets"
  log_group_name = aws_cloudwatch_log_group.app.name
  pattern        = "{ $.evt = \"bid\" && $.clockReset IS TRUE }"

  metric_transformation {
    name          = "ClockResets"
    namespace     = local.metrics_namespace
    value         = "1"
    default_value = "0"
    unit          = "Count"
  }
}

resource "aws_cloudwatch_log_metric_filter" "house_bids" {
  name           = "${var.project}-house-bids"
  log_group_name = aws_cloudwatch_log_group.app.name
  pattern        = "{ $.evt = \"bid\" && $.userId = \"house\" }"

  metric_transformation {
    name          = "HouseBids"
    namespace     = local.metrics_namespace
    value         = "1"
    default_value = "0"
    unit          = "Count"
  }
}

resource "aws_cloudwatch_log_metric_filter" "settlements" {
  name           = "${var.project}-settlements"
  log_group_name = aws_cloudwatch_log_group.app.name
  pattern        = "{ $.evt = \"settle\" }"

  metric_transformation {
    name          = "Settlements"
    namespace     = local.metrics_namespace
    value         = "1"
    default_value = "0"
    unit          = "Count"
  }
}

resource "aws_cloudwatch_log_metric_filter" "connections" {
  name           = "${var.project}-connections"
  log_group_name = aws_cloudwatch_log_group.app.name
  pattern        = "{ $.evt = \"connect\" || $.evt = \"disconnect\" }"

  metric_transformation {
    name      = "Connections"
    namespace = local.metrics_namespace
    value     = "$.connections"
    unit      = "Count"
  }
}

resource "aws_cloudwatch_query_definition" "unmask_house_bot" {
  name            = "${var.project}/unmask-house-bot"
  log_group_names = [aws_cloudwatch_log_group.app.name]

  query_string = <<-EOT
    fields userId, msToDeadline
    | filter evt = "bid"
    | stats count(*) as bids, avg(msToDeadline) as avg_ms_to_deadline by userId
    | sort bids desc
  EOT
}

resource "aws_cloudwatch_query_definition" "clock_resets_per_min" {
  name            = "${var.project}/clock-resets-per-min"
  log_group_names = [aws_cloudwatch_log_group.app.name]

  query_string = <<-EOT
    filter evt = "bid" and clockReset = 1
    | stats count(*) as resets by bin(1m)
  EOT
}

resource "aws_cloudwatch_query_definition" "bid_rate_per_min" {
  name            = "${var.project}/bid-rate-per-min"
  log_group_names = [aws_cloudwatch_log_group.app.name]

  query_string = <<-EOT
    filter evt = "bid"
    | stats count(*) as bids by bin(1m)
  EOT
}
