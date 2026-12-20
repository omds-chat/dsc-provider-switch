/**
 * 设置表面:字段描述的登记与启停、自定义端点设置值的读取。
 *
 * settings:surface 的写侧在宿主:插件只交一份字段描述(context.settings.register),
 * 用户在宿主设置页(已安装插件 → 点插件名 → 表单)填写;插件读侧只有
 * context.settings.values() 的只读快照,secret 字段不返回任何值——连「是否已配置」
 * 也看不到,所以密钥的存在性不参与插件侧判定,无 Key 的端点由引擎在执行时
 * 抛 PluginProviderRunError 的 credential-missing,两条封装原样上抛。
 * 宿主提供 settings.onChange:激活时订阅设置变更,回调里重读自定义端点并同步声明;
 * 只有宿主 registerSource 未抛错的自定义端点才计入执行候选,重新登记被拒时尝试
 * 撤销此前已接受的旧声明并移出候选;
 * 两条封装仍在每次 run 前重新读一遍 values() 做启停过滤,不依赖回调送达,也不缓存启停状态。
 * 清单同时申请 settings:locale:激活时读取宿主当前语言,从同一份中英标签表生成字段描述。
 * 首选端点字段只交宿主渲染的 select 描述;每次 run 前由 readEndpointState 读取,
 * 不缓存选择,也不参与自定义端点声明的刷新。
 */

import {
  ANTHROPIC_SOURCE,
  BUILTIN_SOURCES,
  CUSTOM_ANTHROPIC_SOURCE,
  CUSTOM_OPENAI_SOURCE,
  DEEPSEEK_ANTHROPIC_SOURCE,
  OPENAI_SOURCE,
  toEngineDescriptor,
  type SourceDescriptor,
} from './descriptor.js'
import { validateSourceDescriptor } from './validate.js'
import type {
  PluginContext,
  SettingDescriptor,
  SettingFieldDescriptor,
  SettingSourceCredential,
  SettingValue,
  SettingsLocale,
} from '../types.js'

/** 内置端点的启用开关字段键:<端点 id>-enabled */
export const enabledFieldKey = (id: string): string => id + '-enabled'

/** 内置端点的密钥字段键:<端点 id>-api-key;secret 字段,值只写不读 */
export const apiKeyFieldKey = (id: string): string => id + '-api-key'

/** 自定义 OpenAI 兼容端点的 baseUrl 字段键;留空即不注册该端点 */
export const CUSTOM_OPENAI_URL_FIELD_KEY = 'custom-openai-base-url'

/** 自定义 Anthropic 兼容端点的 baseUrl 字段键;留空即不注册该端点 */
export const CUSTOM_ANTHROPIC_URL_FIELD_KEY = 'custom-anthropic-base-url'

/** 首选供应端点字段键;select 值 auto 表示按原候选顺序取首个 */
export const PREFERRED_ENDPOINT_FIELD_KEY = 'preferred-endpoint'

/** 首选供应端点的自动取值:按启用的内置端点(内置优先级)加自定义端点的首个 */
export const AUTO_PREFERRED_ENDPOINT = 'auto'

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/** 单个设置字段的双语标签 */
interface SettingLabelPair {
  readonly 'zh-CN': string
  readonly 'en-US': string
}

/** select 字段的选项文案模板;value 为端点 id 或 auto,labels 两种语言成对维护 */
interface SettingSelectOptionTemplate {
  readonly value: string
  readonly labels: SettingLabelPair
}

/** 设置描述里 select 字段的选项,label 已按当前语言定型 */
export interface SettingSelectOption {
  readonly value: string
  readonly label: string
}

/**
 * 本插件生成的设置字段描述。
 * 宿主契约的 select 必须有 options;本地精简类型暂未收录,在这里补齐实际形状。
 */
export interface ProviderSettingFieldDescriptor extends SettingFieldDescriptor {
  readonly options?: readonly SettingSelectOption[]
}

/** 本插件生成的设置表面描述;仍是 fields 数组,可直接交给 settings.register */
export interface ProviderSettingsDescriptor extends SettingDescriptor {
  readonly fields: readonly ProviderSettingFieldDescriptor[]
}

/**
 * 11 个设置字段的中英标签表;键与字段 key 一一对应,两种语言成对维护。
 * label 限 1 到 40 字符,英文标签也按此上限取简短写法;
 * 自定义 baseUrl 留空即不注册的说明见字段默认值与 docs/design/provider-sources.md。
 */
const SETTING_LABELS: Readonly<Record<string, SettingLabelPair>> = {
  [PREFERRED_ENDPOINT_FIELD_KEY]: {
    'zh-CN': '首选供应端点',
    'en-US': 'Preferred provider endpoint',
  },
  [enabledFieldKey(DEEPSEEK_ANTHROPIC_SOURCE.id)]: {
    'zh-CN': '启用 DeepSeek 官方(Anthropic 形态)',
    'en-US': 'Enable DeepSeek',
  },
  [apiKeyFieldKey(DEEPSEEK_ANTHROPIC_SOURCE.id)]: {
    'zh-CN': 'DeepSeek API Key(Anthropic 形态)',
    'en-US': 'DeepSeek API Key (Anthropic format)',
  },
  [enabledFieldKey(OPENAI_SOURCE.id)]: {
    'zh-CN': '启用 OpenAI 官方',
    'en-US': 'Enable OpenAI',
  },
  [apiKeyFieldKey(OPENAI_SOURCE.id)]: {
    'zh-CN': 'OpenAI API Key',
    'en-US': 'OpenAI API Key',
  },
  [enabledFieldKey(ANTHROPIC_SOURCE.id)]: {
    'zh-CN': '启用 Anthropic 官方',
    'en-US': 'Enable Anthropic',
  },
  [apiKeyFieldKey(ANTHROPIC_SOURCE.id)]: {
    'zh-CN': 'Anthropic API Key',
    'en-US': 'Anthropic API Key',
  },
  [CUSTOM_OPENAI_URL_FIELD_KEY]: {
    'zh-CN': '自定义 OpenAI 兼容端点 baseUrl(留空不注册)',
    'en-US': 'Custom OpenAI-compatible baseUrl',
  },
  [apiKeyFieldKey(CUSTOM_OPENAI_SOURCE.id)]: {
    'zh-CN': '自定义 OpenAI 兼容端点 API Key',
    'en-US': 'Custom OpenAI-compatible API Key',
  },
  [CUSTOM_ANTHROPIC_URL_FIELD_KEY]: {
    'zh-CN': '自定义 Anthropic 兼容端点 baseUrl(留空不注册)',
    'en-US': 'Custom Anthropic-compatible baseUrl',
  },
  [apiKeyFieldKey(CUSTOM_ANTHROPIC_SOURCE.id)]: {
    'zh-CN': '自定义 Anthropic 兼容端点 API Key',
    'en-US': 'Custom Anthropic-compatible API Key',
  },
}

/**
 * 首选端点 select 的选项:auto 加三份内置描述与两个自定义模板的 id。
 * 值必须与对应 SourceDescriptor.id 一致;选项标签与字段标签共用 1 到 40 字符上限。
 */
const PREFERRED_ENDPOINT_OPTIONS: readonly SettingSelectOptionTemplate[] = [
  {
    value: AUTO_PREFERRED_ENDPOINT,
    labels: { 'zh-CN': '自动(按内置优先级)', 'en-US': 'Auto (built-in priority)' },
  },
  {
    value: DEEPSEEK_ANTHROPIC_SOURCE.id,
    labels: { 'zh-CN': 'DeepSeek(Anthropic 形态)', 'en-US': 'DeepSeek (Anthropic format)' },
  },
  {
    value: OPENAI_SOURCE.id,
    labels: { 'zh-CN': 'OpenAI', 'en-US': 'OpenAI' },
  },
  {
    value: ANTHROPIC_SOURCE.id,
    labels: { 'zh-CN': 'Anthropic', 'en-US': 'Anthropic' },
  },
  {
    value: CUSTOM_OPENAI_SOURCE.id,
    labels: { 'zh-CN': '自定义 OpenAI 兼容', 'en-US': 'Custom OpenAI-compatible' },
  },
  {
    value: CUSTOM_ANTHROPIC_SOURCE.id,
    labels: { 'zh-CN': '自定义 Anthropic 兼容', 'en-US': 'Custom Anthropic-compatible' },
  },
]

const labelOf = (key: string, locale: SettingsLocale): string => {
  const labels = SETTING_LABELS[key]
  if (labels === undefined) {
    throw new Error('dsc-provider-switch: 设置字段缺少标签 ' + key)
  }
  return labels[locale]
}

const selectField = (locale: SettingsLocale): ProviderSettingFieldDescriptor => ({
  key: PREFERRED_ENDPOINT_FIELD_KEY,
  type: 'select',
  label: labelOf(PREFERRED_ENDPOINT_FIELD_KEY, locale),
  default: AUTO_PREFERRED_ENDPOINT,
  options: PREFERRED_ENDPOINT_OPTIONS.map((option) => ({
    value: option.value,
    label: option.labels[locale],
  })),
})

const switchField = (descriptor: SourceDescriptor, locale: SettingsLocale): SettingFieldDescriptor => ({
  key: enabledFieldKey(descriptor.id),
  type: 'switch',
  label: labelOf(enabledFieldKey(descriptor.id), locale),
  default: true,
})

const secretField = (
  id: string,
  sourceCredential: SettingSourceCredential,
  locale: SettingsLocale,
): SettingFieldDescriptor => ({
  key: apiKeyFieldKey(id),
  type: 'secret',
  label: labelOf(apiKeyFieldKey(id), locale),
  sourceCredential,
})

const textBaseUrlField = (key: string, locale: SettingsLocale): SettingFieldDescriptor => ({
  key,
  type: 'text',
  label: labelOf(key, locale),
  default: '',
  maxLength: 200,
})

/**
 * 按宿主语言生成设置表面描述,激活期登记给宿主渲染表单。
 * 每个内置端点一个启用开关(默认启用)与一个 API Key 输入(无默认值,
 * 引擎只在执行时读);两个自定义端点各一个可选 baseUrl 文本输入与一个 API Key 输入,
 * baseUrl 留空即不注册。secret 字段的 sourceCredential 映射让宿主把值写入
 * 供应端点凭证库:内置端点绑定各自固定基址,自定义端点绑定同份描述里的 baseUrl 字段。
 * 首个字段是首选端点 select:默认 auto 沿用内置优先级与自定义端点尾序,
 * 选中某个已知端点 id 时由执行侧在本插件候选内优先选用。
 * 标签来自上面的同一份双语表;字段键、类型、默认值与映射不随语言变化。
 * 11 个字段,远离引擎的 32 字段与 8 KB 上限。
 */
export const createSettingsDescriptor = (locale: SettingsLocale): ProviderSettingsDescriptor => ({
  fields: [
    selectField(locale),
    switchField(DEEPSEEK_ANTHROPIC_SOURCE, locale),
    secretField(
      DEEPSEEK_ANTHROPIC_SOURCE.id,
      {
        sourceId: DEEPSEEK_ANTHROPIC_SOURCE.id,
        baseUrl: DEEPSEEK_ANTHROPIC_SOURCE.endpoints.base,
      },
      locale,
    ),
    switchField(OPENAI_SOURCE, locale),
    secretField(
      OPENAI_SOURCE.id,
      {
        sourceId: OPENAI_SOURCE.id,
        baseUrl: OPENAI_SOURCE.endpoints.base,
      },
      locale,
    ),
    switchField(ANTHROPIC_SOURCE, locale),
    secretField(
      ANTHROPIC_SOURCE.id,
      {
        sourceId: ANTHROPIC_SOURCE.id,
        baseUrl: ANTHROPIC_SOURCE.endpoints.base,
      },
      locale,
    ),
    textBaseUrlField(CUSTOM_OPENAI_URL_FIELD_KEY, locale),
    secretField(
      CUSTOM_OPENAI_SOURCE.id,
      {
        sourceId: CUSTOM_OPENAI_SOURCE.id,
        baseUrlFieldKey: CUSTOM_OPENAI_URL_FIELD_KEY,
      },
      locale,
    ),
    textBaseUrlField(CUSTOM_ANTHROPIC_URL_FIELD_KEY, locale),
    secretField(
      CUSTOM_ANTHROPIC_SOURCE.id,
      {
        sourceId: CUSTOM_ANTHROPIC_SOURCE.id,
        baseUrlFieldKey: CUSTOM_ANTHROPIC_URL_FIELD_KEY,
      },
      locale,
    ),
  ],
})

/**
 * 中文设置表面描述(兼容快照),等价于 createSettingsDescriptor('zh-CN')。
 * 激活不直接使用它:registerSettingsSurface 按传入 locale 调用 createSettingsDescriptor,
 * 两边共用同一份标签表与字段构造,不会各自漂移。
 */
export const SETTING_DESCRIPTOR: ProviderSettingsDescriptor = createSettingsDescriptor('zh-CN')

/**
 * 按传入 locale 生成并登记设置表面描述;locale 缺省按 zh-CN。
 * 描述由内置双语表生成,引擎整份拒绝(如 PluginSettingsError)
 * 时只写日志继续:设置表面挂不上不应拖住端点注册,执行侧按默认全启用兜底。
 * 登记返回的释放函数由引擎存进 disposer 集合,停用随引擎清理。
 */
export const registerSettingsSurface = (
  context: PluginContext,
  locale: SettingsLocale = 'zh-CN',
): void => {
  const descriptor = createSettingsDescriptor(locale)
  try {
    context.settings.register(descriptor)
    context.log(
      'dsc-provider-switch: 已登记设置表面(' + String(descriptor.fields.length) + ' 个字段, ' + locale + ')',
    )
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    context.log('dsc-provider-switch: 设置表面登记被引擎拒绝: ' + message)
  }
}

/**
 * 一次执行前的设置快照:启用的内置端点与可用的自定义端点描述。
 * 设置读取失败按未配置处理:内置端点全部按默认启用,自定义端点不推导,
 * 不让设置表面的故障挡住执行主链路;settingsRead 标出读取失败,
 * 供声明刷新区分「用户清空了配置」与「暂时读不到设置」。
 */
export interface EndpointRuntimeState {
  /** 启用的内置端点 id,按内置优先级顺序排列 */
  readonly enabledBuiltinIds: readonly string[]
  /** 由设置里的 baseUrl 实例化并通过结构校验的自定义端点描述 */
  readonly customSources: readonly SourceDescriptor[]
  /**
   * 首选字段选中的已知端点 id(内置或自定义模板);auto、未知值、非字符串与读取失败为 null。
   * 这里只判断取值是否指向已知 id;是否启用或已实例化由 resolveTargetDescriptor 对照候选判断。
   */
  readonly preferredId: string | null
  /** 设置值是否读取成功;为 false 时 customSources 为空只是读取失败,不代表配置被清空 */
  readonly settingsRead: boolean
}

/** 基址的插件侧预处理:去首尾空白与尾部斜杠;其余形态交给描述校验器判 */
const normalizeBaseUrl = (raw: string): string => raw.trim().replace(/\/+$/, '')

/** 用设置里的 baseUrl 实例化一个自定义端点描述;模板其余字段原样保留 */
export const withCustomBaseUrl = (template: SourceDescriptor, baseUrl: string): SourceDescriptor => {
  const clone = structuredClone(template)
  return { ...clone, endpoints: { ...clone.endpoints, base: baseUrl } }
}

/** 自定义端点字段与模板的对应关系;顺序即缺省选择时的先后 */
const CUSTOM_SOURCE_FIELDS: readonly (readonly [string, SourceDescriptor])[] = [
  [CUSTOM_OPENAI_URL_FIELD_KEY, CUSTOM_OPENAI_SOURCE],
  [CUSTOM_ANTHROPIC_URL_FIELD_KEY, CUSTOM_ANTHROPIC_SOURCE],
]

/** 首选字段可引用的已知端点 id:三份内置描述与两个自定义模板,不含 auto */
const PREFERRED_ENDPOINT_IDS: ReadonlySet<string> = new Set([
  ...BUILTIN_SOURCES.map((descriptor) => descriptor.id),
  ...CUSTOM_SOURCE_FIELDS.map(([, descriptor]) => descriptor.id),
])

/**
 * 宿主已接受注册的自定义端点 id;只有 provider.registerSource 未抛错才算接受。
 * null 表示本次激活周期尚未执行注册判定:直接调用封装或未激活夹具按旧口径兼容,
 * 结构校验通过的自定义端点都作为候选。注册或刷新执行后只保留本轮被接受的 id,
 * deactivate 经 resetCustomSourceRegistration 清回 null。
 */
let acceptedCustomIds: Set<string> | null = null

/** 插件认为宿主注册表当前仍持有声明的自定义端点 id;撤销失败时保留,下次刷新重试 */
const registeredCustomIds = new Set<string>()

/** 读取宿主已接受注册的自定义端点 id 快照;null 表示尚未执行注册判定 */
export const readAcceptedCustomSourceIds = (): ReadonlySet<string> | null =>
  acceptedCustomIds === null ? null : new Set(acceptedCustomIds)

/** 激活周期结束时清空本地自定义端点状态;宿主注册表的声明由其停用或卸载流程撤销 */
export const resetCustomSourceRegistration = (): void => {
  registeredCustomIds.clear()
  acceptedCustomIds = null
}

/**
 * 读一次设置,推导启停与自定义端点。
 * 开关字段取值 !== false 即启用(缺省、类型异常都按默认启用);
 * 自定义 baseUrl 去空白后为空即跳过;实例化后的描述过一遍结构校验,
 * 校验不过(非法基址等)不注册,不写日志——每次 run 都会读一遍,
 * 静默跳过避免刷日志,表单校验由宿主按 maxLength 承担。
 * 首选字段只接受已知端点 id;auto、未知值与非字符串都记为 null,
 * 由解析目标时回退到原候选顺序,不让坏值阻断执行。
 */
export const readEndpointState = (context: PluginContext): EndpointRuntimeState => {
  let values: Record<string, SettingValue> = {}
  let settingsRead = true
  try {
    values = context.settings.values()
  } catch {
    settingsRead = false
    values = {}
  }
  const rawPreferred = values[PREFERRED_ENDPOINT_FIELD_KEY]
  const preferredId =
    typeof rawPreferred === 'string' && PREFERRED_ENDPOINT_IDS.has(rawPreferred)
      ? rawPreferred
      : null
  const enabledBuiltinIds = BUILTIN_SOURCES.filter(
    (descriptor) => values[enabledFieldKey(descriptor.id)] !== false,
  ).map((descriptor) => descriptor.id)
  const customSources: SourceDescriptor[] = []
  for (const [fieldKey, template] of CUSTOM_SOURCE_FIELDS) {
    const raw = values[fieldKey]
    if (typeof raw !== 'string') {
      continue
    }
    const baseUrl = normalizeBaseUrl(raw)
    if (baseUrl === '') {
      continue
    }
    const source = withCustomBaseUrl(template, baseUrl)
    if (!validateSourceDescriptor(source).ok) {
      continue
    }
    customSources.push(source)
  }
  return { enabledBuiltinIds, customSources, preferredId, settingsRead }
}

/**
 * 按设置快照同步自定义端点声明。
 * 只有 registerSource 未抛错的自定义 id 才计入已接受集合;对当前仍配置、
 * 但这次被宿主拒绝的 id,若它此前已登记,尝试 unregisterSource 撤销旧声明,
 * 避免设置值指向新基址而宿主仍按旧基址执行。撤销失败或宿主无 unregisterSource 时
 * 只写日志并保留待撤销 id;已接受集合不受影响,该 id 不再作为候选。
 * 当前不再配置的已登记 id 也在这里注销;读不到设置时保留全部现有声明。
 */
const applyCustomSources = (
  context: PluginContext,
  customSources: readonly SourceDescriptor[],
): readonly string[] => {
  const currentIds = new Set(customSources.map((source) => source.id))
  const accepted = new Set<string>()
  for (const source of customSources) {
    try {
      context.provider.registerSource(toEngineDescriptor(source))
      accepted.add(source.id)
      registeredCustomIds.add(source.id)
      context.log('dsc-provider-switch: 已注册自定义端点 ' + source.id + ' (' + source.endpoints.base + ')')
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      context.log('dsc-provider-switch: 自定义端点 ' + source.id + ' 注册被引擎拒绝: ' + message)
      if (!registeredCustomIds.has(source.id)) {
        continue
      }
      if (typeof context.provider.unregisterSource !== 'function') {
        context.log(
          'dsc-provider-switch: 自定义端点 ' + source.id + ' 注册失败, 宿主未提供 provider.unregisterSource, 无法注销旧声明',
        )
        continue
      }
      try {
        context.provider.unregisterSource(source.id)
        registeredCustomIds.delete(source.id)
        context.log('dsc-provider-switch: 自定义端点 ' + source.id + ' 注册失败, 已注销旧声明')
      } catch (unregisterError) {
        context.log(
          'dsc-provider-switch: 自定义端点 ' + source.id + ' 注册失败, 注销旧声明被引擎拒绝: ' + errorText(unregisterError),
        )
      }
    }
  }
  for (const id of [...registeredCustomIds]) {
    if (currentIds.has(id)) {
      continue
    }
    if (typeof context.provider.unregisterSource !== 'function') {
      context.log('dsc-provider-switch: 宿主未提供 provider.unregisterSource, 无法注销自定义端点 ' + id)
      continue
    }
    try {
      context.provider.unregisterSource(id)
      registeredCustomIds.delete(id)
      context.log('dsc-provider-switch: 已注销自定义端点 ' + id)
    } catch (error) {
      context.log('dsc-provider-switch: 自定义端点 ' + id + ' 注销被引擎拒绝: ' + errorText(error))
    }
  }
  acceptedCustomIds = accepted
  return [...accepted]
}

/**
 * 按激活时的设置值注册自定义端点(baseUrl 留空或插件结构校验不过即不注册),
 * 返回本次被宿主接受注册的 id。读不到设置时不注册自定义端点并记为已知空集,
 * 不让设置表面的故障把未注册地址当作候选。
 */
export const registerCustomSources = (context: PluginContext): readonly string[] => {
  const state = readEndpointState(context)
  if (!state.settingsRead) {
    if (registeredCustomIds.size === 0) {
      context.log('dsc-provider-switch: 读取设置失败, 不注册自定义端点')
      acceptedCustomIds = new Set()
    } else {
      context.log('dsc-provider-switch: 读取设置失败, 保留现有自定义端点声明')
    }
    return []
  }
  return applyCustomSources(context, state.customSources)
}

/**
 * 设置变更回调里重读设置并同步自定义端点声明:登记当前端点、注销已移除的旧声明,
 * 重新登记被宿主拒绝时撤销此前已接受的旧声明。读不到设置时保留现有声明,
 * 不把读取失败当作配置被清空。
 */
export const syncCustomSources = (context: PluginContext): void => {
  const state = readEndpointState(context)
  if (!state.settingsRead) {
    context.log('dsc-provider-switch: 读取设置失败, 保留现有自定义端点声明')
    return
  }
  applyCustomSources(context, state.customSources)
}
