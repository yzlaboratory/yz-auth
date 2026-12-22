variable "aws_region" {
  description = "AWS region for the SES identity."
  type        = string
  default     = "eu-central-1"
}

variable "dns_zone" {
  description = "Porkbun authoritative DNS zone without a trailing dot."
  type        = string
}

variable "mail_subdomain" {
  description = "Relative subdomain used by the SES sending identity."
  type        = string
  default     = "mail"
}

variable "dkim_hosted_zone" {
  description = "DKIM hosted zone reported by SES as DkimAttributes.SigningHostedZone."
  type        = string
  default     = "dkim.amazonses.com"
}

variable "dmarc_value" {
  description = "DMARC TXT value for the SES mail subdomain."
  type        = string
  default     = "v=DMARC1; p=quarantine"
}
