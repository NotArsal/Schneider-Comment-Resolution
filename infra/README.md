# Infrastructure on AWS

Terraform for the proposal's deployment (15.3, Figures 7 and 8). **It has never been applied to a real AWS account.** It is checked with `terraform validate` and with `terraform test`, which plans and applies everything against a pretend AWS.

## What it makes

| Part | How |
|---|---|
| Edge | CloudFront with a web application firewall. The load balancer is private: only CloudFront reaches it |
| API | ECS Fargate in private subnets, 2 to 6 copies, each with ClamAV beside it |
| Workers | One ECS service for each: `ingestion` (also files and the EDMS), `ai`, `embedding`, `audit`, `export`. Same image, `node scripts/worker.ts`. All but `audit` grow with their queue |
| Queues | EventBridge bus, a rule and an encrypted SQS queue for each worker, one dead-letter queue with an alarm |
| Database | RDS PostgreSQL 17 with pgvector, two zones, encrypted, no way out to the internet, point-in-time backups |
| Files | S3 with versions, encrypted, private, encrypted connections only. What was removed stays in old versions for `backup_days` |
| Audit archive | A second bucket with Object Lock, written by the `audit` worker only |
| Language model | Amazon Bedrock through an endpoint inside the network, called by the `ai` worker only, and only when `bedrock_model` is set |
| Secrets | Secrets Manager. Passwords are made by Terraform and never written to its state. Only the one-off tasks can read the database owner's |
| Alarms | CloudWatch to email: the app's own alerts, errors, p95 over 2 seconds, unhealthy copies, processor, memory, database space and connections, jobs that wait or failed, and the public address seen from outside (Route 53) |

Each service has its own role with no more than it needs. Jobs are still rows in PostgreSQL, saved with the change that causes them (the outbox of 13.1); the queue only says which row to look at.

Uploads: CloudFront and the load balancer take 250 MB. The server gives one request five minutes, so that size needs a line of about 7 Mbit/s or more.

## To decide first

- The region and the data-residency policy (15.5). `region` has no default on purpose.
- Backup retention and the recovery targets (14.5, 16.4). `backup_days = 14` is only a start.
- Which language model, if any: `bedrock_model` and `bedrock_model_arns`. Without one, the offline assistant is used.
- How long audit archives are locked (21.2), and `audit_lock_mode = "COMPLIANCE"` when that is approved. It can never be shortened then.
- The EDMS (`EDMS_URL` and so on in `environment_variables`, its token in `secret_arns`) and account provisioning (`SCIM_TOKEN` in `secret_arns`).

## First time

1. Make an S3 bucket for the state (versions on), and two ACM certificates for the domain: one in the region, one in us-east-1.
2. Write `production.auto.tfvars` (never committed) with the variables of [variables.tf](variables.tf) and `backend.hcl` with `bucket`, `key`, `region` and `use_lockfile = true`.

   ```powershell
   terraform init -backend-config=backend.hcl
   ```

3. Make the image repository, then push the first image to it. The tag is the commit.

   ```powershell
   terraform apply -target=aws_ecr_repository.app
   ```

4. Make the rest, then create the tables. No demo data is made, only the first administrator. Stop at any error and look at the log group `/ecp-production/app`.

   ```powershell
   terraform apply
   ```

   ```powershell
   aws ecs run-task --cluster (terraform output -raw cluster) --launch-type FARGATE --task-definition ecp-production-setup --network-configuration (terraform output -raw task_network)
   ```

5. Point the domain at `terraform output cloudfront_domain`, read the first administrator's password from the secret `terraform output first_admin_password_secret`, sign in and change it. Then add a customer, a platform administrator and the project managers under "Users and access".

## Later releases

`.github/workflows/deploy.yml`, started by hand. It needs a GitHub environment `production` with required reviewers, and these variables there: `AWS_REGION`, `AWS_DEPLOY_ROLE` (a role GitHub may take by OpenID Connect), `ECR_REPOSITORY`, `TFVARS` and `TF_BACKEND` (the contents of the two files). It builds the image, applies migrations, then replaces the services. ECS goes back by itself when the new version does not become healthy. Migrations only add, so the version before keeps working.

## Check

```powershell
terraform fmt -check -recursive
```

```powershell
terraform test
```
