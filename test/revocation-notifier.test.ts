import assert from 'node:assert/strict'
import test from 'node:test'
import { RevocationNotifier } from '../src/accounts/revocation-notifier.js'
import { deriveTenantToken } from '../src/security/tenant-token.js'
import type { Tenant } from '../src/tenants/tenant-service.js'

const masterToken = '0123456789abcdef0123456789abcdef'

function tenant(overrides: Partial<Tenant> = {}): Tenant {
  return {
    id: 'tenant-1',
    slug: 'gameday',
    name: 'Gameday',
    status: 'active',
    signupEnabled: false,
    revocationWebhookUrl: 'https://svthalexweiler.de/api/auth/revocations',
    updatedAt: '',
    ...overrides,
  }
}

test('revocation notifier posts a signed tenant event', async () => {
  const requests: { url: string; init: RequestInit }[] = []
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    requests.push({ url: String(url), init: init ?? {} })
    return new Response('{}', { status: 200 })
  }) as typeof fetch

  try {
    await new RevocationNotifier(masterToken).notify(tenant(), {
      type: 'password_reset',
      accountId: 'account-1',
      email: 'person@example.com',
    })
    assert.equal(requests.length, 1)
    assert.equal(requests[0]!.url, 'https://svthalexweiler.de/api/auth/revocations')
    assert.equal(requests[0]!.init.method, 'POST')
    assert.equal(
      requests[0]!.init.headers instanceof Object && !Array.isArray(requests[0]!.init.headers)
        ? (requests[0]!.init.headers as Record<string, string>).authorization
        : undefined,
      `Bearer ${deriveTenantToken(masterToken, 'gameday')}`,
    )
    const body = JSON.parse(String(requests[0]!.init.body)) as { type: string; email: string }
    assert.equal(body.type, 'password_reset')
    assert.equal(body.email, 'person@example.com')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('revocation notifier skips tenants without a webhook or with non-https url', async () => {
  let calls = 0
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async () => {
    calls += 1
    return new Response('{}', { status: 200 })
  }) as typeof fetch
  try {
    const notifier = new RevocationNotifier(masterToken)
    await notifier.notify(tenant({ revocationWebhookUrl: null }), {
      type: 'account.disabled',
      accountId: 'a',
      email: 'a@example.com',
    })
    await notifier.notify(tenant({ revocationWebhookUrl: 'http://insecure.example/hook' }), {
      type: 'account.disabled',
      accountId: 'a',
      email: 'a@example.com',
    })
    assert.equal(calls, 0)
  } finally {
    globalThis.fetch = originalFetch
  }
})
