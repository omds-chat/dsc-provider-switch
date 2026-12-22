# dsc-provider-switch

[简体中文] | [English](README.en-US.md)

dsc-provider-switch 是一个 dsc 插件,按能力维度为每项模型能力挑选供应端点:插件内置三份端点描述,激活时经 `context.provider.registerSource` 登记给宿主,并为本插件自己发起调用提供文本生成与模型列表两条 `context.provider.run` 封装。每份描述声明该端点支持哪些模型能力(文本生成、系统提示词、思考、视觉输入等),端点按能力维度对号入座,两条封装把解析出的目标端点 id 作为 `sourceId` 交给宿主执行。插件还申请 `settings:locale` 与 `settings:surface` 两项设置能力:激活时读取宿主当前语言为设置字段标签选词,并经 `settings:surface` 登记设置表面,首选供应端点、端点启停、API Key 与自定义兼容端点 baseUrl 都在宿主设置页填写。插件还申请 `ui:slot`,在系统设置中提供只读的供应端点状态页,只展示非密钥设置与本次激活期宿主接受结果,不读取或显示 API Key。

文档索引见 [docs/README.md](docs/README.md);机制定稿与取舍理由见 [docs/design/provider-sources.md](docs/design/provider-sources.md)。

## 定位

| 项 | 说明 |
|:---:|:---:|
| 面向 | 需要为每项模型能力挑选供应端点的 dsc 用户与宿主 |
| 登记 | 清单申请 `provider:source`、`provider:run`、`settings:locale`、`settings:surface` 与 `ui:slot`;激活时把内置端点描述经 `context.provider.registerSource` 登记给宿主,读取宿主语言后把对应语言的设置字段描述经 `settings:surface` 登记给宿主设置页;自定义端点按设置值登记,设置变更时重新登记或注销声明;另在 `settings.page` 登记只读供应端点状态页(`provider-endpoint-status`),旧宿主拒绝只记日志 |
| 封装 | `runTextGenerate` 与 `runModelsList`,把与协议无关的请求对照描述校验、按设置应用首选端点并过滤停用端点,并把解析出的目标端点 id 作为 `sourceId` 交给 `context.provider.run`;隐式目标仅在该 `sourceId` 被宿主以 `capability-unavailable` 拒绝时按候选顺序回退,显式描述不回退 |
| 不做 | 不改写宿主的任何一次会话请求;不读、不存、不传任何密钥;不绕过宿主直接发起请求 |

## 内置端点

内置三份描述按优先级排列,顺序即激活时的注册顺序;JSON 副本在 [schemas/examples/](schemas/examples/) 下,测试断言内存对象与副本逐字相等,两边不会各自漂移。

| 顺序 | id | 方言 | 基址 | 对话路径 | 能力数 |
|:---:|:---:|:---:|:---:|:---:|:---:|
| 1 | `deepseek-anthropic` | `anthropic-compatible` | `https://api.deepseek.com` | `/anthropic/v1/messages` | 3 |
| 2 | `openai` | `openai-compatible` | `https://api.openai.com/v1` | `/chat/completions` | 5 |
| 3 | `anthropic` | `anthropic-compatible` | `https://api.anthropic.com` | `/v1/messages` | 7 |

三个端点各自声明的能力覆盖:

| 能力维度 | deepseek-anthropic | openai | anthropic |
|:---:|:---:|:---:|:---:|
| `text:generate` 文本生成 | 有 | 有 | 有,`max_tokens` 必填 |
| `prompt:system` 系统提示词 | 有,顶层字段 | 有,`system` 消息 | 有,顶层字段 |
| `reasoning:think` 思考 | 有,`type-toggle` | 有,`effort-level` | 有,`type-toggle` 加思考预算 |
| `vision:image` 图像输入 | 无 | 有 | 有,支持 base64、URL 与 file-id |
| `document:read` 文档输入 | 无 | 无 | 有,支持 base64 与 file-id |
| `tool:web-search` 联网搜索 | 无 | 有,请求侧工具 | 有,服务端工具 |
| `tool:read-url` 读取网页 | 无 | 无 | 有,服务端工具 |

DeepSeek 为什么取 `anthropic-compatible`、方言到引擎描述的转换规则,见 [docs/design/provider-sources.md](docs/design/provider-sources.md) 第二、三节的对照表。上表是端点描述声明的能力覆盖,引擎执行层只执行 `text.generate` 与 `models.list` 两项,并按 `format` 分派 `anthropic-messages` 与 `openai-chat` 两条线路:`openai-chat` 的 `text.generate` 走流式 Chat Completions(`system` 落成首条 system 消息,messages 按角色转换,`temperature`/`top_p`/`max_tokens`/`stop` 按载荷给出时发送,回流 `delta.content` 文本、`reasoning_content`/`reasoning` 思考并映射 `finish_reason`),`models.list` 走 GET 模型端点(内置 `openai` 为 `/v1/models`)与 Bearer 鉴权。当前限制:`openai-chat` 不支持 `image`/`document` 文件块(`fileId`,按 `unsupported` 拒绝),不发送 `tools` 也不解析 `tool_calls` 增量,`thinking`/`search`/`title` 专属请求字段被忽略且不发送,没有 `reasoning_effort` 与 `stream_options`。宿主现有用例为离线 fetch 桩,真实端点端到端未验证;其余限制与缺口见设计文档 2.3 与第六节。

## 使用方式

- **只读供应端点状态页。** 系统设置 → 插件 → 「供应端点状态」(`settings.page`,id `provider-endpoint-status`,order 100)展示本插件可见的非密钥设置与本次激活期宿主注册结果:首选设置、本插件当前默认候选、三个内置端点的启用状态、两个自定义端点 baseUrl 是否填写、结构校验是否通过及宿主是否接受。页面只有 text/list 声明式区块,不显示 API Key、不判断密钥是否已配置,也不展示自定义 baseUrl 原文;并明确首选只作用于本插件候选,不代表宿主主聊天或其他插件已改道。宿主进入页面或刷新时经 `onSlotData` 按当前非密钥设置重建描述;旧宿主没有 `ui`、`registerSlot`、`onSlotData` 或登记被拒时只写日志,不阻断供应端点功能。
- **安装后自动注册端点。** 插件激活即按内置顺序登记三个端点,声明不发起任何网络请求;插件拿不到密钥,密钥只由引擎在执行时读取。
- **在宿主设置页配置。** 已安装插件列表 → 点插件名进详情页 → 宿主按描述渲染表单。设置字段标签随宿主语言:激活时经 `settings:locale` 读取,英文界面用英文标签,其余或读取失败回退中文;语言在激活时定型,切换宿主语言后需重新激活。描述共 11 个字段:首个是「首选供应端点」下拉框,默认 `auto`(按内置优先级),另有 `deepseek-anthropic`(DeepSeek(Anthropic 形态))、`openai`(OpenAI)、`anthropic`(Anthropic)、`custom-openai`(自定义 OpenAI 兼容)、`custom-anthropic`(自定义 Anthropic 兼容)五个明确端点选项;每个内置端点一个「启用」开关与一个 API Key 输入;每个自定义端点一个可选 baseUrl 输入与一个 API Key 输入,baseUrl 留空即不注册自定义端点。首选只在本插件候选内生效:所选端点停用、自定义端点未配置、baseUrl 非法或宿主拒绝注册时回退到候选首项,不约束宿主其他调用方。自定义端点即使通过插件结构校验,也只有被宿主实际接受注册后才作为候选:宿主 URL 策略拒绝的 baseUrl(如默认 `allowLanHttp=false` 下的非回环 http,或带内嵌凭据的地址)不会被选中。API Key 只写不读,是否已配置只有宿主知道。secret 字段的 `sourceCredential` 映射让宿主把内置字段写入对应固定基址的供应端点凭证,把自定义字段写入其 baseUrl 字段当前生效值对应的凭证;保存后引擎按「端点 id + 规范化基址」读到同一份凭证。设置值由宿主落盘,保存后生效;保存触发设置变更回调时,插件按新值同步自定义端点声明,只有 `registerSource` 未抛错才算已接受。
- **两条封装供调用方使用。** `runTextGenerate` 校验参数声明、取值范围与能力支持后组装载荷,失败抛带 `code` 的 `SourceAssemblyError`;执行前每次读取设置应用首选端点并过滤停用端点(宿主已提供 `settings.onChange`,插件用它刷新自定义端点声明;启停过滤与首选仍在每次 run 前重新读设置,不依赖回调送达),显式目标被停用时按 `endpoint-disabled` 拒绝,不发请求、不花额度。`runModelsList` 把模型清单收敛为模型 id 数组。两条封装把 `resolveTargetDescriptor` 解析出的目标端点 id 作为 `context.provider.run` 的 `options.sourceId` 传入:未显式传描述时,候选为「启用的内置端点(内置优先级顺序)+ 宿主已接受注册的自定义端点」,首选字段指向候选之一时取它,`auto`、偏好读取失败、未知或被停用、自定义端点未配置、baseUrl 非法或未被宿主接受时回退候选首项,所以全默认是 `deepseek-anthropic`;显式传描述时以该描述的 id 为准,仍按原有启停规则校验,不受首选字段或已接受集合影响;若显式自定义描述未被宿主注册,执行时仍可能由宿主报错。宿主在未收到 `sourceId` 时仍取该能力在注册表里的第一个端点。未显式传描述时,两条封装按上述顺序排列后的候选逐个尝试:每个候选先按自己的描述组装载荷(`runModelsList` 直接执行),再把该候选 id 作为 `options.sourceId` 调用 `context.provider.run`;仅当宿主抛出 `PluginProviderRunError` 且 `code` 为 `capability-unavailable`(运行时 sourceId 不可用,例如宿主所有权校验或全局 `allowLanHttp` 等策略使该端点不可用)时才继续下一候选,成功即返回;全部候选都报 `capability-unavailable` 时抛最后一个错误。显式传描述时只尝试该描述一次,即使报 `capability-unavailable` 也不回退。其它错误不重试、不降级,原样抛给调用方:文本组装错误(`invalid-request`、`param-*`、`capability-unsupported`)、`models.list` 结果形态不符(`invalid-request`)、凭证缺失、限流、`protocol-error` 与 `endpoint-unreachable` 等都不换候选;没填 Key 的端点执行时报 `credential-missing`;改过 baseUrl 后旧基址的 Key 不会复用,新基址没有凭证时按 `credential-missing` 或 `credential-stale` 要求重新填写。文本生成的流式回流在 `provider.run` 返回后的迭代中才可能抛错,不在回退判定范围内。
- **自定义端点的注册时机。** 激活时按设置值登记;宿主提供 `settings.onChange` 时激活期订阅,设置变更回调里重读 `readEndpointState`,对当前存在的自定义端点重新调 `registerSource`(宿主按同插件同 id 用新 baseUrl 描述替换旧声明),只有未抛错才记为已接受并作为执行候选;重新登记被宿主拒绝时,若该 id 此前已接受,尝试调 `unregisterSource` 撤销旧声明并移出候选,宿主无该方法或撤销失败时只写日志并保留待撤销记录供后续刷新重试,但不再选中它。对之前已登记但当前不再存在的 custom id 也调 `unregisterSource` 注销。订阅失败或回调内异常只写插件日志;读不到设置时保留现有声明。内置端点的启停开关只影响执行过滤,不影响注册。本插件首选端点设置只约束本插件两条封装的执行;宿主已按调用方限定显式 `sourceId`:只有该端点当前生效的声明方才能用它发起调用,其他调用方按 `capability-unavailable` 拒绝且不读凭证、不执行。宿主级全局默认端点选择仍是缺口,见 [docs/design/provider-sources.md](docs/design/provider-sources.md) 第六节。宿主全局的「允许局域网 http 供应端点」开关变化不会触发本插件重读设置或重新登记:切换后需再次改动本插件设置或重新激活,才会重试被拒自定义端点或重新对齐已接受状态与宿主策略。

## 目录结构

```text
dsc-provider-switch/
├── .env.example              # 本地联调地址模板
├── .gitattributes            # 全仓库统一 LF
├── .gitignore
├── .npmrc
├── COPYRIGHT                 # 版权声明
├── LICENSE
├── README.md                 # 面向开发者,中文主文本
├── README.en-US.md           # 英文版,与 README.md 同步维护
├── build.mjs                 # 构建入口:打包与 meta 自校验
├── package.json              # 工程信息,meta.json 的数据来源
├── pnpm-workspace.yaml       # pnpm 12 的构建脚本白名单
├── tsconfig.json
├── docs/
│   ├── README.md             # 文档索引
│   ├── implementation-status.md # 实现现状与未验证边界
│   ├── spec.md               # 来源描述文件规范
│   ├── doubao-ark-research.md # 豆包供应端点调研
│   ├── schema-audit-report.md # 草案审计结论
│   ├── draft-source-descriptor.json # 草案:来源描述样例
│   ├── source-descriptor.schema.draft.json # 草案:来源描述 Schema
│   └── design/
│       └── provider-sources.md # 供应端点设计:方言、注册、封装与缺口
├── schemas/                  # 来源描述、清单与运行时 meta 的 Schema 及样例
├── scripts/
│   ├── test/
│   │   ├── ts-hooks.mjs      # 让测试直接加载 .ts 源码的解析钩子
│   │   ├── sources.test.ts   # 内置描述、转换与封装的测试
│   │   ├── settings.test.ts  # 设置表面、启停过滤与无 Key 判定的测试
│   │   ├── manifest.test.ts  # 清单版本、能力与槽位白名单测试
│   │   └── slots.test.ts     # alpha.4 状态页槽位、中英文与旧宿主兼容测试
│   └── validate-specs.mjs    # 零依赖规范校验脚本
├── specs/                    # 规范副本:运行时规范、开发规范与版本信息
└── src/
    ├── index.ts              # 激活与停用入口,激活时注册内置端点并登记设置表面
    ├── manifest.ts           # 运行时清单
    ├── types.ts              # 契约类型
    ├── slots/
    │   └── status-page.ts    # 只读供应端点状态页(settings.page)
    └── sources/
        ├── descriptor.ts     # 方言描述转引擎 CoreSourceDescriptor
        ├── register.ts       # 内置端点注册
        ├── run.ts            # 文本生成与模型列表两条封装
        ├── settings.ts       # 设置表面:字段描述、启停与自定义端点读取
        └── validate.ts       # 注册前的运行时校验
```

## 开发命令

| 命令 | 作用 |
|:---:|:---:|
| `pnpm run build` | 构建产物到 `dist/`:打包 `plugin.js`、从 `package.json` 生成并自校验 `meta.json`、写入 `MUST_PLUSH_WITH_PACKAGE` 标记 |
| `pnpm run type` | 运行 `tsc --noEmit` 做类型检查 |
| `pnpm run test` | 运行 `node:test` 的零依赖测试,直接加载 `src` 下的 TypeScript 源码 |
| `pnpm run validate:specs` | 校验规范区的 Schema、正反例样例与本仓库 meta 数据 |

测试与校验零依赖、离线可跑,不联网、不安装依赖;跑测试需要 Node 22.18 或更高版本(内置类型剥离)。

## 构建产物与可选作者签名

`pnpm run build` 先清空 `dist/`,再产出 `plugin.js`、`meta.json` 与 `MUST_PLUSH_WITH_PACKAGE`。默认不启用作者签名,也不产出任何签名文件;未启用时构建产物与只打包时逐字节一致。需要作者签名时,在进程环境中设置以下变量后运行构建:

| 环境变量 | 取值 | 说明 |
|:---:|:---:|:---:|
| `AUTHOR_SIGN_ENABLE` | `true` | 只有 `true` 才启用(忽略大小写与首尾空格),其他取值视为关闭 |
| `AUTHOR_SIGN_PRIVATE_KEY` | Ed25519 PKCS#8 PEM | 私钥内容(换行可写成字面量 `\n`)或私钥文件路径(相对仓库根目录) |

启用后需要 OpenSSL 3.0 或更高版本(可用 `OPENSSL_BIN` 指定可执行文件)。构建在 `plugin.js` 落盘后用 OpenSSL 对原始字节生成裸公钥分离签名 `dist/plugin.js.author.sig`(64 字节二进制),并导出由私钥推导的 `dist/author_pub.pem`,再用公钥自验。私钥缺失、不可读、不是 PKCS#8 PEM 或不是 Ed25519 私钥,以及任何签名或自检失败都会让构建直接失败,不会静默跳过。签名只覆盖 `plugin.js`,不产出 `meta.json.author.sig`。

发布时把 `dist/plugin.js.author.sig` 与 `dist/author_pub.pem` 随包交付,并把 `author_pub.pem` 交给插件合集放到 `plugins/<作者>/author_pub.pem`。环境变量只从进程环境读取,不读取仓库 `.env`。
