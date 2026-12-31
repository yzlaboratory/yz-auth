import assert from 'node:assert/strict'
import test from 'node:test'
import rateLimit from '@fastify/rate-limit'
import Fastify from 'fastify'
import { registerInternalRoutes } from '../src/accounts/internal-routes.js'
import { deriveTenantToken } from '../src/security/tenant-token.js'
import type { AccountService } from '../src/accounts/account-service.js'
import type { AppConfig } from '../src/config.js'
import type { TenantService } from '../src/tenants/tenant-service.js'

const masterToken = '0123456789abcdef0123456789abcdef'

const config = {
  internalApiToken: masterToken,
} as AppConfig

function fakeTenants(): TenantService {
  return {
    getTenant: async (slug: string) => slug === 'gameday'
      ? {
          id: 'tenant-1',
          slug: 'gameday',
          name: 'Gameday',
          status: 'active',
          signupEnabled: false,
          updatedAt: '',
        }
      : null,
  } as unknown as TenantService
}

function fakeAccounts(calls: Record<string, unknown>[]): AccountService {
  return {
    createInvitedAccount: async (input: unknown) => {
      calls.push({ method: 'invite', input })
      return true
    },
    disableAccount: async (input: unknown) => {
      calls.push({ method: 'disable', input })
      return true
    },
    authenticate: async (input: unknown) => {
      calls.push({ method: 'authenticate', input })
      return { status: 'invalid' }
    },
  } as unknown as AccountService
}

async function buildServer() {
  const calls: Record<string, unknown>[] = []
  const server = Fastify()
  await server.register(rateLimit, { max: 200, timeWindow: '1 minute' })
  registerInternalRoutes(server, fakeAccounts(calls), fakeTenants(), config)
  return { server, calls }
}

test('internal routes require a token scoped to the tenant', async () => {
  const { server, calls } = await buildServer()
  const gamedayToken = deriveTenantToken(masterToken, 'gameday')
  const response = await server.inject({
    method: 'POST',
    url: '/internal/t/gameday/authenticate',
    headers: { authorization: `Bearer ${gamedayToken}` },
    payload: { email: 'admin@example.org', password: 'secret' },
  })
  assert.equal(response.statusCode, 401)

  const unauthorized = await server.inject({
    method: 'POST',
    url: '/internal/t/gameday/accounts',
    headers: { authorization: `Bearer ${masterToken}` },
    payload: { email: 'new@example.org' },
  })
  assert.equal(unauthorized.statusCode, 401)
  assert.equal(calls.length, 1)
  await server.close()
})

test('a tenant token cannot act on another tenant', async () => {
  const { server } = await buildServer()
  const gamedayToken = deriveTenantToken(masterToken, 'gameday')
  const response = await server.inject({
    method: 'POST',
    url: '/internal/t/other/accounts',
    headers: { authorization: `Bearer ${gamedayToken}` },
    payload: { email: 'new@example.org' },
  })
  assert.equal(response.statusCode, 401)
  await server.close()
})

test('internal routes forward client IP and enforce rate limits', async () => {
  const { server, calls } = await buildServer()
  const token = deriveTenantToken(masterToken, 'gameday')
  const request = (ip: string, email: string) => server.inject({
    method: 'POST',
    url: '/internal/t/gameday/authenticate',
    remoteAddress: '10.0.0.1',
    headers: {
      authorization: `Bearer ${token}`,
      'x-yz-client-ip': ip,
    },
    payload: { email, password: 'secret' },
  })

  for (let attempt = 0; attempt < 10; attempt += 1) {
    assert.equal((await request('198.51.100.10', `user${attempt}@example.org`)).statusCode, 401)
  }
  const limited = await request('198.51.100.10', 'another@example.org')
  assert.equal(limited.statusCode, 429)

  const otherClient = await request('198.51.100.11', 'another@example.org')
  assert.equal(otherClient.statusCode, 401)
  assert.ok(calls.every((entry) => (entry.input as { ipAddress?: string }).ipAddress === '198.51.100.10' || (entry.input as { ipAddress?: string }).ipAddress === '198.51.100.11'))
  await server.close()
})

test('internal routes provision and disable accounts with the tenant token', async () => {
  const { server, calls } = await buildServer()
  const token = deriveTenantToken(masterToken, 'gameday')
  const headers = {
    authorization: `Bearer ${token}`,
    'x-yz-client-ip': '198.51.100.20',
  }

  const invited = await server.inject({
    method: 'POST',
    url: '/internal/t/gameday/accounts',
    headers,
    payload: { email: 'new@example.org' },
  })
  assert.equal(invited.statusCode, 201)

  const invalid = await server.inject({
    method: 'POST',
    url: '/internal/t/gameday/accounts',
    headers,
    payload: { email: 'not-an-email' },
  })
  assert.equal(invalid.statusCode, 400)

  const disabled = await server.inject({
    method: 'POST',
    url: '/internal/t/gameday/accounts/disable',
    headers,
    payload: { email: 'new@example.org' },
  })
  assert.equal(disabled.statusCode, 200)
  assert.deepEqual(calls.map((entry) => entry.method), ['invite', 'disable'])
  assert.ok(calls.every((entry) => (entry.input as { ipAddress?: string }).ipAddress === '198.51.100.20'))
  await server.close()
})

test('unauthenticated callers cannot bypass internal rate limits with a spoofed client IP', async () => {
  const { server } = await buildServer()
  const request = (ip: string) => server.inject({
    method: 'POST',
    url: '/internal/t/gameday/authenticate',
    remoteAddress: '10.0.0.1',
    headers: {
      authorization: 'Bearer invalid-token',
      'x-yz-client-ip': ip,
    },
    payload: { email: 'user@example.org', password: 'secret' },
  })

  for (let attempt = 0; attempt < 10; attempt += 1) {
    assert.equal((await request(`198.51.100.${attempt + 1}`)).statusCode, 401)
  }
  assert.equal((await request('198.51.100.200')).statusCode, 429)
  await server.close()
})
