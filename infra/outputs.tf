output "cloudfront_domain" {
  description = "Point the domain here."
  value       = aws_cloudfront_distribution.main.domain_name
}

output "image_repository" { value = aws_ecr_repository.app.repository_url }
output "cluster" { value = aws_ecs_cluster.main.name }

output "task_network" {
  description = "For aws ecs run-task --network-configuration."
  value       = "awsvpcConfiguration={subnets=[${join(",", aws_subnet.app[*].id)}],securityGroups=[${aws_security_group.app.id}]}"
}

output "first_admin_password_secret" { value = aws_secretsmanager_secret.password["first-admin"].arn }

output "services" {
  description = "Every service, for aws ecs wait services-stable."
  value       = join(" ", concat(["api"], keys(var.workers)))
}
