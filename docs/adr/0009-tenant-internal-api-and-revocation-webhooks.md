# ADR 0009 — Tenant-scoped internal API and revocation webhooks

- Status: Accepted
- Date: 2026-12-31

## Context

ADR 0004 keeps tenant/client administration in a VPS-only CLI and ADR 0001 centers yz-auth on OIDC. First-party apps such as gameday now want their own login and password-reset UI under their own domain while yz-auth remains the credential and account store. They also need a way to invalidate their local sessions when an account is disabled or its password is reset outside the app.

## Decision

- Expose `/internal/t/:slug/...` endpoints for first-party tenant backends: account invite/disable, credential authentication, password-reset request/validate/consume, and a per-tenant `revocation_webhook_url` configured with `tenants set-revocation-webhook`.
- Authenticate internal calls with the tenant-derived bearer token `HMAC-SHA256(INTERNAL_API_TOKEN, "internal-api:<slug>")`. The master token stays in yz-auth; each app receives only its tenant's derived token. `INTERNAL_API_TOKEN` is required in production.
- Internal routes are rate-limited by client IP (forwarded by the calling app in `x-yz-client-ip`), use timing-safe token comparison, and keep tenant lookup and request validation uniform.
- Password-reset emails accept an app-provided `resetUrlBase` (stored on the outbox row) so the reset link and password manager stay on the app domain; the app consumes the token through the internal API.
- On account disable and completed password reset yz-auth POSTs to the tenant's revocation webhook with the derived tenant token:
  ```json
  {"type":"account.disabled|password_reset","tenant":"gameday","accountId":"…","email":"…","occurredAt":"…"}
  ```
  Delivery is best-effort (two attempts, 3s timeout) and logged on failure; apps must treat it as idempotent and revoke local sessions/admin rows on receipt.

## Consequences

- Apps own their login/reset UX and local authorization (admin allowlist, sessions) while credentials stay centralized.
- A leaked app token is scoped to that tenant; rotating the master token rotates all derived tokens.
- Revocation propagation depends on the webhook being reachable; apps should also revoke sessions on their own removal/reset paths as a primary guarantee.
- Internal endpoints add surface area; they remain token-protected and should be reviewed alongside any new tenant integration.
