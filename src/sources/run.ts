/**
 * context.provider.run 的两条封装:text.generate 的组装与执行、models.list 的执行。
 *
 * 组装是纯函数:把与协议无关的请求对照描述的 text:generate 声明逐项校验,
 * 产出引擎载荷;执行把载荷连同解析出的目标端点 id 作为 sourceId 交给
 * context.provider.run,引擎按该端点读凭证、调内核,插件拿不到端点描述里的凭证与请求对象。
 * 执行前按设置过滤停用端点并应用首选端点:每次 run 前读一遍 settings.values() 推导启停与偏好,
 * 不依赖设置变更回调送达;首选端点只在本插件的候选中生效,不可用时回退首个启用候选;
 * 自定义端点只有宿主实际接受注册的 id 才进入候选,被宿主拒绝的地址不会被选中;
 * 显式传入 descriptor 时仍以该描述为准,目标端点被停用时按 endpoint-disabled 拒绝,不发 run、不花额度。
 * 隐式目标按候选优先级依次尝试:仅当宿主以 PluginProviderRunError 的 capability-unavailable
 * 拒绝当前 sourceId 时才继续下一候选;组装错误、其它引擎错误(凭证缺失、限流、协议等)
 * 与结果形态不符都原样上抛,不再尝试。显式 descriptor 只尝试一次,不降级。
 * 全部候选都报 capability-unavailable 时抛出最后一个错误。
 * 密钥的存在性不参与插件侧判定:secret 字段在 values() 里完全不出现,
 * 无 Key 的端点由引擎在执行时抛 credential-missing,本层原样上抛,不触发降级。
 * 文本生成的流式失败要到首次迭代时才可能出现,不在本层回退观察范围。
 */

import { BUILTIN_SOURCES, type SourceDescriptor } from './descriptor.js'
import { readAcceptedCustomSourceIds, readEndpointState } from './settings.js'
import { findReasoningThinkCapability, findTextGenerateCapability, findToolCapability } from './validate.js'
import type {
  PluginContext,
  ProviderRunResult,
  SourceMessage,
  TextGeneratePayload,
} from '../types.js'

/** 组装失败的分类码 */
export type AssemblyErrorCode =
  | 'invalid-request'
  | 'param-unsupported'
  | 'param-out-of-range'
  | 'param-required-missing'
  | 'capability-unsupported'
  | 'endpoint-disabled'

/** 组装失败;code 供调用方判定,message 面向日志 */
export class SourceAssemblyError extends Error {
  readonly code: AssemblyErrorCode

  constructor(code: AssemblyErrorCode, message: string) {
    super('dsc-provider-switch: ' + code + ': ' + message)
    this.name = 'SourceAssemblyError'
    this.code = code
  }
}

/** 文本生成请求;params 的四个键即引擎载荷支持的四个逻辑参数,描述未声明则拒绝 */
export interface TextGenerateRequest {
  readonly model: string
  /** 系统提示词;缺省为空串,落位由内核按描述的 prompt:system 声明决定 */
  readonly system?: string
  readonly messages: readonly SourceMessage[]
  readonly temperature?: number
  readonly topP?: number
  readonly maxTokens?: number
  readonly stop?: readonly string[]
  /** 是否请求思考过程;描述未声明 reasoning:think 时拒绝 */
  readonly thinking?: boolean
  /** 是否声明联网搜索;描述未声明 tool:web-search 时拒绝 */
  readonly search?: boolean
  /** 是否请求服务端生成标题;标题生成是引擎侧行为,描述无对应能力,恒放行 */
  readonly title?: boolean
}

const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

/** 按描述的 limits 校验一个数值参数;越界拒绝,不裁剪 */
const checkLimit = (
  descriptor: SourceDescriptor,
  key: 'temperature' | 'topP' | 'maxTokens',
  value: number,
  errors: SourceAssemblyError[],
): void => {
  const text = findTextGenerateCapability(descriptor)
  const limits = text?.limits
  const range = limits?.[key]
  if (range === undefined) {
    return
  }
  if (value < range.min || (range.max !== undefined && value > range.max)) {
    const bound = range.max === undefined ? '>=' + String(range.min) : '[' + String(range.min) + ', ' + String(range.max) + ']'
    errors.push(new SourceAssemblyError('param-out-of-range', key + ' 超出描述声明的范围 ' + bound))
  }
}

/**
 * 把请求对照描述组装成引擎载荷。
 *
 * 校验规则:
 * - model 必须是非空字符串;messages 必须是数组;
 * - 四个参数键必须在描述的 params 里声明(未声明的键表示来源不支持),给了就按 limits 校验;
 * - requiredParams 列出的键必须全部给出(例如 Anthropic 形态的 maxTokens);
 * - thinking 须有 reasoning:think,search 须有 tool:web-search,否则按 capability-unsupported 拒绝;
 * - system 缺省为空串;描述未声明 prompt:system 时按 cross-field 规则本就不该过校验,这里不再重复。
 */
export const assembleTextGeneratePayload = (
  descriptor: SourceDescriptor,
  request: TextGenerateRequest,
): TextGeneratePayload => {
  const errors: SourceAssemblyError[] = []

  if (!isNonEmpty(request.model)) {
    errors.push(new SourceAssemblyError('invalid-request', 'model 必须是非空字符串'))
  }
  if (!Array.isArray(request.messages)) {
    errors.push(new SourceAssemblyError('invalid-request', 'messages 必须是数组'))
  }

  const text = findTextGenerateCapability(descriptor)
  if (text === undefined) {
    errors.push(new SourceAssemblyError('capability-unsupported', '描述未声明 text:generate'))
  }

  const paramChecks: { key: 'temperature' | 'topP' | 'maxTokens'; value: number | undefined }[] = [
    { key: 'temperature', value: request.temperature },
    { key: 'topP', value: request.topP },
    { key: 'maxTokens', value: request.maxTokens },
  ]
  if (text !== undefined) {
    for (const { key, value } of paramChecks) {
      if (value === undefined) {
        continue
      }
      if (!isFiniteNumber(value)) {
        errors.push(new SourceAssemblyError('invalid-request', key + ' 必须是有限数字'))
        continue
      }
      if (text.params?.[key] === undefined) {
        errors.push(new SourceAssemblyError('param-unsupported', '描述未声明参数 ' + key))
        continue
      }
      checkLimit(descriptor, key, value, errors)
    }
    if (request.stop !== undefined) {
      if (text.params?.['stop'] === undefined) {
        errors.push(new SourceAssemblyError('param-unsupported', '描述未声明参数 stop'))
      } else {
        for (const item of request.stop) {
          if (typeof item !== 'string' || item === '') {
            errors.push(new SourceAssemblyError('invalid-request', 'stop 的每一项必须是非空字符串'))
            break
          }
        }
      }
    }
    for (const required of text.requiredParams ?? []) {
      const provided =
        required === 'temperature'
          ? request.temperature !== undefined
          : required === 'topP'
            ? request.topP !== undefined
            : required === 'maxTokens'
              ? request.maxTokens !== undefined
              : required === 'stop'
                ? request.stop !== undefined
                : false
      if (!provided) {
        errors.push(new SourceAssemblyError('param-required-missing', '描述的 requiredParams 要求提供 ' + required))
      }
    }
    if (request.thinking === true && findReasoningThinkCapability(descriptor) === undefined) {
      errors.push(new SourceAssemblyError('capability-unsupported', '描述未声明 reasoning:think,不能请求思考过程'))
    }
    if (request.search === true && findToolCapability(descriptor, 'tool:web-search') === undefined) {
      errors.push(new SourceAssemblyError('capability-unsupported', '描述未声明 tool:web-search,不能声明联网搜索'))
    }
  }

  const first = errors[0]
  if (first !== undefined) {
    throw first
  }

  return {
    model: request.model,
    system: request.system ?? '',
    messages: [...request.messages],
    ...(request.thinking !== undefined ? { thinking: request.thinking } : {}),
    ...(request.search !== undefined ? { search: request.search } : {}),
    ...(request.title !== undefined ? { title: request.title } : {}),
    ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
    ...(request.topP !== undefined ? { topP: request.topP } : {}),
    ...(request.maxTokens !== undefined ? { maxTokens: request.maxTokens } : {}),
    ...(request.stop !== undefined ? { stop: [...request.stop] } : {}),
  }
}

const isNonEmpty = (value: unknown): value is string => typeof value === 'string' && value.trim() !== ''

/**
 * 未显式传入描述时构造按优先级排序的候选列表。
 *
 * - 原始候选为「启用的内置端点(优先级顺序)+ 宿主已接受注册的自定义端点」:
 *   自定义端点没有独立开关,排在全部内置端点之后;插件结构校验通过但被宿主 URL 策略等
 *   拒绝的地址不在候选中;尚未执行注册判定的夹具(accepted 集合未知)按旧口径把结构合法
 *   的自定义端点都列入候选。
 * - 首选字段解析出的 preferredId 在候选中时把它排到第一,其余候选保持原顺序;
 *   auto、未知值、设置读取失败,或首选端点被停用、自定义端点未配置、基址非法或
 *   未获宿主接受而不在候选中时,保持原候选顺序。
 * - 全部停用(内置全关且没有可用的自定义端点)仍按 endpoint-disabled 拒绝,不受偏好影响。
 */
const resolveCandidateDescriptors = (
  context: PluginContext,
): readonly [SourceDescriptor, ...SourceDescriptor[]] => {
  const state = readEndpointState(context)
  const acceptedCustomIds = readAcceptedCustomSourceIds()
  const customCandidates =
    acceptedCustomIds === null
      ? state.customSources
      : state.customSources.filter((descriptor) => acceptedCustomIds.has(descriptor.id))
  const candidates = [
    ...BUILTIN_SOURCES.filter((descriptor) => state.enabledBuiltinIds.includes(descriptor.id)),
    ...customCandidates,
  ]
  const [first, ...rest] = candidates
  if (first === undefined) {
    throw new SourceAssemblyError('endpoint-disabled', '全部端点已被设置停用,无法执行')
  }
  if (state.preferredId === null) {
    return [first, ...rest]
  }
  const preferredIndex = candidates.findIndex((descriptor) => descriptor.id === state.preferredId)
  const preferred = candidates[preferredIndex]
  if (preferredIndex <= 0 || preferred === undefined) {
    return [first, ...rest]
  }
  return [preferred, ...candidates.slice(0, preferredIndex), ...candidates.slice(preferredIndex + 1)]
}

/**
 * 按设置解析本次执行的首个目标描述。
 *
 * - 显式传入的描述照旧作为校验口径:若它是内置端点且被设置停用,
 *   按 endpoint-disabled 拒绝,不悄悄换端点(调用方的显式意图不覆盖停用开关);
 *   显式传自定义端点或第三方描述不查开关,按原样放行。
 * - 未传入时由 resolveCandidateDescriptors 给出排序后的候选并取首项:
 *   首选端点可用时排第一,否则取原候选首项(启用的内置端点优先,无可用内置时取首个
 *   已接受的自定义端点);全部停用时按 endpoint-disabled 拒绝。
 *
 * 目标描述决定本插件的校验口径、启停门槛与本次执行的 sourceId;两条封装把
 * 解析出的 target.id 传给 context.provider.run,宿主据此选择已注册端点;
 * 显式传入描述时同样以该描述的 id 为准,不在本函数内按已接受集合过滤,
 * 若该自定义描述未被宿主接受,执行时仍可能由宿主报错或被 capability-unavailable 拒绝。
 */
export const resolveTargetDescriptor = (
  context: PluginContext,
  preferred?: SourceDescriptor,
): SourceDescriptor => {
  const state = readEndpointState(context)
  if (preferred !== undefined) {
    const isBuiltin = BUILTIN_SOURCES.some((builtin) => builtin.id === preferred.id)
    if (isBuiltin && !state.enabledBuiltinIds.includes(preferred.id)) {
      throw new SourceAssemblyError('endpoint-disabled', '端点 ' + preferred.id + ' 已被设置停用')
    }
    return preferred
  }
  return resolveCandidateDescriptors(context)[0]
}

/** 宿主执行错误中唯一触发降级的分类:选中的 sourceId 在执行时不可用 */
const isCapabilityUnavailable = (error: unknown): boolean =>
  typeof error === 'object' &&
  error !== null &&
  (error as { code?: unknown }).code === 'capability-unavailable'

/**
 * 依次尝试候选,只在 attempt 抛出 capability-unavailable 时继续下一候选。
 * 其它错误立即原样上抛;全部候选都报 capability-unavailable 时抛最后一个错误。
 * 候选列表保证非空,空候选在构造候选时已按 endpoint-disabled 拒绝。
 */
const attemptEachCandidate = async <T>(
  candidates: readonly [SourceDescriptor, ...SourceDescriptor[]],
  attempt: (target: SourceDescriptor) => Promise<T>,
): Promise<T> => {
  let lastError: unknown = undefined
  for (const target of candidates) {
    try {
      return await attempt(target)
    } catch (error) {
      if (!isCapabilityUnavailable(error)) {
        throw error
      }
      lastError = error
    }
  }
  throw lastError
}

/** 对单个目标组装并执行一次文本生成;组装失败不发 run */
const runTextGenerateOn = (
  context: PluginContext,
  target: SourceDescriptor,
  request: TextGenerateRequest,
): Promise<ProviderRunResult> => {
  const payload = assembleTextGeneratePayload(target, request)
  return context.provider.run('text.generate', payload, { sourceId: target.id })
}

/** 对单个目标执行一次模型清单并收敛为 id;结果形态不符按 invalid-request 拒绝 */
const runModelsListOn = async (
  context: PluginContext,
  target: SourceDescriptor,
): Promise<readonly string[]> => {
  const result = await context.provider.run('models.list', {}, { sourceId: target.id })
  if (result.kind !== 'models') {
    throw new SourceAssemblyError('invalid-request', 'models.list 返回了非模型清单结果')
  }
  return result.models.map((model) => model.id)
}

/**
 * 按描述执行文本生成。
 *
 * descriptor 显式传入时只尝试该描述一次:仍按原启停规则校验,按该描述组装并执行,
 * 即使宿主报 capability-unavailable 也不换端点。
 * descriptor 缺省时候选由 resolveCandidateDescriptors 给出:首选可用时排第一,否则保持
 * 原候选顺序;对每个候选先按它的描述组装(组装错误立即抛,不换候选),再把 target.id
 * 作为 options.sourceId 传给 context.provider.run。仅 capability-unavailable 时继续下一候选,
 * 成功即返回;其它引擎错误(凭证缺失、限流、协议等)立即原样上抛;全部候选都报
 * capability-unavailable 时抛最后一个错误。流式回流在返回后的迭代中失败不参与回退。
 */
export const runTextGenerate = async (
  context: PluginContext,
  request: TextGenerateRequest,
  descriptor?: SourceDescriptor,
): Promise<ProviderRunResult> => {
  if (descriptor !== undefined) {
    return runTextGenerateOn(context, resolveTargetDescriptor(context, descriptor), request)
  }
  return attemptEachCandidate(resolveCandidateDescriptors(context), (target) =>
    runTextGenerateOn(context, target, request),
  )
}

/**
 * 按当前选中的端点取一次模型清单。
 *
 * 载荷没有可选参数;结果只保留模型 id,其余字段不进本层。
 * descriptor 显式传入时只尝试该描述一次,仍按原启停规则校验,不降级。
 * descriptor 缺省时候选由 resolveCandidateDescriptors 给出:全部停用按 endpoint-disabled
 * 拒绝,不发 run;对每个候选把 target.id 作为 options.sourceId 传给 context.provider.run,
 * 仅 capability-unavailable 时继续下一候选;其它引擎错误立即原样上抛,全部候选都报
 * capability-unavailable 时抛最后一个错误;结果不是 models 形态时按 invalid-request
 * 立即上抛,不换候选。
 */
export const runModelsList = async (
  context: PluginContext,
  descriptor?: SourceDescriptor,
): Promise<readonly string[]> => {
  if (descriptor !== undefined) {
    return runModelsListOn(context, resolveTargetDescriptor(context, descriptor))
  }
  return attemptEachCandidate(resolveCandidateDescriptors(context), (target) =>
    runModelsListOn(context, target),
  )
}
