# The proposal's deployment (15.3, Figure 7) on AWS. See README.md for what to decide first and how to apply it.
terraform {
  required_version = ">= 1.11" # write-only arguments: no password is ever in the state
  required_providers {
    aws    = { source = "hashicorp/aws", version = "~> 6.74" }
    random = { source = "hashicorp/random", version = "~> 3.7" }
  }
  backend "s3" {} # bucket, key and region: terraform init -backend-config=...
}

provider "aws" {
  region = var.region
  default_tags { tags = { Application = "engineering-comment-platform", Environment = var.environment } }
}

# CloudFront's firewall can only live here. No project data does.
provider "aws" {
  alias  = "edge"
  region = "us-east-1"
  default_tags { tags = { Application = "engineering-comment-platform", Environment = var.environment } }
}

data "aws_caller_identity" "me" {}
data "aws_availability_zones" "here" { state = "available" }

locals {
  name = "ecp-${var.environment}"
  azs  = slice(data.aws_availability_zones.here.names, 0, 2)
}
