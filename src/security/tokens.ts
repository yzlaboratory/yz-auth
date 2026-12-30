import { createHash, createHmac } from 'node:crypto'
import { deriveSubkey } from './secret-cipher.js'

export function createOneTimeToken(identifier: string, signingKey: Buffer): string {
  const key = deriveSubkey(signingKey, 'one-time-token')
  const signature = createHmac('sha256', key)
    .update('yz-auth-one-time-token-v1')
    .update(identifier)
    .digest('base64url')

  return `${identifier}.${signature}`
}

export function hashBearerToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('base64url')
}
