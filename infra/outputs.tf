output "ses_configuration_set_name" {
  description = "SES configuration set for SendEmail requests."
  value       = aws_sesv2_configuration_set.transactional.configuration_set_name
}

output "ses_from_address" {
  description = "Shared yz-auth sender address."
  value       = local.from_address
}
