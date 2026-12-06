# Background work (13.1, 15.3): EventBridge routes each job to the SQS queue of the worker that does its kind.
# The jobs table stays the outbox and the record (lib/queue.ts); a message only says which row to look at.
locals {
  queues = { for name, w in var.workers : name => [for k in w.kinds : k if !contains(["AUDIT", "EDMS"], k)] if length(setsubtract(w.kinds, ["AUDIT", "EDMS"])) > 0 } # those two work by the clock
}

resource "aws_cloudwatch_event_bus" "jobs" {
  name = local.name
}

resource "aws_sqs_queue" "jobs" {
  for_each                   = local.queues
  name                       = "${local.name}-${each.key}"
  visibility_timeout_seconds = 900 # longer than the ten minutes after which a job counts as lost
  message_retention_seconds  = 1209600
  kms_master_key_id          = aws_kms_key.main.arn
  redrive_policy             = jsonencode({ deadLetterTargetArn = aws_sqs_queue.failed.arn, maxReceiveCount = 5 })
}

# Jobs that failed for good, and messages nobody could read. People look here; what to do is runbook 3.
resource "aws_sqs_queue" "failed" {
  name                      = "${local.name}-failed"
  message_retention_seconds = 1209600
  kms_master_key_id         = aws_kms_key.main.arn
}

resource "aws_cloudwatch_event_rule" "jobs" {
  for_each       = local.queues
  name           = each.key
  event_bus_name = aws_cloudwatch_event_bus.jobs.name
  event_pattern  = jsonencode({ source = ["ecp.jobs"], "detail-type" = each.value })
}

resource "aws_cloudwatch_event_target" "jobs" {
  for_each       = local.queues
  rule           = aws_cloudwatch_event_rule.jobs[each.key].name
  event_bus_name = aws_cloudwatch_event_bus.jobs.name
  arn            = aws_sqs_queue.jobs[each.key].arn
  dead_letter_config { arn = aws_sqs_queue.failed.arn }
}

data "aws_iam_policy_document" "queue" {
  for_each = merge({ for name, q in aws_sqs_queue.jobs : name => q.arn }, { failed = aws_sqs_queue.failed.arn })
  statement {
    actions   = ["sqs:SendMessage"]
    resources = [each.value]
    principals {
      type        = "Service"
      identifiers = ["events.amazonaws.com"]
    }
    condition {
      test     = "ArnLike"
      variable = "aws:SourceArn"
      values   = [for name, r in aws_cloudwatch_event_rule.jobs : r.arn if contains([name, "failed"], each.key)]
    }
  }
}

resource "aws_sqs_queue_policy" "queue" {
  for_each  = merge({ for name, q in aws_sqs_queue.jobs : name => q.url }, { failed = aws_sqs_queue.failed.url })
  queue_url = each.value
  policy    = data.aws_iam_policy_document.queue[each.key].json
}

# A worker more for about every ten waiting jobs.
resource "aws_appautoscaling_target" "worker" {
  for_each           = local.queues
  service_namespace  = "ecs"
  resource_id        = "service/${aws_ecs_cluster.main.name}/${aws_ecs_service.worker[each.key].name}"
  scalable_dimension = "ecs:service:DesiredCount"
  min_capacity       = 1
  max_capacity       = var.workers[each.key].max
}

resource "aws_appautoscaling_policy" "worker" {
  for_each           = local.queues
  name               = "waiting-jobs"
  policy_type        = "TargetTrackingScaling"
  service_namespace  = aws_appautoscaling_target.worker[each.key].service_namespace
  resource_id        = aws_appautoscaling_target.worker[each.key].resource_id
  scalable_dimension = aws_appautoscaling_target.worker[each.key].scalable_dimension
  target_tracking_scaling_policy_configuration {
    target_value = 10
    customized_metric_specification {
      metrics {
        id          = "waiting"
        return_data = false
        metric_stat {
          stat = "Average"
          metric {
            namespace   = "AWS/SQS"
            metric_name = "ApproximateNumberOfMessagesVisible"
            dimensions {
              name  = "QueueName"
              value = aws_sqs_queue.jobs[each.key].name
            }
          }
        }
      }
      metrics {
        id          = "running"
        return_data = false
        metric_stat {
          stat = "Average"
          metric {
            namespace   = "ECS/ContainerInsights"
            metric_name = "RunningTaskCount"
            dimensions {
              name  = "ClusterName"
              value = aws_ecs_cluster.main.name
            }
            dimensions {
              name  = "ServiceName"
              value = aws_ecs_service.worker[each.key].name
            }
          }
        }
      }
      metrics {
        id          = "each"
        expression  = "waiting / FILL(running, 1)"
        return_data = true
      }
    }
  }
}
