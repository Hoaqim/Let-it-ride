resource "aws_sqs_queue" "bids_dlq" {
  name                      = "${var.project}-bids-dlq.fifo"
  fifo_queue                = true
  message_retention_seconds = 1209600 # 14 days, for post-mortems

  tags = {
    Name = "${var.project}-bids-dlq"
  }
}

resource "aws_sqs_queue" "bids" {
  name                        = "${var.project}-bids.fifo"
  fifo_queue                  = true
  content_based_deduplication = true
  deduplication_scope         = "messageGroup"
  fifo_throughput_limit       = "perMessageGroupId"
  visibility_timeout_seconds  = 30
  receive_wait_time_seconds   = 20

  redrive_policy = jsonencode({
    deadLetterTargetArn = aws_sqs_queue.bids_dlq.arn
    maxReceiveCount     = 5
  })

  tags = {
    Name = "${var.project}-bids"
  }
}

data "aws_iam_policy_document" "task_sqs" {
  statement {
    sid    = "ProduceAndConsumeBids"
    effect = "Allow"
    actions = [
      "sqs:SendMessage",
      "sqs:ReceiveMessage",
      "sqs:DeleteMessage",
      "sqs:GetQueueAttributes",
    ]
    resources = [aws_sqs_queue.bids.arn]
  }
}

resource "aws_iam_role_policy" "task_sqs" {
  name   = "${var.project}-task-sqs"
  role   = aws_iam_role.task.id
  policy = data.aws_iam_policy_document.task_sqs.json
}

output "bids_queue_url" {
  description = "FIFO queue the app produces bids to and consumes from."
  value       = aws_sqs_queue.bids.url
}
