# Plans everything against a pretend AWS: terraform test. No account is needed and nothing is created.
mock_provider "aws" {
  mock_data "aws_availability_zones" {
    defaults = { names = ["x-1a", "x-1b", "x-1c"] }
  }
  mock_data "aws_iam_policy_document" {
    defaults = { json = "{\"Version\":\"2012-10-17\",\"Statement\":[]}" }
  }
  mock_resource "aws_iam_role" {
    defaults = { arn = "arn:aws:iam::123456789012:role/x" }
  }
  mock_resource "aws_kms_key" {
    defaults = { arn = "arn:aws:kms:eu-west-1:123456789012:key/x" }
  }
  mock_resource "aws_lb" {
    defaults = { arn = "arn:aws:elasticloadbalancing:eu-west-1:123456789012:loadbalancer/app/x/1" }
  }
  mock_resource "aws_lb_target_group" {
    defaults = { arn = "arn:aws:elasticloadbalancing:eu-west-1:123456789012:targetgroup/x/1" }
  }
  mock_resource "aws_sns_topic" {
    defaults = { arn = "arn:aws:sns:eu-west-1:123456789012:x" }
  }
  mock_resource "aws_sqs_queue" {
    defaults = { arn = "arn:aws:sqs:eu-west-1:123456789012:x", url = "https://sqs.eu-west-1.amazonaws.com/123456789012/x" }
  }
  mock_resource "aws_cloudwatch_event_bus" {
    defaults = { arn = "arn:aws:events:eu-west-1:123456789012:event-bus/x" }
  }
  mock_resource "aws_cloudwatch_event_rule" {
    defaults = { arn = "arn:aws:events:eu-west-1:123456789012:rule/x/y" }
  }
  mock_resource "aws_cloudwatch_log_group" {
    defaults = { arn = "arn:aws:logs:eu-west-1:123456789012:log-group:x" }
  }
}

mock_provider "aws" {
  alias = "edge"
  mock_resource "aws_wafv2_web_acl" {
    defaults = { arn = "arn:aws:wafv2:us-east-1:123456789012:global/webacl/x/1" }
  }
  mock_resource "aws_sns_topic" {
    defaults = { arn = "arn:aws:sns:us-east-1:123456789012:x" }
  }
}

variables {
  region               = "eu-west-1"
  domain               = "comments.example.com"
  certificate_arn      = "arn:aws:acm:eu-west-1:123456789012:certificate/x"
  edge_certificate_arn = "arn:aws:acm:us-east-1:123456789012:certificate/x"
  image_tag            = "test"
  first_admin_email    = "admin@example.com"
  alarm_email          = "alarms@example.com"
  bedrock_model        = "example.model"
  bedrock_model_arns   = ["arn:aws:bedrock:eu-west-1::foundation-model/example.model"]
}

override_resource {
  target = aws_s3_bucket.files
  values = { arn = "arn:aws:s3:::files" }
}

override_resource {
  target = aws_s3_bucket.audit
  values = { arn = "arn:aws:s3:::audit" }
}

run "apply" {
  command = apply # against the pretend AWS, so that the values known only afterwards are checked too

  assert {
    condition     = !aws_db_instance.main.publicly_accessible && aws_db_instance.main.storage_encrypted && aws_db_instance.main.deletion_protection
    error_message = "The database must be private, encrypted and protected."
  }
  assert {
    condition     = aws_lb.main.internal
    error_message = "Only CloudFront may reach the load balancer."
  }
  assert {
    condition     = aws_vpc_security_group_ingress_rule.db_from_app.cidr_ipv4 == null
    error_message = "Only the app may reach the database."
  }
  assert {
    condition     = !contains(keys(local.app_secrets), "DATABASE_OWNER_URL")
    error_message = "Nothing that serves people may get the owner's address."
  }
  assert {
    condition     = length(aws_s3_bucket_public_access_block.main) == 2 && alltrue([for b in aws_s3_bucket_public_access_block.main : b.block_public_policy && b.restrict_public_buckets])
    error_message = "The file store and the audit archive must be private."
  }
  assert {
    condition     = aws_s3_bucket.audit.object_lock_enabled && aws_s3_bucket_object_lock_configuration.audit.rule[0].default_retention[0].days >= 365
    error_message = "The audit archive must refuse changes."
  }
  assert {
    condition     = alltrue([for name, s in local.may : name == "audit" || !strcontains(jsonencode(s), aws_s3_bucket.audit.arn)])
    error_message = "Only the audit worker may write archives."
  }
  assert {
    condition     = alltrue([for name, s in local.may : name == "ai" || !strcontains(jsonencode(s), "bedrock")]) && strcontains(jsonencode(local.may["ai"]), "bedrock:InvokeModel")
    error_message = "Only the AI worker may call a model."
  }
  assert {
    condition     = alltrue([for q in aws_sqs_queue.jobs : q.visibility_timeout_seconds >= 900 && strcontains(q.redrive_policy, "deadLetterTargetArn") && q.kms_master_key_id != null])
    error_message = "A queue must hide a message longer than a job runs, be encrypted, and have dead letters."
  }
  assert {
    condition     = toset(flatten([for r in aws_cloudwatch_event_rule.jobs : jsondecode(r.event_pattern)["detail-type"]])) == toset(["INGEST_REFERENCE", "STORE_FILE", "AI_REQUEST", "EMBED_COMMENT", "EMBED_KNOWLEDGE", "EXPORT"])
    error_message = "Every kind of job needs a rule that brings it to a queue."
  }
  assert {
    condition     = strcontains(aws_ecs_task_definition.task["ai"].container_definitions, "JOB_QUEUE_URL") && !strcontains(aws_ecs_task_definition.task["audit"].container_definitions, "JOB_QUEUE_URL") && strcontains(aws_ecs_task_definition.task["api"].container_definitions, "EVENT_BUS")
    error_message = "Workers read their queue; the audit worker has none; the API publishes."
  }
  assert {
    condition     = strcontains(aws_ecs_task_definition.task["api"].container_definitions, "CLAMD_CONF_MaxFileSize")
    error_message = "The scanner must take files as large as the app does."
  }
  assert {
    condition     = aws_route53_health_check.outside.resource_path == "/api/health"
    error_message = "Availability must be seen from outside."
  }
  assert {
    condition = alltrue([for name, t in aws_ecs_task_definition.task : contains(["migrate", "setup"], name) ||
    !strcontains(t.container_definitions, "DATABASE_OWNER_URL")])
    error_message = "Only the one-off tasks may change tables."
  }
  assert {
    condition     = jsondecode(aws_ecs_task_definition.task["embedding"].container_definitions)[0].command == ["node", "scripts/worker.ts"] && length(jsondecode(aws_ecs_task_definition.task["api"].container_definitions)) == 2
    error_message = "The workers run the worker, and the API has its virus scanner."
  }
  assert {
    condition     = toset(keys(aws_ecs_service.worker)) == toset(["ingestion", "ai", "embedding", "audit", "export"])
    error_message = "Each kind of job needs its worker."
  }
}
