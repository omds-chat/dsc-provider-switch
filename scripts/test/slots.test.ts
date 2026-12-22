/**
 * alpha.4 UI 槽位接入测试(全离线):settings.page 的只读供应端点状态页。
 * 覆盖版本对应的清单声明、登记描述约束、中英文案、onSlotData 动态回流、
 * 旧宿主没有 ui/registerSlot/onSlotData 或登记被拒时的降级,以及不读取/不泄露密钥。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  activate,
  ANTHROPIC_SOURCE,
  AUTO_PREFERRED_ENDPOINT,
  buildProviderStatusPageDescriptor,
  BUILTIN_SOURCES,
  CUSTOM_ANTHROPIC_URL_FIELD_KEY,
  CUSTOM_OPENAI_SOURCE,
  CUSTOM_OPENAI_URL_FIELD_KEY,
  deactivate,
  DEEPSEEK_ANTHROPIC_SOURCE,
  enabledFieldKey,
  manifest,
  OPENAI_SOURCE,
  PREFERRED_ENDPOINT_FIELD_KEY,
  PROVIDER_STATUS_PAGE_ID,
  PROVIDER_STATUS_PAGE_ORDER,
  PROVIDER_STATUS_SLOT,
  runModelsList,
} from '../../src/index.ts'
import type {
  EngineSourceDescriptor,
  PageBlock,
  PageListBlock,
  PageSlotDescriptor,
  PageTextBlock,
  PluginContext,
  PluginSettingsApi,
  PluginUiApi,
  ProviderRunOptions,
  ProviderRunResult,
  SettingDescriptor,
  SettingValue,
  SettingsLocale,
  SlotDataHandler,
  SlotDescriptorBody,
  SlotName,
} from '../../src/types.ts'

type FakeUiMode = 'full' | 'missing' | 'register-throws' | 'register-only' | 'data-throws'

interface FakeOptions {
  readonly uiMode?: FakeUiMode
  readonly locale?: SettingsLocale
  readonly initialValues?: Record<string, SettingValue>
  readonly rejectCustom?: boolean
}

const createFakeContext = (options: FakeOptions = {}) => {
  const uiMode = options.uiMode ?? 'full'
  const values: Record<string, SettingValue> = { ...(options.initialValues ?? {}) }
  const logs: string[] = []
  const registeredSources: EngineSourceDescriptor[] = []
  const unregistered: string[] = []
  const settingsDescriptors: SettingDescriptor[] = []
  const runs: { capability: string; payload: unknown; options: ProviderRunOptions | undefined }[] = []
  const registeredSlots: { slot: SlotName; descriptor: SlotDescriptorBody; disposed: boolean }[] = []
  const dataHandlers: { slot: SlotName; handler: SlotDataHandler }[] = []

  const settings: PluginSettingsApi = {
    register: (descriptor) => {
      settingsDescriptors.push(descriptor)
      return () => {}
    },
    values: () => ({ ...values }),
    ...(options.locale === undefined ? {} : { locale: async () => options.locale as SettingsLocale }),
  }

  let ui: PluginUiApi | undefined
  if (uiMode !== 'missing') {
    ui = {}
    if (uiMode === 'register-throws') {
      ui.registerSlot = () => {
        throw new Error('slot register rejected')
      }
    } else {
      ui.registerSlot = (slot, descriptor) => {
        const entry = { slot, descriptor, disposed: false }
        registeredSlots.push(entry)
        return {
          slot,
          id: descriptor.id,
          dispose: () => {
            entry.disposed = true
          },
        }
      }
    }
    if (uiMode === 'data-throws') {
      ui.onSlotData = () => {
        throw new Error('slot data rejected')
      }
    } else if (uiMode !== 'register-only' && uiMode !== 'register-throws') {
      ui.onSlotData = (slot, handler) => {
        dataHandlers.push({ slot, handler })
        return () => {}
      }
    }
  }

  const context: PluginContext = {
    id: manifest.id,
    version: manifest.version,
    log: (message) => {
      logs.push(message)
    },
    provider: {
      registerSource: (descriptor) => {
        if (options.rejectCustom === true && descriptor.id.startsWith('custom-')) {
          throw new Error('host rejected custom endpoint')
        }
        registeredSources.push(descriptor)
      },
      unregisterSource: (id) => {
        unregistered.push(id)
      },
      run: async (
        capability: string,
        payload: unknown,
        runOptions?: ProviderRunOptions,
      ): Promise<ProviderRunResult> => {
        runs.push({ capability, payload, options: runOptions })
        return { kind: 'models', models: [{ id: 'model-x' }] }
      },
    },
    settings,
    ...(ui === undefined ? {} : { ui }),
  }

  return {
    context,
    values,
    logs,
    registeredSources,
    unregistered,
    settingsDescriptors,
    runs,
    registeredSlots,
    dataHandlers,
  }
}

type AnyPageDescriptor = SlotDescriptorBody | PageSlotDescriptor

const textOf = (descriptor: AnyPageDescriptor, id: string): PageTextBlock => {
  const block = descriptor.blocks.find((candidate) => candidate.id === id)
  assert.ok(block !== undefined && block.type === 'text', 'expected text block ' + id)
  return block
}

const listOf = (descriptor: AnyPageDescriptor, id: string): PageListBlock => {
  const block = descriptor.blocks.find((candidate) => candidate.id === id)
  assert.ok(block !== undefined && block.type === 'list', 'expected list block ' + id)
  return block
}

const itemOf = (block: PageListBlock, key: string) => {
  const item = block.items.find((candidate) => candidate.key === key)
  assert.ok(item !== undefined, 'expected list item ' + key)
  return item
}

/** 按运行时规范 5.10 的页面描述约束检查;空数组表示通过 */
const checkPageDescriptor = (descriptor: AnyPageDescriptor): string[] => {
  const problems: string[] = []
  if (!/^[a-z][a-z0-9-]{0,63}$/.test(descriptor.id)) {
    problems.push('非法页面 id: ' + descriptor.id)
  }
  const titleLength = descriptor.title === undefined ? 0 : descriptor.title.length
  if (titleLength < 1 || titleLength > 40) {
    problems.push('页面标题须为 1 到 40 字符: ' + String(titleLength))
  }
  if (descriptor.blocks.length < 1 || descriptor.blocks.length > 64) {
    problems.push('区块数须为 1 到 64: ' + String(descriptor.blocks.length))
  }
  const blockIds = new Set<string>()
  for (const block of descriptor.blocks) {
    if (blockIds.has(block.id)) {
      problems.push('重复区块 id: ' + block.id)
    }
    blockIds.add(block.id)
    if (block.type === 'text') {
      if (block.text.length < 1 || block.text.length > 2000) {
        problems.push('文本区块超长或为空: ' + block.id)
      }
    } else if (block.type === 'list') {
      if (block.items.length > 200) {
        problems.push('列表超过 200 条: ' + block.id)
      }
      const keys = new Set<string>()
      for (const item of block.items) {
        if (keys.has(item.key)) {
          problems.push('重复条目键: ' + item.key)
        }
        keys.add(item.key)
        const itemTitleLength = item.title === undefined ? 0 : item.title.length
        if (itemTitleLength < 1 || itemTitleLength > 40) {
          problems.push('条目标题须为 1 到 40 字符: ' + item.key)
        }
        if (item.badge !== undefined && (item.badge.length < 1 || item.badge.length > 40)) {
          problems.push('条目徽标须为 1 到 40 字符: ' + item.key)
        }
        if (item.description !== undefined && (item.description.length < 1 || item.description.length > 200)) {
          problems.push('条目说明须为 1 到 200 字符: ' + item.key)
        }
      }
    } else {
      problems.push('状态页不应出现非 text/list 区块: ' + String((block as PageBlock).type))
    }
  }
  const size = new TextEncoder().encode(JSON.stringify(descriptor)).byteLength
  if (size > 8 * 1024) {
    problems.push('页面描述超过 8KB: ' + String(size))
  }
  return problems
}

test('activate: 登记 settings.page 只读状态页并接上 onSlotData', async () => {
  deactivate()
  const fake = createFakeContext()
  await activate(fake.context)
  assert.equal(fake.registeredSources.length, 3)
  assert.equal(fake.settingsDescriptors.length, 1)
  assert.equal(fake.registeredSlots.length, 1)
  const entry = fake.registeredSlots[0]
  assert.ok(entry !== undefined)
  assert.equal(entry.slot, PROVIDER_STATUS_SLOT)
  assert.equal(entry.slot, 'settings.page')
  assert.equal(entry.descriptor.id, PROVIDER_STATUS_PAGE_ID)
  assert.equal(entry.descriptor.title, '供应端点状态')
  assert.equal(entry.descriptor.order, PROVIDER_STATUS_PAGE_ORDER)
  assert.equal('slot' in entry.descriptor, false, 'registerSlot 的描述体不带 slot 字段')
  assert.equal(entry.descriptor.when, undefined, '省略 when 按 always')
  assert.deepEqual(checkPageDescriptor(entry.descriptor), [])
  assert.ok(entry.descriptor.blocks.every((block) => block.type === 'text' || block.type === 'list'))
  const serialized = JSON.stringify(entry.descriptor)
  assert.ok(serialized.includes('只读状态页'))
  assert.ok(serialized.includes('不代表宿主主聊天'))
  assert.ok(serialized.includes('API Key'))

  assert.equal(fake.dataHandlers.length, 1)
  const handlerEntry = fake.dataHandlers[0]
  assert.ok(handlerEntry !== undefined)
  assert.equal(handlerEntry.slot, PROVIDER_STATUS_SLOT)
  assert.equal(handlerEntry.handler('settings.page', 'wrong-id'), null)
  assert.equal(handlerEntry.handler('message.card', PROVIDER_STATUS_PAGE_ID), null)
  const fresh = handlerEntry.handler('settings.page', PROVIDER_STATUS_PAGE_ID)
  assert.ok(fresh !== null && fresh !== undefined)
  assert.equal(fresh.slot, PROVIDER_STATUS_SLOT)
  assert.equal(fresh.id, PROVIDER_STATUS_PAGE_ID)
  assert.equal(fresh.title, '供应端点状态')
  assert.deepEqual(checkPageDescriptor(fresh), [])
  deactivate()
})

test('状态页按 locale 输出中英文且不混入另一种语言', async () => {
  for (const locale of ['zh-CN', 'en-US'] as const) {
    deactivate()
    const fake = createFakeContext({ locale })
    await activate(fake.context)
    const descriptor = fake.registeredSlots[0]?.descriptor
    assert.ok(descriptor !== undefined)
    assert.deepEqual(checkPageDescriptor(descriptor), [])
    const serialized = JSON.stringify(descriptor)
    if (locale === 'zh-CN') {
      assert.equal(descriptor.title, '供应端点状态')
      assert.ok(serialized.includes('首选供应端点设置'))
      assert.ok(serialized.includes('已启用'))
    } else {
      assert.equal(descriptor.title, 'Provider endpoint status')
      assert.ok(serialized.includes('Preferred provider endpoint setting'))
      assert.ok(serialized.includes('Enabled'))
      assert.equal(/[\u4e00-\u9fff]/.test(serialized), false, '英文描述不应混入中文')
    }
    deactivate()
  }
})

test('状态页只反映非密钥设置与本次接受结果,不把首选说成宿主主聊天已改道', async () => {
  deactivate()
  const fake = createFakeContext({
    initialValues: {
      [PREFERRED_ENDPOINT_FIELD_KEY]: OPENAI_SOURCE.id,
      [enabledFieldKey(DEEPSEEK_ANTHROPIC_SOURCE.id)]: false,
      [CUSTOM_OPENAI_URL_FIELD_KEY]: 'https://gateway.example.com/v1',
    },
  })
  await activate(fake.context)
  assert.equal(fake.registeredSources.filter((source) => source.id === CUSTOM_OPENAI_SOURCE.id).length, 1)
  const handler = fake.dataHandlers[0]?.handler
  assert.ok(handler !== undefined)

  let descriptor = handler('settings.page', PROVIDER_STATUS_PAGE_ID)
  assert.ok(descriptor !== null && descriptor !== undefined)
  let builtinList = listOf(descriptor, 'builtin-endpoints')
  assert.equal(itemOf(builtinList, DEEPSEEK_ANTHROPIC_SOURCE.id).badge, '已停用')
  assert.equal(itemOf(builtinList, OPENAI_SOURCE.id).badge, '已启用')
  let customList = listOf(descriptor, 'custom-endpoints')
  assert.equal(itemOf(customList, CUSTOM_OPENAI_SOURCE.id).badge, '宿主已接受')
  let summary = textOf(descriptor, 'preferred-summary').text
  assert.ok(summary.includes('首选供应端点设置: OpenAI 官方 (openai)'))
  assert.ok(summary.includes('本插件当前默认候选: OpenAI 官方 (openai)'))
  assert.ok(textOf(descriptor, 'overview').text.includes('不代表宿主主聊天'))
  assert.equal(JSON.stringify(descriptor).includes('https://gateway.example.com/v1'), false, '不展示自定义 baseUrl 原文')

  fake.values[enabledFieldKey(OPENAI_SOURCE.id)] = false
  fake.values[enabledFieldKey(ANTHROPIC_SOURCE.id)] = false
  fake.values[PREFERRED_ENDPOINT_FIELD_KEY] = CUSTOM_OPENAI_SOURCE.id
  descriptor = handler('settings.page', PROVIDER_STATUS_PAGE_ID)
  assert.ok(descriptor !== null && descriptor !== undefined)
  summary = textOf(descriptor, 'preferred-summary').text
  assert.ok(summary.includes('本插件当前默认候选: 自定义 OpenAI 兼容端点 (custom-openai)'))
  builtinList = listOf(descriptor, 'builtin-endpoints')
  assert.equal(itemOf(builtinList, OPENAI_SOURCE.id).badge, '已停用')

  fake.values[CUSTOM_OPENAI_URL_FIELD_KEY] = ''
  descriptor = handler('settings.page', PROVIDER_STATUS_PAGE_ID)
  assert.ok(descriptor !== null && descriptor !== undefined)
  summary = textOf(descriptor, 'preferred-summary').text
  assert.ok(summary.includes('无可用候选'))
  customList = listOf(descriptor, 'custom-endpoints')
  assert.equal(itemOf(customList, CUSTOM_OPENAI_SOURCE.id).badge, '未填写')
  deactivate()
})

test('状态页区分自定义 baseUrl 无效与宿主未接受,设置读取失败时不伪造列表', async () => {
  deactivate()
  let fake = createFakeContext({
    initialValues: { [CUSTOM_OPENAI_URL_FIELD_KEY]: 'not a valid url' },
  })
  await activate(fake.context)
  let descriptor = fake.dataHandlers[0]?.handler('settings.page', PROVIDER_STATUS_PAGE_ID)
  assert.ok(descriptor !== null && descriptor !== undefined)
  assert.equal(itemOf(listOf(descriptor, 'custom-endpoints'), CUSTOM_OPENAI_SOURCE.id).badge, 'baseUrl 无效')
  deactivate()

  fake = createFakeContext({
    initialValues: { [CUSTOM_OPENAI_URL_FIELD_KEY]: 'https://gateway.example.com/v1' },
    rejectCustom: true,
  })
  await activate(fake.context)
  descriptor = fake.dataHandlers[0]?.handler('settings.page', PROVIDER_STATUS_PAGE_ID)
  assert.ok(descriptor !== null && descriptor !== undefined)
  assert.equal(itemOf(listOf(descriptor, 'custom-endpoints'), CUSTOM_OPENAI_SOURCE.id).badge, '宿主未接受')
  deactivate()

  const noRead = createFakeContext()
  const failing: PluginContext = {
    ...noRead.context,
    settings: {
      ...noRead.context.settings,
      values: () => {
        throw new Error('settings unavailable')
      },
    },
  }
  const unavailable = buildProviderStatusPageDescriptor('zh-CN', failing)
  assert.deepEqual(
    unavailable.blocks.map((block) => block.id),
    ['overview', 'settings-unavailable', 'key-note'],
  )
  assert.equal(unavailable.blocks.some((block) => block.type === 'list'), false)
  assert.ok(textOf(unavailable, 'settings-unavailable').text.includes('暂时无法读取'))
})

test('旧宿主没有 ui、没有 onSlotData 或槽位登记被拒时只记日志且 provider 功能照常', async () => {
  for (const uiMode of ['missing', 'register-throws', 'register-only', 'data-throws'] as const) {
    deactivate()
    const fake = createFakeContext({ uiMode })
    await assert.doesNotReject(() => activate(fake.context))
    assert.equal(fake.registeredSources.length, 3, uiMode + ': 内置端点照常注册')
    assert.equal(fake.settingsDescriptors.length, 1, uiMode + ': 设置表面照常登记')
    if (uiMode === 'missing') {
      assert.equal(fake.registeredSlots.length, 0)
      assert.ok(fake.logs.some((line) => line.includes('未提供 ui.registerSlot')))
    } else if (uiMode === 'register-throws') {
      assert.equal(fake.registeredSlots.length, 0)
      assert.ok(fake.logs.some((line) => line.includes('供应端点状态页登记被宿主拒绝') && line.includes('slot register rejected')))
    } else if (uiMode === 'register-only') {
      assert.equal(fake.registeredSlots.length, 1)
      assert.equal(fake.dataHandlers.length, 0)
      assert.ok(fake.logs.some((line) => line.includes('未提供 ui.onSlotData')))
    } else {
      assert.equal(fake.registeredSlots.length, 1)
      assert.equal(fake.dataHandlers.length, 0)
      assert.ok(fake.logs.some((line) => line.includes('数据处理器登记被宿主拒绝') && line.includes('slot data rejected')))
    }
    const models = await runModelsList(fake.context)
    assert.deepEqual(models, ['model-x'], uiMode + ': provider.run 封装仍可用')
    assert.equal(fake.runs.length, 1)
    assert.equal(fake.runs[0]?.options?.sourceId, DEEPSEEK_ANTHROPIC_SOURCE.id)
    deactivate()
  }
})

test('状态页不读取任何 API Key 字段,也不把密钥写入描述或日志', async () => {
  deactivate()
  const secret = 'sk-provider-switch-canary-012-do-not-display'
  const apiKeyKeys = [
    'deepseek-anthropic-api-key',
    'openai-api-key',
    'anthropic-api-key',
    'custom-openai-api-key',
    'custom-anthropic-api-key',
  ]
  const initial: Record<string, SettingValue> = {
    [PREFERRED_ENDPOINT_FIELD_KEY]: OPENAI_SOURCE.id,
    [CUSTOM_OPENAI_URL_FIELD_KEY]: 'https://gateway.example.com/v1',
  }
  for (const key of apiKeyKeys) initial[key] = secret
  const fake = createFakeContext({ initialValues: initial })
  const accessed = new Set<string>()
  const tracked = new Proxy(fake.values, {
    get(target, property, receiver) {
      if (typeof property === 'string') accessed.add(property)
      return Reflect.get(target, property, receiver)
    },
  })
  const trackedContext: PluginContext = {
    ...fake.context,
    settings: { ...fake.context.settings, values: () => tracked },
  }
  await activate(trackedContext)
  assert.equal(fake.registeredSlots.length, 1)
  const handler = fake.dataHandlers[0]?.handler
  assert.ok(handler !== undefined)
  assert.equal(JSON.stringify(fake.registeredSlots[0]?.descriptor).includes(secret), false)
  accessed.clear()
  const descriptor = handler('settings.page', PROVIDER_STATUS_PAGE_ID)
  assert.ok(descriptor !== null && descriptor !== undefined)
  assert.equal(JSON.stringify(descriptor).includes(secret), false)
  assert.equal(fake.logs.some((line) => line.includes(secret)), false)
  const allowed = new Set<string>([
    ...BUILTIN_SOURCES.map((source) => enabledFieldKey(source.id)),
    PREFERRED_ENDPOINT_FIELD_KEY,
    CUSTOM_OPENAI_URL_FIELD_KEY,
    CUSTOM_ANTHROPIC_URL_FIELD_KEY,
  ])
  for (const key of accessed) {
    assert.ok(allowed.has(key), '状态页读取了非白名单设置键: ' + key)
  }
  for (const key of apiKeyKeys) {
    assert.equal(accessed.has(key), false, '状态页不得读取 API Key 字段: ' + key)
  }
  deactivate()
})

test('AUTO_PREFERRED_ENDPOINT 在状态页显示为自动并按候选顺序选首个', async () => {
  deactivate()
  const fake = createFakeContext({ initialValues: { [PREFERRED_ENDPOINT_FIELD_KEY]: AUTO_PREFERRED_ENDPOINT } })
  await activate(fake.context)
  const descriptor = fake.dataHandlers[0]?.handler('settings.page', PROVIDER_STATUS_PAGE_ID)
  assert.ok(descriptor !== null && descriptor !== undefined)
  const summary = textOf(descriptor, 'preferred-summary').text
  assert.ok(summary.includes('首选供应端点设置: 自动(按内置优先级)'))
  assert.ok(summary.includes('本插件当前默认候选: DeepSeek 官方(Anthropic 形态) (deepseek-anthropic)'))
  deactivate()
})
