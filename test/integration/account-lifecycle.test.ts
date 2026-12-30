import assert from 'node:assert/strict'
import { afterEach, beforeEach, test } from 'node:test'
import { PostgresOidcAdapter } from '../../src/oidc/postgres-adapter.js'
import { createIntegrationContext, deliverNextEmail, extractSecurityToken, type IntegrationContext } from './setup.js'

let context: IntegrationContext | undefined

beforeEach(async () => {
  context = await createIntegrationContext()
})

afterEach(async () => {
  await context?.application.server.close()
  context = undefined
})

test('signup, verification, recovery, and revocation enforce the account lifecycle', async () => {
  const { tenants, accounts, database } = context!
  const tenant = await tenants.createTenant({ slug: 'acme', name: 'Acme' })

  assert.equal(await accounts.signUp({
    tenant,
    email: 'Person@Example.com',
    password: 'initial-password',
    interactionUid: null,
    ipAddress: '127.0.0.1',
  }), true)
  assert.equal(await accounts.signUp({
    tenant,
    email: 'person@example.com',
    password: 'initial-password',
    interactionUid: null,
    ipAddress: '127.0.0.1',
  }), false)

  const unverified = await accounts.authenticate({
    tenant,
    email: 'person@example.com',
    password: 'initial-password',
    ipAddress: '127.0.0.1',
  })
  assert.equal(unverified.status, 'unverified')

  await deliverNextEmail(context!)
  const verificationToken = extractSecurityToken(context!.mailSender.messages[0]!.textBody, 'verify')
  assert.equal(await accounts.verifyEmail({ tenant, token: verificationToken, ipAddress: '127.0.0.1' }), true)
  assert.equal(await accounts.verifyEmail({ tenant, token: verificationToken, ipAddress: '127.0.0.1' }), false)

  const authenticated = await accounts.authenticate({
    tenant,
    email: 'person@example.com',
    password: 'initial-password',
    ipAddress: '127.0.0.1',
  })
  assert.equal(authenticated.status, 'success')
  const accountId = authenticated.status === 'success' ? authenticated.account.id : ''

  const sessions = new PostgresOidcAdapter(database, tenant.id, 'Session')
  await sessions.upsert('session-id', {
    accountId,
    grantId: 'grant-id',
  }, 3600)
  const grants = new PostgresOidcAdapter(database, tenant.id, 'Grant')
  await grants.upsert('grant-id', { accountId }, 3600)
  const interactions = new PostgresOidcAdapter(database, tenant.id, 'Interaction')
  await interactions.upsert('interaction-id', {
    result: { login: { accountId, remember: true } },
  }, 3600)

  await accounts.requestPasswordReset({
    tenant,
    email: 'person@example.com',
    ipAddress: '127.0.0.1',
  })
  await deliverNextEmail(context!)
  const resetEmail = context!.mailSender.messages.find((message) => message.subject.includes('Reset your'))
  assert.ok(resetEmail)
  const resetToken = extractSecurityToken(resetEmail.textBody, 'reset-password')
  assert.equal(await accounts.isPasswordResetTokenValid(tenant, resetToken), true)
  assert.equal(await accounts.resetPassword({
    tenant,
    token: resetToken,
    password: 'replacement-password',
    ipAddress: '127.0.0.1',
  }), true)
  assert.equal(await accounts.resetPassword({
    tenant,
    token: resetToken,
    password: 'another-password',
    ipAddress: '127.0.0.1',
  }), false)

  assert.equal(await sessions.find('session-id'), undefined)
  assert.equal(await grants.find('grant-id'), undefined)
  assert.equal(await interactions.find('interaction-id'), undefined)
  assert.equal((await accounts.authenticate({
    tenant,
    email: 'person@example.com',
    password: 'initial-password',
    ipAddress: '127.0.0.1',
  })).status, 'invalid')
  assert.equal((await accounts.authenticate({
    tenant,
    email: 'person@example.com',
    password: 'replacement-password',
    ipAddress: '127.0.0.1',
  })).status, 'success')
})

test('login lockout is not extended by attempts during the lock and resets after expiry', async () => {
  const { tenants, accounts, database } = context!
  const tenant = await tenants.createTenant({ slug: 'lockout', name: 'Lockout' })
  await accounts.signUp({
    tenant,
    email: 'locked@example.com',
    password: 'initial-password',
    interactionUid: null,
    ipAddress: null,
  })
  await deliverNextEmail(context!)
  const verificationToken = extractSecurityToken(context!.mailSender.messages[0]!.textBody, 'verify')
  await accounts.verifyEmail({ tenant, token: verificationToken, ipAddress: null })

  for (let attempt = 0; attempt < 5; attempt += 1) {
    assert.equal((await accounts.authenticate({
      tenant,
      email: 'locked@example.com',
      password: 'wrong-password',
      ipAddress: null,
    })).status, 'invalid')
  }

  const [locked] = await database<{ failed_login_attempts: number; locked_until: string }[]>`
    select failed_login_attempts, extract(epoch from locked_until)::text as locked_until
    from accounts where normalized_email = 'locked@example.com'
  `
  assert.equal(locked!.failed_login_attempts, 5)
  assert.ok(Number(locked!.locked_until) > Date.now() / 1000)

  const lockedAgain = await accounts.authenticate({
    tenant,
    email: 'locked@example.com',
    password: 'initial-password',
    ipAddress: null,
  })
  assert.equal(lockedAgain.status, 'invalid')
  const [stillLocked] = await database<{ locked_until: string }[]>`
    select extract(epoch from locked_until)::text as locked_until
    from accounts where normalized_email = 'locked@example.com'
  `
  assert.equal(stillLocked!.locked_until, locked!.locked_until)

  await database`
    update accounts set locked_until = now() - interval '1 second'
    where normalized_email = 'locked@example.com'
  `
  assert.equal((await accounts.authenticate({
    tenant,
    email: 'locked@example.com',
    password: 'wrong-password',
    ipAddress: null,
  })).status, 'invalid')
  const [afterExpiry] = await database<{ failed_login_attempts: number; locked_until: string | null }[]>`
    select failed_login_attempts, locked_until::text as locked_until
    from accounts where normalized_email = 'locked@example.com'
  `
  assert.equal(afterExpiry!.failed_login_attempts, 1)
  assert.equal(afterExpiry!.locked_until, null)
})

test('the same email remains isolated across tenants', async () => {
  const { tenants, accounts, database } = context!
  const first = await tenants.createTenant({ slug: 'first', name: 'First' })
  const second = await tenants.createTenant({ slug: 'second', name: 'Second' })

  await accounts.signUp({
    tenant: first,
    email: 'person@example.com',
    password: 'first-password',
    interactionUid: null,
    ipAddress: null,
  })
  await accounts.signUp({
    tenant: second,
    email: 'person@example.com',
    password: 'second-password',
    interactionUid: null,
    ipAddress: null,
  })

  const rows = await database<{ tenant_id: string; password_hash: string }[]>`
    select tenant_id, password_hash from accounts where normalized_email = 'person@example.com'
    order by tenant_id
  `
  assert.equal(rows.length, 2)
  assert.notEqual(rows[0]!.tenant_id, rows[1]!.tenant_id)
  assert.notEqual(rows[0]!.password_hash, rows[1]!.password_hash)
})
