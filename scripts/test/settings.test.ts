/**
 * 设置表面与启停过滤的内存夹具测试:不联网、不依赖宿主。
 * 覆盖四块:设置表面登记(字段清单、类型与按宿主语言选词)、自定义端点注册(baseUrl 实例化)、
 * 启停过滤(run 前按 settings.values() 过滤)与无 Key 判定
 * (credential-missing 由引擎执行时给出,插件侧原样上抛)。
 * 宿主侧的表单渲染、值写入与凭证库不在本仓库的测试范围,由宿主仓库覆盖。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  activate,
  ANTHROPIC_SOURCE,
  AUTO_PREFERRED_ENDPOINT,
  BUILTIN_SOURCES,
  CUSTOM_ANTHROPIC_SOURCE,
  CUSTOM_OPENAI_SOURCE,
  createSettingsDescriptor,
  DEEPSEEK_ANTHROPIC_SOURCE,
  deactivate,
  enabledFieldKey,
  OPENAI_SOURCE,
  PREFERRED_ENDPOINT_FIELD_KEY,
  readAcceptedCustomSourceIds,
  readEndpointState,
  registerCustomSources,
  resolveTargetDescriptor,
  runModelsList,
  runTextGenerate,
  SETTING_DESCRIPTOR,
  withCustomBaseUrl,
  apiKeyFieldKey,
  CUSTOM_ANTHROPIC_URL_FIELD_KEY,
  CUSTOM_OPENAI_URL_FIELD_KEY,
} from '../../src/index.ts'
import type {
  EngineSourceDescriptor,
  PluginContext,
  ProviderRunOptions,
  ProviderRunResult,
  SettingDescriptor,
  SettingsLocale,
  SourceDescriptor,
} from '../../src/types.ts'

/* ---------- 夹具:带 settings 的上下文 ---------- */

interface FakeContext {
  readonly context: PluginContext
  readonly registered: EngineSourceDescriptor[]
  readonly unregistered: string[]
  readonly runs: {
    readonly capability: string
    readonly payload: unknown
    readonly options: ProviderRunOptions | undefined
  }[]
  readonly logs: string[]
  readonly settingValues: Record<string, string | number | boolean>
  readonly changeHandlers: ((change: unknown) => void)[]
  readonly disposedHandlers: ((change: unknown) => void)[]
  emitChange(change?: unknown): void
  registeredSettingDescriptor: SettingDescriptor | null
  readonly runResults: ProviderRunResult[]
  readonly runErrors: unknown[]
}

const createFakeContext = (): FakeContext => {
  const registered: EngineSourceDescriptor[] = []
  const unregistered: string[] = []
  const runs: { capability: string; payload: unknown; options: ProviderRunOptions | undefined }[] = []
  const logs: string[] = []
  const settingValues: Record<string, string | number | boolean> = {}
  const changeHandlers: ((change: unknown) => void)[] = []
  const disposedHandlers: ((change: unknown) => void)[] = []
  let registeredSettingDescriptor: SettingDescriptor | null = null
  const runResults: ProviderRunResult[] = []
  const runErrors: unknown[] = []

  const streamResult = async function* () {
    yield { type: 'text', text: 'hi' }
    yield { type: 'end', stopReason: 'end_turn' }
  }

  const context: PluginContext = {
    id: 'dsc-provider-switch',
    version: '0.1.2',
    log: (message) => {
      logs.push(message)
    },
    settings: {
      register: (descriptor) => {
        registeredSettingDescriptor = descriptor
        return () => {
          registeredSettingDescriptor = null
        }
      },
      values: () => ({ ...settingValues }),
      onChange: (handler) => {
        changeHandlers.push(handler)
        let disposed = false
        return () => {
          if (disposed) {
            return
          }
          disposed = true
          disposedHandlers.push(handler)
          const index = changeHandlers.indexOf(handler)
          if (index >= 0) {
            changeHandlers.splice(index, 1)
          }
        }
      },
    },
    provider: {
      registerSource: (descriptor) => {
        registered.push(descriptor)
      },
      unregisterSource: (id) => {
        unregistered.push(id)
      },
      run: async (capability: string, payload: unknown, options?: ProviderRunOptions) => {
        runs.push({ capability, payload, options })
        const runError = runErrors.shift()
        if (runError !== undefined) {
          throw runError
        }
        const result = runResults.shift()
        if (result !== undefined) {
          return result
        }
        return { kind: 'stream', events: streamResult() }
      },
    },
  }

  return {
    context,
    registered,
    unregistered,
    runs,
    logs,
    settingValues,
    changeHandlers,
    disposedHandlers,
    emitChange: (change = {}) => {
      for (const handler of [...changeHandlers]) {
        handler(change)
      }
    },
    get registeredSettingDescriptor() {
      return registeredSettingDescriptor
    },
    set registeredSettingDescriptor(value: SettingDescriptor | null) {
      registeredSettingDescriptor = value
    },
    runResults,
  runErrors,
  }
}

/** 包一层只拒绝指定描述的 registerSource,模拟宿主 URL 策略等注册前校验 */
const withRegisterRejection = (
  fake: FakeContext,
  rejected: (descriptor: EngineSourceDescriptor) => boolean,
  message = 'host rejected',
): PluginContext => ({
  ...fake.context,
  provider: {
    ...fake.context.provider,
    registerSource: (descriptor) => {
      if (rejected(descriptor)) {
        throw new Error(message + ': ' + descriptor.baseUrl)
      }
      fake.context.provider.registerSource(descriptor)
    },
  },
})

/** 每个用例从未激活开始,避免模块级激活状态互相影响 */
const reset = (): void => {
  deactivate()
}

/** 构造一个引擎执行时的 credential-missing 形态错误 */
const credentialMissingError = (): Error =>
  Object.assign(new Error("the api key is empty"), {
    name: 'PluginProviderRunError',
    code: 'credential-missing',
    capability: 'text.generate',
  })

/* ---------- 设置标签与字段规则 ---------- */

const EXPECTED_ZH_LABELS: Record<string, string> = {
  [PREFERRED_ENDPOINT_FIELD_KEY]: '首选供应端点',
  'deepseek-anthropic-enabled': '启用 DeepSeek 官方(Anthropic 形态)',
  'deepseek-anthropic-api-key': 'DeepSeek API Key(Anthropic 形态)',
  'openai-enabled': '启用 OpenAI 官方',
  'openai-api-key': 'OpenAI API Key',
  'anthropic-enabled': '启用 Anthropic 官方',
  'anthropic-api-key': 'Anthropic API Key',
  [CUSTOM_OPENAI_URL_FIELD_KEY]: '自定义 OpenAI 兼容端点 baseUrl(留空不注册)',
  'custom-openai-api-key': '自定义 OpenAI 兼容端点 API Key',
  [CUSTOM_ANTHROPIC_URL_FIELD_KEY]: '自定义 Anthropic 兼容端点 baseUrl(留空不注册)',
  'custom-anthropic-api-key': '自定义 Anthropic 兼容端点 API Key',
}

const EXPECTED_EN_LABELS: Record<string, string> = {
  [PREFERRED_ENDPOINT_FIELD_KEY]: 'Preferred provider endpoint',
  'deepseek-anthropic-enabled': 'Enable DeepSeek',
  'deepseek-anthropic-api-key': 'DeepSeek API Key (Anthropic format)',
  'openai-enabled': 'Enable OpenAI',
  'openai-api-key': 'OpenAI API Key',
  'anthropic-enabled': 'Enable Anthropic',
  'anthropic-api-key': 'Anthropic API Key',
  [CUSTOM_OPENAI_URL_FIELD_KEY]: 'Custom OpenAI-compatible baseUrl',
  'custom-openai-api-key': 'Custom OpenAI-compatible API Key',
  [CUSTOM_ANTHROPIC_URL_FIELD_KEY]: 'Custom Anthropic-compatible baseUrl',
  'custom-anthropic-api-key': 'Custom Anthropic-compatible API Key',
}

const labelsOf = (locale: SettingsLocale): Record<string, string | undefined> =>
  Object.fromEntries(
    createSettingsDescriptor(locale).fields.map((field) => [field.key, field.label]),
  ) as Record<string, string | undefined>

/** 按运行时规范 5.9 的字段规则检查一份设置描述;返回问题清单,空数组即全部通过 */
const checkSettingDescriptor = (descriptor: ReturnType<typeof createSettingsDescriptor>): string[] => {
  const problems: string[] = []
  const bytes = new TextEncoder().encode(JSON.stringify(descriptor)).byteLength
  if (descriptor.fields.length > 32) problems.push('字段数超过 32')
  if (bytes > 8 * 1024) problems.push('描述序列化后超过 8KB: ' + String(bytes))
  const seen = new Set<string>()
  for (const field of descriptor.fields) {
    if (!/^[a-z][a-z0-9-]{0,63}$/.test(field.key)) problems.push('非法 key: ' + field.key)
    if (seen.has(field.key)) problems.push('重复 key: ' + field.key)
    seen.add(field.key)
    if (!['switch', 'select', 'number', 'text', 'secret'].includes(field.type)) {
      problems.push('未知字段类型: ' + field.type)
    }
    const labelLength = field.label === undefined ? 0 : [...field.label].length
    if (labelLength < 1 || labelLength > 40) {
      problems.push('标签须为 1 到 40 字符(' + String(labelLength) + '): ' + field.key)
    }
    if (field.type === 'secret') {
      if (field.default !== undefined) problems.push('secret 不得有默认值: ' + field.key)
      if (field.sourceCredential === undefined) problems.push('secret 缺 sourceCredential: ' + field.key)
    } else {
      if (field.default === undefined) problems.push('非 secret 缺默认值: ' + field.key)
      if (field.sourceCredential !== undefined) problems.push('非 secret 不得带 sourceCredential: ' + field.key)
      if (field.type === 'switch' && typeof field.default !== 'boolean') {
        problems.push('switch 默认值须为布尔: ' + field.key)
      }
      if (field.type === 'text' && typeof field.default !== 'string') {
        problems.push('text 默认值须为字符串: ' + field.key)
      }
      if (field.type === 'select' && typeof field.default !== 'string') {
        problems.push('select 默认值须为字符串: ' + field.key)
      }
    }
    if (field.type !== 'select' && field.options !== undefined) {
      problems.push('非 select 字段不得带 options: ' + field.key)
    }
    if (field.type === 'select') {
      const options = field.options
      if (options === undefined || options.length < 2 || options.length > 32) {
        problems.push('select 须有 2 到 32 个选项: ' + field.key)
      } else {
        const optionValues = new Set<string>()
        for (const option of options) {
          if (typeof option.value !== 'string' || option.value === '') {
            problems.push('select 选项 value 须为非空字符串: ' + field.key)
          } else if (optionValues.has(option.value)) {
            problems.push('select 选项 value 重复: ' + field.key + '/' + option.value)
          } else {
            optionValues.add(option.value)
          }
          const optionLabelLength = typeof option.label === 'string' ? [...option.label].length : 0
          if (optionLabelLength < 1 || optionLabelLength > 40) {
            problems.push(
              'select 选项标签须为 1 到 40 字符(' +
                String(optionLabelLength) +
                '): ' +
                field.key +
                '/' +
                option.value,
            )
          }
        }
        if (typeof field.default === 'string' && !optionValues.has(field.default)) {
          problems.push('select 默认值不在选项中: ' + field.key)
        }
      }
    }
    if (field.type === 'text' && typeof field.default === 'string' && field.maxLength !== undefined) {
      if (field.default.length > field.maxLength) problems.push('默认值超过 maxLength: ' + field.key)
    }
  }
  return problems
}

/* ---------- 1. 设置表面登记 ---------- */

test('activate: 先注册内置端点,再登记设置表面', async () => {
  reset()
  const fake = createFakeContext()
  await activate(fake.context)
  assert.equal(fake.registered.length, 3)
  assert.ok(fake.registeredSettingDescriptor !== null)
  assert.ok(fake.logs.some((message) => message.includes('已登记设置表面')))
})

test('activate: settings.locale 返回 en-US 时按英文描述登记设置表面', async () => {
  reset()
  const fake = createFakeContext()
  const localized: PluginContext = {
    ...fake.context,
    settings: { ...fake.context.settings, locale: async () => 'en-US' },
  }
  await activate(localized)
  const descriptor = fake.registeredSettingDescriptor
  assert.ok(descriptor !== null)
  assert.deepEqual(descriptor, createSettingsDescriptor('en-US'))
  const labels = new Map(descriptor.fields.map((field) => [field.key, field.label]))
  assert.equal(labels.get('deepseek-anthropic-enabled'), 'Enable DeepSeek')
  assert.equal(labels.get('deepseek-anthropic-api-key'), 'DeepSeek API Key (Anthropic format)')
  assert.equal(labels.get(CUSTOM_OPENAI_URL_FIELD_KEY), 'Custom OpenAI-compatible baseUrl')
  assert.equal(fake.registered.length, 3, '英文界面下内置端点照常注册')
  assert.equal(fake.changeHandlers.length, 1, '英文界面下设置变更订阅照常建立')
  assert.ok(fake.logs.some((message) => message.includes('已登记设置表面') && message.includes('en-US')))
})

test('activate: settings.locale 返回 zh-CN 时按中文描述登记设置表面', async () => {
  reset()
  const fake = createFakeContext()
  const localized: PluginContext = {
    ...fake.context,
    settings: { ...fake.context.settings, locale: async () => 'zh-CN' },
  }
  await activate(localized)
  assert.deepEqual(fake.registeredSettingDescriptor, SETTING_DESCRIPTOR)
  const labels = new Map(SETTING_DESCRIPTOR.fields.map((field) => [field.key, field.label]))
  assert.equal(labels.get('deepseek-anthropic-enabled'), '启用 DeepSeek 官方(Anthropic 形态)')
  assert.equal(labels.get(CUSTOM_ANTHROPIC_URL_FIELD_KEY), '自定义 Anthropic 兼容端点 baseUrl(留空不注册)')
})

test('activate: settings.locale 缺失时只写日志并回退中文描述', async () => {
  reset()
  const fake = createFakeContext()
  assert.equal('locale' in fake.context.settings, false)
  await activate(fake.context)
  assert.deepEqual(fake.registeredSettingDescriptor, SETTING_DESCRIPTOR)
  assert.equal(fake.registered.length, 3)
  assert.ok(
    fake.logs.some(
      (message) => message.includes('未提供 settings.locale') && message.includes('回退 zh-CN'),
    ),
  )
})

test('activate: settings.locale 返回非 en-US 的语言值时回退中文描述', async () => {
  reset()
  const fake = createFakeContext()
  const localized: PluginContext = {
    ...fake.context,
    settings: { ...fake.context.settings, locale: async () => 'fr-FR' as SettingsLocale },
  }
  await activate(localized)
  assert.deepEqual(fake.registeredSettingDescriptor, SETTING_DESCRIPTOR)
})

test('activate: settings.locale 抛错时回退中文描述且仍完成其余注册', async () => {
  reset()
  const fake = createFakeContext()
  fake.settingValues[CUSTOM_OPENAI_URL_FIELD_KEY] = 'https://gw.example.com/v1'
  const localized: PluginContext = {
    ...fake.context,
    settings: {
      ...fake.context.settings,
      locale: async () => {
        throw new Error('locale failed')
      },
    },
  }
  await assert.doesNotReject(() => activate(localized))
  assert.deepEqual(fake.registeredSettingDescriptor, SETTING_DESCRIPTOR)
  assert.equal(fake.registered.length, 4, '三个内置端点与一个自定义端点都照常注册')
  assert.equal(fake.changeHandlers.length, 1, '设置变更订阅照常建立')
  assert.ok(
    fake.logs.some(
      (message) =>
        message.includes('读取宿主语言失败') && message.includes('locale failed') && message.includes('回退 zh-CN'),
    ),
  )
})

test('SETTING_DESCRIPTOR: 每个内置端点一个启用开关与一个 API Key 字段', () => {
  const byKey = new Map(SETTING_DESCRIPTOR.fields.map((field) => [field.key, field]))
  for (const descriptor of BUILTIN_SOURCES) {
    const switchField = byKey.get(enabledFieldKey(descriptor.id))
    assert.ok(switchField !== undefined, '缺启用开关字段: ' + descriptor.id)
    assert.equal(switchField.type, 'switch')
    assert.equal(switchField.default, true)

    const keyField = byKey.get(apiKeyFieldKey(descriptor.id))
    assert.ok(keyField !== undefined, '缺 API Key 字段: ' + descriptor.id)
    assert.equal(keyField.type, 'secret')
    assert.equal(keyField.default, undefined, 'secret 字段不得有默认值: ' + descriptor.id)
    assert.deepEqual(
      keyField.sourceCredential,
      { sourceId: descriptor.id, baseUrl: descriptor.endpoints.base },
      '内置 API Key 应映射到同 id、同基址的 source credential: ' + descriptor.id
    )
  }
})

test('SETTING_DESCRIPTOR: 两个自定义 baseUrl 文本字段,默认空串', () => {
  const byKey = new Map(SETTING_DESCRIPTOR.fields.map((field) => [field.key, field]))
  for (const key of [CUSTOM_OPENAI_URL_FIELD_KEY, CUSTOM_ANTHROPIC_URL_FIELD_KEY]) {
    const field = byKey.get(key)
    assert.ok(field !== undefined, '缺字段: ' + key)
    assert.equal(field.type, 'text')
    assert.equal(field.default, '', 'baseUrl 字段默认空串,留空即不注册')
  }
})

test('SETTING_DESCRIPTOR: 自定义端点各有 API Key 字段, 映射到同份描述的 baseUrl 字段', () => {
  const byKey = new Map(SETTING_DESCRIPTOR.fields.map((field) => [field.key, field]))
  const cases = [
    [CUSTOM_OPENAI_SOURCE, CUSTOM_OPENAI_URL_FIELD_KEY],
    [CUSTOM_ANTHROPIC_SOURCE, CUSTOM_ANTHROPIC_URL_FIELD_KEY],
  ] as const
  for (const [descriptor, baseUrlFieldKey] of cases) {
    const keyField = byKey.get(apiKeyFieldKey(descriptor.id))
    assert.ok(keyField !== undefined, '缺自定义端点 API Key 字段: ' + descriptor.id)
    assert.equal(keyField.type, 'secret')
    assert.equal(keyField.default, undefined, 'secret 字段不得有默认值: ' + descriptor.id)
    assert.deepEqual(keyField.sourceCredential, {
      sourceId: descriptor.id,
      baseUrlFieldKey,
    })
    const baseField = byKey.get(baseUrlFieldKey)
    assert.ok(baseField !== undefined)
    assert.equal(baseField.type, 'text')
    assert.equal(baseField.default, '')
  }
})

test('SETTING_DESCRIPTOR: 字段键全部合法且不重复', () => {
  const keys = SETTING_DESCRIPTOR.fields.map((field) => field.key)
  assert.equal(new Set(keys).size, keys.length)
  assert.deepEqual(keys, [
    PREFERRED_ENDPOINT_FIELD_KEY,
    'deepseek-anthropic-enabled',
    'deepseek-anthropic-api-key',
    'openai-enabled',
    'openai-api-key',
    'anthropic-enabled',
    'anthropic-api-key',
    CUSTOM_OPENAI_URL_FIELD_KEY,
    apiKeyFieldKey(CUSTOM_OPENAI_SOURCE.id),
    CUSTOM_ANTHROPIC_URL_FIELD_KEY,
    apiKeyFieldKey(CUSTOM_ANTHROPIC_SOURCE.id),
  ])
})

test('SETTING_DESCRIPTOR: 11 个字段, 5 个 secret 都有合法映射, 描述不超过 8KB', () => {
  assert.equal(SETTING_DESCRIPTOR.fields.length, 11)
  assert.ok(SETTING_DESCRIPTOR.fields.length <= 32)
  const bytes = new TextEncoder().encode(JSON.stringify(SETTING_DESCRIPTOR)).byteLength
  assert.ok(bytes <= 8 * 1024, '描述序列化后 ' + String(bytes) + ' 字节')
  const byKey = new Map(SETTING_DESCRIPTOR.fields.map((field) => [field.key, field]))
  const allSources = [...BUILTIN_SOURCES, CUSTOM_OPENAI_SOURCE, CUSTOM_ANTHROPIC_SOURCE]
  const secrets = SETTING_DESCRIPTOR.fields.filter((field) => field.type === 'secret')
  assert.equal(secrets.length, 5)
  for (const field of secrets) {
    assert.equal(field.default, undefined, 'secret 字段不得有默认值: ' + field.key)
    const mapping = field.sourceCredential
    assert.ok(mapping !== undefined, 'secret 字段缺 sourceCredential 映射: ' + field.key)
    if (mapping === undefined) {
      continue
    }
    const source = allSources.find((descriptor) => descriptor.id === mapping.sourceId)
    assert.ok(source !== undefined, '映射的 sourceId 不是本插件登记的端点: ' + mapping.sourceId)
    const hasFixed = mapping.baseUrl !== undefined
    const hasField = mapping.baseUrlFieldKey !== undefined
    assert.notEqual(hasFixed, hasField, 'baseUrl 与 baseUrlFieldKey 必须二选一: ' + field.key)
    if (hasField) {
      const baseField = byKey.get(mapping.baseUrlFieldKey ?? '')
      assert.ok(baseField !== undefined, 'baseUrlFieldKey 必须指向同份描述的字段: ' + field.key)
      assert.equal(baseField.type, 'text')
    } else {
      assert.equal(mapping.baseUrl, source?.endpoints.base, '固定映射应与端点描述的真实 baseUrl 一致')
    }
  }
})

test('createSettingsDescriptor: zh-CN 保留原中文标签, SETTING_DESCRIPTOR 即其兼容快照', () => {
  const zh = createSettingsDescriptor('zh-CN')
  assert.deepEqual(zh, SETTING_DESCRIPTOR)
  assert.deepEqual(labelsOf('zh-CN'), EXPECTED_ZH_LABELS)
  assert.equal(zh.fields.length, 11)
})

test('createSettingsDescriptor: en-US 为 11 个字段生成英文标签且不含中文', () => {
  const en = createSettingsDescriptor('en-US')
  assert.equal(en.fields.length, 11)
  assert.deepEqual(labelsOf('en-US'), EXPECTED_EN_LABELS)
  for (const field of en.fields) {
    const label = field.label
    assert.ok(label !== undefined, '英文标签不得缺失: ' + field.key)
    assert.match(label, /^[\x20-\x7E]+$/, '英文标签只使用可直接显示的 ASCII: ' + field.key)
    assert.ok(!/[\u3400-\u9fff]/.test(label), '英文标签不得含中文: ' + field.key)
    assert.ok([...label].length >= 1 && [...label].length <= 40, '英文标签须为 1 到 40 字符: ' + field.key)
  }
})

test('createSettingsDescriptor: 中英描述的字段结构、默认值与 sourceCredential 完全一致且通过字段规则', () => {
  const zh = createSettingsDescriptor('zh-CN')
  const en = createSettingsDescriptor('en-US')
  const withoutLabels = (fields: ReturnType<typeof createSettingsDescriptor>['fields']) =>
    fields.map((field) => ({
      ...field,
      label: '',
      ...(field.options === undefined
        ? {}
        : { options: field.options.map((option) => ({ value: option.value, label: '' })) }),
    }))
  assert.deepEqual(withoutLabels(en.fields), withoutLabels(zh.fields))
  assert.deepEqual(en.fields.map((field) => field.key), zh.fields.map((field) => field.key))
  assert.deepEqual(checkSettingDescriptor(zh), [])
  assert.deepEqual(checkSettingDescriptor(en), [])
  assert.ok(
    checkSettingDescriptor({
      fields: [{ key: 'Bad Key', type: 'secret', label: '', default: 'not-allowed' }],
    }).length >= 3,
    '字段规则检查本身应能发现非法 key、空标签与 secret 默认值',
  )
})

test('settings.register 被引擎拒绝时只写日志,不拖住端点注册', async () => {
  reset()
  const fake = createFakeContext()
  const throwing: PluginContext = {
    ...fake.context,
    settings: {
      register: () => {
        throw Object.assign(new Error('rejected'), { name: 'PluginSettingsError', code: 'invalid-default' })
      },
      values: () => ({})
    },
  }
  await activate(throwing)
  assert.equal(fake.registered.length, 3, '设置表面挂不上不拖住端点注册')
  assert.ok(fake.logs.some((message) => message.includes('设置表面登记被引擎拒绝')))
})

/* ---------- 2. 自定义端点注册 ---------- */

test('activate: 自定义 baseUrl 留空不注册自定义端点', async () => {
  reset()
  const fake = createFakeContext()
  await activate(fake.context)
  assert.deepEqual(fake.registered.map((descriptor) => descriptor.id), ['deepseek-anthropic', 'openai', 'anthropic'])
})

test('activate: 填了合法 baseUrl 时注册两个自定义端点', async () => {
  reset()
  const fake = createFakeContext()
  fake.settingValues[CUSTOM_OPENAI_URL_FIELD_KEY] = 'https://gw.example.com/v1'
  fake.settingValues[CUSTOM_ANTHROPIC_URL_FIELD_KEY] = 'https://relay.example.com'
  await activate(fake.context)
  const ids = fake.registered.map((descriptor) => descriptor.id)
  assert.deepEqual(ids, ['deepseek-anthropic', 'openai', 'anthropic', 'custom-openai', 'custom-anthropic'])
  const customOpenai = fake.registered[3]
  assert.ok(customOpenai !== undefined)
  assert.equal(customOpenai.baseUrl, 'https://gw.example.com/v1')
  assert.equal(customOpenai.format, 'openai-chat')
  const customAnthropic = fake.registered[4]
  assert.ok(customAnthropic !== undefined)
  assert.equal(customAnthropic.baseUrl, 'https://relay.example.com')
  assert.equal(customAnthropic.format, 'anthropic-messages')
})

test('activate: 非法 baseUrl 不注册,只跳过', async () => {
  reset()
  const fake = createFakeContext()
  fake.settingValues[CUSTOM_OPENAI_URL_FIELD_KEY] = 'ftp://gw.example.com'
  fake.settingValues[CUSTOM_ANTHROPIC_URL_FIELD_KEY] = '   '
  await activate(fake.context)
  const ids = fake.registered.map((descriptor) => descriptor.id)
  assert.deepEqual(ids, ['deepseek-anthropic', 'openai', 'anthropic'])
})

test('readEndpointState: baseUrl 去空白与尾部斜杠', () => {
  reset()
  const fake = createFakeContext()
  fake.settingValues[CUSTOM_OPENAI_URL_FIELD_KEY] = '  https://gw.example.com/v1/  '
  const state = readEndpointState(fake.context)
  assert.equal(state.customSources.length, 1)
  assert.equal(state.customSources[0]?.endpoints.base, 'https://gw.example.com/v1')
})

test('withCustomBaseUrl: 模板其余字段原样保留', () => {
  const source = withCustomBaseUrl(CUSTOM_ANTHROPIC_SOURCE, 'https://relay.example.com')
  assert.equal(source.id, 'custom-anthropic')
  assert.deepEqual(source.capabilities, CUSTOM_ANTHROPIC_SOURCE.capabilities)
  assert.deepEqual(source.credential, CUSTOM_ANTHROPIC_SOURCE.credential)
  assert.equal(source.endpoints.base, 'https://relay.example.com')
  assert.notEqual(source, CUSTOM_ANTHROPIC_SOURCE, '不得改写模板本体')
})

/* ---------- 3. 启停过滤 ---------- */

test('resolveTargetDescriptor: 默认全启用时取 deepseek-anthropic', () => {
  reset()
  const fake = createFakeContext()
  const target = resolveTargetDescriptor(fake.context)
  assert.equal(target.id, 'deepseek-anthropic')
})

test('runTextGenerate: 停用默认端点后落到下一个启用的内置端点', async () => {
  reset()
  const fake = createFakeContext()
  fake.settingValues[enabledFieldKey(DEEPSEEK_ANTHROPIC_SOURCE.id)] = false
  await runTextGenerate(fake.context, { model: 'deepseek-chat', messages: [] })
  assert.equal(fake.runs.length, 1)
  assert.deepEqual(fake.runs[0]?.options, { sourceId: 'openai' })
  // 校验口径随之切换:openai 描述的 maxTokens 无上界,393216 不被拒
  await runTextGenerate(fake.context, { model: 'deepseek-chat', messages: [], maxTokens: 393216 })
  assert.deepEqual(fake.runs[1]?.options, { sourceId: 'openai' })
})

test('runTextGenerate: 启用 openai 并停用 deepseek 时 sourceId 为 openai', async () => {
  reset()
  const fake = createFakeContext()
  fake.settingValues[enabledFieldKey(DEEPSEEK_ANTHROPIC_SOURCE.id)] = false
  fake.settingValues[enabledFieldKey(OPENAI_SOURCE.id)] = true
  await runTextGenerate(fake.context, { model: 'gpt-test', messages: [] })
  assert.equal(fake.runs.length, 1)
  assert.deepEqual(fake.runs[0]?.options, { sourceId: 'openai' })
})

test('runTextGenerate: 显式 descriptor 时 sourceId 取该描述的 id', async () => {
  reset()
  const fake = createFakeContext()
  await runTextGenerate(
    fake.context,
    { model: 'claude', messages: [], maxTokens: 1024 },
    ANTHROPIC_SOURCE,
  )
  assert.equal(fake.runs.length, 1)
  assert.deepEqual(fake.runs[0]?.options, { sourceId: 'anthropic' })
})

test('runTextGenerate: 显式自定义描述时 sourceId 取自定义端点 id', async () => {
  reset()
  const fake = createFakeContext()
  const custom = withCustomBaseUrl(CUSTOM_OPENAI_SOURCE, 'https://gw.example.com/v1')
  await runTextGenerate(fake.context, { model: 'gpt-test', messages: [] }, custom)
  assert.equal(fake.runs.length, 1)
  assert.deepEqual(fake.runs[0]?.options, { sourceId: 'custom-openai' })
})

test('runTextGenerate: 显式传入被停用的端点按 endpoint-disabled 拒绝', async () => {
  reset()
  const fake = createFakeContext()
  fake.settingValues[enabledFieldKey(ANTHROPIC_SOURCE.id)] = false
  await assert.rejects(
    runTextGenerate(fake.context, { model: 'claude', messages: [] }, ANTHROPIC_SOURCE),
    (error: unknown) =>
      (error as { code?: string }).code === 'endpoint-disabled' &&
      (error as Error).message.includes('已被设置停用'),
  )
  assert.equal(fake.runs.length, 0, '停用端点不发 run,不花额度')
})

test('runTextGenerate: 全部停用且无自定义端点时拒绝', async () => {
  reset()
  const fake = createFakeContext()
  for (const descriptor of BUILTIN_SOURCES) {
    fake.settingValues[enabledFieldKey(descriptor.id)] = false
  }
  await assert.rejects(
    runTextGenerate(fake.context, { model: 'deepseek-chat', messages: [] }),
    (error: unknown) => (error as { code?: string }).code === 'endpoint-disabled',
  )
})

test('runTextGenerate: 全部内置停用时落到可用的自定义端点', async () => {
  reset()
  const fake = createFakeContext()
  for (const descriptor of BUILTIN_SOURCES) {
    fake.settingValues[enabledFieldKey(descriptor.id)] = false
  }
  fake.settingValues[CUSTOM_OPENAI_URL_FIELD_KEY] = 'https://gw.example.com/v1'
  await runTextGenerate(fake.context, { model: 'deepseek-chat', messages: [] })
  assert.equal(fake.runs.length, 1)
  assert.deepEqual(fake.runs[0]?.options, { sourceId: 'custom-openai' })
})

test('resolveTargetDescriptor: 显式传自定义端点不查开关', () => {
  reset()
  const fake = createFakeContext()
  for (const descriptor of BUILTIN_SOURCES) {
    fake.settingValues[enabledFieldKey(descriptor.id)] = false
  }
  const custom: SourceDescriptor = withCustomBaseUrl(CUSTOM_OPENAI_SOURCE, 'https://gw.example.com')
  const target = resolveTargetDescriptor(fake.context, custom)
  assert.equal(target.id, 'custom-openai')
})

test('runModelsList: 目标端点被停用时拒绝,不发 run', async () => {
  reset()
  const fake = createFakeContext()
  fake.settingValues[enabledFieldKey(DEEPSEEK_ANTHROPIC_SOURCE.id)] = false
  await assert.rejects(
    runModelsList(fake.context, DEEPSEEK_ANTHROPIC_SOURCE),
    (error: unknown) => (error as { code?: string }).code === 'endpoint-disabled',
  )
  assert.equal(fake.runs.length, 0)

  // 全部停用同样拒绝
  for (const descriptor of BUILTIN_SOURCES) {
    fake.settingValues[enabledFieldKey(descriptor.id)] = false
  }
  await assert.rejects(
    runModelsList(fake.context),
    (error: unknown) => (error as { code?: string }).code === 'endpoint-disabled',
  )
})

test('runModelsList: 启停过滤通过后照常执行', async () => {
  reset()
  const fake = createFakeContext()
  fake.settingValues[enabledFieldKey(DEEPSEEK_ANTHROPIC_SOURCE.id)] = false
  fake.runResults.push({ kind: 'models', models: [{ id: 'm1' }] })
  const ids = await runModelsList(fake.context)
  assert.deepEqual([...ids], ['m1'])
  assert.equal(fake.runs[0]?.capability, 'models.list')
  assert.deepEqual(fake.runs[0]?.options, { sourceId: 'openai' })
})

test('runModelsList: 启用 openai 并停用 deepseek 时 sourceId 为 openai', async () => {
  reset()
  const fake = createFakeContext()
  fake.settingValues[enabledFieldKey(DEEPSEEK_ANTHROPIC_SOURCE.id)] = false
  fake.settingValues[enabledFieldKey(OPENAI_SOURCE.id)] = true
  fake.runResults.push({ kind: 'models', models: [{ id: 'm-openai' }] })
  const ids = await runModelsList(fake.context)
  assert.deepEqual([...ids], ['m-openai'])
  assert.equal(fake.runs.length, 1)
  assert.deepEqual(fake.runs[0]?.options, { sourceId: 'openai' })
})

test('runModelsList: 显式 descriptor 时 sourceId 取该描述的 id', async () => {
  reset()
  const fake = createFakeContext()
  fake.runResults.push({ kind: 'models', models: [{ id: 'm1' }] })
  await runModelsList(fake.context, ANTHROPIC_SOURCE)
  assert.deepEqual(fake.runs[0]?.options, { sourceId: 'anthropic' })
})

test('runModelsList: 显式自定义描述时 sourceId 取自定义端点 id', async () => {
  reset()
  const fake = createFakeContext()
  const custom = withCustomBaseUrl(CUSTOM_OPENAI_SOURCE, 'https://gw.example.com/v1')
  fake.runResults.push({ kind: 'models', models: [] })
  await runModelsList(fake.context, custom)
  assert.deepEqual(fake.runs[0]?.options, { sourceId: 'custom-openai' })
})

test('runModelsList: 全部内置停用时 sourceId 取可用的自定义端点', async () => {
  reset()
  const fake = createFakeContext()
  for (const descriptor of BUILTIN_SOURCES) {
    fake.settingValues[enabledFieldKey(descriptor.id)] = false
  }
  fake.settingValues[CUSTOM_OPENAI_URL_FIELD_KEY] = 'https://gw.example.com/v1'
  fake.runResults.push({ kind: 'models', models: [{ id: 'm-custom' }] })
  const ids = await runModelsList(fake.context)
  assert.deepEqual([...ids], ['m-custom'])
  assert.equal(fake.runs.length, 1)
  assert.deepEqual(fake.runs[0]?.options, { sourceId: 'custom-openai' })
})

test('settings.values() 抛错时按未配置处理:内置全启用,自定义不推导', async () => {
  reset()
  const fake = createFakeContext()
  const broken: PluginContext = {
    ...fake.context,
    settings: {
      register: () => () => {},
      values: () => {
        throw new Error('PluginCapabilityError')
      },
    },
  }
  const state = readEndpointState(broken)
  assert.deepEqual(state.enabledBuiltinIds, BUILTIN_SOURCES.map((descriptor) => descriptor.id))
  assert.equal(state.customSources.length, 0)
  assert.equal(state.preferredId, null, '设置读取失败时偏好按 null 处理')
  assert.equal(resolveTargetDescriptor(broken).id, 'deepseek-anthropic', '偏好读取失败仍回退原候选首项')
  fake.runResults.push({ kind: 'models', models: [] })
  await runModelsList(broken)
})

/* ---------- 4. 无 Key 判定 ---------- */

/**
 * secret 字段在 settings.values() 里完全不出现,插件侧看不到「是否已配置」;
 * 无 Key 的端点由引擎在执行时抛 credential-missing,封装原样上抛,
 * 启停过滤不吞它、也不为它换端点。
 */
test('runTextGenerate: 端点启用但无 Key 时 credential-missing 原样抛出', async () => {
  reset()
  const fake = createFakeContext()
  fake.runErrors.push(credentialMissingError())
  await assert.rejects(
    runTextGenerate(fake.context, { model: 'deepseek-chat', messages: [] }),
    (error: unknown) =>
      (error as { code?: string }).code === 'credential-missing' &&
      (error as { name?: string }).name === 'PluginProviderRunError',
  )
})

test('runModelsList: 无 Key 时的 credential-missing 原样抛出', async () => {
  reset()
  const fake = createFakeContext()
  fake.runErrors.push(credentialMissingError())
  await assert.rejects(
    runModelsList(fake.context),
    (error: unknown) => (error as { code?: string }).code === 'credential-missing',
  )
})

test('端点停用时无 Key 不再暴露:停用优先于执行,不产生 credential-missing', async () => {
  reset()
  const fake = createFakeContext()
  fake.runErrors.push(credentialMissingError())
  fake.settingValues[enabledFieldKey(DEEPSEEK_ANTHROPIC_SOURCE.id)] = false
  fake.settingValues[enabledFieldKey(OPENAI_SOURCE.id)] = false
  fake.settingValues[enabledFieldKey(ANTHROPIC_SOURCE.id)] = false
  await assert.rejects(
    runTextGenerate(fake.context, { model: 'deepseek-chat', messages: [] }),
    (error: unknown) => (error as { code?: string }).code === 'endpoint-disabled',
  )
  assert.equal(fake.runs.length, 0, '停用端点连执行都不发起,轮不到凭证判定')
})

test('凭据形态只进描述不进设置:secret 值不被任何读取路径带出', () => {
  reset()
  const fake = createFakeContext()
  // 宿主不会把 secret 值放进 values();即便夹具误放,插件侧也不读它
  fake.settingValues[apiKeyFieldKey(DEEPSEEK_ANTHROPIC_SOURCE.id)] = 'sk-secret'
  const state = readEndpointState(fake.context)
  assert.deepEqual(state.enabledBuiltinIds, BUILTIN_SOURCES.map((descriptor) => descriptor.id))
  assert.equal(state.customSources.length, 0)
})

/* ---------- 5. 设置变更订阅与自定义端点声明同步 ---------- */

const customCalls = (fake: FakeContext, id: string): EngineSourceDescriptor[] =>
  fake.registered.filter((descriptor) => descriptor.id === id)

test('设置变更: 自定义 baseUrl 从 A 改 B 后重新登记新描述且不注销', async () => {
  reset()
  const fake = createFakeContext()
  fake.settingValues[CUSTOM_OPENAI_URL_FIELD_KEY] = 'https://a.example.com/v1'
  await activate(fake.context)
  assert.equal(fake.changeHandlers.length, 1, '激活时订阅设置变更')
  assert.equal(customCalls(fake, CUSTOM_OPENAI_SOURCE.id).length, 1)

  fake.settingValues[CUSTOM_OPENAI_URL_FIELD_KEY] = 'https://b.example.com/v1'
  fake.emitChange({ kind: 'changed' })

  const calls = customCalls(fake, CUSTOM_OPENAI_SOURCE.id)
  assert.equal(calls.length, 2)
  assert.equal(calls[1]?.id, CUSTOM_OPENAI_SOURCE.id)
  assert.equal(calls[1]?.baseUrl, 'https://b.example.com/v1')
  assert.equal(calls[1]?.format, 'openai-chat')
  assert.deepEqual(fake.unregistered, [])
  assert.ok(
    fake.logs.some((message) =>
      message.includes('已注册自定义端点 custom-openai (https://b.example.com/v1)'),
    ),
  )
})

test('设置变更: 清空 baseUrl 后注销对应 custom id, 重复变更不重复注销', async () => {
  reset()
  const fake = createFakeContext()
  fake.settingValues[CUSTOM_OPENAI_URL_FIELD_KEY] = 'https://a.example.com/v1'
  await activate(fake.context)

  fake.settingValues[CUSTOM_OPENAI_URL_FIELD_KEY] = ''
  fake.emitChange({ kind: 'reset' })
  assert.deepEqual(fake.unregistered, [CUSTOM_OPENAI_SOURCE.id])
  assert.equal(customCalls(fake, CUSTOM_OPENAI_SOURCE.id).length, 1)
  assert.ok(fake.logs.some((message) => message.includes('已注销自定义端点 custom-openai')))

  fake.emitChange({ kind: 'reset' })
  assert.deepEqual(fake.unregistered, [CUSTOM_OPENAI_SOURCE.id], '集合已清理, 不重复注销')
})

test('设置变更: 新增 baseUrl 后注册自定义端点', async () => {
  reset()
  const fake = createFakeContext()
  await activate(fake.context)
  assert.equal(customCalls(fake, CUSTOM_ANTHROPIC_SOURCE.id).length, 0)

  fake.settingValues[CUSTOM_ANTHROPIC_URL_FIELD_KEY] = 'https://relay.example.com'
  fake.emitChange({ kind: 'added' })
  const calls = customCalls(fake, CUSTOM_ANTHROPIC_SOURCE.id)
  assert.equal(calls.length, 1)
  assert.equal(calls[0]?.baseUrl, 'https://relay.example.com')
  assert.equal(calls[0]?.format, 'anthropic-messages')
  assert.deepEqual(fake.unregistered, [])
})

test('设置变更: 只清空一个自定义端点时另一个保持登记且不注销', async () => {
  reset()
  const fake = createFakeContext()
  fake.settingValues[CUSTOM_OPENAI_URL_FIELD_KEY] = 'https://gw.example.com/v1'
  fake.settingValues[CUSTOM_ANTHROPIC_URL_FIELD_KEY] = 'https://relay.example.com'
  await activate(fake.context)
  assert.equal(customCalls(fake, CUSTOM_OPENAI_SOURCE.id).length, 1)
  assert.equal(customCalls(fake, CUSTOM_ANTHROPIC_SOURCE.id).length, 1)

  fake.settingValues[CUSTOM_OPENAI_URL_FIELD_KEY] = '   '
  fake.emitChange({ kind: 'changed' })
  assert.deepEqual(fake.unregistered, [CUSTOM_OPENAI_SOURCE.id])
  const anthropicCalls = customCalls(fake, CUSTOM_ANTHROPIC_SOURCE.id)
  assert.equal(anthropicCalls.length, 2, '每次设置变更都重新登记当前自定义端点')
  assert.equal(anthropicCalls[1]?.baseUrl, 'https://relay.example.com')
})

test('设置变更: 内置端点启停只影响执行过滤, 不注销或重登记内置声明', async () => {
  reset()
  const fake = createFakeContext()
  fake.settingValues[enabledFieldKey(DEEPSEEK_ANTHROPIC_SOURCE.id)] = false
  await activate(fake.context)
  const before = fake.registered.length
  assert.equal(before, 3, '启停开关不影响内置端点注册')

  fake.emitChange({ kind: 'changed' })
  assert.equal(fake.registered.length, before)
  assert.deepEqual(fake.unregistered, [])
})

test('deactivate: 调用 onChange 返回的 disposer, 之后旧回调不再刷新', async () => {
  reset()
  const fake = createFakeContext()
  fake.settingValues[CUSTOM_OPENAI_URL_FIELD_KEY] = 'https://a.example.com/v1'
  await activate(fake.context)
  assert.equal(fake.changeHandlers.length, 1)
  const handler = fake.changeHandlers[0]
  assert.ok(handler !== undefined)

  deactivate()
  assert.equal(fake.disposedHandlers.length, 1)
  assert.equal(fake.disposedHandlers[0], handler)
  assert.equal(fake.changeHandlers.length, 0)

  fake.settingValues[CUSTOM_OPENAI_URL_FIELD_KEY] = 'https://b.example.com/v1'
  const before = fake.registered.length
  handler?.({ kind: 'changed' })
  assert.equal(fake.registered.length, before, '退订后的旧回调不再登记')
  assert.deepEqual(fake.unregistered, [])
})

test('activate: settings.onChange 缺失时不崩, 仍注册内置端点', async () => {
  reset()
  const fake = createFakeContext()
  const legacy: PluginContext = {
    ...fake.context,
    settings: {
      register: fake.context.settings.register,
      values: fake.context.settings.values,
    },
  }
  assert.equal('onChange' in legacy.settings, false)
  await assert.doesNotReject(() => activate(legacy))
  assert.deepEqual(
    fake.registered.map((descriptor) => descriptor.id),
    ['deepseek-anthropic', 'openai', 'anthropic'],
  )
  deactivate()
})

test('activate: settings.onChange 订阅抛错只写日志, 不拖住端点注册', async () => {
  reset()
  const fake = createFakeContext()
  const failing: PluginContext = {
    ...fake.context,
    settings: {
      register: fake.context.settings.register,
      values: fake.context.settings.values,
      onChange: () => {
        throw new Error('subscribe failed')
      },
    },
  }
  await assert.doesNotReject(() => activate(failing))
  assert.equal(fake.registered.length, 3)
  assert.ok(
    fake.logs.some(
      (message) => message.includes('订阅设置变更失败') && message.includes('subscribe failed'),
    ),
  )
  deactivate()
})

test('设置变更回调: registerSource 抛错时注销旧声明并只写日志, 不向宿主抛出且下次变更可重试', async () => {
  reset()
  const fake = createFakeContext()
  fake.settingValues[CUSTOM_OPENAI_URL_FIELD_KEY] = 'https://a.example.com/v1'
  let failRegister = false
  const guarded: PluginContext = {
    ...fake.context,
    provider: {
      ...fake.context.provider,
      registerSource: (descriptor) => {
        if (failRegister && descriptor.id === CUSTOM_OPENAI_SOURCE.id) {
          throw new Error('register failed')
        }
        fake.context.provider.registerSource(descriptor)
      },
    },
  }
  await activate(guarded)
  assert.equal(customCalls(fake, CUSTOM_OPENAI_SOURCE.id).length, 1)

  fake.settingValues[CUSTOM_OPENAI_URL_FIELD_KEY] = 'https://b.example.com/v1'
  failRegister = true
  assert.doesNotThrow(() => fake.emitChange({ kind: 'changed' }))
  assert.ok(
    fake.logs.some(
      (message) => message.includes('注册被引擎拒绝') && message.includes('register failed'),
    ),
  )
  assert.equal(customCalls(fake, CUSTOM_OPENAI_SOURCE.id).length, 1)
  assert.deepEqual(
    fake.unregistered,
    [CUSTOM_OPENAI_SOURCE.id],
    '重新登记被拒时撤销此前已接受的旧声明',
  )
  assert.equal(readAcceptedCustomSourceIds()?.size, 0, '被拒的新基址不留在已接受集合')

  failRegister = false
  fake.emitChange({ kind: 'changed' })
  const calls = customCalls(fake, CUSTOM_OPENAI_SOURCE.id)
  assert.equal(calls.length, 2)
  assert.equal(calls[1]?.baseUrl, 'https://b.example.com/v1')
  assert.deepEqual([...(readAcceptedCustomSourceIds() ?? [])], [CUSTOM_OPENAI_SOURCE.id])
})

test('设置变更回调: unregisterSource 抛错只写日志, 保留待注销 id 并在下次变更重试', async () => {
  reset()
  const fake = createFakeContext()
  fake.settingValues[CUSTOM_OPENAI_URL_FIELD_KEY] = 'https://a.example.com/v1'
  let failUnregister = false
  const guarded: PluginContext = {
    ...fake.context,
    provider: {
      ...fake.context.provider,
      unregisterSource: (id) => {
        if (failUnregister) {
          throw new Error('unregister failed')
        }
        fake.context.provider.unregisterSource(id)
      },
    },
  }
  await activate(guarded)

  fake.settingValues[CUSTOM_OPENAI_URL_FIELD_KEY] = ''
  failUnregister = true
  assert.doesNotThrow(() => fake.emitChange({ kind: 'reset' }))
  assert.ok(
    fake.logs.some(
      (message) => message.includes('注销被引擎拒绝') && message.includes('unregister failed'),
    ),
  )
  assert.deepEqual(fake.unregistered, [])

  failUnregister = false
  fake.emitChange({ kind: 'reset' })
  assert.deepEqual(fake.unregistered, [CUSTOM_OPENAI_SOURCE.id])
  fake.emitChange({ kind: 'reset' })
  assert.deepEqual(fake.unregistered, [CUSTOM_OPENAI_SOURCE.id], '重试成功后集合已清理')
})

test('设置变更回调: 设置读取失败只写日志并保留现有声明, 恢复后继续同步', async () => {
  reset()
  const fake = createFakeContext()
  fake.settingValues[CUSTOM_OPENAI_URL_FIELD_KEY] = 'https://a.example.com/v1'
  let failReads = false
  const guarded: PluginContext = {
    ...fake.context,
    settings: {
      ...fake.context.settings,
      values: () => {
        if (failReads) {
          throw new Error('values failed')
        }
        return fake.context.settings.values()
      },
    },
  }
  await activate(guarded)
  assert.equal(customCalls(fake, CUSTOM_OPENAI_SOURCE.id).length, 1)

  fake.settingValues[CUSTOM_OPENAI_URL_FIELD_KEY] = ''
  failReads = true
  assert.doesNotThrow(() => fake.emitChange({ kind: 'reset' }))
  assert.deepEqual(fake.unregistered, [], '读不到设置不代表用户清空了配置')
  assert.ok(fake.logs.some((message) => message.includes('读取设置失败')))

  failReads = false
  fake.emitChange({ kind: 'reset' })
  assert.deepEqual(fake.unregistered, [CUSTOM_OPENAI_SOURCE.id])
})

/* ---------- 6. 首选供应端点 ---------- */

test('registerCustomSources: 只有宿主未拒绝的自定义端点计入 accepted, 被拒 id 不返回', () => {
  reset()
  const fake = createFakeContext()
  fake.settingValues[CUSTOM_OPENAI_URL_FIELD_KEY] = 'http://192.168.1.20:8000/v1'
  fake.settingValues[CUSTOM_ANTHROPIC_URL_FIELD_KEY] = 'https://relay.example.com'
  assert.equal(readAcceptedCustomSourceIds(), null, '未执行注册判定前为未知')
  assert.equal(readEndpointState(fake.context).customSources.length, 2, '插件结构校验仍看到两个描述')
  const guarded = withRegisterRejection(
    fake,
    (descriptor) => descriptor.id === CUSTOM_OPENAI_SOURCE.id,
    'host URL policy rejected',
  )
  const accepted = registerCustomSources(guarded)
  assert.deepEqual(accepted, [CUSTOM_ANTHROPIC_SOURCE.id])
  assert.deepEqual(fake.registered.map((descriptor) => descriptor.id), [CUSTOM_ANTHROPIC_SOURCE.id])
  assert.deepEqual([...(readAcceptedCustomSourceIds() ?? [])], [CUSTOM_ANTHROPIC_SOURCE.id])
  assert.ok(
    fake.logs.some(
      (message) =>
        message.includes('custom-openai 注册被引擎拒绝') && message.includes('host URL policy rejected'),
    ),
  )
  assert.deepEqual(fake.unregistered, [], '首次被拒没有旧声明可注销')
})

test('resolveTargetDescriptor: 未执行注册判定时沿用旧候选口径, 注册判定后只认宿主接受', () => {
  reset()
  const fake = createFakeContext()
  fake.settingValues[PREFERRED_ENDPOINT_FIELD_KEY] = CUSTOM_OPENAI_SOURCE.id
  fake.settingValues[CUSTOM_OPENAI_URL_FIELD_KEY] = 'https://gw.example.com/v1'
  assert.equal(readAcceptedCustomSourceIds(), null)
  assert.equal(resolveTargetDescriptor(fake.context).id, CUSTOM_OPENAI_SOURCE.id)
  const guarded = withRegisterRejection(
    fake,
    (descriptor) => descriptor.id === CUSTOM_OPENAI_SOURCE.id,
  )
  assert.deepEqual(registerCustomSources(guarded), [])
  assert.deepEqual([...(readAcceptedCustomSourceIds() ?? [])], [])
  assert.equal(resolveTargetDescriptor(fake.context).id, DEEPSEEK_ANTHROPIC_SOURCE.id)
})

test('resolveTargetDescriptor: 首选自定义端点被宿主拒绝时回退首个启用内置或下一个已接受自定义', async () => {
  reset()
  const fake = createFakeContext()
  fake.settingValues[PREFERRED_ENDPOINT_FIELD_KEY] = CUSTOM_OPENAI_SOURCE.id
  fake.settingValues[CUSTOM_OPENAI_URL_FIELD_KEY] = 'http://192.168.1.20:8000/v1'
  fake.settingValues[CUSTOM_ANTHROPIC_URL_FIELD_KEY] = 'https://relay.example.com'
  const guarded = withRegisterRejection(
    fake,
    (descriptor) => descriptor.id === CUSTOM_OPENAI_SOURCE.id,
  )
  await activate(guarded)
  assert.deepEqual([...(readAcceptedCustomSourceIds() ?? [])], [CUSTOM_ANTHROPIC_SOURCE.id])
  assert.equal(resolveTargetDescriptor(guarded).id, DEEPSEEK_ANTHROPIC_SOURCE.id)
  fake.settingValues[PREFERRED_ENDPOINT_FIELD_KEY] = CUSTOM_ANTHROPIC_SOURCE.id
  assert.equal(resolveTargetDescriptor(guarded).id, CUSTOM_ANTHROPIC_SOURCE.id, '已接受的自定义端点仍可选')
  for (const descriptor of BUILTIN_SOURCES) {
    fake.settingValues[enabledFieldKey(descriptor.id)] = false
  }
  fake.settingValues[PREFERRED_ENDPOINT_FIELD_KEY] = CUSTOM_OPENAI_SOURCE.id
  assert.equal(
    resolveTargetDescriptor(guarded).id,
    CUSTOM_ANTHROPIC_SOURCE.id,
    '全部内置停用时回退下一个已接受的自定义端点, 不选被拒 id',
  )
})

test('runTextGenerate 与 runModelsList: 首选自定义端点未被宿主接受时回退且 sourceId 不是被拒 id', async () => {
  reset()
  const fake = createFakeContext()
  fake.settingValues[PREFERRED_ENDPOINT_FIELD_KEY] = CUSTOM_OPENAI_SOURCE.id
  fake.settingValues[CUSTOM_OPENAI_URL_FIELD_KEY] = 'http://192.168.1.20:8000/v1'
  const guarded = withRegisterRejection(
    fake,
    (descriptor) => descriptor.id === CUSTOM_OPENAI_SOURCE.id,
  )
  await activate(guarded)
  await runTextGenerate(guarded, { model: 'deepseek-chat', messages: [] })
  fake.runResults.push({ kind: 'models', models: [{ id: 'm-fallback' }] })
  const ids = await runModelsList(guarded)
  assert.deepEqual([...ids], ['m-fallback'])
  assert.equal(fake.runs.length, 2)
  assert.deepEqual(fake.runs[0]?.options, { sourceId: DEEPSEEK_ANTHROPIC_SOURCE.id })
  assert.deepEqual(fake.runs[1]?.options, { sourceId: DEEPSEEK_ANTHROPIC_SOURCE.id })
})

test('resolveTargetDescriptor 与两条封装: 唯一自定义端点被拒且内置全停用时按 endpoint-disabled 拒绝', async () => {
  reset()
  const fake = createFakeContext()
  fake.settingValues[PREFERRED_ENDPOINT_FIELD_KEY] = CUSTOM_OPENAI_SOURCE.id
  fake.settingValues[CUSTOM_OPENAI_URL_FIELD_KEY] = 'http://192.168.1.20:8000/v1'
  for (const descriptor of BUILTIN_SOURCES) {
    fake.settingValues[enabledFieldKey(descriptor.id)] = false
  }
  const guarded = withRegisterRejection(
    fake,
    (descriptor) => descriptor.id === CUSTOM_OPENAI_SOURCE.id,
  )
  await activate(guarded)
  assert.deepEqual([...(readAcceptedCustomSourceIds() ?? [])], [])
  assert.throws(
    () => resolveTargetDescriptor(guarded),
    (error: unknown) => (error as { code?: string }).code === 'endpoint-disabled',
  )
  await assert.rejects(
    runTextGenerate(guarded, { model: 'deepseek-chat', messages: [] }),
    (error: unknown) => (error as { code?: string }).code === 'endpoint-disabled',
  )
  await assert.rejects(
    runModelsList(guarded),
    (error: unknown) => (error as { code?: string }).code === 'endpoint-disabled',
  )
  assert.equal(fake.runs.length, 0, '无可用候选时不发 run、不花额度')
})

test('设置变更: 已接受自定义端点改到被宿主拒绝的 baseUrl 时注销旧声明并移出候选', async () => {
  reset()
  const fake = createFakeContext()
  fake.settingValues[PREFERRED_ENDPOINT_FIELD_KEY] = CUSTOM_OPENAI_SOURCE.id
  fake.settingValues[CUSTOM_OPENAI_URL_FIELD_KEY] = 'https://a.example.com/v1'
  let rejectPolicy = false
  const guarded: PluginContext = {
    ...fake.context,
    provider: {
      ...fake.context.provider,
      registerSource: (descriptor) => {
        if (
          rejectPolicy &&
          descriptor.id === CUSTOM_OPENAI_SOURCE.id &&
          descriptor.baseUrl.startsWith('http://192.168.')
        ) {
          throw new Error('host URL policy rejected: ' + descriptor.baseUrl)
        }
        fake.context.provider.registerSource(descriptor)
      },
    },
  }
  await activate(guarded)
  assert.deepEqual([...(readAcceptedCustomSourceIds() ?? [])], [CUSTOM_OPENAI_SOURCE.id])
  assert.equal(resolveTargetDescriptor(guarded).id, CUSTOM_OPENAI_SOURCE.id)

  rejectPolicy = true
  fake.settingValues[CUSTOM_OPENAI_URL_FIELD_KEY] = 'http://192.168.1.20:8000/v1'
  fake.emitChange({ kind: 'changed' })
  assert.deepEqual(fake.unregistered, [CUSTOM_OPENAI_SOURCE.id], '撤销旧基址的已接受声明')
  assert.deepEqual([...(readAcceptedCustomSourceIds() ?? [])], [])
  assert.equal(customCalls(fake, CUSTOM_OPENAI_SOURCE.id).length, 1, '被拒的新描述没有进入宿主注册')
  assert.ok(
    fake.logs.some(
      (message) =>
        message.includes('custom-openai 注册被引擎拒绝') && message.includes('host URL policy rejected'),
    ),
  )
  assert.ok(fake.logs.some((message) => message.includes('custom-openai 注册失败, 已注销旧声明')))
  assert.equal(resolveTargetDescriptor(guarded).id, DEEPSEEK_ANTHROPIC_SOURCE.id)
  await runTextGenerate(guarded, { model: 'deepseek-chat', messages: [] })
  assert.deepEqual(fake.runs[0]?.options, { sourceId: DEEPSEEK_ANTHROPIC_SOURCE.id })

  fake.emitChange({ kind: 'changed' })
  assert.deepEqual(fake.unregistered, [CUSTOM_OPENAI_SOURCE.id], '旧声明已注销, 不重复注销')
  assert.equal(customCalls(fake, CUSTOM_OPENAI_SOURCE.id).length, 1)
})

test('设置变更: 合法 baseUrl 恢复后重新接受注册并再次成为首选目标', async () => {
  reset()
  const fake = createFakeContext()
  fake.settingValues[PREFERRED_ENDPOINT_FIELD_KEY] = CUSTOM_OPENAI_SOURCE.id
  fake.settingValues[CUSTOM_OPENAI_URL_FIELD_KEY] = 'https://a.example.com/v1'
  let rejectPolicy = false
  const guarded: PluginContext = {
    ...fake.context,
    provider: {
      ...fake.context.provider,
      registerSource: (descriptor) => {
        if (rejectPolicy && descriptor.id === CUSTOM_OPENAI_SOURCE.id) {
          throw new Error('host URL policy rejected: ' + descriptor.baseUrl)
        }
        fake.context.provider.registerSource(descriptor)
      },
    },
  }
  await activate(guarded)

  rejectPolicy = true
  fake.settingValues[CUSTOM_OPENAI_URL_FIELD_KEY] = 'http://192.168.1.20:8000/v1'
  fake.emitChange({ kind: 'changed' })
  assert.deepEqual(fake.unregistered, [CUSTOM_OPENAI_SOURCE.id])
  assert.equal(resolveTargetDescriptor(guarded).id, DEEPSEEK_ANTHROPIC_SOURCE.id)

  rejectPolicy = false
  fake.settingValues[CUSTOM_OPENAI_URL_FIELD_KEY] = 'https://c.example.com/v1'
  fake.emitChange({ kind: 'changed' })
  const calls = customCalls(fake, CUSTOM_OPENAI_SOURCE.id)
  assert.equal(calls.length, 2)
  assert.equal(calls[1]?.baseUrl, 'https://c.example.com/v1')
  assert.deepEqual([...(readAcceptedCustomSourceIds() ?? [])], [CUSTOM_OPENAI_SOURCE.id])
  const target = resolveTargetDescriptor(guarded)
  assert.equal(target.id, CUSTOM_OPENAI_SOURCE.id)
  assert.equal(target.endpoints.base, 'https://c.example.com/v1')
  await runTextGenerate(guarded, { model: 'gpt-test', messages: [] })
  assert.deepEqual(fake.runs[0]?.options, { sourceId: CUSTOM_OPENAI_SOURCE.id })
})

test('设置变更: 被拒重新登记时旧声明注销失败只写日志并移出候选, 下次变更可重试注销', async () => {
  reset()
  const fake = createFakeContext()
  fake.settingValues[PREFERRED_ENDPOINT_FIELD_KEY] = CUSTOM_OPENAI_SOURCE.id
  fake.settingValues[CUSTOM_OPENAI_URL_FIELD_KEY] = 'https://a.example.com/v1'
  let rejectPolicy = false
  let failUnregister = false
  const guarded: PluginContext = {
    ...fake.context,
    provider: {
      ...fake.context.provider,
      registerSource: (descriptor) => {
        if (rejectPolicy && descriptor.id === CUSTOM_OPENAI_SOURCE.id) {
          throw new Error('host URL policy rejected: ' + descriptor.baseUrl)
        }
        fake.context.provider.registerSource(descriptor)
      },
      unregisterSource: (id) => {
        if (failUnregister) {
          throw new Error('unregister failed')
        }
        fake.context.provider.unregisterSource(id)
      },
    },
  }
  await activate(guarded)

  rejectPolicy = true
  failUnregister = true
  fake.settingValues[CUSTOM_OPENAI_URL_FIELD_KEY] = 'http://192.168.1.20:8000/v1'
  assert.doesNotThrow(() => fake.emitChange({ kind: 'changed' }))
  assert.deepEqual(fake.unregistered, [])
  assert.deepEqual([...(readAcceptedCustomSourceIds() ?? [])], [], '新基址被拒后不再计入候选')
  assert.ok(
    fake.logs.some(
      (message) =>
        message.includes('custom-openai 注册失败, 注销旧声明被引擎拒绝') &&
        message.includes('unregister failed'),
    ),
  )
  assert.equal(resolveTargetDescriptor(guarded).id, DEEPSEEK_ANTHROPIC_SOURCE.id)

  failUnregister = false
  fake.emitChange({ kind: 'changed' })
  assert.deepEqual(fake.unregistered, [CUSTOM_OPENAI_SOURCE.id], '保留待注销 id, 下次变更重试成功')
  assert.ok(fake.logs.some((message) => message.includes('custom-openai 注册失败, 已注销旧声明')))
  assert.deepEqual([...(readAcceptedCustomSourceIds() ?? [])], [])
})

test('设置变更: 旧宿主无 unregisterSource 且重新登记被拒时只写日志并移出候选', async () => {
  reset()
  const fake = createFakeContext()
  fake.settingValues[PREFERRED_ENDPOINT_FIELD_KEY] = CUSTOM_OPENAI_SOURCE.id
  fake.settingValues[CUSTOM_OPENAI_URL_FIELD_KEY] = 'https://a.example.com/v1'
  let rejectPolicy = false
  const legacyProvider = {
    ...fake.context.provider,
    unregisterSource: undefined,
  } as unknown as PluginContext['provider']
  const guarded: PluginContext = {
    ...fake.context,
    provider: {
      ...legacyProvider,
      registerSource: (descriptor) => {
        if (rejectPolicy && descriptor.id === CUSTOM_OPENAI_SOURCE.id) {
          throw new Error('host URL policy rejected: ' + descriptor.baseUrl)
        }
        fake.context.provider.registerSource(descriptor)
      },
    },
  }
  await activate(guarded)
  assert.equal(resolveTargetDescriptor(guarded).id, CUSTOM_OPENAI_SOURCE.id)

  rejectPolicy = true
  fake.settingValues[CUSTOM_OPENAI_URL_FIELD_KEY] = 'http://192.168.1.20:8000/v1'
  assert.doesNotThrow(() => fake.emitChange({ kind: 'changed' }))
  assert.deepEqual(fake.unregistered, [])
  assert.deepEqual([...(readAcceptedCustomSourceIds() ?? [])], [])
  assert.equal(resolveTargetDescriptor(guarded).id, DEEPSEEK_ANTHROPIC_SOURCE.id)
  assert.ok(
    fake.logs.some(
      (message) =>
        message.includes('custom-openai 注册失败') &&
        message.includes('宿主未提供 provider.unregisterSource') &&
        message.includes('无法注销旧声明'),
    ),
  )
})

test('deactivate: 清空已接受自定义端点状态, 下次激活不复用上一轮的登记记录', async () => {
  reset()
  const fake = createFakeContext()
  fake.settingValues[CUSTOM_OPENAI_URL_FIELD_KEY] = 'https://a.example.com/v1'
  await activate(fake.context)
  assert.deepEqual([...(readAcceptedCustomSourceIds() ?? [])], [CUSTOM_OPENAI_SOURCE.id])
  deactivate()
  assert.equal(readAcceptedCustomSourceIds(), null)

  const next = createFakeContext()
  next.settingValues[PREFERRED_ENDPOINT_FIELD_KEY] = CUSTOM_OPENAI_SOURCE.id
  next.settingValues[CUSTOM_OPENAI_URL_FIELD_KEY] = 'http://192.168.1.20:8000/v1'
  const guarded = withRegisterRejection(
    next,
    (descriptor) => descriptor.id === CUSTOM_OPENAI_SOURCE.id,
  )
  await activate(guarded)
  assert.deepEqual(next.unregistered, [], '上一激活周期不残留待注销 id')
  assert.deepEqual([...(readAcceptedCustomSourceIds() ?? [])], [])
  assert.equal(resolveTargetDescriptor(guarded).id, DEEPSEEK_ANTHROPIC_SOURCE.id)
})

/* ---------- 7. 首选供应端点 ---------- */


const preferredOptionsOf = (locale: SettingsLocale) => {
  const field = createSettingsDescriptor(locale).fields.find(
    (candidate) => candidate.key === PREFERRED_ENDPOINT_FIELD_KEY,
  )
  assert.ok(field !== undefined, '缺首选端点字段: ' + locale)
  assert.equal(field.type, 'select')
  assert.ok(field.options !== undefined, 'select 缺 options: ' + locale)
  return field.options
}

test('SETTING_DESCRIPTOR: preferred-endpoint 是默认 auto 的 select, 选项覆盖 auto 与全部端点 id', () => {
  const field = SETTING_DESCRIPTOR.fields.find(
    (candidate) => candidate.key === PREFERRED_ENDPOINT_FIELD_KEY,
  )
  assert.ok(field !== undefined)
  assert.equal(field.type, 'select')
  assert.equal(field.label, '首选供应端点')
  assert.equal(field.default, AUTO_PREFERRED_ENDPOINT)
  assert.equal(field.default, 'auto')
  assert.equal(field.sourceCredential, undefined)
  assert.ok(field.options !== undefined)
  assert.equal(field.default, field.options[0]?.value, '默认值应为第一项 auto')
  assert.deepEqual(
    field.options.map((option) => option.value),
    [
      AUTO_PREFERRED_ENDPOINT,
      ...BUILTIN_SOURCES.map((descriptor) => descriptor.id),
      CUSTOM_OPENAI_SOURCE.id,
      CUSTOM_ANTHROPIC_SOURCE.id,
    ],
  )
  assert.deepEqual(
    SETTING_DESCRIPTOR.fields.reduce<Record<string, number>>((counts, candidate) => {
      counts[candidate.type] = (counts[candidate.type] ?? 0) + 1
      return counts
    }, {}),
    { select: 1, switch: 3, text: 2, secret: 5 },
  )
})

test('createSettingsDescriptor: preferred-endpoint 选项值一致, 中英标签成对且每项 1 到 40 字符', () => {
  const zh = preferredOptionsOf('zh-CN')
  const en = preferredOptionsOf('en-US')
  assert.deepEqual(
    zh.map((option) => option.value),
    en.map((option) => option.value),
    '中英选项值与顺序应完全一致',
  )
  assert.deepEqual(zh, [
    { value: AUTO_PREFERRED_ENDPOINT, label: '自动(按内置优先级)' },
    { value: DEEPSEEK_ANTHROPIC_SOURCE.id, label: 'DeepSeek(Anthropic 形态)' },
    { value: OPENAI_SOURCE.id, label: 'OpenAI' },
    { value: ANTHROPIC_SOURCE.id, label: 'Anthropic' },
    { value: CUSTOM_OPENAI_SOURCE.id, label: '自定义 OpenAI 兼容' },
    { value: CUSTOM_ANTHROPIC_SOURCE.id, label: '自定义 Anthropic 兼容' },
  ])
  assert.deepEqual(en, [
    { value: AUTO_PREFERRED_ENDPOINT, label: 'Auto (built-in priority)' },
    { value: DEEPSEEK_ANTHROPIC_SOURCE.id, label: 'DeepSeek (Anthropic format)' },
    { value: OPENAI_SOURCE.id, label: 'OpenAI' },
    { value: ANTHROPIC_SOURCE.id, label: 'Anthropic' },
    { value: CUSTOM_OPENAI_SOURCE.id, label: 'Custom OpenAI-compatible' },
    { value: CUSTOM_ANTHROPIC_SOURCE.id, label: 'Custom Anthropic-compatible' },
  ])
  assert.equal(new Set(zh.map((option) => option.value)).size, zh.length, '选项值不得重复')
  for (const [locale, options] of [['zh-CN', zh], ['en-US', en]] as const) {
    for (const option of options) {
      const length = [...option.label].length
      assert.ok(length >= 1 && length <= 40, locale + ' 选项标签长度 ' + String(length) + ': ' + option.value)
      if (locale === 'en-US') {
        assert.match(option.label, /^[\x20-\x7E]+$/, '英文选项标签应可直接显示: ' + option.value)
        assert.ok(!/[\u3400-\u9fff]/.test(option.label), '英文选项标签不得含中文: ' + option.value)
      }
    }
  }
})

test('checkSettingDescriptor: select 的重复值、超长标签与不在选项中的默认值可被发现', () => {
  const problems = checkSettingDescriptor({
    fields: [
      {
        key: PREFERRED_ENDPOINT_FIELD_KEY,
        type: 'select',
        label: '首选供应端点',
        default: 'missing',
        options: [
          { value: 'same', label: 'ok' },
          { value: 'same', label: 'x'.repeat(41) },
        ],
      },
    ],
  })
  assert.ok(problems.some((problem) => problem.includes('value 重复')))
  assert.ok(problems.some((problem) => problem.includes('1 到 40')))
  assert.ok(problems.some((problem) => problem.includes('默认值不在选项中')))
})

test('readEndpointState: preferred-endpoint 指向已知内置或自定义 id 时解析为 preferredId', () => {
  reset()
  const fake = createFakeContext()
  const ids = [
    DEEPSEEK_ANTHROPIC_SOURCE.id,
    OPENAI_SOURCE.id,
    ANTHROPIC_SOURCE.id,
    CUSTOM_OPENAI_SOURCE.id,
    CUSTOM_ANTHROPIC_SOURCE.id,
  ]
  for (const id of ids) {
    fake.settingValues[PREFERRED_ENDPOINT_FIELD_KEY] = id
    assert.equal(readEndpointState(fake.context).preferredId, id)
  }
  fake.settingValues[enabledFieldKey(OPENAI_SOURCE.id)] = false
  fake.settingValues[PREFERRED_ENDPOINT_FIELD_KEY] = OPENAI_SOURCE.id
  assert.equal(
    readEndpointState(fake.context).preferredId,
    OPENAI_SOURCE.id,
    '已知 id 的合法性不由启停改写;可用性由目标解析判断',
  )
})

test('readEndpointState: auto、缺省、未知值与非字符串偏好回退 null', () => {
  reset()
  const fake = createFakeContext()
  const invalid: (string | number | boolean | undefined)[] = [
    undefined,
    AUTO_PREFERRED_ENDPOINT,
    '',
    'unknown-endpoint',
    ' openai ',
    42,
    true,
    false,
  ]
  for (const value of invalid) {
    if (value === undefined) {
      delete fake.settingValues[PREFERRED_ENDPOINT_FIELD_KEY]
    } else {
      fake.settingValues[PREFERRED_ENDPOINT_FIELD_KEY] = value
    }
    assert.equal(
      readEndpointState(fake.context).preferredId,
      null,
      '偏好 ' + String(value) + ' 应按 null 处理',
    )
  }
})

test('resolveTargetDescriptor: 首选 auto 时按原内置优先级取首个启用端点', () => {
  reset()
  const fake = createFakeContext()
  fake.settingValues[PREFERRED_ENDPOINT_FIELD_KEY] = AUTO_PREFERRED_ENDPOINT
  assert.equal(resolveTargetDescriptor(fake.context).id, DEEPSEEK_ANTHROPIC_SOURCE.id)
  fake.settingValues[enabledFieldKey(DEEPSEEK_ANTHROPIC_SOURCE.id)] = false
  assert.equal(resolveTargetDescriptor(fake.context).id, OPENAI_SOURCE.id)
})

test('resolveTargetDescriptor: 偏好 openai 或 anthropic 且启用时优先于原候选顺序', () => {
  reset()
  const fake = createFakeContext()
  fake.settingValues[PREFERRED_ENDPOINT_FIELD_KEY] = OPENAI_SOURCE.id
  assert.equal(resolveTargetDescriptor(fake.context).id, OPENAI_SOURCE.id)
  fake.settingValues[PREFERRED_ENDPOINT_FIELD_KEY] = ANTHROPIC_SOURCE.id
  assert.equal(resolveTargetDescriptor(fake.context).id, ANTHROPIC_SOURCE.id)
})

test('resolveTargetDescriptor: 偏好 custom-openai 且设置合法 baseUrl 时选中该自定义端点', () => {
  reset()
  const fake = createFakeContext()
  fake.settingValues[PREFERRED_ENDPOINT_FIELD_KEY] = CUSTOM_OPENAI_SOURCE.id
  fake.settingValues[CUSTOM_OPENAI_URL_FIELD_KEY] = '  https://gw.example.com/v1/  '
  const openaiCompatible = resolveTargetDescriptor(fake.context)
  assert.equal(openaiCompatible.id, CUSTOM_OPENAI_SOURCE.id)
  assert.equal(openaiCompatible.endpoints.base, 'https://gw.example.com/v1')
  fake.settingValues[PREFERRED_ENDPOINT_FIELD_KEY] = CUSTOM_ANTHROPIC_SOURCE.id
  fake.settingValues[CUSTOM_ANTHROPIC_URL_FIELD_KEY] = 'https://relay.example.com'
  const anthropicCompatible = resolveTargetDescriptor(fake.context)
  assert.equal(anthropicCompatible.id, CUSTOM_ANTHROPIC_SOURCE.id)
  assert.equal(anthropicCompatible.endpoints.base, 'https://relay.example.com')
})

test('resolveTargetDescriptor: 偏好端点被停用时回退到首个启用候选', () => {
  reset()
  const fake = createFakeContext()
  fake.settingValues[PREFERRED_ENDPOINT_FIELD_KEY] = OPENAI_SOURCE.id
  fake.settingValues[enabledFieldKey(OPENAI_SOURCE.id)] = false
  assert.equal(resolveTargetDescriptor(fake.context).id, DEEPSEEK_ANTHROPIC_SOURCE.id)
  const second = createFakeContext()
  second.settingValues[PREFERRED_ENDPOINT_FIELD_KEY] = DEEPSEEK_ANTHROPIC_SOURCE.id
  second.settingValues[enabledFieldKey(DEEPSEEK_ANTHROPIC_SOURCE.id)] = false
  assert.equal(resolveTargetDescriptor(second.context).id, OPENAI_SOURCE.id)
})

test('resolveTargetDescriptor: 偏好自定义端点无有效 baseUrl 或偏好未知时回退首个启用端点', () => {
  reset()
  const fake = createFakeContext()
  fake.settingValues[PREFERRED_ENDPOINT_FIELD_KEY] = CUSTOM_OPENAI_SOURCE.id
  assert.equal(readEndpointState(fake.context).preferredId, CUSTOM_OPENAI_SOURCE.id)
  assert.equal(resolveTargetDescriptor(fake.context).id, DEEPSEEK_ANTHROPIC_SOURCE.id)
  fake.settingValues[CUSTOM_OPENAI_URL_FIELD_KEY] = 'ftp://gw.example.com'
  assert.equal(readEndpointState(fake.context).customSources.length, 0)
  assert.equal(resolveTargetDescriptor(fake.context).id, DEEPSEEK_ANTHROPIC_SOURCE.id)
  fake.settingValues[PREFERRED_ENDPOINT_FIELD_KEY] = 'not-an-endpoint'
  assert.equal(readEndpointState(fake.context).preferredId, null)
  assert.equal(resolveTargetDescriptor(fake.context).id, DEEPSEEK_ANTHROPIC_SOURCE.id)
})

test('resolveTargetDescriptor: 全部停用时即使设置了偏好仍按 endpoint-disabled 拒绝', () => {
  reset()
  const fake = createFakeContext()
  for (const descriptor of BUILTIN_SOURCES) {
    fake.settingValues[enabledFieldKey(descriptor.id)] = false
  }
  fake.settingValues[PREFERRED_ENDPOINT_FIELD_KEY] = OPENAI_SOURCE.id
  assert.throws(
    () => resolveTargetDescriptor(fake.context),
    (error: unknown) => (error as { code?: string }).code === 'endpoint-disabled',
  )
})

test('resolveTargetDescriptor: 显式 descriptor 优先于首选设置, 原停用与自定义规则不变', () => {
  reset()
  const fake = createFakeContext()
  fake.settingValues[PREFERRED_ENDPOINT_FIELD_KEY] = ANTHROPIC_SOURCE.id
  assert.equal(resolveTargetDescriptor(fake.context, OPENAI_SOURCE).id, OPENAI_SOURCE.id)
  fake.settingValues[enabledFieldKey(OPENAI_SOURCE.id)] = false
  assert.throws(
    () => resolveTargetDescriptor(fake.context, OPENAI_SOURCE),
    (error: unknown) => (error as { code?: string }).code === 'endpoint-disabled',
  )
  const custom = withCustomBaseUrl(CUSTOM_ANTHROPIC_SOURCE, 'https://relay.example.com')
  assert.equal(resolveTargetDescriptor(fake.context, custom).id, CUSTOM_ANTHROPIC_SOURCE.id)
})

test('runTextGenerate: 首选 anthropic 时 sourceId 与参数校验口径跟随首选端点', async () => {
  reset()
  const fake = createFakeContext()
  fake.settingValues[PREFERRED_ENDPOINT_FIELD_KEY] = ANTHROPIC_SOURCE.id
  await runTextGenerate(fake.context, { model: 'claude', messages: [], maxTokens: 1024 })
  assert.equal(fake.runs.length, 1)
  assert.deepEqual(fake.runs[0]?.options, { sourceId: ANTHROPIC_SOURCE.id })
  await assert.rejects(
    runTextGenerate(fake.context, { model: 'claude', messages: [] }),
    (error: unknown) => (error as { code?: string }).code === 'param-required-missing',
  )
  assert.equal(fake.runs.length, 1, '校验失败不发起 run')
})

test('runTextGenerate: 首选 custom-openai 且配置 baseUrl 时 sourceId 取 custom-openai', async () => {
  reset()
  const fake = createFakeContext()
  fake.settingValues[PREFERRED_ENDPOINT_FIELD_KEY] = CUSTOM_OPENAI_SOURCE.id
  fake.settingValues[CUSTOM_OPENAI_URL_FIELD_KEY] = 'https://gw.example.com/v1'
  await runTextGenerate(fake.context, { model: 'gpt-test', messages: [] })
  assert.equal(fake.runs.length, 1)
  assert.deepEqual(fake.runs[0]?.options, { sourceId: CUSTOM_OPENAI_SOURCE.id })
})

test('runTextGenerate: 首选端点被停用时 sourceId 回退首个启用端点', async () => {
  reset()
  const fake = createFakeContext()
  fake.settingValues[PREFERRED_ENDPOINT_FIELD_KEY] = OPENAI_SOURCE.id
  fake.settingValues[enabledFieldKey(OPENAI_SOURCE.id)] = false
  await runTextGenerate(fake.context, { model: 'deepseek-chat', messages: [] })
  assert.equal(fake.runs.length, 1)
  assert.deepEqual(fake.runs[0]?.options, { sourceId: DEEPSEEK_ANTHROPIC_SOURCE.id })
})

test('runTextGenerate: 首选字段在两次 run 间变化时当次重读并跟随新偏好', async () => {
  reset()
  const fake = createFakeContext()
  fake.settingValues[PREFERRED_ENDPOINT_FIELD_KEY] = OPENAI_SOURCE.id
  await runTextGenerate(fake.context, { model: 'gpt-test', messages: [] })
  assert.deepEqual(fake.runs[0]?.options, { sourceId: OPENAI_SOURCE.id })
  fake.settingValues[PREFERRED_ENDPOINT_FIELD_KEY] = ANTHROPIC_SOURCE.id
  await runTextGenerate(fake.context, { model: 'claude', messages: [], maxTokens: 1024 })
  assert.deepEqual(fake.runs[1]?.options, { sourceId: ANTHROPIC_SOURCE.id })
})

test('runModelsList: 首选 openai 且启用时 sourceId 取 openai', async () => {
  reset()
  const fake = createFakeContext()
  fake.settingValues[PREFERRED_ENDPOINT_FIELD_KEY] = OPENAI_SOURCE.id
  fake.runResults.push({ kind: 'models', models: [{ id: 'm-openai' }] })
  const ids = await runModelsList(fake.context)
  assert.deepEqual([...ids], ['m-openai'])
  assert.equal(fake.runs.length, 1)
  assert.equal(fake.runs[0]?.capability, 'models.list')
  assert.deepEqual(fake.runs[0]?.options, { sourceId: OPENAI_SOURCE.id })
})

test('runModelsList: 首选 custom-openai 且配置 baseUrl 时 sourceId 取 custom-openai', async () => {
  reset()
  const fake = createFakeContext()
  fake.settingValues[PREFERRED_ENDPOINT_FIELD_KEY] = CUSTOM_OPENAI_SOURCE.id
  fake.settingValues[CUSTOM_OPENAI_URL_FIELD_KEY] = 'https://gw.example.com/v1'
  fake.runResults.push({ kind: 'models', models: [{ id: 'm-custom' }] })
  const ids = await runModelsList(fake.context)
  assert.deepEqual([...ids], ['m-custom'])
  assert.deepEqual(fake.runs[0]?.options, { sourceId: CUSTOM_OPENAI_SOURCE.id })
})

test('runModelsList: 首选端点被停用时 sourceId 回退首个启用端点', async () => {
  reset()
  const fake = createFakeContext()
  fake.settingValues[PREFERRED_ENDPOINT_FIELD_KEY] = OPENAI_SOURCE.id
  fake.settingValues[enabledFieldKey(OPENAI_SOURCE.id)] = false
  fake.runResults.push({ kind: 'models', models: [{ id: 'm-fallback' }] })
  const ids = await runModelsList(fake.context)
  assert.deepEqual([...ids], ['m-fallback'])
  assert.deepEqual(fake.runs[0]?.options, { sourceId: DEEPSEEK_ANTHROPIC_SOURCE.id })
})
