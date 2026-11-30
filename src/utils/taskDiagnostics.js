// Presentation/diagnostic metadata only. None of these values is execution,
// dispatch, platform-terminal or stop proof; the original receipt gates own that.
export const RUNTIME_MAX_AGE = 600000
export const DISPATCH_MAX_AGE = 120000
export const TASK_STAGE_MARKER = 'QUANTNIGHT_TASK_STAGE '
const cleanText = (value, max) => typeof value === 'string' && value.trim().length > 0 &&
  value.length <= max && !/[\x00-\x1f\x7f]/.test(value)
const stageId = value => typeof value === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(value)
// Fixed IDs shared with the existing native bridge/backend diagnostic protocol.
export const TASK_SCRIPT_STAGES = Object.freeze({
  runtime: Object.freeze(['config', 'ssh', 'remote_environment', 'tmux', 'process', 'receipt', 'session_absent', 'complete']),
  stop: Object.freeze(['config', 'ssh', 'remote_environment', 'tmux', 'process', 'interrupt', 'session_exit', 'process_exit', 'receipt', 'session_absent', 'complete']),
})
const scriptStages = TASK_SCRIPT_STAGES
const nativeStages = ['initial', 'identity', 'config', 'launch', 'wait', 'receipt_validate', 'completed']
const knownStage = (operation, stage) => stageId(stage) && (scriptStages[operation]?.includes(stage) ||
  nativeStages.includes(stage) || (operation === 'runtime' && stage === 'dispatch_read') || (operation === 'stop' && ['control_write', 'inventory', 'inventory_recheck', 'stop'].includes(stage)))
let sequence = 0
export function newTaskRequestId(operation) {
  return `${operation}:${globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`}:${++sequence}`
}

export function validOperationStage(event) {
  return !!event && ['runtime', 'stop'].includes(event.operation) &&
    cleanText(event.taskId, 200) && cleanText(event.name, 512) && typeof event.isRemote === 'boolean' &&
    cleanText(event.requestId, 200) && knownStage(event.operation, event.stage) && cleanText(event.message, 4096)
}
export function validRuntimeStage(value, target) {
  return !!value && Object.keys(value).length === 5 && value.operation === 'runtime' && value.task_name === target.name &&
    typeof value.target_remote === 'boolean' && value.target_remote === target.isRemote &&
    scriptStages.runtime.includes(value.stage) && cleanText(value.message, 1024)
}
export function stageDetails(value) {
  return value?.stage ? `阶段 [${value.stage}]：${value.detail || '无说明'}` : ''
}
export function failureKind(error) {
  return /timeout|timed out|超时/i.test(String(error)) ? 'timeout' : 'error'
}
export function errorStage(error) {
  const match = String(error).match(/(?:^\s*(?:Error:\s*)?\[|\b(?:runtime|stop) stage=)([a-z][a-z0-9_]{0,63})(?:\]|（)/)
  return match?.[1] ?? null
}
export function stopDiagnostic(task, operation, stopStatus) {
  if (!stopStatus) return null
  const id = typeof task?._id === 'object' ? task._id?.$oid : task?._id
  if (!operation || operation.name !== task.name || operation.isRemote !== (task.isRemote === true) ||
      (typeof operation._id === 'object' ? operation._id?.$oid : operation._id) !== id) operation = null
  if (stopStatus === 'paused') {
    if (operation?.status !== 'paused') return null
    const evidence = operation.receipt?.confirmationBasis === 'session_absent'
      ? '已确认停止（目标会话已不存在）'
      : '已确认停止'
    return { status: 'paused', detail: evidence }
  }
  // The caller's stopStatus has already applied the store's identity/host gates.
  const status = stopStatus === 'stopping' ? '停止中' : stopStatus
  if (stopStatus === 'stopping') {
    return { status, detail: [stageDetails(operation), '正在等待停止确认'].filter(Boolean).join('\n') }
  }
  const controlWriteNote = operation?.stage === 'control_write' && operation?.status === 'stop_unconfirmed'
    ? (operation.failureSource === 'native' && operation.failureKind !== 'timeout'
      ? '进程已退出，但任务状态回写失败（control_write）'
      : '进程已退出，状态回写结果待核对（control_write）')
    : ''
  return {
    status,
    detail: [
      stageDetails(operation),
      controlWriteNote,
      operation?.error ? `原因：${operation.error}` : '未收到停止确认回执',
    ].filter(Boolean).join('\n'),
  }
}
// UI-only identity/gating. Native absence remains the final start authority.
export function taskRuntimeTarget(task) {
  return { taskId: typeof task?._id === 'object' ? task._id?.$oid : task?._id,
    name: task?.name, isRemote: task?.isRemote === true,
    authProfile: task?.auth_profile ?? 'user1', launchAttemptId: task?.launchAttemptId ?? null }
}
export function sameRuntimeIdentity(task, target) {
  const current = taskRuntimeTarget(task)
  return !!task && task.status !== 'deactive' && typeof current.taskId === 'string' && !!current.taskId &&
    ['taskId', 'name', 'isRemote', 'authProfile', 'launchAttemptId'].every(key =>
      current[key] === (key === 'launchAttemptId' ? target?.[key] ?? null : target?.[key]))
}
// Assigned by the original native list branch. Missing/unknown is NOT denial
// for legacy clients; native exact-local-ID checks remain the authority.
export const taskControlSource = task => ['local', 'remote_only'].includes(task?.controlSource)
  ? task.controlSource : 'unknown'
export const taskMutationIssue = task => taskControlSource(task) === 'remote_only'
  ? '仅远端登记：当前本地无操作权限，请由原执行端管理（仍可查看详情）' : ''
export const taskControlLabel = task => taskControlSource(task) === 'local'
  ? '本地控制' : taskMutationIssue(task) || '未知'

export const isCompletedTask = task => ['completed', 'completed_with_errors'].includes(task?.status)
// Only view-owned admission and known control registration belong here.
// Runtime/PID snapshots and historical proof/status are never start authority.
export function taskStartBlockReason(task, { busy = false, stopping = false } = {}) {
  if (!task || !taskRuntimeTarget(task).taskId || task.status === 'deactive') return '任务登记标识缺失或已归档，请刷新列表'
  if (taskMutationIssue(task)) return taskMutationIssue(task)
  if (busy || stopping) return '本视图的原任务操作正在进行，请等待本次回执'
  return ''
}

export function runtimeDiagnostic(task, observation, now = Date.now()) {
  if (!observation) return { status: '未检查', detail: '' }
  const id = typeof task?._id === 'object' ? task._id?.$oid : task?._id
  if (typeof id !== 'string' || !id || observation.taskId !== id || observation.name !== task.name ||
      observation.isRemote !== (task.isRemote === true) ||
      (observation.authProfile !== undefined && observation.authProfile !== (task.auth_profile ?? 'user1')) ||
      (observation.launchAttemptId ?? null) !== (task.launchAttemptId ?? null)) {
    return {
      status: '检查不匹配',
      detail: ['检查结果与当前任务（ID / 名称 / 主机 / 账号 / 启动批次）不匹配，已忽略', stageDetails(observation)].filter(Boolean).join('\n'),
    }
  }
  if (!Number.isSafeInteger(observation.observedAt) || observation.observedAt <= 0 || observation.observedAt > now) {
    return {
      status: '检查时间无效',
      detail: ['检查时间戳无效', stageDetails(observation)].filter(Boolean).join('\n'),
    }
  }
  if (now - observation.observedAt >= RUNTIME_MAX_AGE) {
    return {
      status: '检查已过期',
      detail: [
        `检查快照已超过 ${RUNTIME_MAX_AGE / 1000} 秒，请重新检查`,
        stageDetails(observation),
        observation.error ? `原因：${observation.error}` : '',
        observation.state === 'unknown' && observation.diagnostic ? observation.diagnostic : '',
        observation.state === 'unknown' && observation.raw ? `原始输出：\n${observation.raw}` : '',
      ].filter(Boolean).join('\n'),
    }
  }
  const context = stageDetails(observation)
  if (observation.state === 'checking') {
    return { status: '检查中', detail: [context, '正在等待检查结果'].filter(Boolean).join('\n') }
  }
  if (observation.error) {
    const cause = String(observation.error).replace(/ \(application; execution=[a-z_]+\)$/, '')
    const registryTimeout = /任务(?:身份查询|记录读取|登记读取).*?超时/.test(cause)
    if (registryTimeout) {
      const elapsed = cause.match(/超时（[^）]+）/)?.[0] ?? '超时'
      return {
        status: '检查超时（读取记录）',
        detail: `任务记录读取${elapsed}（阶段 [identity]），暂未获取进程状态`,
      }
    }
    return {
      status: failureKind(cause) === 'timeout' ? '检查超时' : '检查失败',
      detail: [context, context.includes(cause) ? '' : `原因：${cause}`].filter(Boolean).join('\n'),
    }
  }
  if (observation.state === 'session_absent') return { status: '未运行（无会话）', detail: '未找到对应 tmux 会话' }
  if (observation.state === 'not_running') return { status: '进程未运行', detail: '会话存在，但无运行中的 Python/uv 进程' }
  if (observation.state === 'running') return { status: '进程运行中', detail: '已检测到运行中的 Python/uv 进程' }
  return {
    status: '检查输出异常',
    detail: [
      context,
      observation.diagnostic || '输出缺少可识别的进程信息',
      observation.raw ? `原始输出：\n${observation.raw}` : '',
    ].filter(Boolean).join('\n'),
  }
}
export function regularDispatchState(task, observation, now = Date.now()) {
  const d = observation?.dispatch
  const id = typeof task._id === 'object' ? task._id?.$oid : task._id
  if (task.taskType === 'super' || !d || d.schemaVersion !== 1 || d.taskId !== id || d.name !== task.name ||
      d.isRemote !== (task.isRemote === true) || d.authProfile !== (task.auth_profile ?? 'user1') ||
      !Number.isSafeInteger(d.heartbeatAt) || d.heartbeatAt > now + 5000 || now - d.heartbeatAt >= DISPATCH_MAX_AGE) return null
  return d
}
export function regularDisplayStatus(task, observation, stopStatus, now = Date.now()) {
  if (isCompletedTask(task) && (!stopStatus || stopStatus === 'paused') &&
      runtimeDiagnostic(task, observation, now).status === '进程运行中') return '已完成（进程仍在运行）'
  if (stopStatus) return stopStatus === 'stopping' ? '停止中' : stopStatus
  if (isCompletedTask(task) && observation) {
    const diagnostic = runtimeDiagnostic(task, observation, now)
    return diagnostic.status === '进程运行中' ? '已完成（进程仍在运行）' : `${task.status} · ${diagnostic.status}`
  }
  if (['running', 'launching'].includes(task.status) && !observation) {
    return task.status === 'running' ? '运行中（未检查）' : '启动中（未检查）'
  }
  if (task.status === 'launching') return runtimeDiagnostic(task, observation, now).status
  if (task.status !== 'running') {
    const historical = { unknown: '状态缺失', generation_unknown: '生成待核验' }
    return historical[String(task.status).toLowerCase()] ?? task.status
  }
  const diagnostic = runtimeDiagnostic(task, observation, now)
  if (diagnostic.status !== '进程运行中') return diagnostic.status
  const dispatch = regularDispatchState(task, observation, now)
  if (dispatch?.submissionState === 'waiting_reconciliation') return '派发暂停（待核验）'
  if (dispatch?.submissionState === 'waiting_quota_reset') return '派发暂停（等配额）'
  if (dispatch?.submissionState === 'ready') return '运行中'
  return task.taskType === 'super' ? '运行中' : '运行中（无派发状态）'
}
export function taskDiagnosticDetails(task, observation, operation, stopStatus, now = Date.now()) {
  const stopped = stopDiagnostic(task, operation, stopStatus)
  if (stopped) return [stopped.detail, businessDiagnostic(task, observation, now)?.detail].filter(Boolean).join('\n')
  if (stopStatus === 'paused') return businessDiagnostic(task, observation, now)?.detail || ''
  if (!observation) return ''
  const diagnostic = runtimeDiagnostic(task, observation, now)
  const dispatch = regularDispatchState(task, observation, now)
  const dispatchReason = diagnostic.status === '进程运行中' && task.taskType !== 'super' && !dispatch
    ? (observation?.dispatch && now - observation.dispatch.heartbeatAt >= DISPATCH_MAX_AGE
      ? '派发快照已过期（超过 120 秒）'
      : '暂未获取到有效派发状态') : ''
  return [
    isCompletedTask(task) && diagnostic.status === '进程运行中' ? '任务记录已标记完成，但进程仍在运行，请核对原任务。' : '',
    diagnostic.detail,
    dispatchReason,
    businessDiagnostic(task, observation, now)?.detail,
  ].filter(Boolean).join('\n')
}
export function nextRuntimeExpiry(task, observation, now) {
  if (!Number.isSafeInteger(observation?.observedAt)) return null
  const times = [observation.observedAt + RUNTIME_MAX_AGE]
  const dispatch = regularDispatchState(task, observation, now)
  if (dispatch) times.push(dispatch.heartbeatAt + DISPATCH_MAX_AGE)
  if (observation?.businessDiagnostic) times.push(observation.businessDiagnostic.heartbeatAt + DISPATCH_MAX_AGE)
  return Math.min(...times.filter(time => time > now))
}


export const BUSINESS_DIAGNOSTIC_MARKER = 'QUANTNIGHT_BUSINESS_DIAGNOSTIC '
export function safeDiagnosticText(value) {
  return String(value ?? '').replace(/[a-z][a-z0-9+.-]*:\/\/[^\s<>"']+/gi, '[redacted-uri]')
    .replace(/\b(?:authorization|cookie|password|passwd|token|secret|api[_-]?key)\s*[:=]\s*[^,;]+|\bBearer\s+\S+/gi, '[redacted-credential]')
    .replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 1024)
}
export function validBusinessDiagnostic(d, target, now) {
  const instant = n => Number.isSafeInteger(n) && n > 0 && n <= now
  return !!d && d.schemaVersion === 1 && d.taskId === target.taskId && d.name === target.name &&
    d.isRemote === target.isRemote && d.authProfile === target.authProfile &&
    ['priority_capability', 'simulatorRuntime', 'tmux_log'].includes(d.source) &&
    (d.source === 'tmux_log' ? d.consumerRunId === 'unavailable' && !d.launchMatched && d.launchAttemptId === null && cleanText(d.sourceDetail, 1024) : /^[a-fA-F0-9]{32}$/.test(d.consumerRunId)) &&
    (d.launchAttemptId === null || cleanText(d.launchAttemptId, 100)) && typeof d.launchMatched === 'boolean' &&
    (!d.launchMatched || (d.launchAttemptId !== null && d.launchAttemptId === target.launchAttemptId)) &&
    (!target.launchAttemptId || !d.launchAttemptId || target.launchAttemptId === d.launchAttemptId) &&
    instant(d.occurredAt) && Number.isSafeInteger(d.heartbeatAt) && d.heartbeatAt >= d.occurredAt && d.heartbeatAt <= now + 5000 &&
    stageId(d.errorClass) && stageId(d.phase) && cleanText(d.reason, 1024) &&
    ['item', 'accepted_receipts', 'new_dispatch', 'consumer'].includes(d.scope) && cleanText(d.recoveryState, 1024) &&
    (d.timeoutSeconds === null || (Number.isFinite(d.timeoutSeconds) && d.timeoutSeconds > 0 && d.timeoutSeconds <= 86400)) &&
    (d.nextRetryAt === null || (Number.isSafeInteger(d.nextRetryAt) && d.nextRetryAt >= d.occurredAt && d.nextRetryAt <= 8640000000000000))
}
export function businessDiagnostic(task, observation, now = Date.now()) {
  const target = { taskId: typeof task?._id === 'object' ? task._id?.$oid : task?._id,
    name: task.name, isRemote: task.isRemote === true, authProfile: task.auth_profile ?? 'user1',
    launchAttemptId: task.launchAttemptId ?? null }
  // Keep operation failures separate; they cannot supply business causality.
  if (!observation || observation.error || !['running', 'not_running', 'session_absent'].includes(observation.state) || observation.taskId !== target.taskId || observation.name !== target.name ||
      observation.isRemote !== target.isRemote || !Number.isSafeInteger(observation.observedAt) ||
      observation.observedAt <= 0 || observation.observedAt > now ||
      !validBusinessDiagnostic(observation.businessDiagnostic, target, now)) return null
  const d = observation.businessDiagnostic
  const current = observation.state === 'running' && d.launchMatched && task.status === 'running' &&
    now - observation.observedAt < RUNTIME_MAX_AGE && now - d.heartbeatAt < DISPATCH_MAX_AGE
  const label = current && /^(waiting|held|blocked|retry_scheduled|awaiting)/.test(d.recoveryState) ? '当前业务等待' : current ? '当前最近业务错误' :
    ['not_running', 'session_absent'].includes(observation.state) ? '最近历史错误' : '历史业务错误'
  return {
    summary: `${label}：${d.errorClass} · ${safeDiagnosticText(d.reason)}`,
    detail: [
      `${label}：${d.errorClass}`,
      `原因：${safeDiagnosticText(d.reason)}`,
      `时间（UTC）：${new Date(d.occurredAt).toISOString()} · 阶段：${d.phase} · 范围：${d.scope}`,
      d.timeoutSeconds ? `超时预算：${d.timeoutSeconds} 秒` : '',
      `恢复状态：${safeDiagnosticText(d.recoveryState)}`,
      d.nextRetryAt
        ? `${current && d.nextRetryAt > now ? '预计下次重试（UTC）' : '历史重试时间（UTC）'}：${new Date(d.nextRetryAt).toISOString()}`
        : '',
      `来源：${d.source}${d.sourceDetail ? ` (${safeDiagnosticText(d.sourceDetail)})` : ''}`,
    ].filter(Boolean).join('\n'),
  }
}
export function taskDiagnosticSummary(task, observation, now = Date.now()) {
  const business = businessDiagnostic(task, observation, now)
  if (business) return business.summary
  const runtime = runtimeDiagnostic(task, observation, now)
  if (observation?.error) return `${runtime.status}：${safeDiagnosticText(observation.error)}`
  const dispatch = regularDispatchState(task, observation, now)
  if (runtime.status === '进程运行中' && dispatch?.submissionReason) return `派发受限：${safeDiagnosticText(dispatch.submissionReason)}`
  if (['not_running', 'session_absent'].includes(observation?.state)) return '未记录到历史业务错误'
  return ''
}


// Original TaskOutcome decoding only. Never extract IDs/launch from free text.
// Null/undefined acknowledge an old void adapter but supply NO join/launch proof.
export function taskStartOutcome(value, target) {
  if (value == null) return null
  if (!value || typeof value !== 'object' || Array.isArray(value) || value.schemaVersion !== 1 ||
      value.command !== 'start' || value.task !== target.name || typeof value.ok !== 'boolean') {
    throw new Error('启动回执格式/任务名称无效；未认定成功')
  }
  const matchedHost = value.remote === target.remote || (value.ok === false &&
    value.requestSatisfied === false && value.remote === (target.actualRemote ?? target.remote))
  const identityMatches = value.taskId === target.taskId && matchedHost
  if ((value.taskId !== undefined && value.taskId !== target.taskId) ||
      (value.remote !== undefined && !matchedHost) ||
      ((value.ok || value.consumerRunning === true) && !identityMatches)) {
    throw new Error('启动回执身份/执行端不符；未认定成功或消费者归属')
  }
  // Refusal before configuration comparison may omit that comparison. It is
  // still a failure, never a positive consumer/launch attribution.
  if (value.ok === false && value.outcome === 'refused' && value.consumerRunning !== true &&
      value.startedNew === false && value.configApplied === false && value.requestSatisfied === false) return value
  if (value.outcome !== undefined) {
    if (!['started', 'already_running', 'refused'].includes(value.outcome) ||
        typeof value.startedNew !== 'boolean' || typeof value.configApplied !== 'boolean' ||
        typeof value.requestSatisfied !== 'boolean' ||
        !['equal', 'different', 'unverified', 'not_requested', 'not_compared'].includes(value.configComparison)) {
      throw new Error('启动结构化回执字段无效；未认定成功')
    }
    if (value.ok && (!value.requestSatisfied || value.outcome === 'refused')) throw new Error('启动回执成功/意图结果矛盾')
    if (value.outcome === 'already_running' &&
        (value.startedNew || value.configApplied || value.consumerRunning !== true || !identityMatches ||
         (value.ok && !['equal', 'not_requested', 'not_compared'].includes(value.configComparison)))) {
      throw new Error('已运行回执矛盾；未认定配置应用或消费者归属')
    }
    if (value.outcome === 'started' && value.ok && !value.startedNew) throw new Error('启动回执未确认新启动')
  }
  return value
}
export function taskStartFailure(error, target) {
  let value = error
  if (typeof value === 'string') {
    try { value = JSON.parse(value) } catch { return null }
  }
  try {
    const result = taskStartOutcome(value, target)
    return result?.ok === false ? result : null
  } catch { return null }
}


// Missing/null are a real absence expectation; other types are not absence.
export function taskLaunchValue(task) {
  if (!Object.hasOwn(task ?? {}, 'launchAttemptId') || task.launchAttemptId === null) return null
  return typeof task.launchAttemptId === 'string' && task.launchAttemptId.trim() ? task.launchAttemptId : undefined
}
export function taskLaunchMatches(task, expected) {
  if (expected?.expectedLaunchAbsent === true && expected.expectedLaunchAttemptId != null) return false
  if (expected?.expectedLaunchAbsent === true) return taskLaunchValue(task) === null
  if (expected?.expectedLaunchAttemptId != null) return typeof expected.expectedLaunchAttemptId === 'string' &&
    !!expected.expectedLaunchAttemptId.trim() && taskLaunchValue(task) === expected.expectedLaunchAttemptId
  return true // old direct caller: omission is NOT must-be-absent
}
export function taskStartJoinEvidence(value, binding) {
  const outcome = taskStartOutcome(value, binding)
  if (!outcome || outcome.operationSettled !== true || !['started', 'already_running', 'refused'].includes(outcome.outcome) ||
      outcome.taskId !== binding.taskId || outcome.task !== binding.name ||
      typeof outcome.remote !== 'boolean' || outcome.taskType !== binding.taskType || outcome.authProfile !== binding.authProfile ||
      !Object.hasOwn(outcome, 'launchAttemptId') || taskLaunchValue(outcome) === undefined) {
    throw new Error('原启动缺少已收敛的精确身份/launch回执；本次暂停未发送')
  }
  return { taskId: outcome.taskId, name: outcome.task, isRemote: outcome.remote,
    taskType: outcome.taskType, authProfile: outcome.authProfile, launchAttemptId: outcome.launchAttemptId }
}
export function taskMatchesJoinEvidence(task, evidence) {
  return !!task && task.status !== 'deactive' && !taskMutationIssue(task) &&
    taskRuntimeTarget(task).taskId === evidence.taskId && task.name === evidence.name &&
    (task.taskType ?? 'regular') === evidence.taskType && (task.auth_profile ?? 'user1') === evidence.authProfile &&
    (task.isRemote === true) === evidence.isRemote && taskLaunchValue(task) === evidence.launchAttemptId
}

export function taskMaxConcurrent(task) {
  const kind = task?.taskType ?? 'regular'
  if (kind !== 'regular' && kind !== 'super') return null
  if (Number.isSafeInteger(task?.maxConcurrent) && task.maxConcurrent > 0) return task.maxConcurrent
  if (Number.isSafeInteger(task?.max_concurrent) && task.max_concurrent > 0) return task.max_concurrent
  for (const key of ['startConfig', 'mission_config', 'config']) {
    let raw = task?.[key]
    if (typeof raw === 'string') {
      try { raw = JSON.parse(raw) } catch { raw = null }
    }
    const n = raw?.max_concurrent
    if (Number.isSafeInteger(n) && n > 0) return n
  }
  return null
}

function formatConcurrencyBucket(values) {
  const total = values.reduce((sum, n) => sum + n, 0)
  const expression = values.length === 0 ? '0' : values.length === 1 ? String(total) : `${values.join('+')}=${total}`
  return { values, total, expression }
}

export function summarizeTaskConcurrency(tasks = []) {
  const regular = []
  const superTasks = []
  for (const task of tasks || []) {
    if (task?.status !== 'running') continue
    const n = taskMaxConcurrent(task)
    if (n === null) continue
    const kind = task?.taskType ?? 'regular'
    if (kind === 'regular') regular.push(n)
    else if (kind === 'super') superTasks.push(n)
  }
  const regBucket = formatConcurrencyBucket(regular)
  const supBucket = formatConcurrencyBucket(superTasks)
  return {
    regular: regBucket,
    super: supBucket,
    total: regBucket.total + supBucket.total,
  }
}
