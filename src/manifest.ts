import type { PluginManifest } from './types.js'

/**
 * 插件清单,从地址安装时由产物自带的 manifest 提供。
 *
 * capabilities 申请五条:provider:source 登记端点描述,provider:run 在自己的
 * 封装里发起执行,settings:locale 读取宿主当前语言用于设置字段标签选词,
 * settings:surface 登记设置字段描述,ui:slot 登记 settings.page 的只读供应端点状态页。
 * 声明与执行分开授权,
 * 因为声明只交描述,执行会花用户填的 Key 与端点额度,授权单位不该相同;
 * 设置表面只交描述,写侧在宿主,插件读不到密钥,与前三条互不授受。
 *
 * 不申请 chat:request,也不声明挂载点:本插件不改写宿主的任何一次请求;
 * 1.3.0 的 ui:slot-action 与 ui:slot-data 只是旧版残留,不声明它们。
 * registerSource、settings.register 与 ui.registerSlot 都是能力对象上的方法。
 *
 * slots 白名单只声明 settings.page,与 ui:slot 一并申请;旧宿主拒绝槽位登记时
 * 只写日志,不阻断 provider 能力。
 */
export const manifest: PluginManifest = {
  id: 'dsc-provider-switch',
  name: 'Provider Switch',
  version: '0.1.2',
  engines: '^1.0.0',
  capabilities: ['provider:source', 'provider:run', 'settings:locale', 'settings:surface', 'ui:slot'],
  slots: ['settings.page'],
}
