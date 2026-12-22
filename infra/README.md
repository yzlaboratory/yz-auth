# yz-auth SES infrastructure

This root manages the SESv2 identity, configuration set, and custom MAIL FROM
attributes for yz-auth. DNS is managed by the sibling `dns/` root. The shared
`yz-auth-ses` IAM user and the host restic backups are managed outside this
root.

## State

The state bucket is created once by the sibling `bootstrap/` module:

```sh
cd bootstrap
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
# set the state bucket, DNS zone, and mail subdomain
```

AWS credentials use the standard provider chain.

## Plan and apply

```sh
terraform init -input=false -backend-config=backend.tfvars
terraform validate
terraform plan -var-file=terraform.tfvars -out=yz-auth.tfplan
terraform apply yz-auth.tfplan
```

## Verify

```sh
aws sesv2 get-email-identity \
  --email-identity "mail.$(terraform output -raw ses_from_address | cut -d@ -f2)" \
  --query '{
    Verification:VerificationStatus,
    Dkim:DkimAttributes.Status,
    MailFrom:MailFromAttributes.MailFromDomainStatus,
    Behavior:MailFromAttributes.BehaviorOnMxFailure
  }' \
  --output json
```

`MailFromDomainStatus` must be `SUCCESS` before relying on `REJECT_MESSAGE`.
The MX and SPF records that SES verifies are created by `dns/`.
