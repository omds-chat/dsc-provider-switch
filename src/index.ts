import { manifest } from './manifest.js'
import { toEngineDescriptor } from './sources/descriptor.js'
import { registerBuiltinSources } from './sources/register.js'
import { readEndpointState, registerCustomSources, registerSettingsSurface } from './sources/settings.js'
import type { PluginContext, SettingsLocale } from './types.js'

export { manifest }
export * from './sources/descriptor.js'
export * from './sources/validate.js'
export * from './sources/run.js'
export * from './sources/register.js'
export * from './sources/settings.js'
export type {
  PluginContext,
  PluginManifest,
  ProviderRunOptions,
  ProviderRunResult,
  SettingsLocale,
  TextGeneratePayload,
} from './types.js'

/** 是否已激活;重复激活直接跳过,与引擎的生命周期语义一致 */
let active = false
/** 设置变更订阅的释放函数;未订阅或已退订时为 null */
let disposeSettingsChange: (() => void) | null = null
/** 当前已向宿主登记的自定义端点 id;设置变更后据此注销不再存在的声明 */
const registeredCustomIds = new Set<string>()
/** 激活代次;旧激活遗留的回调在退订后仍被调用时据此忽略 */
let activationGeneration = 0

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/**
 * 读取宿主当前语言,供设置字段标签选词。
 * 旧宿主未提供 settings.locale 或读取失败时只写日志并回退 zh-CN,不阻断激活;
 * 只有 en-US 使用英文标签,其余返回值按中文处理。
 */
const resolveSettingsLocale = async (context: PluginContext): Promise<SettingsLocale> => {
  const locale = context.settings.locale
  if (typeof locale !== 'function') {
    context.log('dsc-provider-switch: 宿主未提供 settings.locale, 设置标签回退 zh-CN')
    return 'zh-CN'
  }
  try {
    return (await locale.call(context.settings)) === 'en-US' ? 'en-US' : 'zh-CN'
  } catch (error) {
    context.log('dsc-provider-switch: 读取宿主语言失败, 设置标签回退 zh-CN: ' + errorText(error))
    return 'zh-CN'
  }
}

/**
 * 按当前设置同步自定义端点声明。
 * 对仍存在的自定义端点重新调 registerSource: 宿主按同 owner 同 id 用新定义替换旧声明;
 * 对已登记但当前不再存在的 id 调 unregisterSource 撤销声明。
 * 单条失败只写日志并保留原有登记状态,不阻断其余端点;内置端点的启停不影响注册。
 */
const refreshCustomSources = (context: PluginContext): void => {
  try {
    const state = readEndpointState(context)
    if (!state.settingsRead) {
      context.log('dsc-provider-switch: 读取设置失败, 保留现有自定义端点声明')
      return
    }
    const { customSources } = state
    const currentIds = new Set(customSources.map((source) => source.id))
    for (const source of customSources) {
      try {
        context.provider.registerSource(toEngineDescriptor(source))
        registeredCustomIds.add(source.id)
        context.log(
          'dsc-provider-switch: 已注册自定义端点 ' + source.id + ' (' + source.endpoints.base + ')',
        )
      } catch (error) {
        context.log(
          'dsc-provider-switch: 自定义端点 ' + source.id + ' 注册被引擎拒绝: ' + errorText(error),
        )
      }
    }
    for (const id of [...registeredCustomIds]) {
      if (currentIds.has(id)) {
        continue
      }
      if (typeof context.provider.unregisterSource !== 'function') {
        context.log(
          'dsc-provider-switch: 宿主未提供 provider.unregisterSource, 无法注销自定义端点 ' + id,
        )
        continue
      }
      try {
        context.provider.unregisterSource(id)
        registeredCustomIds.delete(id)
        context.log('dsc-provider-switch: 已注销自定义端点 ' + id)
      } catch (error) {
        context.log(
          'dsc-provider-switch: 自定义端点 ' + id + ' 注销被引擎拒绝: ' + errorText(error),
        )
      }
    }
  } catch (error) {
    context.log('dsc-provider-switch: 刷新自定义端点失败: ' + errorText(error))
  }
}

/**
 * 启动入口,引擎在激活时调用,超时 5 秒。
 * 注册分两层:先按内置顺序登记三份内置端点描述,再读取宿主当前语言
 * (context.settings.locale 缺失或读取失败只写日志并回退 zh-CN),
 * 按该语言生成并登记设置表面,并按设置值注册自定义端点(baseUrl 留空即不注册)。
 * 声明不发起任何网络请求,也不代表宿主立刻使用这条来源;启停开关、
 * API Key 与自定义基址都由用户在宿主设置页填写,插件只读生效值。
 * 宿主提供 settings.onChange 时订阅设置变更:回调里重读自定义端点,
 * 用 registerSource 替换仍存在的声明,用 unregisterSource 撤销已清空的声明。
 * 订阅失败只写日志,不影响激活;两条封装仍在每次 run 前重读设置做启停过滤。
 */
export const activate = async (context: PluginContext): Promise<void> => {
  if (active) {
    context.log(manifest.id + ': already active, skip activate')
    return
  }
  active = true
  activationGeneration += 1
  const generation = activationGeneration
  disposeSettingsChange = null
  context.log(
    manifest.id + ': activated, capabilities ' + manifest.capabilities.join(', ') + ', mounts none',
  )
  registerBuiltinSources(context)
  const locale = await resolveSettingsLocale(context)
  if (!active || generation !== activationGeneration) {
    return
  }
  registerSettingsSurface(context, locale)
  for (const id of registerCustomSources(context)) {
    registeredCustomIds.add(id)
  }
  try {
    const onChange = context.settings.onChange
    if (typeof onChange === 'function') {
      const dispose = onChange.call(context.settings, () => {
        if (!active || generation !== activationGeneration) {
          return
        }
        try {
          refreshCustomSources(context)
        } catch (error) {
          try {
            context.log('dsc-provider-switch: 处理设置变更失败: ' + errorText(error))
          } catch {
            // 插件日志也不可用时不再向宿主回调链抛出
          }
        }
      })
      disposeSettingsChange = typeof dispose === 'function' ? dispose : null
    }
  } catch (error) {
    disposeSettingsChange = null
    context.log('dsc-provider-switch: 订阅设置变更失败: ' + errorText(error))
  }
}

/**
 * 停用入口,引擎在停用与卸载时调用,超时 3 秒。
 * 调用设置变更订阅的释放函数并清空已注册自定义 id 集合;
 * 登记本身由引擎的注册表持有,停用与卸载时由引擎撤销本插件的全部声明。
 * 设置描述的登记随引擎的 disposer 集合撤销,本插件不复位它。
 */
export const deactivate = (): void => {
  activationGeneration += 1
  const dispose = disposeSettingsChange
  disposeSettingsChange = null
  try {
    if (typeof dispose === 'function') {
      dispose()
    }
  } catch {
    // 释放函数失败不向宿主抛出;本地状态仍在 finally 中清理
  } finally {
    registeredCustomIds.clear()
    active = false
  }
}
