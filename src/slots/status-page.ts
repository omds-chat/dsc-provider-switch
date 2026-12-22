/**
 * 只读「供应端点状态」设置页(settings.page)。
 *
 * 只使用插件可见的非密钥设置值(内置端点启用开关、首选端点、自定义 baseUrl 是否存在)
 * 与本次激活期观察到的宿主注册结果;不读取任何 API Key,也不判断密钥是否已配置。
 * 页面明确区分「本插件当前默认候选」与宿主主聊天或其他调用方,不把插件首选说成宿主已改道。
 * 旧宿主没有 ui、registerSlot 或 onSlotData 时只写日志;登记被拒也不阻断供应端点功能。
 */
import {
  BUILTIN_SOURCES,
  CUSTOM_ANTHROPIC_SOURCE,
  CUSTOM_OPENAI_SOURCE,
  type SourceDescriptor,
} from '../sources/descriptor.js'
import {
  AUTO_PREFERRED_ENDPOINT,
  CUSTOM_ANTHROPIC_URL_FIELD_KEY,
  CUSTOM_OPENAI_URL_FIELD_KEY,
  PREFERRED_ENDPOINT_FIELD_KEY,
  readAcceptedCustomSourceIds,
  readEndpointState,
  type EndpointRuntimeState,
} from '../sources/settings.js'
import type {
  PageBlock,
  PageListItemDescriptor,
  PluginContext,
  SettingValue,
  SettingsLocale,
  SlotDataHandler,
  SlotDescriptorBody,
} from '../types.js'

/** 本页占用的槽位与页面 id */
export const PROVIDER_STATUS_SLOT = 'settings.page' as const
export const PROVIDER_STATUS_PAGE_ID = 'provider-endpoint-status'
export const PROVIDER_STATUS_PAGE_ORDER = 100

interface StatusPageText {
  readonly title: string
  readonly overview: string
  readonly unavailable: string
  readonly builtinHeading: string
  readonly customHeading: string
  readonly keyNote: string
  readonly preferredLabel: string
  readonly effectiveLabel: string
  readonly fallbackNote: string
  readonly noneEffective: string
  readonly autoValue: string
  readonly invalidPreferred: string
  readonly enabledBadge: string
  readonly disabledBadge: string
  readonly customNoUrlBadge: string
  readonly customInvalidBadge: string
  readonly customAcceptedBadge: string
  readonly customRejectedBadge: string
  readonly customUnknownBadge: string
  readonly customNoUrl: string
  readonly customInvalid: string
  readonly customAccepted: string
  readonly customRejected: string
  readonly customUnknown: string
}

/** 中英文案成对维护;不包含任何密钥、地址或宿主主聊天状态 */
const TEXT: Record<SettingsLocale, StatusPageText> = {
  'zh-CN': {
    title: '供应端点状态',
    overview:
      '只读状态页。这里只显示本插件可见的非密钥设置与本次激活期的宿主注册结果,不读取、不显示任何 API Key,也不判断密钥是否已配置。这里的「首选」只作用于本插件的供应端点候选,不代表宿主主聊天或其他插件已改道使用该端点。',
    unavailable:
      '暂时无法读取本插件的非密钥设置,无法确认端点状态;供应端点的执行能力不受此页影响。',
    builtinHeading: '内置端点启用状态',
    customHeading: '自定义端点 baseUrl 与宿主接受情况',
    keyNote: 'API Key 字段不参与本页生成;密钥是否已配置与端点能否执行由宿主在调用时判定。',
    preferredLabel: '首选供应端点设置: ',
    effectiveLabel: '本插件当前默认候选: ',
    fallbackNote: '首选端点停用、未配置、结构校验未通过或未被宿主接受时,会按候选顺序回退。',
    noneEffective: '无可用候选(全部内置端点已停用,且没有已配置并被宿主接受的自定义端点)',
    autoValue: '自动(按内置优先级)',
    invalidPreferred: '未识别的取值(按自动处理)',
    enabledBadge: '已启用',
    disabledBadge: '已停用',
    customNoUrlBadge: '未填写',
    customInvalidBadge: 'baseUrl 无效',
    customAcceptedBadge: '宿主已接受',
    customRejectedBadge: '宿主未接受',
    customUnknownBadge: '待宿主确认',
    customNoUrl: '未填写 baseUrl,未注册自定义端点。',
    customInvalid: 'baseUrl 已填写,但未通过插件结构校验,未注册自定义端点。',
    customAccepted: 'baseUrl 已填写,本次激活的宿主已接受注册。',
    customRejected: 'baseUrl 已填写,但本次激活的宿主未接受注册。',
    customUnknown: 'baseUrl 已填写,宿主接受状态尚未确认。',
  },
  'en-US': {
    title: 'Provider endpoint status',
    overview:
      'Read-only status page. It shows only non-secret settings visible to this plugin and host registration results observed during this activation. It never reads or displays an API key and does not know whether a key is configured. The preference shown here applies only to this plugin\'s provider endpoint candidates; it does not mean the host main chat or other plugins have been rerouted to that endpoint.',
    unavailable:
      'The plugin cannot currently read its non-secret settings, so endpoint status cannot be confirmed. Provider execution is unaffected by this page.',
    builtinHeading: 'Built-in endpoint enablement',
    customHeading: 'Custom endpoint baseUrl and host acceptance',
    keyNote: 'API key fields are not used to build this page. The host decides at execution time whether a key is configured and whether an endpoint can run.',
    preferredLabel: 'Preferred provider endpoint setting: ',
    effectiveLabel: 'Current default candidate for this plugin: ',
    fallbackNote: 'A disabled, unconfigured, invalid or host-rejected preferred endpoint falls back in candidate order.',
    noneEffective: 'No available candidate (all built-in endpoints are disabled, and no configured custom endpoint was accepted by the host)',
    autoValue: 'Auto (built-in priority)',
    invalidPreferred: 'Unrecognized value (treated as Auto)',
    enabledBadge: 'Enabled',
    disabledBadge: 'Disabled',
    customNoUrlBadge: 'No baseUrl',
    customInvalidBadge: 'Invalid baseUrl',
    customAcceptedBadge: 'Host accepted',
    customRejectedBadge: 'Host rejected',
    customUnknownBadge: 'Acceptance pending',
    customNoUrl: 'No baseUrl set; this custom endpoint is not registered.',
    customInvalid: 'baseUrl is set but failed plugin structural validation; this custom endpoint is not registered.',
    customAccepted: 'baseUrl is set and the host accepted registration during this activation.',
    customRejected: 'baseUrl is set but the host did not accept registration during this activation.',
    customUnknown: 'baseUrl is set; host acceptance has not been confirmed yet.',
  },
}

const CUSTOM_SOURCES: readonly { readonly urlFieldKey: string; readonly template: SourceDescriptor }[] = [
  { urlFieldKey: CUSTOM_OPENAI_URL_FIELD_KEY, template: CUSTOM_OPENAI_SOURCE },
  { urlFieldKey: CUSTOM_ANTHROPIC_URL_FIELD_KEY, template: CUSTOM_ANTHROPIC_SOURCE },
]

const KNOWN_SOURCES: readonly SourceDescriptor[] = [
  ...BUILTIN_SOURCES,
  CUSTOM_OPENAI_SOURCE,
  CUSTOM_ANTHROPIC_SOURCE,
]

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error))

const localizedName = (descriptor: SourceDescriptor, locale: SettingsLocale): string =>
  descriptor.name[locale] ?? descriptor.name['zh-CN'] ?? descriptor.name['en-US'] ?? descriptor.id

const nameOfId = (id: string, locale: SettingsLocale): string => {
  const descriptor = KNOWN_SOURCES.find((candidate) => candidate.id === id)
  return descriptor === undefined ? id : localizedName(descriptor, locale) + ' (' + id + ')'
}

/** 读取非密钥设置快照;读取失败返回 null,不向上抛 */
const readSettingValues = (context: PluginContext): Record<string, SettingValue> | null => {
  try {
    return context.settings.values()
  } catch {
    return null
  }
}

/** 按与执行侧相同的候选口径得到本插件当前默认候选;全部不可用时为 null */
const resolveEffectiveCandidate = (
  state: EndpointRuntimeState,
): SourceDescriptor | null => {
  const accepted = readAcceptedCustomSourceIds()
  const customCandidates =
    accepted === null
      ? state.customSources
      : state.customSources.filter((descriptor) => accepted.has(descriptor.id))
  const candidates = [
    ...BUILTIN_SOURCES.filter((descriptor) => state.enabledBuiltinIds.includes(descriptor.id)),
    ...customCandidates,
  ]
  const first = candidates[0]
  if (first === undefined) {
    return null
  }
  if (state.preferredId !== null) {
    const preferred = candidates.find((descriptor) => descriptor.id === state.preferredId)
    if (preferred !== undefined) {
      return preferred
    }
  }
  return first
}

const buildTextBlock = (id: string, text: string): PageBlock => ({ id, type: 'text', text })

/**
 * 构造只读供应端点状态页的描述体(不带 slot,供 registerSlot 使用)。
 * 每次调用都重新读取非密钥设置与已接受集合,供 onSlotData 回流当前状态。
 * 设置读取失败时只给说明区块,不猜测启用状态,不生成可能失真的列表。
 */
export const buildProviderStatusPageDescriptor = (
  locale: SettingsLocale,
  context: PluginContext,
): SlotDescriptorBody => {
  const labels = TEXT[locale]
  const values = readSettingValues(context)
  const state = readEndpointState(context)
  if (values === null || !state.settingsRead) {
    return {
      id: PROVIDER_STATUS_PAGE_ID,
      title: labels.title,
      order: PROVIDER_STATUS_PAGE_ORDER,
      blocks: [
        buildTextBlock('overview', labels.overview),
        buildTextBlock('settings-unavailable', labels.unavailable),
        buildTextBlock('key-note', labels.keyNote),
      ],
    }
  }

  const rawPreferred = values[PREFERRED_ENDPOINT_FIELD_KEY]
  const preferredText =
    rawPreferred === undefined || rawPreferred === AUTO_PREFERRED_ENDPOINT
      ? labels.autoValue
      : state.preferredId !== null
        ? nameOfId(state.preferredId, locale)
        : labels.invalidPreferred
  const effective = resolveEffectiveCandidate(state)
  const effectiveText =
    effective === null ? labels.noneEffective : localizedName(effective, locale) + ' (' + effective.id + ')'

  const builtinItems: PageListItemDescriptor[] = BUILTIN_SOURCES.map((descriptor) => {
    const enabled = state.enabledBuiltinIds.includes(descriptor.id)
    return {
      key: descriptor.id,
      title: localizedName(descriptor, locale),
      description: 'id: ' + descriptor.id,
      badge: enabled ? labels.enabledBadge : labels.disabledBadge,
    }
  })

  const accepted = readAcceptedCustomSourceIds()
  const customItems: PageListItemDescriptor[] = CUSTOM_SOURCES.map(({ urlFieldKey, template }) => {
    const rawUrl = values[urlFieldKey]
    const configured = typeof rawUrl === 'string' && rawUrl.trim() !== ''
    let badge = labels.customNoUrlBadge
    let description = labels.customNoUrl
    if (configured) {
      const valid = state.customSources.some((descriptor) => descriptor.id === template.id)
      if (!valid) {
        badge = labels.customInvalidBadge
        description = labels.customInvalid
      } else if (accepted === null) {
        badge = labels.customUnknownBadge
        description = labels.customUnknown
      } else if (accepted.has(template.id)) {
        badge = labels.customAcceptedBadge
        description = labels.customAccepted
      } else {
        badge = labels.customRejectedBadge
        description = labels.customRejected
      }
    }
    return {
      key: template.id,
      title: localizedName(template, locale),
      description,
      badge,
    }
  })

  return {
    id: PROVIDER_STATUS_PAGE_ID,
    title: labels.title,
    order: PROVIDER_STATUS_PAGE_ORDER,
    blocks: [
      buildTextBlock('overview', labels.overview),
      buildTextBlock(
        'preferred-summary',
        labels.preferredLabel + preferredText + '\n' + labels.effectiveLabel + effectiveText + '\n' + labels.fallbackNote,
      ),
      buildTextBlock('builtin-heading', labels.builtinHeading),
      { id: 'builtin-endpoints', type: 'list', items: builtinItems },
      buildTextBlock('custom-heading', labels.customHeading),
      { id: 'custom-endpoints', type: 'list', items: customItems },
      buildTextBlock('key-note', labels.keyNote),
    ],
  }
}

/** onSlotData 处理器:仅响应本页的 slot/id,每次回流按当前非密钥设置重建描述 */
export const createProviderStatusDataHandler = (
  locale: SettingsLocale,
  context: PluginContext,
): SlotDataHandler => (slot, id) => {
  if (slot !== PROVIDER_STATUS_SLOT || id !== PROVIDER_STATUS_PAGE_ID) {
    return null
  }
  return { slot: PROVIDER_STATUS_SLOT, ...buildProviderStatusPageDescriptor(locale, context) }
}

/**
 * 在激活期登记只读状态页;旧宿主没有 ui/registerSlot/onSlotData 或登记被拒时只写日志,
 * 绝不向激活流程抛出,也不影响 provider 端点注册与两条封装。
 */
export const registerProviderStatusPage = (
  context: PluginContext,
  locale: SettingsLocale = 'zh-CN',
): void => {
  const ui = context.ui
  if (ui === undefined || typeof ui.registerSlot !== 'function') {
    context.log('dsc-provider-switch: 宿主未提供 ui.registerSlot, 跳过供应端点状态页登记')
    return
  }
  try {
    ui.registerSlot(PROVIDER_STATUS_SLOT, buildProviderStatusPageDescriptor(locale, context))
    context.log(
      'dsc-provider-switch: 已登记供应端点状态页(' + PROVIDER_STATUS_SLOT + '/' + PROVIDER_STATUS_PAGE_ID + ', ' + locale + ')',
    )
  } catch (error) {
    context.log('dsc-provider-switch: 供应端点状态页登记被宿主拒绝, 不影响供应端点功能: ' + errorText(error))
    return
  }
  if (typeof ui.onSlotData !== 'function') {
    context.log('dsc-provider-switch: 宿主未提供 ui.onSlotData, 供应端点状态页仅保留登记时的静态描述')
    return
  }
  try {
    ui.onSlotData(PROVIDER_STATUS_SLOT, createProviderStatusDataHandler(locale, context))
  } catch (error) {
    context.log('dsc-provider-switch: 供应端点状态页数据处理器登记被宿主拒绝, 页面保留静态描述: ' + errorText(error))
  }
}
