# dsc 插件规范区

本目录与 [schemas/](../schemas/runtime/meta.json) 一起收拢 dsc 插件的运行时规范、开发规范、JSON Schema。规范内容来自 DeepSeek-Chat-Enhanced 的 `dsc-plugin-engine` 实现与其开发文档,正文随本仓库从 dsc-plugin-template 复制保留,本仓库只做收拢、机器可校验化与本地校验,不新增规则。当前同步 dsc-plugin-template 的 `spec_version` 1.3.0。

## 内容

| 文件 | 内容 |
|:---:|:---:|
| [plugin-runtime-spec.md](plugin-runtime-spec.md) | 运行时规范:产物形态与体积上限、导出契约、生命周期与超时、能力与限流、上下文成员(可见范围、事件、提示与设置、插件数据、大体积数据与 IndexedDB、联网与外源请求、资产读取与下载、请求前补丁、插件设置表面、UI 槽位、供应端点与按端点执行)、安全边界、错误降级 |
| [plugin-develop-spec.md](plugin-develop-spec.md) | 开发规范:清单字段与校验、UI 槽位白名单、资产声明块、版本与依赖、运行时 meta、作者签名与公钥位置、分发要求 |
| [spec-version.json](spec-version.json) | 规范版本与 Schema 路径,供其他仓库引用时锁定 |
| [../schemas/manifest/plugin-manifest.schema.json](../schemas/manifest/plugin-manifest.schema.json) | 清单 Schema |
| [../schemas/runtime/meta.json](../schemas/runtime/meta.json) | 运行时 meta Schema |
| [../schemas/examples/](../schemas/examples) | Schema 的正例与反例 |
| [../schemas/source-descriptor.schema.json](../schemas/source-descriptor.schema.json) | 本仓来源描述 Schema(上游副本之外的自有资产) |
| [../scripts/validate-specs.mjs](../scripts/validate-specs.mjs) | 零依赖校验脚本 |

## 权威来源与引用约定

- 权威来源是 `dsc-plugin-engine` 的实现:清单校验、能力表、限流、加载与签名都以实现为准;实现与文档不一致时以实现为准,并在「已知差异」里保留两侧口径。
- 规范的源头是 dsc-plugin-template 的 `specs/`:需要引用规范版本时按上游的 `spec_version` 选定,并用 git 标签或提交固定,不要引用浮动分支;文档内的链接一律指向最新文件,不在链接 URL 里写死标签名。Schema 路径以 [spec-version.json](spec-version.json) 的 `schemas` 字段为准。
- 上游实现变更后,先在上游仓库改规范与 Schema,再升 `spec_version`,最后把副本同步到本仓库;`dsc_core` 字段记录对应的宿主版本。
- 本仓库只保留副本用于本地校验,不是规范的发布源;对外引用请指向 dsc-plugin-template。
- 跨仓库引用一律用在线 URL,形如 `https://github.com/omds-chat/dsc-plugin-template/blob/main/specs/plugin-runtime-spec.md`,不写相对路径。相对路径只在发出链接的仓库里成立,到了引用方仓库会指向错误位置,克隆、镜像与离线阅读都会失效。
- 本仓库内部互相引用时才用相对路径,便于本地预览与链接检查;本仓库引用其他仓库的文档同样用在线 URL,不写 `../其他仓库/...`。
- 插件联网采用产品裁定:插件联网必须受插件引擎管控,由引擎暴露的接口提供联网能力,细则见[运行时规范](plugin-runtime-spec.md) 5.5。该条不是对 `dsc-plugin-engine` 现有行为的记述:插件与宿主同源、跑在页面主线程,引擎在技术上无法阻止插件调用全局 `fetch`,因此按契约约束写入,违反属于不合规,会在收录审核与运行日志里被指出。它也不是「上游文档与实现不一致」,所以不列入下文「已知差异」表。

## 校验

```bash
node scripts/validate-specs.mjs                          # 自检 Schema、样例与本仓库 meta 数据
node scripts/validate-specs.mjs <清单文件>                # 校验单个清单
node scripts/validate-specs.mjs <meta.json> --schema meta # 校验单个运行时 meta
```

脚本只用 Node 内置模块,不联网、不安装依赖。自检覆盖:规范版本与 Schema 路径一致、Schema 结构可用、挂载点枚举与契约一致、正例通过、反例被拒绝、来源描述的跨字段规则、`package.json` 派生的 meta 通过运行时 meta Schema。若磁盘上存在构建产出的 `meta.json`,也会一并校验。

## 已知差异

本仓的规范正文、清单与运行时 meta 的 Schema 及共用样例已和 dsc-plugin-template 的 `spec_version` 1.3.0 逐字对齐。来源描述 Schema、五份 `*.descriptor.json` 方言样例与描述相关的跨字段校验是本仓按自身领域保留的资产,不进入上游副本。下表只记录本仓相对上游模板仍存在的本地差异,不修改上游文档:

| 主题 | 上游(dsc-plugin-template)口径 | 本仓口径 | 上游位置 |
|:---:|:---:|:---:|:---:|
| 来源描述文件的归属 | 上游规范区不含来源描述文件: `schemas` 只登记清单与运行时 meta 两份 Schema,上游 `schemas/` 目录也没有 descriptor 条目 | 本仓的来源描述由 [docs/spec.md](../docs/spec.md) 承担权威口径,结构契约在 [schemas/source-descriptor.schema.json](../schemas/source-descriptor.schema.json),五份方言样例为 [schemas/examples/](../schemas/examples/) 下的 `*.descriptor.json`,校验脚本对它们单独成段 | dsc-plugin-template 的 `specs/spec-version.json` 与 `schemas/` |
| 供应端点声明的替换与注销 | 上游运行时规范已收录 `unregisterSource(id)` 的撤销语义与同 id 替换,但未单列本插件设置变更订阅的刷新策略 | 本插件按宿主实现使用 `settings.onChange` 刷新自定义端点声明,只有宿主实际接受的 id 才作为执行候选;上游规范副本不改 | dsc-plugin-template 的 `specs/plugin-runtime-spec.md` 5.11 |
| 构建脚本的 meta 推导 | `build.mjs` 的 `buildMeta` 与 `scripts/validate-specs.mjs` 都把 `capabilities`、`mounts`、`slots`、`conflicts` 四项原样搬运 | `scripts/validate-specs.mjs` 已同步为四项都搬运;`build.mjs` 的 `buildMeta` 仍只生成基础字段与 `home_page`,这是本仓构建脚本的本地收敛。本仓 `package.json` 的 `dsc` 块未声明上述四项,当前构建产物 `meta.json` 与规范校验结果不受影响 | dsc-plugin-template 的 `build.mjs` 的 `buildMeta` 与 `scripts/validate-specs.mjs` |
| 校验脚本的构建一致性检查 | 模板 `scripts/validate-specs.mjs` 额外读取 `build.mjs` 的 `const MOUNTS` 常量,与挂载点契约比对,缺少该常量即失败 | 本仓 `validate-specs.mjs` 仅在 `build.mjs` 存在该常量时执行这项检查;本仓 `build.mjs` 沿用精简 meta 构建,没有 `MOUNTS`,也不产出 `mounts`,故跳过。Schema 的挂载点枚举检查及版本、样例、meta 校验未删减 | dsc-plugin-template 的 `scripts/validate-specs.mjs` 中 `build.mjs 的 MOUNTS 与挂载点契约一致` 段 |
| 规范副本说明 | 模板的 `specs/README.md` 以「本仓库是唯一源头、其他仓库只做在线链接」为约定 | 本仓按自身定位把模板规范复制到本地 `specs/`,并在本文件说明来源与校验方式;规范正文本身与模板一致 | dsc-plugin-template 的 `specs/README.md` |

本仓的 [src/types.ts](../src/types.ts) 是插件可见契约的精简副本,只展开本插件用到的字段;旧宿主可能缺失的 `ui` 成员与 `registerSlot`/`onSlotData` 在本地按可选处理,页面型描述也只收录本插件使用的 text/list 区块。这些是类型副本的本地收敛,不改变规范正文;完整形态以 dsc-plugin-template 与宿主源码为准。

## 语言

规范正文以中文维护,与上游文档语言一致;仓库根目录的 `README.md` 与 `README.en-US.md` 保持中英两版同步。

## 历史版本列表

本文档只维护最新版本,历史版本由本节的链接负责导航。

- 1.3.0:槽位登记按 `allowedWhen` 做逐槽位校验并拒绝插件声明目录字段;消息动作回调补充只读 `message` 上下文;`events:session` 增补只读生成状态与起止变化;补充移动端右栏整页入口。
- 1.2.0:契约对齐当前宿主,收录十三槽位、`document`/`onSlotDocument`、双参数登记与完整能力表。
