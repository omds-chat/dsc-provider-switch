import type { PluginManifest } from './types.js'

/**
 * 插件清单,从地址安装时由产物自带的 manifest 提供。
 *
 * capabilities 申请四条:provider:source 登记端点描述,provider:run 在自己的
 * 封装里发起执行,settings:locale 读取宿主当前语言用于设置字段标签选词,
 * settings:surface 登记设置字段描述。声明与执行分开授权,
 * 因为声明只交描述,执行会花用户填的 Key 与端点额度,授权单位不该相同;
 * 设置表面只交描述,写侧在宿主,插件读不到密钥,与前三条互不授受。
 *
 * 不申请 chat:request,也不声明挂载点:本插件不改写宿主的任何一次请求,
 * registerSource 与 settings.register 都是能力对象上的方法,不属于任何挂载点。
 *
 * 引擎能力表与清单 Schema 已收录 provider:run、settings:locale 与 settings:surface。
 */
export const manifest: PluginManifest = {
  id: 'dsc-provider-switch',
  name: 'Provider Switch',
  version: '0.1.0',
  engines: '^1.0.0',
  capabilities: ['provider:source', 'provider:run', 'settings:locale', 'settings:surface'],
}
