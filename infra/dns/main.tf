data "aws_sesv2_email_identity" "sender" {
  email_identity = "${var.mail_subdomain}.${var.dns_zone}"
}

resource "porkbun_dns_record" "ses_dkim" {
  for_each = toset(data.aws_sesv2_email_identity.sender.dkim_signing_attributes[0].tokens)

  domain    = var.dns_zone
  subdomain = "${each.value}._domainkey.${var.mail_subdomain}"
  type      = "CNAME"
  content   = "${each.value}.${var.dkim_hosted_zone}"
  ttl       = 600
}

resource "porkbun_dns_record" "ses_mail_from_mx" {
  domain    = var.dns_zone
  subdomain = "bounce.${var.mail_subdomain}"
  type      = "MX"
  content   = "feedback-smtp.${var.aws_region}.amazonses.com"
  priority  = 10
  ttl       = 600
}

resource "porkbun_dns_record" "ses_mail_from_spf" {
  domain    = var.dns_zone
  subdomain = "bounce.${var.mail_subdomain}"
  type      = "TXT"
  content   = "v=spf1 include:amazonses.com ~all"
  ttl       = 600
}

resource "porkbun_dns_record" "from_domain_spf" {
  domain    = var.dns_zone
  subdomain = var.mail_subdomain
  type      = "TXT"
  content   = "v=spf1 include:amazonses.com ~all"
  ttl       = 600
}

resource "porkbun_dns_record" "dmarc" {
  domain    = var.dns_zone
  subdomain = "_dmarc.${var.mail_subdomain}"
  type      = "TXT"
  content   = var.dmarc_value
  ttl       = 600
}
