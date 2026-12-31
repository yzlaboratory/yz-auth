import { createHmac } from 'node:crypto'

export function deriveTenantToken(masterToken: string, slug: string): string {
  return createHmac('sha256', masterToken)
    .update(`internal-api:${slug}`)
    .digest('hex')
}
