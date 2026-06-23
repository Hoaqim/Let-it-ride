variable "region" {
  description = "AWS region to deploy into."
  type        = string
  default     = "eu-central-1"
}

variable "project" {
  description = "Name prefix for all resources."
  type        = string
  default     = "letitride"
}

variable "container_port" {
  description = "Port the app listens on inside the container."
  type        = number
  default     = 8080
}

variable "image_tag" {
  description = "Immutable image tag to deploy (git commit sha). No default."
  type        = string
}

variable "gateway_count" {
  description = "Number of gateway tasks (WebSocket front-ends behind the ALB)."
  type        = number
  default     = 2
}

variable "house_bot" {
  description = "Enable the house bot on the processor: \"on\" rigs the auction, \"off\" is the honest control."
  type        = string
  default     = "off"
}

variable "github_repo" {
  description = "GitHub repo (owner/name) allowed to assume the deploy role via OIDC."
  type        = string
  default     = "Hoaqim/Let-it-ride"
}

variable "create_oidc_provider" {
  description = "Create the GitHub OIDC provider. false = reuse the one already in the account (one provider per URL per account)."
  type        = bool
  default     = false
}
