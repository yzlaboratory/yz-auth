import assert from 'node:assert/strict'
import test from 'node:test'
import type { FastifyRequest } from 'fastify'
import { sensitiveRateLimitKey } from '../src/web/rate-limit.js'

test('sensitive throttles key by source IP and separate tenant accounts', () => {
  const first = sensitiveRateLimitKey(request('198.51.100.1', 'acme'))
  const rotatedEmail = sensitiveRateLimitKey(request('198.51.100.1', 'acme'))
  const otherClient = sensitiveRateLimitKey(request('203.0.113.2', 'acme'))
  const otherTenant = sensitiveRateLimitKey(request('198.51.100.1', 'other'))

  assert.equal(first, rotatedEmail)
  assert.notEqual(first, otherClient)
  assert.notEqual(first, otherTenant)
})

function request(ip: string, slug: string): FastifyRequest {
  return {
    ip,
    headers: {},
    params: { slug },
    body: { email: 'person@example.com' },
    routeOptions: { url: '/t/:slug/interaction/:uid/login' },
  } as unknown as FastifyRequest
}
