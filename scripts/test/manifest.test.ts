/**
 * 清单能力申请测试:设置字段标签读取宿主语言需要 settings:locale,
 * 与 settings:surface 的登记能力分开列出;1.3.0 的 UI 槽位经 ui:slot 与 slots 白名单申请。
 * 版本与 package.json 同步到 0.1.2。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

import { manifest } from '../../src/index.ts'

test('manifest: 版本 0.1.2 与 package.json 一致', () => {
  const pkg = JSON.parse(
    readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
  ) as { version?: unknown }
  assert.equal(manifest.version, '0.1.2')
  assert.equal(pkg.version, '0.1.2')
})

test('manifest: capabilities 含 settings:locale、settings:surface 与 ui:slot', () => {
  assert.deepEqual(manifest.capabilities, [
    'provider:source',
    'provider:run',
    'settings:locale',
    'settings:surface',
    'ui:slot',
  ])
  assert.equal(
    new Set(manifest.capabilities).size,
    manifest.capabilities.length,
    'capabilities 不得重复',
  )
  assert.equal(manifest.capabilities.includes('chat:request'), false)
  assert.equal((manifest.mounts ?? []).length, 0, '本插件不声明挂载点,含旧版 ui:slot 挂载点')
})

test('manifest: slots 白名单只声明 settings.page', () => {
  assert.deepEqual(manifest.slots, ['settings.page'])
  assert.equal(new Set(manifest.slots).size, manifest.slots.length)
})
