# 实现现状

> 本文只记录当前已实现的行为、验证入口与未验证边界;机制论证见 [docs/design/provider-sources.md](design/provider-sources.md),版本与契约事实以源码和 [specs/README.md](../specs/README.md) 为准。

## 版本与契约

- 插件版本: `0.1.2`(`package.json` 与 `src/manifest.ts` 一致);`engines` 仍为 `^1.0.0`,未改宿主兼容范围。
- 规范副本: `specs/spec-version.json` 的 `spec_version` 为 `1.3.0`, `dsc_core` 为 `1.0.0`;运行时规范、开发规范、清单与运行时 meta Schema 及共用样例已对齐 dsc-plugin-template 1.3.0。
- 本地保留:来源描述 Schema、五份 `*.descriptor.json` 方言样例、来源描述跨字段校验与精简类型副本;差异见 [specs/README.md](../specs/README.md)。
- 清单能力: `provider:source`、`provider:run`、`settings:locale`、`settings:surface`、`ui:slot`; `slots` 只声明 `settings.page`;不声明 `chat:request` 或任何挂载点。

## 已实现

- 供应端点:激活时按内置优先级注册 `deepseek-anthropic`、`openai`、`anthropic`;按非密钥设置实例化并注册两个自定义端点模板;设置变更时刷新或注销自定义声明,只有宿主接受的 id 进入执行候选。
- 调用封装:`runTextGenerate` 与 `runModelsList` 每次执行前重读设置,按本插件候选应用首选与启停过滤,并把解析出的 `sourceId` 交给宿主;仅在隐式目标的 `capability-unavailable` 上按候选回退。
- 设置表面:11 个字段(首选、三个内置启用开关、两个自定义 baseUrl、五个 secret);按宿主语言生成中英标签;secret 只写不读。
- alpha.4 UI 槽位:`settings.page` 的只读「供应端点状态」页(`provider-endpoint-status`,order 100,省略 `when` 按 `always`)。激活时经 `context.ui.registerSlot` 登记不含 `slot` 字段的描述体,并用 `context.ui.onSlotData` 按当前非密钥设置回流完整描述。页面只有 text/list 区块,展示首选设置、本插件当前默认候选、内置端点启用状态、自定义 baseUrl 是否填写与本次宿主接受结果;不展示 baseUrl 原文,不读取 API Key,不判断密钥是否已配置,并明确首选仅作用于本插件候选,不代表宿主主聊天已改道。旧宿主缺少 `ui`/`registerSlot`/`onSlotData` 或登记被拒时只写日志,不阻断 provider 能力与设置表面。

## 测试与验证入口

- `pnpm type`: TypeScript 类型检查。
- `pnpm test`: Node 内置测试,覆盖清单版本与槽位白名单、状态页描述约束与中英文、onSlotData 动态回流、旧宿主兼容、非密钥读取边界,以及原有描述/转换/封装/设置测试。
- `pnpm validate:specs`: 校验 1.3.0 规范版本、Schema、正反例、来源描述跨字段规则与派生 meta。
- `pnpm build`: 默认不启用作者签名,不读取仓库 `.env`;产出 `dist/plugin.js`、`dist/meta.json` 与标记文件。

## 未验证边界

- 状态页的声明式描述与回调只在离线内存夹具中验证;真实宿主的 UI 渲染、槽位授权与设置页视觉布局未在本仓验证。
- 旧宿主降级由内存夹具模拟缺少 `ui` 成员、缺少方法与登记抛错,未连接真实旧宿主进程验证。
- 供应端点执行的真实网络端到端仍未验证(沿用仓库既有边界:宿主用例使用离线 fetch 桩);本次未联网。
- 本次只做本地源码、测试与构建,不提交、不发布。
