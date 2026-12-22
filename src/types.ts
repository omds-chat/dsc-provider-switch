/**
 * dsc 插件契约与供应端点契约的精简类型声明。
 *
 * 插件契约部分是 dsc-plugin-template 规范的本地副本,只覆盖本插件用到的字段;
 * 供应端点部分按 DeepSeek-Chat-Enhanced 引擎的 dsc-core/source-catalog 与
 * dsc-plugin-engine/types 收录,只覆盖本插件用到的成员。
 * 若与实现源码不一致,以实现源码为准。
 * 契约速查:specs/plugin-runtime-spec.md(本仓库副本)。
 */

/* ---------- 清单 ---------- */

/** 清单中的能力名,取值来自引擎的能力表 CORE_CAPABILITIES(1.3.0 全表) */
export type DscCapability =
  | 'sessions:list'
  | 'sessions:read'
  | 'sessions:rename'
  | 'events:session'
  | 'notify'
  | 'settings:locale'
  | 'settings:surface'
  | 'ui:slot'
  | 'plugins:storage'
  | 'net:fetch'
  | 'assets:read'
  | 'assets:download'
  | 'chat:request'
  | 'provider:source'
  | 'provider:run'

/**
 * 挂载点。ui:slot-action 与 ui:slot-data 是旧版按挂载点声明槽位处理器的残留,
 * 声明它们不产生授权效果;槽位授权只按清单 slots 白名单逐位置判定。
 */
export type DscMount =
  | 'session:changed'
  | 'chat:before-request'
  | 'ui:slot-action'
  | 'ui:slot-data'

/**
 * 插件清单。
 * id 须匹配 ^[a-z][a-z0-9-]{2,63}$,version 为三段数字,capabilities 不得重复。
 */
export interface PluginManifest {
  id: string
  name: string
  version: string
  /** 兼容的 dsc-core 版本范围,支持 ^ ~ >= <= 与精确版本 */
  engines?: string
  /** 依赖的插件 id,安装时须已存在,激活时须已激活 */
  dependencies?: string[]
  /** 冲突的插件 id,同时安装会被拒绝 */
  conflicts?: string[]
  capabilities: DscCapability[]
  mounts?: DscMount[]
  /** 申请 ui:slot 后只允许登记这里逐个声明的槽位 */
  slots?: SlotName[]
}

/* ---------- 供应端点描述(引擎形态) ---------- */

/** 供应端点的能力标识,引擎按它分派;线上协议形态由描述的 format 决定 */
export type SourceCapabilityId =
  | 'text.generate'
  | 'reasoning.think'
  | 'vision.image'
  | 'document.read'
  | 'audio.asr'
  | 'audio.tts'
  | 'tool.web-search'
  | 'tool.read-url'
  | 'models.list'

/** 线上协议格式;本版引擎只接通这两种,描述侧方言到它的映射见 sources/descriptor.ts */
export type EngineSourceFormat = 'anthropic-messages' | 'openai-chat'

/**
 * 供应端点描述,插件只交这一份描述,不交执行代码。
 * 形状对齐引擎的 CoreSourceDescriptor:执行、凭证与合并都在引擎与内核,插件拿不到执行侧标识。
 */
export interface EngineSourceDescriptor {
  /** 供应端点 id;注册表按它判重与合并,冲突也按它判定 */
  readonly id: string
  /** 展示名称;只用于界面展示,不参与冲突判定 */
  readonly label: string
  /** 线上协议格式 */
  readonly format: EngineSourceFormat
  /** 规范化后的端点基址,例如 https://api.deepseek.com */
  readonly baseUrl: string
  /** 该供应端点可提供的能力清单;注册表按并集合并,执行前再校验一次 */
  readonly capabilities: readonly SourceCapabilityId[]
  /** 端点路径覆盖;缺省按 format 推导,只允许站内绝对路径 */
  readonly endpoints?: Readonly<Partial<Record<SourceCapabilityId, string>>>
}

/* ---------- 供应端点执行(provider.run) ---------- */

/** 用户消息内容块;文件块是否可接受由描述声明的能力决定 */
export type SourceContentBlock =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'image' | 'document'; readonly fileId: string }

/** 与协议无关的消息形态;roles 与引擎载荷一致 */
export type SourceMessage =
  | { readonly role: 'latest_reminder'; readonly content: string }
  | { readonly role: 'user'; readonly content: string | readonly SourceContentBlock[] }
  | { readonly role: 'assistant'; readonly content: readonly { readonly type: 'text'; readonly text: string }[] }

/** text.generate 的载荷;系统提示词只给一份与协议无关的字符串,落位由内核按 format 决定 */
export interface TextGeneratePayload {
  readonly model: string
  readonly system: string
  readonly messages: readonly SourceMessage[]
  readonly thinking?: boolean
  readonly search?: boolean
  readonly title?: boolean
  readonly temperature?: number
  readonly topP?: number
  readonly maxTokens?: number
  readonly stop?: readonly string[]
}

/** models.list 的载荷;本版没有可选参数 */
export type ModelsListPayload = Record<string, never>

/** 与协议无关的回流事件 */
export type SourceStreamEvent =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'thinking'; readonly text: string }
  | { readonly type: 'title'; readonly title: string }
  | { readonly type: 'end'; readonly stopReason: string | null }

/** 模型清单条目;只含 id */
export interface SourceModel {
  readonly id: string
}

/** 一次按端点执行的结果;本版只有这两种形态 */
export type ProviderRunResult =
  | { readonly kind: 'stream'; readonly events: AsyncIterable<SourceStreamEvent> }
  | { readonly kind: 'models'; readonly models: readonly SourceModel[] }

/** provider.run 的调用选项;sourceId 缺省时宿主取该能力在注册表里的第一个端点 */
export interface ProviderRunOptions {
  readonly signal?: AbortSignal
  /** 本次执行选用的已注册端点 id;通常是 resolveTargetDescriptor 解析出的目标端点 id */
  readonly sourceId?: string
}

/**
 * 能力 provider:source 与 provider:run 暴露的上下文成员。
 * registerSource 只登记描述(限流 50 次/10 秒,仅登记),同一插件对同 id 的再次声明替换旧定义;
 * unregisterSource 同步撤销本插件该 id 的声明,只删自己的条目,不占限流名额;run 发起执行
 * (限流 10 次/10 秒,15 秒只覆盖建立调用,流式回流惰性产出)。
 * 未申请对应能力时调用抛 PluginCapabilityError;执行失败抛引擎的
 * PluginProviderRunError,按 error.code 区分原因。
 */
export interface PluginProviderApi {
  registerSource(descriptor: EngineSourceDescriptor): void
  unregisterSource(id: string): void
  run(
    capability: 'text.generate',
    payload: TextGeneratePayload,
    options?: ProviderRunOptions,
  ): Promise<ProviderRunResult>
  run(
    capability: 'models.list',
    payload: ModelsListPayload,
    options?: ProviderRunOptions,
  ): Promise<ProviderRunResult>
  run(
    capability: SourceCapabilityId,
    payload: TextGeneratePayload | ModelsListPayload,
    options?: ProviderRunOptions,
  ): Promise<ProviderRunResult>
}

/* ---------- 设置表面(settings:surface) ---------- */

/** 宿主设置语言;用于插件直给设置字段标签的选词 */
export type SettingsLocale = 'zh-CN' | 'en-US'

/** 设置字段的类型;控件形态由宿主按类型渲染,插件只交描述、不交控件 */
export type SettingFieldType = 'switch' | 'select' | 'number' | 'text' | 'secret'

/** 设置值;只有标量 */
export type SettingValue = string | number | boolean

/**
 * secret 字段到宿主供应端点凭证库的显式映射,与宿主
 * dsc-plugin-engine/pluginSettings.ts 的 SettingSourceCredential 对齐。
 * baseUrl 与 baseUrlFieldKey 二选一:前者是固定基址,后者指向同份描述里的 text 字段。
 */
export interface SettingSourceCredential {
  /** 供应端点 id,与 provider.run 读取凭证时的 sourceId 相同 */
  readonly sourceId: string
  /** 固定基址 */
  readonly baseUrl?: string
  /** 同份描述里的 text 字段键,保存时以该字段的生效值作为基址 */
  readonly baseUrlFieldKey?: string
}

/**
 * 单个设置字段的描述,只收录本插件用到的成员,完整契约以引擎的
 * dsc-plugin-engine/pluginSettings.ts 为准。
 * secret 字段不得有 default:密钥明文只写不读,读侧只回答「是否已配置」。
 */
export interface SettingFieldDescriptor {
  /** 字段键,也是设置存储的键;同一份描述内不得重复 */
  readonly key: string
  readonly type: SettingFieldType
  /** 插件直给的文案(1 到 40 字符);本插件按宿主语言在登记时选好一种,不占用宿主字典的 labelKey */
  readonly label?: string
  /** 默认值;非 secret 字段必填,secret 字段不得有 */
  readonly default?: SettingValue
  /** text 的长度上限 */
  readonly maxLength?: number
  /** secret 字段的供应端点凭证映射;仅 secret 字段可带 */
  readonly sourceCredential?: SettingSourceCredential
}

/** 一份设置表面描述;同一插件只保留最后登记的一份 */
export interface SettingDescriptor {
  readonly fields: readonly SettingFieldDescriptor[]
}

/**
 * 设置入口:register、values、onChange 来自 settings:surface,locale 来自 settings:locale。
 * register 在激活期登记字段描述,返回释放函数,停用随引擎清理;
 * values 只读自身设置值:用户覆盖值优先,否则默认值,secret 字段不返回任何值
 * (连「是否已配置」也不可见),密钥的存在性由引擎在执行时判定。
 * 写侧不在插件上下文:改动只由用户在宿主设置页保存;onChange 订阅设置变更,返回释放函数,
 * 回调不占限流名额;locale 读取宿主当前语言用于直给标签选词。
 * 旧宿主可能不提供 onChange 与 locale,调用前先判断是否存在。
 */
export interface PluginSettingsApi {
  register(descriptor: SettingDescriptor): () => void
  values(): Record<string, SettingValue>
  onChange?(handler: (change: unknown) => void): () => void
  /** 当前宿主语言;旧宿主可能不提供该成员,调用前先判断是否存在 */
  locale?(): Promise<SettingsLocale>
}

/* ---------- UI 槽位(ui:slot) ---------- */

/** 本版开放的十三个槽位名(引擎封闭词表) */
export type SlotName =
  | 'nav.panel'
  | 'conversation.tabs'
  | 'settings.page'
  | 'session.panel.section'
  | 'nav.side'
  | 'composer.toolbar'
  | 'composer.notice'
  | 'overlay.notice'
  | 'message.actions'
  | 'menu.item'
  | 'message.user-actions'
  | 'conversation.header.actions'
  | 'message.card'

/** 页面型槽位名 */
export type PageSlotName =
  | 'nav.panel'
  | 'conversation.tabs'
  | 'settings.page'
  | 'session.panel.section'
  | 'nav.side'

/** 宿主求值的显示条件;插件不交函数 */
export type SlotWhen =
  | 'always'
  | 'has-session'
  | 'no-session'
  | 'idle'
  | 'generating'
  | 'assistant-message'
  | 'user-message'
  | 'last-message'

/** registerSlot 返回的句柄;停用时引擎撤销登记 */
export interface SlotHandle {
  readonly slot: SlotName
  readonly id: string
  dispose(): void
}

/** 页面文本区块:静态说明文字(1 到 2000 字符) */
export interface PageTextBlock {
  readonly id: string
  readonly type: 'text'
  readonly text: string
}

/** 页面列表条目 */
export interface PageListItemDescriptor {
  readonly key: string
  readonly titleKey?: string
  readonly title?: string
  readonly description?: string
  readonly badgeKey?: string
  readonly badge?: string
}

/** 页面列表区块 */
export interface PageListBlock {
  readonly id: string
  readonly type: 'list'
  readonly items: readonly PageListItemDescriptor[]
}

/** 本插件只使用 text 与 list 两种页面区块;其余区块以模板为准 */
export type PageBlock = PageTextBlock | PageListBlock

/** 页面型槽位描述(宿主收敛后的完整形态,onSlotData 返回这个形状) */
export interface PageSlotDescriptor {
  readonly slot: PageSlotName
  readonly id: string
  readonly titleKey?: string
  readonly title?: string
  readonly iconKey?: string
  readonly order?: number
  readonly priority?: number
  readonly when?: SlotWhen
  readonly blocks: readonly PageBlock[]
}

/** 本插件只登记 settings.page;SlotDescriptor 在这里保留页面型描述 */
export type SlotDescriptor = PageSlotDescriptor

/** registerSlot(slot, descriptor) 的描述体不带 slot 字段 */
export type SlotDescriptorBody = Omit<PageSlotDescriptor, 'slot'>

/** onSlotData 的回流:完整描述;null/undefined 表示沿用登记时的描述 */
export type SlotDataHandler = (
  slot: SlotName,
  id: string,
) => SlotDescriptor | null | undefined

/**
 * ui:slot 的能力对象。
 * 新宿主提供 registerSlot 与 onSlotData;旧宿主可能没有 ui 或没有其中某个方法,
 * 调用前先检查存在性,登记被拒只写日志,不阻断供应端点能力。
 */
export interface PluginUiApi {
  registerSlot?(slot: SlotName, descriptor: SlotDescriptorBody): SlotHandle
  onSlotData?(slot: SlotName, handler: SlotDataHandler): () => void
}

/* ---------- 上下文与插件对象 ---------- */

/**
 * 激活时注入的上下文。
 * 本插件申请 provider:source、provider:run、settings:locale、settings:surface 与 ui:slot,
 * 声明 provider、settings 与可选的 ui 能力对象;settings.locale 与 ui 在旧宿主上可能缺失,
 * 激活时据此选择设置字段标签的语言并跳过槽位登记,不阻断供应端点能力。
 */
export interface PluginContext {
  /** 当前插件 id,与清单一致 */
  readonly id: string
  /** 当前插件版本,与清单一致 */
  readonly version: string
  /** 写入该插件的日志,可在插件面板的「查看日志」中读取 */
  log(message: string): void
  readonly provider: PluginProviderApi
  readonly settings: PluginSettingsApi
  /** ui:slot;旧宿主可能没有该成员 */
  readonly ui?: PluginUiApi
}

/** 插件对象;activate 超时 5 秒,deactivate 超时 3 秒,返回值均被忽略 */
export interface DscPlugin {
  activate(context: PluginContext): void | Promise<void>
  deactivate?(): void | Promise<void>
}
