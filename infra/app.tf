# The API, the workers and the one-off database tasks: one image, in private subnets.
locals {
  image = "${aws_ecr_repository.app.repository_url}:${var.image_tag}"
  environment = merge({
    COOKIE_SECURE   = "true"
    TRUSTED_PROXIES = "2" # CloudFront and the load balancer
    LOCAL_LOGIN     = "on"
    AWS_REGION      = var.region
    S3_BUCKET       = aws_s3_bucket.files.id
    S3_KMS_KEY      = aws_kms_key.main.arn
    AUDIT_BUCKET    = aws_s3_bucket.audit.id
    EVENT_BUS       = aws_cloudwatch_event_bus.jobs.name
    JOB_DLQ_URL     = aws_sqs_queue.failed.url
  }, var.bedrock_model == "" ? {} : { BEDROCK_MODEL = var.bedrock_model, BEDROCK_REGION = var.region }, var.environment_variables)
  # Each task gets the secrets it needs and no others. Only the one-off tasks may change tables.
  app_secrets = merge({ DATABASE_URL = aws_secretsmanager_secret.url["app"].arn }, var.secret_arns)
  setup_secrets = {
    DATABASE_URL         = aws_secretsmanager_secret.url["app"].arn
    DATABASE_OWNER_URL   = aws_secretsmanager_secret.url["owner"].arn
    FIRST_ADMIN_PASSWORD = aws_secretsmanager_secret.password["first-admin"].arn
  }
  tasks = merge(
    { api = { command = null, environment = { WORKER = "off", CLAMAV_HOST = "127.0.0.1" }, memory = 6144 } },
    { for name, w in var.workers : name => { command = ["node", "scripts/worker.ts"], memory = 3072
    environment = merge({ JOB_KINDS = join(",", w.kinds) }, contains(keys(local.queues), name) ? { JOB_QUEUE_URL = aws_sqs_queue.jobs[name].url } : {}) } },
    { migrate = { command = ["node", "db/setup.ts", "--migrate"], environment = {}, memory = 3072 } },
    { setup = { command = ["node", "db/setup.ts"], environment = { FIRST_ADMIN_EMAIL = var.first_admin_email }, memory = 3072 } },
  )
  one_off = ["migrate", "setup"]
}

resource "aws_ecr_repository" "app" {
  name                 = local.name
  image_tag_mutability = "IMMUTABLE"
  image_scanning_configuration { scan_on_push = true }
  encryption_configuration {
    encryption_type = "KMS"
    kms_key         = aws_kms_key.main.arn
  }
}

resource "aws_ecs_cluster" "main" {
  name = local.name
  setting {
    name  = "containerInsights"
    value = "enabled"
  }
}

resource "aws_cloudwatch_log_group" "app" {
  name              = "/${local.name}/app"
  retention_in_days = var.log_days
  kms_key_id        = aws_kms_key.main.arn
}

data "aws_iam_policy_document" "assume" {
  for_each = toset(["ecs-tasks", "vpc-flow-logs"])
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["${each.key}.amazonaws.com"]
    }
    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = [data.aws_caller_identity.me.account_id]
    }
  }
}

# What AWS needs to start a task: its image, its log and its secrets. The one-off tasks have their own role, so that
# nothing that serves people can read the owner's password.
resource "aws_iam_role" "start" {
  for_each           = toset(["app", "setup"])
  name_prefix        = "${local.name}-start-${each.key}-"
  assume_role_policy = data.aws_iam_policy_document.assume["ecs-tasks"].json
}

resource "aws_iam_role_policy_attachment" "start" {
  for_each   = aws_iam_role.start
  role       = each.value.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy"
}

resource "aws_iam_role_policy" "start" {
  for_each = { app = local.app_secrets, setup = local.setup_secrets }
  role     = aws_iam_role.start[each.key].id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      { Effect = "Allow", Action = "secretsmanager:GetSecretValue", Resource = values(each.value) },
      { Effect = "Allow", Action = "kms:Decrypt", Resource = aws_kms_key.main.arn },
    ]
  })
}

# What each service itself may do, and no more: only the audit worker writes archives, only the AI worker calls a model.
locals {
  files = "${aws_s3_bucket.files.arn}/*"
  may = merge(
    { api = [{ Effect = "Allow", Action = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"], Resource = local.files }] },
    { for name, w in var.workers : name => [for a in [
      { when = contains(keys(local.queues), name), do = ["sqs:ReceiveMessage", "sqs:DeleteMessage"], on = [for n, q in aws_sqs_queue.jobs : q.arn if n == name] },
      { when = length(setintersection(w.kinds, ["INGEST_REFERENCE", "STORE_FILE"])) > 0, do = ["s3:GetObject", "s3:PutObject"], on = [local.files] },
      { when = contains(w.kinds, "EXPORT"), do = ["s3:PutObject"], on = [local.files] },
      { when = contains(w.kinds, "AUDIT"), do = ["s3:DeleteObject"], on = [local.files] },
      { when = contains(w.kinds, "AUDIT"), do = ["s3:GetObject", "s3:PutObject"], on = ["${aws_s3_bucket.audit.arn}/*"] },
      { when = contains(w.kinds, "AI_REQUEST") && length(var.bedrock_model_arns) > 0, do = ["bedrock:InvokeModel"], on = var.bedrock_model_arns },
    ] : { Effect = "Allow", Action = a.do, Resource = a.on } if a.when] },
  )
}

resource "aws_iam_role" "task" {
  for_each           = local.may
  name_prefix        = "${local.name}-${each.key}-"
  assume_role_policy = data.aws_iam_policy_document.assume["ecs-tasks"].json
}

resource "aws_iam_role_policy" "task" {
  for_each = local.may
  role     = aws_iam_role.task[each.key].id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = concat(each.value, [
      { Effect = "Allow", Action = ["events:PutEvents"], Resource = aws_cloudwatch_event_bus.jobs.arn },
      { Effect = "Allow", Action = ["sqs:SendMessage"], Resource = aws_sqs_queue.failed.arn },
      { Effect = "Allow", Action = ["kms:Decrypt", "kms:GenerateDataKey"], Resource = aws_kms_key.main.arn },
    ])
  })
}

resource "aws_ecs_task_definition" "task" {
  for_each                 = local.tasks
  family                   = "${local.name}-${each.key}"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = 1024
  memory                   = each.value.memory
  execution_role_arn       = aws_iam_role.start[contains(local.one_off, each.key) ? "setup" : "app"].arn
  task_role_arn            = contains(local.one_off, each.key) ? null : aws_iam_role.task[each.key].arn
  container_definitions = jsonencode(concat(
    [merge(
      {
        name             = "app"
        image            = local.image
        essential        = true
        environment      = [for k, v in merge(local.environment, each.value.environment) : { name = k, value = v }]
        secrets          = [for k, v in(contains(local.one_off, each.key) ? local.setup_secrets : local.app_secrets) : { name = k, valueFrom = v }]
        portMappings     = each.key == "api" ? [{ containerPort = 3000 }] : []
        stopTimeout      = 60 # a job in progress is finished first
        logConfiguration = { logDriver = "awslogs", options = { "awslogs-group" = aws_cloudwatch_log_group.app.name, "awslogs-region" = var.region, "awslogs-stream-prefix" = each.key } }
      },
      { for k, v in { command = each.value.command } : k => v if v != null },
    )],
    # The virus scanner sits beside the API. Without it uploads are refused and everything else works.
    [for image in(each.key == "api" ? [var.clamav_image] : []) : {
      name      = "clamav"
      image     = image
      essential = false
      memory    = 3072
      # A little more than MAX_UPLOAD_MB. What the scanner cannot look into is refused.
      environment      = [for k, v in { StreamMaxLength = "260M", MaxFileSize = "260M", MaxScanSize = "1000M", AlertExceedsMax = "yes" } : { name = "CLAMD_CONF_${k}", value = v }]
      logConfiguration = { logDriver = "awslogs", options = { "awslogs-group" = aws_cloudwatch_log_group.app.name, "awslogs-region" = var.region, "awslogs-stream-prefix" = "clamav" } }
    }],
  ))
}

# ---- Load balancer, reached only through CloudFront
resource "aws_lb" "main" {
  name                       = local.name
  internal                   = true
  subnets                    = aws_subnet.app[*].id
  security_groups            = [aws_security_group.lb.id]
  drop_invalid_header_fields = true
  enable_deletion_protection = true
  idle_timeout               = 120 # a large file is scanned before the answer
}

resource "aws_lb_target_group" "api" {
  name                 = local.name
  port                 = 3000
  protocol             = "HTTP"
  target_type          = "ip"
  vpc_id               = aws_vpc.main.id
  deregistration_delay = 30
  health_check { path = "/api/health" }
}

resource "aws_lb_listener" "https" {
  load_balancer_arn = aws_lb.main.arn
  port              = 443
  protocol          = "HTTPS"
  ssl_policy        = "ELBSecurityPolicy-TLS13-1-2-2021-06"
  certificate_arn   = var.certificate_arn
  default_action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.api.arn
  }
}

# ---- Services
resource "aws_ecs_service" "api" {
  name                              = "api"
  cluster                           = aws_ecs_cluster.main.id
  task_definition                   = aws_ecs_task_definition.task["api"].arn
  desired_count                     = 2
  launch_type                       = "FARGATE"
  health_check_grace_period_seconds = 120
  depends_on                        = [aws_lb_listener.https, aws_iam_role_policy.start, aws_secretsmanager_secret_version.url]
  network_configuration {
    subnets         = aws_subnet.app[*].id
    security_groups = [aws_security_group.app.id]
  }
  load_balancer {
    target_group_arn = aws_lb_target_group.api.arn
    container_name   = "app"
    container_port   = 3000
  }
  deployment_circuit_breaker {
    enable   = true
    rollback = true
  }
  lifecycle { ignore_changes = [desired_count] }
}

resource "aws_ecs_service" "worker" {
  for_each        = var.workers
  name            = each.key
  cluster         = aws_ecs_cluster.main.id
  task_definition = aws_ecs_task_definition.task[each.key].arn
  desired_count   = 1
  launch_type     = "FARGATE"
  depends_on      = [aws_iam_role_policy.start, aws_secretsmanager_secret_version.url]
  network_configuration {
    subnets         = aws_subnet.app[*].id
    security_groups = [aws_security_group.app.id]
  }
  deployment_circuit_breaker {
    enable   = true
    rollback = true
  }
  lifecycle { ignore_changes = [desired_count] }
}

resource "aws_appautoscaling_target" "api" {
  service_namespace  = "ecs"
  resource_id        = "service/${aws_ecs_cluster.main.name}/${aws_ecs_service.api.name}"
  scalable_dimension = "ecs:service:DesiredCount"
  min_capacity       = 2
  max_capacity       = 6
}

resource "aws_appautoscaling_policy" "api" {
  name               = "cpu"
  policy_type        = "TargetTrackingScaling"
  service_namespace  = aws_appautoscaling_target.api.service_namespace
  resource_id        = aws_appautoscaling_target.api.resource_id
  scalable_dimension = aws_appautoscaling_target.api.scalable_dimension
  target_tracking_scaling_policy_configuration {
    target_value = 60
    predefined_metric_specification { predefined_metric_type = "ECSServiceAverageCPUUtilization" }
  }
}
