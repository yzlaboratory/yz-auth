import { randomBytes, randomUUID } from 'node:crypto'
import { exportJWK, generateKeyPair } from 'jose'
import type { Configuration } from 'oidc-provider'
import { z } from 'zod'
import type { Database } from '../db/database.js'
import { decryptSecret, encryptSecret } from '../security/secret-cipher.js'

const tenantInputSchema = z.object({
  slug: z.string().regex(/^[a-z][a-z0-9-]{1,62}$/),
  name: z.string().trim().min(1).max(100),
})

const clientInputSchema = z.object({
  tenantSlug: z.string().min(1),
  name: z.string().trim().min(1).max(100),
  redirectUris: z.array(z.string()).min(1).max(20),
  postLogoutRedirectUris: z.array(z.string()).max(20).default([]),
  resourceUris: z.array(z.string()).max(20).default([]),
  isPublic: z.boolean().default(false),
  skipConsent: z.boolean().default(false),
})

export interface Tenant {
  id: string
  slug: string
  name: string
  status: 'active' | 'disabled'
  signupEnabled: boolean
  revocationWebhookUrl: string | null
  updatedAt: string
}

export interface TenantWithSigningKey extends Tenant {
  signingKeyCiphertext: string
}

export interface OidcClient {
  id: string
  tenantId: string
  name: string
  clientId: string
  redirectUris: string[]
  postLogoutRedirectUris: string[]
  resourceUris: string[]
  isPublic: boolean
  skipConsent: boolean
  status: 'active' | 'disabled'
  updatedAt: string
}

export interface OidcClientWithSecret extends OidcClient {
  clientSecret: string | null
}

export type ClientCreation = {
  client: OidcClient
  clientSecret: string | null
}

interface TenantBaseRow {
  id: string
  slug: string
  name: string
  status: 'active' | 'disabled'
  signup_enabled: boolean
  revocation_webhook_url: string | null
  updated_at: string
}

interface TenantRow extends TenantBaseRow {
  signing_key_ciphertext: string
}

interface ClientRow {
  id: string
  tenant_id: string
  name: string
  client_id: string
  redirect_uris: string[]
  post_logout_redirect_uris: string[]
  resource_uris: string[]
  is_public: boolean
  skip_consent: boolean
  status: 'active' | 'disabled'
  updated_at: string
}

interface ClientRowWithSecret extends ClientRow {
  secret_ciphertext: string | null
}

export class TenantService {
  constructor(
    private readonly database: Database,
    private readonly encryptionKey: Buffer,
  ) {}

  async createTenant(input: { slug: string; name: string }): Promise<Tenant> {
    const tenant = tenantInputSchema.parse(input)
    const signingKeyCiphertext = await this.createSigningKey()
    const rows = await this.database<TenantRow[]>`
      insert into tenants (
        id, slug, name, status, signing_key_ciphertext
      ) values (
        ${randomUUID()}, ${tenant.slug}, ${tenant.name}, 'active', ${signingKeyCiphertext}
      )
      returning ${this.tenantColumns}
    `

    return this.mapTenant(requiredRow(rows, 'Tenant creation returned no row'))
  }

  async listTenants(): Promise<Tenant[]> {
    const rows = await this.database<TenantRow[]>`
      select ${this.tenantColumns} from tenants order by slug
    `

    return rows.map((row) => this.mapTenant(row))
  }

  async getTenant(slug: string): Promise<Tenant | null> {
    const rows = await this.database<TenantBaseRow[]>`
      select ${this.tenantColumns}
      from tenants where slug = ${slug}
    `

    if (rows.length === 0) {
      return null
    }

    const row = requiredRow(rows, 'Tenant row disappeared')
    return this.mapTenant(row)
  }

  async getTenantWithSigningKey(slug: string): Promise<TenantWithSigningKey | null> {
    const rows = await this.database<TenantRow[]>`
      select ${this.tenantColumns}, signing_key_ciphertext
      from tenants where slug = ${slug}
    `

    if (rows.length === 0) {
      return null
    }

    const row = requiredRow(rows, 'Tenant row disappeared')
    return {
      ...this.mapTenant(row),
      signingKeyCiphertext: row.signing_key_ciphertext,
    }
  }

  async disableTenant(slug: string): Promise<boolean> {
    const rows = await this.database<TenantRow[]>`
      update tenants set status = 'disabled', updated_at = now()
      where slug = ${slug} and status = 'active'
      returning ${this.tenantColumns}
    `

    return rows.length === 1
  }

  async setSignupEnabled(slug: string, enabled: boolean): Promise<boolean> {
    const rows = await this.database<TenantRow[]>`
      update tenants set signup_enabled = ${enabled}, updated_at = now()
      where slug = ${slug}
      returning ${this.tenantColumns}
    `

    return rows.length === 1
  }

  async setRevocationWebhook(slug: string, url: string | null): Promise<boolean> {
    if (url !== null) {
      assertValidHttpsUri(url)
    }
    const rows = await this.database<TenantRow[]>`
      update tenants set revocation_webhook_url = ${url}, updated_at = now()
      where slug = ${slug}
      returning ${this.tenantColumns}
    `

    return rows.length === 1
  }

  getSigningKeys(tenant: TenantWithSigningKey): NonNullable<Configuration['jwks']> {
    const plaintext = decryptSecret(tenant.signingKeyCiphertext, this.encryptionKey)
    return JSON.parse(plaintext) as NonNullable<Configuration['jwks']>
  }

  async createClient(input: {
    tenantSlug: string
    name: string
    redirectUris: string[]
    postLogoutRedirectUris?: string[]
    resourceUris?: string[]
    isPublic?: boolean
    skipConsent?: boolean
  }): Promise<ClientCreation | null> {
    const client = clientInputSchema.parse(input)
    client.redirectUris.forEach(assertValidHttpsUri)
    client.postLogoutRedirectUris.forEach(assertValidHttpsUri)
    client.resourceUris.forEach(assertValidHttpsUri)

    const tenant = await this.getTenant(client.tenantSlug)
    if (!tenant) {
      return null
    }
    if (tenant.status !== 'active') {
      return null
    }

    const clientSecret = client.isPublic ? null : randomBytes(48).toString('base64url')
    const secretCiphertext = clientSecret ? encryptSecret(clientSecret, this.encryptionKey) : null
    const rows = await this.database<ClientRow[]>`
      insert into clients (
        id, tenant_id, name, client_id, secret_ciphertext, redirect_uris,
        post_logout_redirect_uris, resource_uris, is_public, skip_consent, status
      ) values (
        ${randomUUID()}, ${tenant.id}, ${client.name}, ${randomUUID()}, ${secretCiphertext},
        ${this.database.json(client.redirectUris)}, ${this.database.json(client.postLogoutRedirectUris)},
        ${this.database.json(client.resourceUris)}, ${client.isPublic}, ${client.skipConsent}, 'active'
      )
      returning ${this.clientColumns}
    `

    return {
      client: this.mapClient(requiredRow(rows, 'Client creation returned no row')),
      clientSecret,
    }
  }

  async listClients(tenantSlug: string): Promise<OidcClient[]> {
    const rows = await this.database<ClientRow[]>`
      select ${this.clientColumns} from clients
      where tenant_id = (select id from tenants where slug = ${tenantSlug})
      order by created_at
    `

    return rows.map((row) => this.mapClient(row))
  }

  async getClientsWithSecrets(tenantId: string): Promise<OidcClientWithSecret[]> {
    const rows = await this.database<ClientRowWithSecret[]>`
      select ${this.clientColumnsWithSecret} from clients
      where tenant_id = ${tenantId} and status = 'active'
      order by created_at
    `

    return rows.map((row) => ({
      ...this.mapClient(row),
      clientSecret: row.secret_ciphertext
        ? decryptSecret(row.secret_ciphertext, this.encryptionKey)
        : null,
    }))
  }

  async clientSkipsConsent(tenantId: string, clientId: string): Promise<boolean> {
    const rows = await this.database<{ skip_consent: boolean }[]>`
      select skip_consent from clients
      where tenant_id = ${tenantId} and client_id = ${clientId} and status = 'active'
    `

    return rows[0]?.skip_consent ?? false
  }

  async getActiveClientVersion(tenantId: string): Promise<string> {
    const rows = await this.database<{ version: string | null }[]>`
      select string_agg(client_id || ':' || updated_at::text, ':' order by client_id) as version
      from clients where tenant_id = ${tenantId} and status = 'active'
    `

    return rows[0]?.version ?? ''
  }

  async disableClient(tenantSlug: string, clientId: string): Promise<boolean> {
    const rows = await this.database<ClientRow[]>`
      update clients set status = 'disabled', updated_at = now()
      where client_id = ${clientId} and status = 'active'
        and tenant_id = (select id from tenants where slug = ${tenantSlug})
      returning ${this.clientColumns}
    `

    return rows.length === 1
  }

  async rotateClientSecret(tenantSlug: string, clientId: string): Promise<string | null> {
    const clientSecret = randomBytes(48).toString('base64url')
    const ciphertext = encryptSecret(clientSecret, this.encryptionKey)
    const rows = await this.database<ClientRow[]>`
      update clients set secret_ciphertext = ${ciphertext}, updated_at = now()
      where client_id = ${clientId} and is_public = false and status = 'active'
        and tenant_id = (select id from tenants where slug = ${tenantSlug})
      returning ${this.clientColumns}
    `

    return rows.length === 1 ? clientSecret : null
  }

  private get tenantColumns() {
    return this.database`id, slug, name, status, signup_enabled, revocation_webhook_url, updated_at::text as updated_at`
  }

  private get clientColumns() {
    return this.database`
      id, tenant_id, name, client_id, redirect_uris,
      post_logout_redirect_uris, resource_uris, is_public, skip_consent, status, updated_at::text as updated_at
    `
  }

  private get clientColumnsWithSecret() {
    return this.database`
      id, tenant_id, name, client_id, secret_ciphertext, redirect_uris,
      post_logout_redirect_uris, resource_uris, is_public, skip_consent, status, updated_at::text as updated_at
    `
  }

  private mapTenant(row: TenantBaseRow): Tenant {
    return {
      id: row.id,
      slug: row.slug,
      name: row.name,
      status: row.status,
      signupEnabled: row.signup_enabled,
      revocationWebhookUrl: row.revocation_webhook_url,
      updatedAt: row.updated_at,
    }
  }

  private mapClient(row: ClientRow): OidcClient {
    return {
      id: row.id,
      tenantId: row.tenant_id,
      name: row.name,
      clientId: row.client_id,
      redirectUris: row.redirect_uris,
      postLogoutRedirectUris: row.post_logout_redirect_uris,
      resourceUris: row.resource_uris,
      isPublic: row.is_public,
      skipConsent: row.skip_consent,
      status: row.status,
      updatedAt: row.updated_at,
    }
  }

  private async createSigningKey(): Promise<string> {
    const { privateKey } = await generateKeyPair('RS256', {
      modulusLength: 2048,
      extractable: true,
    })
    const privateJwk = await exportJWK(privateKey)
    privateJwk.alg = 'RS256'
    privateJwk.use = 'sig'
    privateJwk.kid = randomUUID()

    return encryptSecret(JSON.stringify({ keys: [privateJwk] }), this.encryptionKey)
  }
}

function requiredRow<T>(rows: T[], message: string): T {
  const row = rows[0]
  if (!row) {
    throw new Error(message)
  }

  return row
}

function assertValidHttpsUri(value: string): void {
  const uri = new URL(z.url().parse(value))

  if (uri.hash) {
    throw new Error('Redirect URIs must not contain fragments')
  }

  const isLoopback = ['localhost', '127.0.0.1', '[::1]'].includes(uri.hostname)
  if (uri.protocol !== 'https:' && !(uri.protocol === 'http:' && isLoopback)) {
    throw new Error('Redirect URIs must use HTTPS except on loopback hosts')
  }
}
