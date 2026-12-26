variable "name" {
  description = "Name prefix, e.g. opendesk-production."
  type        = string
}

variable "domain" {
  description = "Hostname of the forwarding addresses, e.g. in.opendesk.sh. SES receives for it once its parent domain is a verified identity."
  type        = string
}

variable "rule_set_name" {
  type = string
}

variable "rule_name" {
  description = "Receipt rule. The caller names it, and the rule set, so its KMS key policy can name the rule's ARN."
  type        = string
}

variable "inbound_url" {
  description = "The API's inbound endpoint, e.g. https://api.opendesk.sh/v1/inbound/email."
  type        = string
}

variable "inbound_secret_arn" {
  description = "Secrets Manager ARN of INBOUND_SECRET, which signs every request to inbound_url."
  type        = string
}

variable "kms_key_arn" {
  description = "Encrypts the stored messages and the logs. Its policy must let SES use it for this rule, and CloudWatch Logs."
  type        = string
}

variable "retention_days" {
  description = "How long a message that was not delivered to the API is kept. Delivered ones are deleted at once."
  type        = number
  default     = 14
}

variable "log_retention_days" {
  type = number
}
