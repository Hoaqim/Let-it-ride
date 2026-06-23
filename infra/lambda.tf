data "archive_file" "house_bot" {
  type        = "zip"
  source_file = "${path.module}/../lambda/house-bot/index.js"
  output_path = "${path.module}/house-bot.zip"
}

data "aws_iam_policy_document" "house_bot_assume" {
  statement {
    actions = ["sts:AssumeRole"]

    principals {
      type        = "Service"
      identifiers = ["lambda.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "house_bot" {
  name               = "${var.project}-house-bot"
  assume_role_policy = data.aws_iam_policy_document.house_bot_assume.json
}

resource "aws_iam_role_policy_attachment" "house_bot_logs" {
  role       = aws_iam_role.house_bot.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"
}

data "aws_iam_policy_document" "house_bot_sqs" {
  statement {
    effect    = "Allow"
    actions   = ["sqs:SendMessage"]
    resources = [aws_sqs_queue.bids.arn]
  }
}

resource "aws_iam_role_policy" "house_bot_sqs" {
  name   = "${var.project}-house-bot-sqs"
  role   = aws_iam_role.house_bot.id
  policy = data.aws_iam_policy_document.house_bot_sqs.json
}

resource "aws_lambda_function" "house_bot" {
  function_name    = "${var.project}-house-bot"
  role             = aws_iam_role.house_bot.arn
  runtime          = "nodejs20.x"
  handler          = "index.handler"
  filename         = data.archive_file.house_bot.output_path
  source_code_hash = data.archive_file.house_bot.output_base64sha256
  timeout          = 5
  publish          = true

  environment {
    variables = {
      BID_QUEUE_URL = aws_sqs_queue.bids.url
      HOUSE_USER_ID = "house"
    }
  }
}

resource "aws_lambda_alias" "live" {
  name             = "live"
  function_name    = aws_lambda_function.house_bot.function_name
  function_version = aws_lambda_function.house_bot.version
}

data "aws_iam_policy_document" "task_invoke_bot" {
  statement {
    effect    = "Allow"
    actions   = ["lambda:InvokeFunction"]
    resources = [aws_lambda_alias.live.arn]
  }
}

resource "aws_iam_role_policy" "task_invoke_bot" {
  name   = "${var.project}-task-invoke-bot"
  role   = aws_iam_role.task.id
  policy = data.aws_iam_policy_document.task_invoke_bot.json
}

output "house_bot_alias_arn" {
  description = "Invoke this (the live alias) to summon the house bot."
  value       = aws_lambda_alias.live.arn
}
