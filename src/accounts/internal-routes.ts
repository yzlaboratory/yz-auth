import { createHmac, timingSafeEqual } from 'node:crypto'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'
import type { AppConfig } from '../config.js'
import type { Tenant, TenantService } from '../tenants/tenant-service.js'
import { clientIp, sensitiveRateLimit } from '../web/rate-limit.js'
import type { AccountService } from './account-service.js'

interface TenantParams {
  slug: string
}

const actionUrlSchema = z
  .string()
  .url()
  .max(500)
  .refine((value) => {
    const url = new URL(value)
    return url.protocol === 'https:' || url.protocol === 'http:'
  })
  .optional()
const inviteSchema = z.object({
  email: z.email().max(254),
  resetUrlBase: actionUrlSchema,
})
const loginSchema = z.object({
  email: z.email().max(254),
  password: z.string().min(1).max(128),
})
const resetRequestSchema = z.object({
  email: z.email().max(254),
  resetUrlBase: actionUrlSchema,
})
const resetValidateSchema = z.object({ token: z.string().min(32).max(200) })
const resetConsumeSchema = z.object({
  token: z.string().min(32).max(200),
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
  const rateLimit = {
    max: sensitiveRateLimit.max,
    timeWindow: sensitiveRateLimit.timeWindow,
    keyGenerator: (request: FastifyRequest) =>
      internalRateLimitKey(request, config.internalApiToken),
  }

  app.post<{ Params: TenantParams }>(
    '/internal/t/:slug/accounts',
    { config: { rateLimit } },
    async (request, reply) => {
      const tenant = await authorizeTenant(request, reply, tenants, config.internalApiToken)
      if (!tenant) return reply
      const body = parseBody(inviteSchema, request, reply)
      if (!body) return reply

      await accounts.createInvitedAccount({
        tenant,
        email: body.email,
        ipAddress: clientIp(request),
        resetUrlBase: body.resetUrlBase ?? null,
      })
      return reply.code(201).send({ ok: true })
    },
  )

  app.post<{ Params: TenantParams }>(
    '/internal/t/:slug/accounts/disable',
    { config: { rateLimit } },
    async (request, reply) => {
      const tenant = await authorizeTenant(request, reply, tenants, config.internalApiToken)
      if (!tenant) return reply
      const body = parseBody(inviteSchema, request, reply)
      if (!body) return reply

      await accounts.disableAccount({
        tenant,
        email: body.email,
        ipAddress: clientIp(request),
      })
      return reply.code(200).send({ ok: true })
    },
  )

  app.post<{ Params: TenantParams }>(
    '/internal/t/:slug/password-reset',
    { config: { rateLimit } },
    async (request, reply) => {
      const tenant = await authorizeTenant(request, reply, tenants, config.internalApiToken)
      if (!tenant) return reply
      const body = parseBody(resetRequestSchema, request, reply)
      if (!body) return reply

      await accounts.requestPasswordReset({
        tenant,
        email: body.email,
        ipAddress: clientIp(request),
        resetUrlBase: body.resetUrlBase ?? null,
      })
      return reply.code(200).send({ ok: true })
    },
  )

  app.post<{ Params: TenantParams }>(
    '/internal/t/:slug/password-reset/validate',
    { config: { rateLimit } },
    async (request, reply) => {
      const tenant = await authorizeTenant(request, reply, tenants, config.internalApiToken)
      if (!tenant) return reply
      const body = parseBody(resetValidateSchema, request, reply)
      if (!body) return reply

      const valid = await accounts.isPasswordResetTokenValid(tenant, body.token)
      return reply.code(200).send({ valid })
    },
  )

  app.post<{ Params: TenantParams }>(
    '/internal/t/:slug/password-reset/consume',
    { config: { rateLimit } },
    async (request, reply) => {
      const tenant = await authorizeTenant(request, reply, tenants, config.internalApiToken)
      if (!tenant) return reply
      const body = parseBody(resetConsumeSchema, request, reply)
      if (!body) return reply

      try {
        const reset = await accounts.resetPassword({
          tenant,
          token: body.token,
          password: body.password,
          ipAddress: clientIp(request),
        })
        if (!reset) {
          return reply.code(400).send({ error: 'invalid_token' })
        }
        return reply.code(200).send({ ok: true })
      } catch (error) {
        if (error instanceof z.ZodError) {
          return reply.code(400).send({ error: 'password_policy' })
        }
        throw error
      }
    },
  )

  app.post<{ Params: TenantParams }>(
    '/internal/t/:slug/authenticate',
    { config: { rateLimit } },
    async (request, reply) => {
      const tenant = await authorizeTenant(request, reply, tenants, config.internalApiToken)
      if (!tenant) return reply
      const body = parseBody(loginSchema, request, reply)
      if (!body) return reply

      const result = await accounts.authenticate({
        tenant,
        email: body.email,
        password: body.password,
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

async function authorizeTenant(
  request: FastifyRequest,
  reply: FastifyReply,
  tenants: TenantService,
  masterToken: string | undefined,
): Promise<Tenant | null> {
  const { slug } = request.params as TenantParams
  if (!masterToken || !isAuthorized(request, masterToken, slug)) {
    reply.code(401).send({ error: 'unauthorized' })
    return null
  }

  const tenant = await tenants.getTenant(slug)
  if (tenant?.status !== 'active') {
    reply.code(404).send({ error: 'tenant_not_found' })
    return null
  }

  return tenant
}

function parseBody<T>(
  schema: z.ZodType<T>,
  request: FastifyRequest,
  reply: FastifyReply,
): T | null {
  const parsed = schema.safeParse(request.body)
  if (!parsed.success) {
    reply.code(400).send({ error: 'invalid_request' })
    return null
  }

  return parsed.data
}

function internalRateLimitKey(
  request: FastifyRequest,
  masterToken: string | undefined,
): string {
  const parameters = request.params as { slug?: string }
  const slug = parameters.slug ?? ''
  const authenticated = masterToken !== undefined && masterToken !== ''
    && isAuthorized(request, masterToken, slug)
  const address = authenticated ? clientIp(request) : request.ip
  return `${request.routeOptions.url}:${slug}:${address}`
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
