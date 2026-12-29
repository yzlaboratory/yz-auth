import { isIP } from 'node:net'
import type { FastifyRequest } from 'fastify'

export const sensitiveRateLimit = {
  max: 10,
  timeWindow: '1 minute',
  keyGenerator: sensitiveRateLimitKey,
}

export function clientIp(request: FastifyRequest): string {
  if (request.routeOptions.url?.startsWith('/internal/')) {
    const forwarded = request.headers['x-yz-client-ip']
    if (typeof forwarded === 'string' && isIP(forwarded.trim())) {
      return forwarded.trim()
    }
  }
  return request.ip
}

export function sensitiveRateLimitKey(request: FastifyRequest): string {
  const parameters = request.params as { slug?: string }
  return `${request.routeOptions.url}:${parameters.slug ?? ''}:${clientIp(request)}`
}
