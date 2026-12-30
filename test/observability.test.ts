import assert from 'node:assert/strict'
import test from 'node:test'
import { observeHttpRequest, registry, startMetricsServer } from '../src/metrics.js'
import { shutdownTelemetry } from '../src/telemetry.js'

test('observeHttpRequest records request count and duration', async () => {
  observeHttpRequest('GET', '/observability-test', 200, 0.125)

  const metrics = await registry.metrics()
  assert.match(
    metrics,
    /http_requests_total\{method="GET",route="\/observability-test",status="200"\} 1/,
  )
  assert.match(
    metrics,
    /http_request_duration_seconds_count\{method="GET",route="\/observability-test",status="200"\} 1/,
  )
})

test('startMetricsServer serves /metrics and returns 404 for other paths', async () => {
  const server = startMetricsServer(0)
  await new Promise<void>((resolve) => {
    if (server.listening) {
      resolve()
      return
    }
    server.once('listening', () => resolve())
  })

  try {
    const address = server.address()
    assert.ok(address && typeof address === 'object')
    const base = `http://127.0.0.1:${address.port}`

    const response = await fetch(`${base}/metrics`)
    assert.equal(response.status, 200)
    assert.match(response.headers.get('content-type') ?? '', /text\/plain/)
    assert.match(await response.text(), /process_cpu_user_seconds_total/)

    const head = await fetch(`${base}/metrics`, { method: 'HEAD' })
    assert.equal(head.status, 200)
    await head.text()

    const missing = await fetch(`${base}/nope`)
    assert.equal(missing.status, 404)
    await missing.text()
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()))
    })
  }
})

test('shutdownTelemetry is a no-op without an OTLP endpoint', async () => {
  await shutdownTelemetry()
  await shutdownTelemetry()
})
