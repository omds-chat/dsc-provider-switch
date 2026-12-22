# 供应端点注册与调用封装设计

> 状态:内置端点、注册、运行时校验、两条封装与设置表面(settings:surface)已落地;设置 secret 经 `sourceCredential` 映射写入供应端点凭证库(内置固定基址、自定义按 baseUrl 字段);宿主执行层已按 `format` 分派 `anthropic-messages` 与 `openai-chat`,两种格式的 `text.generate` 与 `models.list` 均已接通,`openai-chat` 的当前限制见 2.3 与第六节;两条封装已把解析出的目标端点 id 作为 `options.sourceId` 传给宿主(未指定时宿主仍取该能力的第一个端点);宿主设置变更订阅(settings.onChange)已接通,自定义端点声明随设置变更重新登记或注销,只有宿主 `registerSource` 未抛错才计入已接受候选,重新登记被拒时尝试撤销旧声明并移出候选;设置字段标签已按宿主语言(settings:locale)选词。插件级首选端点设置已接通:设置描述含 `preferred-endpoint` select(默认 `auto`),每次 run 前在启用的内置端点与宿主已接受注册的自定义端点候选中应用偏好,不可用(含被宿主拒绝注册)时回退首个候选,显式描述仍优先。运行时宿主以 `capability-unavailable` 拒绝当前 sourceId 时,未显式传描述的两条封装按候选顺序继续尝试下一候选,其它错误不重试;全部候选不可用时抛最后错误;显式描述不回退。宿主全局 `allowLanHttp` 开关变化不触发插件重读或重新登记,这是剩余限制,见第六节。宿主级全局默认端点选择仍是缺口;显式 sourceId 已限调用方当前生效拥有的端点,见第六节缺口清单。
> 本文记录机制与取舍理由;描述文件的结构口径见 [../spec.md](../spec.md),规范与 Schema 见 [../../specs/README.md](../../specs/README.md);三者冲突时以实现为准并当轮对齐。

## 一、定位与边界

dsc-provider-switch 把「一个模型来源的端点描述」做成可注册的插件资产:激活时把内置端点描述登记给宿主(`context.provider.registerSource`),并为本插件自己发起调用提供两条 `context.provider.run` 封装(文本生成与模型列表)。

| 做 | 不做 |
|:---:|:---:|
| 内置三份端点描述并在激活时注册 | 不改写宿主的任何一次会话请求:不申请 `chat:request`,不声明挂载点 |
| 提供文本生成与模型列表两条执行封装,执行前应用首选端点并过滤停用端点,并把解析出的目标端点 id 作为 `options.sourceId` 传给 `context.provider.run` | 不自行执行请求:执行端点与凭证读取都在宿主,未指定 `sourceId` 时宿主仍取该能力的第一个端点 |
| 经 `settings:locale` 读取宿主语言并经 `settings:surface` 登记设置表面 | 不读、不存、不传任何密钥:凭证由用户在宿主设置页填写,引擎在执行时读取,插件连「是否已配置」都看不到 |
| 注册前对内置描述做一次运行时校验 | 不自行造 DOM:字段描述与按宿主语言选词的标签交宿主渲染,插件不碰控件、样式与宿主 i18n 字典 |
| 记录方言与引擎协议格式之间的映射 | 不做通用联网:只能打到注册表里的端点,不走 `net:fetch` |

两条能力分开申请的理由与上游一致:声明只交描述,执行会花用户填的 Key 与端点额度,授权单位不该相同(`provider:source` 限登记 50 次/10 秒,注销不占登记名额;`provider:run` 限执行 10 次/10 秒,单次建立调用 15 秒,流式回流惰性产出不占该预算)。

## 二、内置端点与方言选择

内置三份描述按优先级排列,顺序即激活时的注册顺序:

| 顺序 | id | 方言 | 基址 | 对话路径 | 能力数 |
|:---:|:---:|:---:|:---:|:---:|:---:|
| 1 | `deepseek-anthropic` | `anthropic-compatible` | `https://api.deepseek.com` | `/anthropic/v1/messages` | 3 |
| 2 | `openai` | `openai-compatible` | `https://api.openai.com/v1` | `/chat/completions` | 5 |
| 3 | `anthropic` | `anthropic-compatible` | `https://api.anthropic.com` | `/v1/messages` | 7 |

三份描述的 JSON 副本在 `schemas/examples/` 下,`scripts/test/sources.test.ts` 断言内存对象与 JSON 副本逐字相等,两边不会各自漂移。

### 2.1 DeepSeek 为什么取 anthropic-compatible

任务给过两个候选:按调查保留 `deepseek-compatible`,或改用 `anthropic-compatible` 端点形态。取后者,理由三条:

1. **两种协议格式都已接通,但 `openai-chat` 只覆盖文本对话的通用子集。** 引擎内核的供应端点执行层按 `format` 分派 `anthropic-messages` 与 `openai-chat` 两条线路(DeepSeek-Chat-Enhanced 的 `src/components/dsc-core/source-catalog.ts` 的 `SOURCE_FORMATS`),两者的 `text.generate` 与 `models.list` 均已实现,`openai-chat` 的当前限制见 2.3。注册一份 `deepseek-compatible` 描述会被转换成 `openai-chat`,无法沿用 DeepSeek 在 Anthropic 形态下已经验证的思考、联网搜索与标题生成请求映射,因此内置首选仍取 `anthropic-compatible`。
2. **Anthropic 形态是宿主已验证的生产路径。** 宿主自己的 API 客户端就是按 Anthropic 兼容形态调 DeepSeek 的:`ANTHROPIC_BASE_URL = ${API_ORIGIN}/anthropic/v1`(`src/services/api/client.ts` 第 15 行),鉴权用 `x-api-key`,且该端点不要求 `anthropic-version` 固定头。模型列表沿用 OpenAI 形态的 `GET /models`,与引擎 `anthropic-messages` 的默认路径表一致。
3. **方言不消失,只是不作为内置首选。** `deepseek-compatible`(OpenAI 形态加 `reasoning_content` 扩展)保留在 `schemas/examples/deepseek.descriptor.json` 作为方言示例与未来的注册候选;按 docs/spec.md 3.2,同一厂商的两种协议形态是两个来源,因此内置描述用独立 id `deepseek-anthropic`,不与 `deepseek` 复用。

### 2.2 与宿主既有事实的落点

| 维度 | 取值 | 依据 |
|:---:|:---|:---|
| DeepSeek 鉴权 | `x-api-key` | 该端点同时接受 `Authorization: Bearer`,取宿主既有路径的写法(client.ts 注释) |
| DeepSeek 思考 | `reasoning:think`(`type-toggle`,field `thinking`) | 宿主对 DeepSeek 端点恒发 `thinking: {type: enabled 或 disabled}`,回流含 `thinking_delta` |
| DeepSeek 视觉 | 不声明 | DeepSeek 官方 API 仅文本;宿主的图片能力依赖 Files API,未确认该端点对 DeepSeek 开放 |
| OpenAI 停止词 | `stop` | 与 `schemas/examples/openai.descriptor.json` 一致 |
| Anthropic 必填参数 | `requiredParams: [maxTokens]` | Anthropic 协议 `max_tokens` 必填 |

### 2.3 `openai-chat` 执行边界

宿主执行层已按 `format` 接通 `openai-chat` 的 `text.generate` 与 `models.list`(DeepSeek-Chat-Enhanced 的 `src/components/dsc-core/sources.ts` 的 `assembleOpenAIChatRequest`、`generateOpenAIChatTextStream`、`listOpenAIChatModels`);内置 `openai` 端点与自定义 OpenAI 兼容端点都走这条线路。除 `text.generate` 与 `models.list` 外的能力仍未落地,不进本插件的引擎描述清单,引擎执行层也没有对应的执行分支。当前边界:

| 维度 | 当前行为 |
|:---:|:---|
| `text.generate` 请求 | POST 流式 Chat Completions,`Authorization: Bearer` 与 JSON;`system` 落成首条 system 消息,`latest_reminder` 落成原位置的独立 user 消息,assistant 文本块拼接为字符串,user 文本块落成多段文本 content;`temperature`、`top_p`、`max_tokens`、`stop` 只在载荷给出时发送 |
| `text.generate` 回流 | `choices[0].delta.content` 为非空字符串时产出文本;`reasoning_content` 优先、缺失时兼容 `reasoning`,非空时产出思考;`finish_reason` 按 `stop`→`end_turn`、`length`→`max_tokens`、`tool_calls`/`function_call`→`tool_use`、`content_filter`→`refusal` 映射,其余取值与 `null` 为 `null`;收到 `[DONE]` 或流正常结束产出 `end` |
| `models.list` | GET 模型端点,`Authorization: Bearer`;读取 `data[].id`,只回传字符串 id |
| 不支持的内容 | 用户内容只接受文本块;`image`/`document` 文件块(`fileId`)按 `unsupported` 拒绝且不发请求 |
| 不发送或不解析的项 | 不发送 `tools`,不解析 `delta.tool_calls` 增量(`finish_reason` 仍可映射 `tool_use` 停止原因);`thinking`、`search`、`title` 专属请求字段被忽略且不发送;没有 `reasoning_effort` 与 `stream_options`;不产出 `title` 事件 |
| 验证范围 | 宿主现有 `openai-chat` 用例使用离线 fetch 桩,真实端点端到端未验证 |

## 三、方言到引擎描述的转换

引擎的 `registerSource` 只认 `CoreSourceDescriptor`:点分能力标识、两种协议格式、基址加路径覆盖。转换规则(`src/sources/descriptor.ts` 的 `toEngineDescriptor`):

| 描述侧 | 引擎侧 | 说明 |
|:---:|:---:|:---:|
| `format` 三方言 | `anthropic-messages` / `openai-chat` | `anthropic-compatible` 到 `anthropic-messages`;其余两种到 `openai-chat` |
| `endpoints.chat.path` | `endpoints['text.generate']` | 路径覆盖,不依赖 format 默认表 |
| `endpoints.models.path` | `endpoints['models.list']` | 描述的 `endpoints.models` 必填,因此 `models.list` 恒声明 |
| `capabilities` 里的 `text:generate` | `capabilities` 里的 `text.generate` | 冒号形态转点分形态 |
| 其余能力(reasoning:think、vision:image 等) | 不进引擎清单 | 引擎本版没有这些能力的执行分支,声明了也无法执行 |
| `name` | `label` | 优先 `zh-CN`,缺失用 `en-US`,再缺失用 id |

## 四、注册与运行时校验

激活(`src/index.ts` 的 `activate`,async)按内置顺序逐条注册内置端点(`src/sources/register.ts`),读取宿主语言(`settings:locale`,缺失或读取失败只写日志回退 zh-CN)后按该语言登记设置表面,按设置值向宿主登记自定义端点(只有 `registerSource` 未抛错才记入已接受集合),并订阅设置变更。

- 注册前对每份描述跑 `validateSourceDescriptor`(`src/sources/validate.ts`):结构规则与跨字段规则与 Schema、脚本同口径(schemaVersion、id、name、format、端点拼接形态、credential、能力对象逐项形状、方言与 stream 一致、prompt:system 同声明、requiredParams 包含于 params、file-id 依赖 files 端点)。内置数据是写死的,但校验失败宁可抛错,不把非法描述交给引擎。
- 校验失败(内置数据缺陷)直接抛错;引擎拒绝(如 `PluginSourceError`、同 id 冲突)只写插件日志并继续,不让一个坏条目拖住其余端点。
- 这是第三道闸:发布前 `scripts/validate-specs.mjs` 校验 JSON 副本,测试断言内存对象与副本相等,注册前再校验一次即将交给引擎的对象。
- 重复激活跳过注册;停用时调用设置变更订阅的 disposer 并清空本地已登记自定义 id 与已接受集合(后者置回未知),声明本身由引擎注册表持有,停用与卸载时由引擎撤销本插件的全部声明。
- 设置变更(`src/index.ts` 的 `refreshCustomSources` 调用 `settings.ts` 的 `syncCustomSources`):宿主提供 `settings.onChange` 时激活期订阅。回调重读 `readEndpointState`:对当前应存在的自定义端点逐个调 `provider.registerSource`(宿主按同 owner 同 id 用新定义替换旧声明),仅未抛错的 id 计入已接受集合;若当前仍配置的自定义 id 重新登记被拒且此前已登记,尝试调 `provider.unregisterSource` 撤销旧声明并移出候选,宿主无该方法或撤销失败时只写日志并保留待撤销记录供后续刷新重试(不再作为候选);对已登记但当前不再存在的 custom id 也调 `provider.unregisterSource`(只撤销本插件自己的声明)。每轮同步后已接受集合只含本轮实际被接受的自定义 id。单条失败、订阅失败与回调内异常只写插件日志;读不到设置时保留现有声明与既有接受判定,不把读取失败当作清空。注销不占 `provider:source` 限流名额;内置端点的启停开关只影响执行过滤,不影响注册。尚未执行注册判定的直接调用没有已接受集合,按旧口径兼容。

运行时校验不是完整 Schema 校验:它只覆盖注册前必须成立的结构与跨字段规则,完整校验仍以 `schemas/source-descriptor.schema.json` 与 `scripts/validate-specs.mjs` 为准。

## 五、两条封装

`src/sources/run.ts` 提供两条封装,把「与协议无关的请求」对照描述校验后连同解析出的目标端点 id 交给 `context.provider.run`(`options.sourceId`):

| 封装 | 职责 | 失败口径 |
|:---:|:---|:---|
| `runTextGenerate(context, request, descriptor?)` | 组装 `TextGeneratePayload`:model、system(缺省空串)、messages 原样透传;四个参数键必须在描述 `params` 里声明、按 `limits` 越界拒绝不裁剪;`requiredParams` 全部给出;`thinking` 须有 `reasoning:think`,`search` 须有 `tool:web-search` | 组装失败抛 `SourceAssemblyError`,按 `code` 分 `invalid-request` / `param-unsupported` / `param-out-of-range` / `param-required-missing` / `capability-unsupported` |
| `runModelsList(context, descriptor?)` | 调 `models.list`,把结果收敛为模型 id 数组 | 形态不符抛 `SourceAssemblyError`(不换候选);隐式目标仅 `capability-unavailable` 时继续下一候选,其它引擎错误原样抛出;显式描述不回退 |

统一的两条边界:

- **未显式传描述时应用首选设置,并显式传引擎。** `resolveTargetDescriptor` 未收到描述时先构造候选「启用的内置端点(内置优先级顺序)+ 宿主已接受注册的自定义端点」;插件 `validateSourceDescriptor` 通过只是注册前提,自定义端点必须由宿主 `registerSource` 实际接受(未抛错)才进入候选——例如宿主 URL 策略默认拒绝非回环 http 与带内嵌凭据的地址,被拒的 `baseUrl` 不会被选中。首选字段解析出的 `preferredId` 在候选中时优先选它(内置须启用,自定义须已配置、结构合法且已被宿主接受)。`preferred-endpoint` 为 `auto`、未知值或非字符串时 `preferredId` 为 null;设置读取失败时 `preferredId` 也为 null,内置按默认全启用、自定义不推导;偏好端点被停用、自定义端点未配置、baseUrl 非法或未获宿主接受时同样不在候选中。以上情况都回退到原候选首项,不报错;全默认时首项是 deepseek-anthropic。尚未执行注册判定的直接调用(无激活夹具)没有已接受集合,按旧口径把结构合法的自定义端点列入候选;`activate`、`registerCustomSources` 或设置变更同步执行后只认宿主实际接受的 id。显式传入描述时校验口径与 `sourceId` 都取该描述,不受首选字段与已接受集合影响:内置被停用仍按 `endpoint-disabled` 拒绝,显式自定义或第三方描述不查开关;若该自定义描述未被宿主注册,执行时仍可能由宿主报错。两条封装把 `target.id` 作为 `context.provider.run` 的 `options.sourceId` 传入;宿主未收到 `sourceId` 时仍取该能力在注册表里的第一个端点,同名声明冲突时最终生效的定义不由本插件侧保证。未显式传描述时,候选由 `resolveCandidateDescriptors` 给出:首选可用时排第一,其余保持原候选顺序;两条封装按该顺序逐个尝试,对每个候选先按该候选描述校验并组装(组装错误立即抛,不换候选),再以 `target.id` 调用 `context.provider.run`;仅 `capability-unavailable` 时继续下一候选,成功即返回,全部候选均报该码时抛最后一个错误。
- **仅对运行时 sourceId 不可用做候选回退。** 隐式目标下,只有 `PluginProviderRunError` 且 `code === 'capability-unavailable'`(运行时 sourceId 不可用,例如宿主所有权校验拒绝该 sourceId,或全局 `allowLanHttp` 等策略使自定义端点不可用)才尝试下一候选;成功即返回,全部候选均报该码时抛最后一个错误。显式传入 `descriptor` 时只尝试该描述一次,即使 `capability-unavailable` 也不回退。其它错误不重试、不降级并原样抛给调用方:`PluginCapabilityError`(未申请能力)、`PluginRateLimitError`(10 次/10 秒)、`PluginProviderRunError` 的其它码(凭证缺失、能力未接通、协议错误、端点不可达等)、文本组装错误与 `models.list` 结果形态不符(`invalid-request`)。没填 Key 的端点执行时报 `credential-missing`,由调用方按 `error.code` 处理;文本流在 `provider.run` 返回后的迭代中才抛出的失败不参与回退判断。

系统提示词的落位(`prompt:system` 的两种 mode)不由封装分支:载荷只有一份与协议无关的 `system` 字符串,顶层字段还是 messages 里的一条消息由内核按 format 组装,描述里的 `prompt:system` 声明用于校验与文档,不参与分支。

### 设置表面、首选端点与启停过滤

宿主的插件设置表面(`settings:surface`,实现在引擎 `pluginSettings.ts`)与宿主语言读取(`settings:locale`)已落地,本插件按它接通端点配置、首选端点与标签本地化:

| 环节 | 落点 | 说明 |
|:---:|:---:|:---|
| 字段描述 | `src/sources/settings.ts` 的 `createSettingsDescriptor(locale)` | 11 个字段:首个是 `preferred-endpoint` 的 `select`(默认 `auto`,6 个选项见下表),其后每个内置端点一个 `switch`(默认启用)与一个 `secret`(API Key,无默认值,`sourceCredential` 绑定该端点 id 与固定 baseUrl),加两个可选 `text`(自定义 OpenAI/Anthropic 兼容端点 baseUrl,默认空串,留空即不注册)及各自一个 `secret`(自定义端点 API Key,无默认值,`sourceCredential` 绑定自定义端点 id 与对应 baseUrl 字段键)。标签来自同一份 zh-CN/en-US 双语表,按激活时的宿主语言选一侧;label 由插件直给,不占用宿主字典的 labelKey,字段与选项标签每项须为 1 到 40 字符。`SETTING_DESCRIPTOR` 是 `createSettingsDescriptor('zh-CN')` 的兼容快照。英文自定义 baseUrl 标签受 40 字符上限约束,未重复「留空不注册」提示,该语义由默认空串与上文承担 |
| 登记 | `activate` → 读取 `context.settings.locale()` → `registerSettingsSurface(context, locale)` | 激活时先读取宿主语言:返回 `en-US` 用英文,其余用中文;方法缺失或读取抛错只写日志并回退 zh-CN,不阻断注册。登记时按传入 locale 生成描述,与 `registerSource` 同法:只登记描述、不交控件;引擎整份拒绝(如 `PluginSettingsError`)时只写日志继续,不拖住端点注册;释放函数随引擎 disposer 集合,停用随引擎清理。标签在激活时定型,切换宿主语言需重新激活 |
| 读侧 | `context.settings.values()` | 只读自身命名空间:覆盖值优先,否则默认值;`secret` 字段完全不返回,连「是否已配置」也不可见 |
| 变更订阅 | `activate` → `context.settings.onChange` | 宿主落盘后回调,不占限流名额;回调里重读 `readEndpointState`:当前存在的自定义端点重新 `registerSource`(宿主替换本插件旧声明),只有未抛错才计入已接受集合;重新登记被拒且此前已登记时尝试 `unregisterSource` 撤销旧声明并移出候选,无该方法或撤销失败只写日志并保留待重试;已登记但当前不存在的 custom id 也调 `unregisterSource`;订阅失败或回调内异常只写日志,读不到设置时保留现有声明与既有接受判定 |
| 执行过滤与首选 | `run.ts` 的 `resolveCandidateDescriptors` 与 `resolveTargetDescriptor` | 每次 run 前重读 `values()` 推导启停与首选:`preferredId` 仅在该值属于「启用的内置端点 + 宿主已接受注册的自定义端点」时生效,可用时排在候选第一、其余保持原顺序,否则按原顺序;`resolveTargetDescriptor` 返回首项;全部停用或显式目标被停用仍按 `endpoint-disabled` 拒绝,不发 run、不花额度;目标端点 id 作为本次 `provider.run` 的 `sourceId`;未显式传描述时按候选顺序依次尝试,仅 `capability-unavailable` 时换下一候选,显式目标不回退 |
| 自定义端点 | `CUSTOM_OPENAI_SOURCE` / `CUSTOM_ANTHROPIC_SOURCE` 模板 | 按设置的 baseUrl 实例化(去空白与尾部斜杠),过一遍 `validateSourceDescriptor` 后向宿主注册,只有 `registerSource` 未抛错的 id 才进入执行候选;设置变更时按新 baseUrl 重新登记或注销声明,重新登记被拒时撤销旧声明并移出候选;模板只声明 `text:generate` 与 `prompt:system` 的最小能力集,不带 limits 与未经验证的能力 |

`preferred-endpoint` select 的六个选项(值与 `SourceDescriptor.id` 一致,`auto` 之外均是已知端点 id;标签按 locale 成对且每项不超过 40 字符):

| value | zh-CN label | en-US label |
|:---:|:---:|:---:|
| `auto` | 自动(按内置优先级) | Auto (built-in priority) |
| `deepseek-anthropic` | DeepSeek(Anthropic 形态) | DeepSeek (Anthropic format) |
| `openai` | OpenAI | OpenAI |
| `anthropic` | Anthropic | Anthropic |
| `custom-openai` | 自定义 OpenAI 兼容 | Custom OpenAI-compatible |
| `custom-anthropic` | 自定义 Anthropic 兼容 | Custom Anthropic-compatible |

`auto` 不是端点 id,读取时不进入 `preferredId`;自定义端点选项只有在 baseUrl 非空、通过描述校验且宿主接受注册后才会在运行时被选中;尚未执行注册判定的直接调用按旧口径兼容。

可用性判定分两层,口径刻意不重叠:

- **插件层判启停与候选资格。** 开关字段的读取口径是 `!== false` 即启用:缺省与类型异常都按默认启用,设置读取失败(如能力异常)时整份按未配置处理,不让设置表面的故障挡住执行主链路。首选字段只接受已知端点 id:`auto`、未知值、非字符串与读取失败都记为 null;选中偏好不绕过启停、自定义 baseUrl 校验与宿主接受判定,不在候选中即回退候选首项,不报错。自定义端点通过 `validateSourceDescriptor` 只是注册前提:激活、刷新只在 `registerSource` 未抛错时把它记入已接受集合,重新登记被拒时尝试撤销旧声明并移出候选;因此宿主 URL 策略拒绝的地址(默认 `allowLanHttp=false` 时的非回环 http、带内嵌凭据的地址等)不会进入隐式候选。
- **引擎层判密钥。** `secret` 字段对插件完全不可见,插件不猜、也不问「有没有 Key」;无 Key 的端点由引擎在执行时抛 `PluginProviderRunError` 的 `credential-missing`,两条封装原样上抛且不触发候选回退。停用优先于凭证:端点被停用时连执行都不发起,轮不到凭证判定。

凭证接线由宿主的显式映射完成:本插件只在 5 个 `secret` 字段上声明 `sourceCredential`,不读取也不保存密钥。宿主在 `pluginSettings.set` 保存映射字段时解析 baseUrl(固定值,或同份描述里 baseUrl 字段当前生效值)并调用 `writeSourceCredential`,写入与 `provider:run` 读取相同的「端点 id + 规范化 baseUrl」键;`secretConfigured` 取 `readSourceCredential` 的 `status === 'ok'`,`reset` / `resetAll` 只清除当前映射基址的对应记录。自定义端点 baseUrl 修改后旧基址的凭证不会自动迁移或清理,新基址读不到旧 Key(同 sourceId 的旧记录会得到 stale),需要重新填写;这是既有 stale 保护的一部分。

两条能力分开申请的理由不变;`settings:surface` 单独第三条:它只交描述,写侧在宿主的 `engine.pluginSettings(pluginId)` 门面(带 `sourceCredential` 映射的 secret 由该门面写入供应端点凭证库),插件读不到密钥,与前两条互不授受。`settings:locale` 是第四条:只读当前宿主语言用于设置字段标签选词,不接触设置值、凭证与写侧;`ui:slot` 是第五条:只登记声明式设置页描述并回流非密钥状态,不提供写侧或密钥访问。清单现有五项能力与各自用途一致。

### 只读供应端点状态页(settings.page)

alpha.4 起清单申请 `ui:slot`,并在 `slots` 白名单只声明 `settings.page`。激活时在设置表面与自定义端点登记后,调用 `context.ui.registerSlot('settings.page', descriptor)` 登记 id 为 `provider-endpoint-status` 的只读页(order 100,省略 `when` 按 `always`),再用 `context.ui.onSlotData('settings.page', handler)` 按当前非密钥设置回流完整描述。旧宿主没有 `ui`、`registerSlot` 或 `onSlotData`,或宿主拒绝登记时,只写插件日志,不阻断 `provider:source`/`provider:run` 与设置表面。

页面只交声明式描述,只有 text 与 list 区块,没有 form/actions/document,不提供写入或动作:

- overview 与 key-note 说明只读边界:不显示 API Key、不判断密钥是否已配置,「首选」只作用于本插件供应端点候选,不代表宿主主聊天或其他插件已改道。
- preferred-summary 显示首选设置(`auto` 或已知端点 id;未识别值按自动处理提示)与本插件当前默认候选。后者与执行侧同一候选口径:启用的内置端点加本次激活期宿主已接受的自定义端点,首选在候选中则置首,否则取候选首项;无候选时如实说明。
- builtin-endpoints 列出三个内置端点及启用/停用徽标;custom-endpoints 列出两个自定义端点,只显示 baseUrl 是否填写、是否通过插件结构校验、本次激活期宿主是否接受(未填写 / baseUrl 无效 / 宿主已接受 / 宿主未接受 / 待宿主确认),不展示 baseUrl 原文。
- 页面只读取 `settings.values()` 的非密钥键(启用开关、首选、自定义 baseUrl 字段)与已接受集合,不读取任何 API Key 字段;设置读取失败时只给 unavailable 与 key-note,不生成可能失真的列表。语言沿用激活时解析的 locale,文案中英成对。



## 六、缺口与未定稿

原「自定义端点没有密钥字段」缺口已由 11 字段描述中的两个自定义端点 `secret` 字段及其 `sourceCredential` 映射补齐。首选供应端点已接通:`preferred-endpoint` select(默认 `auto`)由 `readEndpointState` 解析为 `preferredId`,`resolveTargetDescriptor` 仅在候选内应用偏好,偏好被停用、未配置、未被宿主接受或读取失败时回退首个候选,不改变显式描述的原语义(显式自定义描述若未被宿主注册,执行时仍可能由宿主报错);两条封装每次 run 前重读设置,并把解析出的目标 id 作为 `sourceId`;未显式传描述时按候选顺序尝试,仅 `capability-unavailable` 时回退下一候选,全部候选不可用时抛最后错误,显式描述不回退,其它错误不重试。设置值变更订阅与编辑后的自定义端点声明刷新已接通:宿主提供 `settings.onChange`,插件激活期订阅,回调重读设置并重新登记或注销自定义端点,仅 `registerSource` 未抛错者计入已接受候选,重新登记被拒时撤销旧声明并移出候选;启停过滤与首选仍在每次 run 前重读 `values()`,因为启用开关与首选只影响执行、不影响注册。宿主全局 `allowLanHttp` 开关变化不触发插件重读或重新登记,切换后需再次改动本插件设置或重新激活。其余缺口如下。

| 缺口 | 现状 | 需要什么 |
|:---:|:---|:---|
| 宿主级默认选择待宿主 | 本插件级首选端点已落地:设置页的 `preferred-endpoint` select 让用户在本插件候选内选首选,两条封装每次 run 前把解析出的目标端点 id 作为 `sourceId` 传给宿主,未传时宿主仍取该能力的第一个端点;偏好不可用时只在本插件内回退首个启用候选,显式描述仍优先。宿主侧仍无用户级、跨插件的「某项能力默认用哪个端点」记录;显式 `sourceId` 只允许该端点当前生效的声明方使用,其他调用方按 `capability-unavailable` 拒绝,不读凭证也不执行;未传 `sourceId` 时宿主仍按旧口径取全局首端点,不校验归属。本插件的设置不约束其他调用方或会话主链路 | 宿主提供用户级或全局默认端点选择,并明确跨调用者的失败回退策略 |
| 宿主全局 URL 策略与插件接受状态不同步 | 插件只在激活与 `settings.onChange` 触发的登记/刷新时观察 `registerSource` 是否抛错,并把结果记在已接受集合。宿主「允许局域网 http 供应端点」(`allowLanHttp`)是宿主全局开关,变更不会触发本插件 `settings.onChange`,插件不会立即重读或重新登记:此前被拒的自定义端点不会自动恢复,此前已接受的声明也不会随策略关闭自动移出候选,直到下次改动本插件设置或重新激活触发同步 | 宿主在全局 URL 策略变化时通知受影响的插件或重新校验/撤销旧声明,或提供可查询的当前已注册声明与策略状态的接口 |
| `openai-chat` 剩余限制 | `text.generate` 与 `models.list` 已接通;`text.generate` 只支持文本内容,不支持 `image`/`document` 文件块、`tools` 与 `tool_calls` 增量、`thinking`/`search`/`title` 请求映射,也没有 `reasoning_effort`/`stream_options`;宿主现有用例为离线 fetch 桩,真实端点端到端未验证。详见 2.3 | 按需补齐多模态、工具增量与专属请求字段映射;在真实 OpenAI 兼容端点验证流式 `text.generate` 与 `models.list` |
| doubao 未内置 | `schemas/examples/doubao.descriptor.json` 已按调研落成方言示例,但豆包的 `reasoning:think` 形态(type-toggle 加 effort-level 并存、responseField)超出本版 Schema 的单分叉表达,未内置注册 | Schema 演进后再评估;见 docs/spec.md 第八节 |

## 七、与宿主实现的对齐依据

| 结论 | 证据 |
|:---:|:---|
| `provider:source` / `provider:run` 的能力与限流 | 引擎 `dsc-plugin-engine/capabilities.ts` 的策略表(`registerSource` 占登记名额,`unregisterSource` 同步且不占名额);`sources.ts` 的 `declareSource` 同 owner 同 id 替换与 `forgetSource(owner, id)` 只删自己的声明;build-a-plugin.md 的能力清单表 |
| `registerSource` 的描述形态 | `dsc-core/source-catalog.ts` 的 `CoreSourceDescriptor`:{id, label, format, baseUrl, capabilities, endpoints?} |
| 执行错误码 | `dsc-plugin-engine/providerRun.ts` 的七类 `ProviderRunErrorCode` |
| 流式事件与模型清单形态 | `dsc-core/sources.ts`:text / thinking / title / end 四类事件;models 只含 id |
| DeepSeek Anthropic 形态路径与鉴权 | `services/api/client.ts` 第 15 行(/anthropic/v1)、第 85 行(x-api-key)、`verifyApiKey`(`GET /models`) |
| `settings:locale` 与 `settings:surface` 能力与上下文成员 | 引擎 `dsc-plugin-engine/capabilities.ts` 的 'settings:locale'(60 次/10 秒,单次 3 秒)与 'settings:surface' 策略行(登记与读取共用 60 次/10 秒);`settings.locale()` 返回当前宿主语言的 `Promise`,以及 `settings.register` / `settings.values` / `settings.onChange` 的装配;`types.ts` 的 `SettingsCapability` 与 `pluginSettings.ts` 的 `SettingsChangeHandler` |
| 设置字段的类型与校验 | 引擎 `dsc-plugin-engine/pluginSettings.ts`:`SettingFieldType` 五类、`SETTING_KEY_PATTERN`、secret 无默认值(default-forbidden)、非 secret 必有 default(invalid-default)、上限 32 字段 / 8 KB(含 `sourceCredential` 映射) |
| secret 到供应端点凭证的映射 | 引擎 `pluginSettings.ts` 的 `SettingSourceCredential` 与 `checkSettingDescriptor`:`sourceCredential` 仅 secret 可带,`sourceId` 按 `isSourceId` 校验,`baseUrl` 与 `baseUrlFieldKey` 二选一,引用字段须为同份描述的 text;非法按 `invalid-source-credential` 拒绝。写、读状态与清理分别经 `credentials.ts` 的 `writeSourceCredential` / `readSourceCredential` / `clearSourceCredential` |
| 值的两层语义与 secret 不可见 | `pluginSettings.ts` 的 `pluginSettingValuesForPlugin`:secret 字段对插件完全不返回;`PluginSettingsFacade.values()` 的 `secretConfigured` 只给宿主门面,不进插件上下文 |
| `openai-chat` 执行与限制 | 引擎 `dsc-core/sources.ts` 的 `assembleOpenAIChatRequest`、`generateOpenAIChatTextStream`、`listOpenAIChatModels`;离线用例 `sources.openai.test.ts` 使用 fetch 桩 |
