import { randomBytes } from 'node:crypto'
import { parseArgs } from 'node:util'
import { loadConfig } from './config.js'
import { createDatabase, migrateDatabase } from './db/database.js'
import { loadEnvironmentFile } from './load-environment.js'
import { required } from './required.js'
import { createEncryptionKey } from './security/secret-cipher.js'
import { AccountService } from './accounts/account-service.js'
import { RevocationNotifier } from './accounts/revocation-notifier.js'
import { TenantService } from './tenants/tenant-service.js'

loadEnvironmentFile()

const { values, positionals } = parseArgs({
  args: process.argv.slice(2),
  allowPositionals: true,
  options: {
    slug: { type: 'string' },
    name: { type: 'string' },
    tenant: { type: 'string' },
    'client-id': { type: 'string' },
    'redirect-uri': { type: 'string', multiple: true },
    'post-logout-redirect-uri': { type: 'string', multiple: true },
    'resource-uri': { type: 'string', multiple: true },
    public: { type: 'boolean' },
    'skip-consent': { type: 'boolean' },
    email: { type: 'string' },
    url: { type: 'string' },
  },
})

const [resource, action] = positionals

if (resource === 'secrets' && action === 'generate') {
  print({
    cookieKey: randomBytes(32).toString('base64url'),
    encryptionKey: createEncryptionKey(),
  })
  process.exit(0)
}

const config = loadConfig()
const database = createDatabase(config.databaseUrl)
const tenants = new TenantService(database, config.encryptionKey)
const accounts = new AccountService(
  database,
  config.encryptionKey,
  new RevocationNotifier(config.internalApiToken),
)

try {
  if (resource === 'db' && action === 'migrate') {
    await migrateDatabase(database)
    print({ migrated: true })
  } else {
    await executeCommand()
  }
} finally {
  await database.end()
}

async function executeCommand(): Promise<void> {
  const commands: Record<string, () => Promise<void>> = {
    'tenants create': createTenant,
    'tenants list': listTenants,
    'tenants disable': disableTenant,
    'tenants enable-signup': () => setTenantSignup(true),
    'tenants disable-signup': () => setTenantSignup(false),
    'tenants set-revocation-webhook': setRevocationWebhook,
    'accounts disable': disableAccount,
    'clients create': createClient,
    'clients list': listClients,
    'clients disable': disableClient,
    'clients rotate-secret': rotateClientSecret,
  }

  const command = commands[`${resource} ${action}`]

  if (!command) {
    throw new Error('Expected db migrate, tenants create|list|disable|enable-signup|disable-signup|set-revocation-webhook, accounts disable, clients create|list|disable|rotate-secret, or secrets generate')
  }

  await command()
}

async function createTenant(): Promise<void> {
  const tenant = await tenants.createTenant({
    slug: required(values.slug, '--slug'),
    name: required(values.name, '--name'),
  })
  print(tenant)
}

async function listTenants(): Promise<void> {
  print(await tenants.listTenants())
}

async function disableTenant(): Promise<void> {
  const disabled = await tenants.disableTenant(required(values.slug, '--slug'))
  print({ disabled })
  process.exitCode = disabled ? 0 : 1
}

async function setTenantSignup(enabled: boolean): Promise<void> {
  const updated = await tenants.setSignupEnabled(required(values.slug, '--slug'), enabled)
  print({ signupEnabled: updated ? enabled : null })
  process.exitCode = updated ? 0 : 1
}

async function setRevocationWebhook(): Promise<void> {
  const url = values.url?.trim() ? values.url.trim() : null
  const updated = await tenants.setRevocationWebhook(required(values.slug, '--slug'), url)
  print({ revocationWebhookUrl: updated ? url : null })
  process.exitCode = updated ? 0 : 1
}

async function disableAccount(): Promise<void> {
  const tenant = await tenants.getTenant(required(values.tenant, '--tenant'))
  if (tenant?.status !== 'active') {
    print({ disabled: false })
    process.exitCode = 1
    return
  }
  const disabled = await accounts.disableAccount({
    tenant,
    email: required(values.email, '--email'),
    ipAddress: null,
  })
  print({ disabled })
  process.exitCode = disabled ? 0 : 1
}

async function createClient(): Promise<void> {
  const result = await tenants.createClient({
    tenantSlug: required(values.tenant, '--tenant'),
    name: required(values.name, '--name'),
    redirectUris: values['redirect-uri'] ?? [],
    postLogoutRedirectUris: values['post-logout-redirect-uri'] ?? [],
    resourceUris: values['resource-uri'] ?? [],
    isPublic: values.public ?? false,
    skipConsent: values['skip-consent'] ?? false,
  })
  print(result)
  process.exitCode = result ? 0 : 1
}

async function listClients(): Promise<void> {
  print(await tenants.listClients(required(values.tenant, '--tenant')))
}

async function disableClient(): Promise<void> {
  const disabled = await tenants.disableClient(
    required(values.tenant, '--tenant'),
    required(values['client-id'], '--client-id'),
  )
  print({ disabled })
  process.exitCode = disabled ? 0 : 1
}

async function rotateClientSecret(): Promise<void> {
  const clientSecret = await tenants.rotateClientSecret(
    required(values.tenant, '--tenant'),
    required(values['client-id'], '--client-id'),
  )
  print({ clientSecret })
  process.exitCode = clientSecret ? 0 : 1
}

function print(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`)
}
