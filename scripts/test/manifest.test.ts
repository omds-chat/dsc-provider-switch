/**
 * 清单能力申请测试:设置字段标签读取宿主语言需要 settings:locale,
 * 与 settings:surface 的登记能力分开列出,两项都必须在 capabilities 里。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { manifest } from '../../src/index.ts'

test('manifest: capabilities 含 settings:locale 与 settings:surface', () => {
  assert.deepEqual(manifest.capabilities, [
    'provider:source',
    'provider:run',
    'settings:locale',
    'settings:surface',
  ])
  assert.equal(
    new Set(manifest.capabilities).size,
    manifest.capabilities.length,
    'capabilities 不得重复',
  )
  assert.equal(manifest.capabilities.includes('chat:request'), false)
  assert.equal((manifest.mounts ?? []).length, 0, '本插件不声明挂载点')
})
