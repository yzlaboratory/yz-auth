import { createHmac, timingSafeEqual } from 'node:crypto'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { z } from 'zod'
import type { AppConfig } from '../config.js'
import type { TenantService } from '../tenants/tenant-service.js'
import { clientIp, sensitiveRateLimit } from '../web/rate-limit.js'
import type { AccountService } from './account-service.js'

interface TenantParams {
  slug: string
}

const inviteSchema = z.object({ email: z.email().max(254) })
const loginSchema = z.object({
  email: z.email().max(254),
  password: z.string().min(1).max(128),
})

export function deriveTenantToken(masterToken: string, slug: string): string {
  return createHmac('sha256', masterToken)
    .update(`internal-api:${slug}`)
    .digest('hex')
}

export function registerInternalRoutes(
  app: FastifyInstance,
  accounts: AccountService,
  tenants: TenantService,
  config: AppConfig,
): void {
  app.post<{ Params: TenantParams }>(
    '/internal/t/:slug/accounts',
    { config: { rateLimit: sensitiveRateLimit } },
    async (request, reply) => {
      const masterToken = config.internalApiToken
      if (!masterToken || !isAuthorized(request, masterToken, request.params.slug)) {
        return reply.code(401).send({ error: 'unauthorized' })
      }

      const tenant = await tenants.getTenant(request.params.slug)
      if (!tenant || tenant.status !== 'active') {
        return reply.code(404).send({ error: 'tenant_not_found' })
      }

      const parsed = inviteSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply.code(400).send({ error: 'invalid_request' })
      }

      await accounts.createInvitedAccount({
        tenant,
        email: parsed.data.email,
        ipAddress: clientIp(request),
      })
      return reply.code(201).send({ ok: true })
    },
  )

  app.post<{ Params: TenantParams }>(
    '/internal/t/:slug/accounts/disable',
    { config: { rateLimit: sensitiveRateLimit } },
    async (request, reply) => {
      const masterToken = config.internalApiToken
      if (!masterToken || !isAuthorized(request, masterToken, request.params.slug)) {
        return reply.code(401).send({ error: 'unauthorized' })
      }

      const tenant = await tenants.getTenant(request.params.slug)
      if (!tenant || tenant.status !== 'active') {
        return reply.code(404).send({ error: 'tenant_not_found' })
      }

      const parsed = inviteSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply.code(400).send({ error: 'invalid_request' })
      }

      await accounts.disableAccount({
        tenant,
        email: parsed.data.email,
        ipAddress: clientIp(request),
      })
      return reply.code(200).send({ ok: true })
    },
  )

  app.post<{ Params: TenantParams }>(
    '/internal/t/:slug/authenticate',
    { config: { rateLimit: sensitiveRateLimit } },
    async (request, reply) => {
      const masterToken = config.internalApiToken
      if (!masterToken || !isAuthorized(request, masterToken, request.params.slug)) {
        return reply.code(401).send({ error: 'unauthorized' })
      }

      const tenant = await tenants.getTenant(request.params.slug)
      if (!tenant || tenant.status !== 'active') {
        return reply.code(404).send({ error: 'tenant_not_found' })
      }

      const parsed = loginSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply.code(400).send({ error: 'invalid_request' })
      }

      const result = await accounts.authenticate({
        tenant,
        email: parsed.data.email,
        password: parsed.data.password,
        ipAddress: clientIp(request),
      })
      if (result.status === 'success') {
        return reply.code(200).send({
          ok: true,
          account: { id: result.account.id, email: result.account.email },
        })
      }
      if (result.status === 'unverified') {
        return reply.code(403).send({ error: 'unverified' })
      }
      return reply.code(401).send({ error: 'invalid_credentials' })
    },
  )
}

function isAuthorized(
  request: FastifyRequest,
  masterToken: string,
  slug: string,
): boolean {
  const header = request.headers.authorization ?? ''
  const expected = `Bearer ${deriveTenantToken(masterToken, slug)}`
  const providedBuffer = Buffer.from(header)
  const expectedBuffer = Buffer.from(expected)
  if (providedBuffer.length !== expectedBuffer.length) {
    return false
  }
  return timingSafeEqual(providedBuffer, expectedBuffer)
}
