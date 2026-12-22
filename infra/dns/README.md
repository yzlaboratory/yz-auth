# yz-auth DNS

This root owns the yz-auth SES mail DNS records:

- three DKIM CNAMEs under `<mail_subdomain>.<dns_zone>`
- the `bounce.<mail_subdomain>` MAIL FROM MX and SPF records
- a DMARC TXT record at `_dmarc.<mail_subdomain>`

`yz-infra` owns the `auth.<dns_zone>` A/AAAA records. This root does not manage
the apex `_dmarc.<dns_zone>` record.

## Bootstrap the state bucket

The state bucket is created once by the sibling `infra/bootstrap` module:

```sh
cd ../bootstrap
cp terraform.tfvars.example terraform.tfvars
# set state_bucket_name
terraform init -input=false
terraform apply -var-file=terraform.tfvars
terraform output -raw state_bucket_name
```

## Configure

```sh
cp backend.tfvars.example backend.tfvars
cp terraform.tfvars.example terraform.tfvars
# set the bucket, DNS zone, and mail subdomain
```

Set `PORKBUN_API_KEY` and `PORKBUN_SECRET_KEY` in the environment. AWS uses the
standard provider chain.

## Import existing records

`imports.tf` brings the three existing DKIM CNAMEs under management. Keep the
import blocks until the first successful apply; they are harmless afterwards.

## Plan and apply

```sh
terraform init -input=false -backend-config=backend.tfvars
terraform validate
terraform plan -var-file=terraform.tfvars -out=dns.tfplan
terraform apply dns.tfplan
```

## MAIL FROM

This root creates the DNS records for `bounce.<mail_subdomain>`. SES only uses
that custom MAIL FROM domain after `aws_sesv2_email_identity_mail_from_attributes`
is applied from the parent `infra` root. Until then the records are inert and
SES keeps using its default MAIL FROM domain.
