import assert from 'node:assert/strict'
import test from 'node:test'
import formbody from '@fastify/formbody'
import rateLimit from '@fastify/rate-limit'
import Fastify from 'fastify'
import { sensitiveRateLimitKey } from '../src/web/rate-limit.js'

test('the account throttle keys by source IP regardless of the submitted email', async () => {
  const server = Fastify()
  await server.register(formbody)
  await server.register(rateLimit, { hook: 'preHandler' })
  server.post('/login', {
    config: {
      rateLimit: {
        max: 1,
        timeWindow: '1 minute',
        keyGenerator: sensitiveRateLimitKey,
      },
    },
  }, async () => ({ accepted: true }))

  const first = await submit(server, '198.51.100.1', 'first@example.com')
  const rotatedEmail = await submit(server, '198.51.100.1', 'second@example.com')
  const rotatedIp = await submit(server, '203.0.113.2', 'first@example.com')

  assert.equal(first.statusCode, 200)
  assert.equal(rotatedEmail.statusCode, 429)
  assert.equal(rotatedIp.statusCode, 200)
  await server.close()
})

function submit(
  server: ReturnType<typeof Fastify>,
  remoteAddress: string,
  email: string,
) {
  return server.inject({
    method: 'POST',
    url: '/login',
    remoteAddress,
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    payload: new URLSearchParams({ email }).toString(),
  })
}
