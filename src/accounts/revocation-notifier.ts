import { deriveTenantToken } from '../security/tenant-token.js'
import type { Tenant } from '../tenants/tenant-service.js'

export interface RevocationEvent {
  type: 'account.disabled' | 'password_reset'
  accountId: string
  email: string
}

export interface RevocationNotifierLike {
  notify(tenant: Tenant, event: RevocationEvent): Promise<void>
}

export class RevocationNotifier implements RevocationNotifierLike {
  constructor(private readonly masterToken: string | undefined) {}

  async notify(tenant: Tenant, event: RevocationEvent): Promise<void> {
    const webhookUrl = tenant.revocationWebhookUrl
    if (!webhookUrl || !this.masterToken) {
      return
    }

    let url: URL
    try {
      url = new URL(webhookUrl)
    } catch {
      console.error('revocation webhook URL is invalid for tenant', tenant.slug)
      return
    }
    const isLoopback = ['localhost', '127.0.0.1'].includes(url.hostname)
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopback)) {
      console.error('revocation webhook URL must use HTTPS for tenant', tenant.slug)
      return
    }

    const token = deriveTenantToken(this.masterToken, tenant.slug)
    const body = JSON.stringify({
      type: event.type,
      tenant: tenant.slug,
      accountId: event.accountId,
      email: event.email,
      occurredAt: new Date().toISOString(),
    })

    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const response = await fetch(url, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${token}`,
            'content-type': 'application/json',
            accept: 'application/json',
          },
          body,
          signal: AbortSignal.timeout(3000),
        })
        if (response.ok) {
          return
        }
        console.error('revocation webhook failed', response.status, tenant.slug)
      } catch (error) {
        console.error('revocation webhook request failed', tenant.slug, error)
      }
      if (attempt === 0) {
        await new Promise((resolve) => setTimeout(resolve, 500))
      }
    }
  }
}
