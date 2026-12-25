import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AUTH_WORKER_REGION, authWorkerConfig } from './auth-worker-config.mjs'

const web = {
  name: 'web-production',
  main: 'index.js',
  no_bundle: true,
  workers_dev: false,
  routes: [{ pattern: 'example.test', custom_domain: true }],
  assets: {
    directory: '../client',
    binding: 'ASSETS',
    html_handling: 'none',
    run_worker_first: ['/*.html'],
  },
  hyperdrive: [{ binding: 'HYPERDRIVE', id: 'db' }],
  ratelimits: [{ name: 'RL_AUTH', namespace_id: '1' }],
  services: [
    { binding: 'SHARE_RENDERER', service: 'share' },
    { binding: 'AUTH_NEAR_DB', service: 'web-auth-production' },
  ],
  vars: { APP_URL: 'https://example.test' },
}

test('登录 Worker 沿用 web 的产物与绑定，固定在数据库旁边，没有任何公开入口', () => {
  const config = authWorkerConfig(web)
  assert.equal(config.name, 'web-auth-production')
  assert.deepEqual(config.placement, { region: AUTH_WORKER_REGION })
  assert.equal(config.workers_dev, false)
  assert.equal(config.preview_urls, false)
  for (const key of ['routes', 'route', 'assets', 'triggers']) assert.ok(!(key in config), key)
  assert.deepEqual(config.vars, { APP_URL: 'https://example.test', AUTH_WORKER: 'true' })
  // 不再转给自己
  assert.deepEqual(config.services, [{ binding: 'SHARE_RENDERER', service: 'share' }])
  for (const key of ['main', 'no_bundle', 'hyperdrive', 'ratelimits'])
    assert.deepEqual(config[key], web[key], key)
  assert.equal(web.vars.AUTH_WORKER, undefined)
})

test('旧版本没有绑定时不生成；绑定指向 web 自己时报错', () => {
  assert.equal(authWorkerConfig({ ...web, services: [] }), null)
  assert.equal(authWorkerConfig({ name: 'web' }), null)
  assert.throws(
    () => authWorkerConfig({ ...web, services: [{ binding: 'AUTH_NEAR_DB', service: web.name }] }),
    /不能是 web 自己/,
  )
})
