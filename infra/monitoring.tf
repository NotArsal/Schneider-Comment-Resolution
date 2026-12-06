# Alarms (16.1). The app's own alerts are lines with [alert] in its log; those that matter most are also measured here.
resource "aws_sns_topic" "alarms" {
  name              = "${local.name}-alarms"
  kms_master_key_id = aws_kms_key.main.id
}

resource "aws_sns_topic_subscription" "alarms" {
  topic_arn = aws_sns_topic.alarms.arn
  protocol  = "email"
  endpoint  = var.alarm_email
}

resource "aws_cloudwatch_log_metric_filter" "alerts" {
  name           = "${local.name}-alerts"
  log_group_name = aws_cloudwatch_log_group.app.name
  pattern        = "\"[alert]\""
  metric_transformation {
    namespace = local.name
    name      = "Alerts"
    value     = "1"
  }
}

locals {
  lb = { LoadBalancer = aws_lb.main.arn_suffix }
  db = { DBInstanceIdentifier = aws_db_instance.main.identifier }
  alarms = merge({ for name, q in aws_sqs_queue.jobs :
    "jobs-late-${name}" => { namespace = "AWS/SQS", metric = "ApproximateAgeOfOldestMessage", statistic = "Maximum", dimensions = { QueueName = q.name }, above = 300, periods = 2 } }, {
    jobs-failed         = { namespace = "AWS/SQS", metric = "ApproximateNumberOfMessagesVisible", statistic = "Maximum", dimensions = { QueueName = aws_sqs_queue.failed.name }, above = 0, periods = 1 }
    app-alert           = { namespace = local.name, metric = "Alerts", statistic = "Sum", dimensions = {}, above = 0, periods = 1 }
    api-errors          = { namespace = "AWS/ApplicationELB", metric = "HTTPCode_Target_5XX_Count", statistic = "Sum", dimensions = local.lb, above = 3, periods = 2 }
    api-slow            = { namespace = "AWS/ApplicationELB", metric = "TargetResponseTime", statistic = "p95", dimensions = local.lb, above = 2, periods = 3 } # 16.2: p95 of 2 seconds
    api-unhealthy       = { namespace = "AWS/ApplicationELB", metric = "UnHealthyHostCount", statistic = "Maximum", dimensions = merge(local.lb, { TargetGroup = aws_lb_target_group.api.arn_suffix }), above = 0, periods = 3 }
    api-processor       = { namespace = "AWS/ECS", metric = "CPUUtilization", statistic = "Average", dimensions = { ClusterName = aws_ecs_cluster.main.name, ServiceName = "api" }, above = 85, periods = 3 }
    api-memory          = { namespace = "AWS/ECS", metric = "MemoryUtilization", statistic = "Average", dimensions = { ClusterName = aws_ecs_cluster.main.name, ServiceName = "api" }, above = 90, periods = 3 }
    database-processor  = { namespace = "AWS/RDS", metric = "CPUUtilization", statistic = "Average", dimensions = local.db, above = 85, periods = 3 }
    database-connection = { namespace = "AWS/RDS", metric = "DatabaseConnections", statistic = "Maximum", dimensions = local.db, above = 300, periods = 3 } # about 80% of the default limit of a db.t4g.medium
  })
}

resource "aws_cloudwatch_metric_alarm" "above" {
  for_each            = local.alarms
  alarm_name          = "${local.name}-${each.key}"
  namespace           = each.value.namespace
  metric_name         = each.value.metric
  dimensions          = each.value.dimensions
  statistic           = startswith(each.value.statistic, "p") ? null : each.value.statistic
  extended_statistic  = startswith(each.value.statistic, "p") ? each.value.statistic : null
  comparison_operator = "GreaterThanThreshold"
  threshold           = each.value.above
  period              = 300
  evaluation_periods  = each.value.periods
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.alarms.arn]
  ok_actions          = [aws_sns_topic.alarms.arn]
}

resource "aws_cloudwatch_metric_alarm" "database_space" {
  alarm_name          = "${local.name}-database-space"
  namespace           = "AWS/RDS"
  metric_name         = "FreeStorageSpace"
  dimensions          = local.db
  statistic           = "Minimum"
  comparison_operator = "LessThanThreshold"
  threshold           = 5 * 1024 * 1024 * 1024
  period              = 300
  evaluation_periods  = 1
  alarm_actions       = [aws_sns_topic.alarms.arn]
  ok_actions          = [aws_sns_topic.alarms.arn]
}

# ---- Availability seen from outside (16.2: 99.9%), through the public address. Its figures exist only in us-east-1.
resource "aws_route53_health_check" "outside" {
  type              = "HTTPS"
  fqdn              = var.domain
  port              = 443
  resource_path     = "/api/health"
  request_interval  = 30
  failure_threshold = 3
  measure_latency   = true
  tags              = { Name = local.name }
}

resource "aws_sns_topic" "outside" {
  provider = aws.edge
  name     = "${local.name}-outside"
}

resource "aws_sns_topic_subscription" "outside" {
  provider  = aws.edge
  topic_arn = aws_sns_topic.outside.arn
  protocol  = "email"
  endpoint  = var.alarm_email
}

resource "aws_cloudwatch_metric_alarm" "outside" {
  provider            = aws.edge
  alarm_name          = "${local.name}-unreachable"
  namespace           = "AWS/Route53"
  metric_name         = "HealthCheckStatus"
  dimensions          = { HealthCheckId = aws_route53_health_check.outside.id }
  statistic           = "Minimum"
  comparison_operator = "LessThanThreshold"
  threshold           = 1
  period              = 60
  evaluation_periods  = 2
  treat_missing_data  = "breaching"
  alarm_actions       = [aws_sns_topic.outside.arn]
  ok_actions          = [aws_sns_topic.outside.arn]
}
