variable "region" {
  description = "Where all project data lives. No default on purpose: it must be approved first (15.5)."
  type        = string
}

variable "environment" {
  type    = string
  default = "production"
  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{1,15}$", var.environment))
    error_message = "Lowercase letters, digits and hyphens."
  }
}

variable "domain" {
  description = "The address people use, for example comments.example.com. Point it at the output cloudfront_domain."
  type        = string
}

variable "certificate_arn" {
  description = "ACM certificate for the domain in the region, for the load balancer."
  type        = string
}

variable "edge_certificate_arn" {
  description = "ACM certificate for the domain in us-east-1, for CloudFront."
  type        = string
}

variable "image_tag" {
  description = "Tag of the app image in the repository this creates. A deployment sets it to the commit."
  type        = string
}

variable "clamav_image" {
  description = "The virus scanner. Copy it into your own registry if the network may not reach Docker Hub."
  type        = string
  default     = "clamav/clamav:1.5.5"
}

variable "first_admin_email" {
  description = "The first administrator of an empty database. No demo data is created."
  type        = string
}

variable "alarm_email" {
  description = "Who gets the alarms."
  type        = string
}

variable "environment_variables" {
  description = "Further settings for the app, as in .env.example: OIDC_ISSUER, OIDC_CLIENT_ID, AI_PROVIDER and so on. Never a secret."
  type        = map(string)
  default     = {}
}

variable "secret_arns" {
  description = "Further secrets for the app: name of the setting to the ARN of a Secrets Manager secret you made, for example OIDC_CLIENT_SECRET."
  type        = map(string)
  default     = {}
}

variable "workers" {
  description = "Background workers (15.3): the kinds of work each does (lib/jobs.ts) and how many there may be at most. AUDIT and EDMS work by the clock, the others from a queue. A test checks that every kind has its worker."
  type        = map(object({ kinds = list(string), max = number }))
  default = {
    ingestion = { kinds = ["INGEST_REFERENCE", "STORE_FILE", "EDMS"], max = 3 }
    ai        = { kinds = ["AI_REQUEST"], max = 6 }
    embedding = { kinds = ["EMBED_COMMENT", "EMBED_KNOWLEDGE"], max = 3 }
    audit     = { kinds = ["AUDIT"], max = 1 }
    export    = { kinds = ["EXPORT"], max = 2 }
  }
}

variable "bedrock_model" {
  description = "The Amazon Bedrock model or inference profile for drafts. Empty until one is approved (Appendix D): the offline assistant is used."
  type        = string
  default     = ""
}

variable "bedrock_model_arns" {
  description = "What the AI worker may call: the ARN of that model, and for an inference profile also those of the models behind it."
  type        = list(string)
  default     = []
}

variable "audit_lock_mode" {
  description = "Object Lock of the audit archive. COMPLIANCE cannot be shortened by anyone, not even the account's owner: choose it when the period is approved."
  type        = string
  default     = "GOVERNANCE"
}

variable "audit_lock_days" {
  description = "How long an archive of audit entries cannot be changed or removed. An initial value: the period is not approved yet (14.5, 21.2)."
  type        = number
  default     = 365
}

variable "db_instance_class" {
  type    = string
  default = "db.t4g.medium"
}

variable "backup_days" {
  description = "Days of point-in-time database backups. An initial value: retention and recovery targets are not approved yet (14.5, 16.4)."
  type        = number
  default     = 14
}

variable "log_days" {
  type    = number
  default = 90
}
