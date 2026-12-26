# Mail for forwarding addresses (<token>@in.<domain>), received by SES:
#
#   SES receipt rule -> S3 (the message) -> SNS -> SQS -> Lambda -> POST /v1/inbound/email
#
# SES takes a message whatever its SPF, DKIM and DMARC results and reports them. Mail a
# customer's own provider forwards fails those checks by design, so a receiver that
# refuses on them loses it; the API decides instead (contracts/api.md, "Inbound email").
#
# The queue holds mail while the API is down: a message is tried for about 20 hours, then
# waits in the dead-letter queue (deploy/README.md, "Inbound mail"). The function is
# deploy/aws/inbound-email, deployed from here.
#
# The hostname's MX record is moved here by scripts/inbound-mx.sh, not by Terraform.
#
# One rule set is active per account and region, so this module owns SES receiving in it.

data "aws_caller_identity" "current" {}
data "aws_region" "current" {}

locals {
  account  = data.aws_caller_identity.current.account_id
  function = "${var.name}-inbound-email"
  rule_arn = "arn:aws:ses:${data.aws_region.current.region}:${local.account}:receipt-rule-set/${var.rule_set_name}:receipt-rule/${var.rule_name}"

  function_timeout = 120
}

# ── Messages ──────────────────────────────────────────────────────────────

resource "aws_s3_bucket" "this" {
  bucket        = "${var.name}-inbound-email-${local.account}"
  force_destroy = false
}

resource "aws_s3_bucket_public_access_block" "this" {
  bucket                  = aws_s3_bucket.this.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_ownership_controls" "this" {
  bucket = aws_s3_bucket.this.id
  rule {
    object_ownership = "BucketOwnerEnforced"
  }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "this" {
  bucket = aws_s3_bucket.this.id
  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm     = "aws:kms"
      kms_master_key_id = var.kms_key_arn
    }
    bucket_key_enabled = true
  }
}

# Not versioned: a delivered message is deleted, and has to be gone.
resource "aws_s3_bucket_lifecycle_configuration" "this" {
  bucket = aws_s3_bucket.this.id

  rule {
    id     = "expire"
    status = "Enabled"
    filter {}
    expiration {
      days = var.retention_days
    }
    abort_incomplete_multipart_upload {
      days_after_initiation = 1
    }
  }
}

data "aws_iam_policy_document" "bucket" {
  statement {
    sid       = "ReceiptRule"
    actions   = ["s3:PutObject"]
    resources = ["${aws_s3_bucket.this.arn}/*"]
    principals {
      type        = "Service"
      identifiers = ["ses.amazonaws.com"]
    }
    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = [local.account]
    }
    condition {
      test     = "StringEquals"
      variable = "aws:SourceArn"
      values   = [local.rule_arn]
    }
  }

  statement {
    sid       = "TLSOnly"
    effect    = "Deny"
    actions   = ["s3:*"]
    resources = [aws_s3_bucket.this.arn, "${aws_s3_bucket.this.arn}/*"]
    principals {
      type        = "*"
      identifiers = ["*"]
    }
    condition {
      test     = "Bool"
      variable = "aws:SecureTransport"
      values   = ["false"]
    }
  }
}

resource "aws_s3_bucket_policy" "this" {
  bucket = aws_s3_bucket.this.id
  policy = data.aws_iam_policy_document.bucket.json

  depends_on = [aws_s3_bucket_public_access_block.this]
}

# ── Notifications ─────────────────────────────────────────────────────────

# Carries each message's envelope, headers and verdicts, never its body, and stores nothing.
resource "aws_sns_topic" "this" {
  name = local.function
}

data "aws_iam_policy_document" "topic" {
  statement {
    sid       = "SES"
    actions   = ["sns:Publish"]
    resources = [aws_sns_topic.this.arn]
    principals {
      type        = "Service"
      identifiers = ["ses.amazonaws.com"]
    }
    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = [local.account]
    }
  }
}

resource "aws_sns_topic_policy" "this" {
  arn    = aws_sns_topic.this.arn
  policy = data.aws_iam_policy_document.topic.json
}

resource "aws_sqs_queue" "dead" {
  name                      = "${local.function}-dead"
  sqs_managed_sse_enabled   = true
  message_retention_seconds = var.retention_days * 86400
}

resource "aws_sqs_queue" "this" {
  name                      = local.function
  sqs_managed_sse_enabled   = true
  message_retention_seconds = 4 * 86400
  # Six times the function's timeout, as Lambda asks. A failed message is tried again
  # after this long: 100 tries are 20 hours.
  visibility_timeout_seconds = local.function_timeout * 6

  redrive_policy = jsonencode({
    deadLetterTargetArn = aws_sqs_queue.dead.arn
    maxReceiveCount     = 100
  })
}

data "aws_iam_policy_document" "queue" {
  statement {
    sid       = "Topic"
    actions   = ["sqs:SendMessage"]
    resources = [aws_sqs_queue.this.arn]
    principals {
      type        = "Service"
      identifiers = ["sns.amazonaws.com"]
    }
    condition {
      test     = "ArnEquals"
      variable = "aws:SourceArn"
      values   = [aws_sns_topic.this.arn]
    }
  }
}

resource "aws_sqs_queue_policy" "this" {
  queue_url = aws_sqs_queue.this.url
  policy    = data.aws_iam_policy_document.queue.json
}

resource "aws_sns_topic_subscription" "this" {
  topic_arn            = aws_sns_topic.this.arn
  protocol             = "sqs"
  endpoint             = aws_sqs_queue.this.arn
  raw_message_delivery = true

  depends_on = [aws_sqs_queue_policy.this]
}

# ── Function ──────────────────────────────────────────────────────────────

data "archive_file" "function" {
  type        = "zip"
  source_file = "${path.module}/../../../aws/inbound-email/index.mjs"
  output_path = "${path.root}/.terraform/inbound-email.zip"
}

resource "aws_cloudwatch_log_group" "this" {
  name              = "/aws/lambda/${local.function}"
  retention_in_days = var.log_retention_days
  kms_key_id        = var.kms_key_arn
}

data "aws_iam_policy_document" "assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["lambda.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "this" {
  name               = local.function
  assume_role_policy = data.aws_iam_policy_document.assume.json
}

data "aws_iam_policy_document" "function" {
  statement {
    sid       = "Messages"
    actions   = ["s3:GetObject", "s3:DeleteObject"]
    resources = ["${aws_s3_bucket.this.arn}/*"]
  }

  # Without it S3 answers "access denied", not "no such key", for a message already deleted.
  statement {
    sid       = "MessagesMissing"
    actions   = ["s3:ListBucket"]
    resources = [aws_s3_bucket.this.arn]
  }

  statement {
    sid       = "Queue"
    actions   = ["sqs:ReceiveMessage", "sqs:DeleteMessage", "sqs:GetQueueAttributes"]
    resources = [aws_sqs_queue.this.arn]
  }

  statement {
    sid       = "InboundSecret"
    actions   = ["secretsmanager:GetSecretValue"]
    resources = [var.inbound_secret_arn]
  }

  statement {
    sid       = "Key"
    actions   = ["kms:Decrypt"]
    resources = [var.kms_key_arn]
    condition {
      test     = "StringEquals"
      variable = "kms:ViaService"
      values   = [for s in ["s3", "secretsmanager"] : "${s}.${data.aws_region.current.region}.amazonaws.com"]
    }
  }

  statement {
    sid       = "Logs"
    actions   = ["logs:CreateLogStream", "logs:PutLogEvents"]
    resources = ["${aws_cloudwatch_log_group.this.arn}:*"]
  }
}

resource "aws_iam_role_policy" "this" {
  name   = "inbound-email"
  role   = aws_iam_role.this.id
  policy = data.aws_iam_policy_document.function.json
}

resource "aws_lambda_function" "this" {
  function_name    = local.function
  description      = "Posts mail SES received for ${var.domain} to the API"
  role             = aws_iam_role.this.arn
  filename         = data.archive_file.function.output_path
  source_code_hash = data.archive_file.function.output_base64sha256
  handler          = "index.handler"
  runtime          = "nodejs24.x"
  architectures    = ["arm64"]
  timeout          = local.function_timeout
  # A message is at most 40 MB and is held twice, once with its results on top.
  memory_size = 512

  environment {
    variables = {
      BUCKET             = aws_s3_bucket.this.id
      INBOUND_DOMAIN     = var.domain
      INBOUND_SECRET_ARN = var.inbound_secret_arn
      INBOUND_URL        = var.inbound_url
    }
  }

  depends_on = [aws_cloudwatch_log_group.this, aws_iam_role_policy.this]
}

resource "aws_lambda_event_source_mapping" "this" {
  event_source_arn = aws_sqs_queue.this.arn
  function_name    = aws_lambda_function.this.arn
  batch_size       = 1

  # A backlog after an outage reaches the API at a bounded rate.
  scaling_config {
    maximum_concurrency = 10
  }
}

# ── Receiving ─────────────────────────────────────────────────────────────

resource "aws_ses_receipt_rule_set" "this" {
  rule_set_name = var.rule_set_name
}

resource "aws_ses_receipt_rule" "this" {
  name          = var.rule_name
  rule_set_name = aws_ses_receipt_rule_set.this.rule_set_name
  recipients    = [var.domain]
  enabled       = true
  tls_policy    = "Optional"

  s3_action {
    position    = 1
    bucket_name = aws_s3_bucket.this.id
    topic_arn   = aws_sns_topic.this.arn
  }

  # SES writes a test object when the rule is made, and mail can arrive right after.
  depends_on = [
    aws_s3_bucket_policy.this,
    aws_s3_bucket_server_side_encryption_configuration.this,
    aws_sns_topic_policy.this,
    aws_sns_topic_subscription.this,
  ]
}

resource "aws_ses_active_receipt_rule_set" "this" {
  rule_set_name = aws_ses_receipt_rule_set.this.rule_set_name

  depends_on = [aws_ses_receipt_rule.this]
}
