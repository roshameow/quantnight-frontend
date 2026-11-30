<template>
  <n-card
    embedded
    size="small"
    :segmented="true"
    class="task-card priority-task"
    style="margin: auto"
  >
    <template #header>
      <div class="card-header">
        <div class="progress-background" :style="progressBarStyle" />
        <div class="header-content">
          <span class="task-name">{{ task.name }}</span>
          <n-tag class="runtime-badge" :type="getStatusType(displayStatus)" size="small" round>
            {{ displayStatus }}
          </n-tag>
        </div>
      </div>
    </template>

    <details v-if="taskRuntimeStatus || diagnosticDetails" class="operation-diagnostics" style="font-size: 12px; margin-bottom: 4px">
      <summary style="cursor: pointer">诊断详情</summary>
      <div class="diagnostic-body">
        <div v-if="taskRuntimeStatus">进程检查：{{ consumerStatus }}</div>
        <div v-if="diagnosticDetails" style="white-space: pre-line; overflow-wrap: anywhere">{{ diagnosticDetails }}</div>
      </div>
    </details>
    <div v-if="displayProgress" style="margin-bottom: 4px">
      <div style="font-size: 12px; margin-bottom: 2px">
        <n-text type="success" title="成功">
          ✓ {{ displayProgress.success }}
        </n-text>
        &nbsp;|&nbsp;
        <n-text type="error" title="失败">
          ✗ {{ displayProgress.error }}
        </n-text>
        &nbsp;|&nbsp;
        <n-text depth="3" :title="roundEnabled || runtime ? '已保留计划总数' : '总计'">
          Σ {{ displayProgress.total }}
        </n-text>
      </div>
    </div>
    <div v-else style="font-size: 12px; margin-bottom: 4px">
      <n-text depth="3">暂无统计数据</n-text>
    </div>
    <div v-if="progressError" style="font-size: 12px; margin-bottom: 4px">
      <n-text type="warning">同步异常：{{ progressError }}</n-text>
      <n-text v-if="displayProgress" depth="3">（沿用上次统计）</n-text>
    </div>
    <div v-else-if="progressStale && !displayProgress" style="font-size: 12px; margin-bottom: 4px">
      <n-text depth="3">进度加载中…</n-text>
    </div>
    <div v-if="(stopStatus || hasProcessDiagnostic) && (roundEnabled || runtime)" class="card-line">
      研究状态：{{ researchStatus }}
    </div>
    <div v-else-if="(roundEnabled || runtime) && !runtime?.status && !runtime?.stage && !progressError" class="card-line">
      <n-text depth="3">尚未获取 Root 池状态</n-text>
    </div>
    <div v-if="roundEnabled || runtime" style="font-size: 12px; margin-top: 4px">
      <template v-if="!legacyRuntime">
        <div class="source-group">
          <div>Roots {{ runtime?.root_count ?? '—' }}</div>
          <div class="source-stages">
            R0 {{ runtime?.stage_distribution ? (runtime.stage_distribution['0'] ?? 0) : '—' }} /
            R1 {{ runtime?.stage_distribution ? (runtime.stage_distribution['1'] ?? 0) : '—' }} /
            R2 {{ runtime?.stage_distribution ? (runtime.stage_distribution['2'] ?? 0) : '—' }} /
            R3 {{ runtime?.stage_distribution ? (runtime.stage_distribution['3'] ?? 0) : '—' }}<template v-if="runtime && (runtime.completed != null || runtime.blocked != null)"> · 完成 {{ runtime.completed ?? 0 }} / 阻塞 {{ runtime.blocked ?? 0 }}</template>
          </div>
        </div>
        <details v-if="orderedSourceGroups.length" class="more-sources">
          <summary>来源分布（{{ orderedSourceGroups.length }} 个）</summary>
          <div class="more-sources-body">
            <div v-for="group in orderedSourceGroups" :key="group.key" class="source-group">
              <div>{{ group.source_task }}<template v-if="group.distinguishHost">（{{ group.source_remote ? '远程' : '本地' }}）</template> · Roots {{ group.root_count ?? '—' }}</div>
              <div class="source-stages">
                R0 {{ group.stage_distribution ? (group.stage_distribution['0'] ?? 0) : '—' }} /
                R1 {{ group.stage_distribution ? (group.stage_distribution['1'] ?? 0) : '—' }} /
                R2 {{ group.stage_distribution ? (group.stage_distribution['2'] ?? 0) : '—' }} /
                R3 {{ group.stage_distribution ? (group.stage_distribution['3'] ?? 0) : '—' }}
              </div>
            </div>
          </div>
        </details>
        <div v-else class="card-line">来源：{{ sourceNames }}</div>
        <div v-if="sourceGroupsUnconfirmed" class="card-line"><n-text type="warning">来源分组待刷新</n-text></div>
      </template>
      <template v-else>
        <n-text type="warning">旧版记录（只读）</n-text>
        <div class="card-line">来源：{{ sourceNames }}</div>
      </template>
      <div v-if="runtimeWarning" class="card-line"><n-text type="warning">{{ runtimeWarning }}</n-text></div>
      <div v-if="runtime?.data_source === 'own_task_fallback'" class="card-line"><n-text type="warning">当前仅显示旧集合数据</n-text></div>
      <div v-if="runtime?.reason === 'source_consumer_upgrade_required' && runtimeWarning !== formatPriorityReason('source_consumer_upgrade_required')" class="card-line"><n-text type="warning">
        {{ formatPriorityReason('source_consumer_upgrade_required') }}
      </n-text></div>
      <details v-if="hasDetailsContent" class="runtime-details">
        <summary>更多详情</summary>
        <div class="details-body">
          <div v-if="hasPoolMetrics" class="detail-section">
            <div v-if="runtime?.stage_distribution || runtime?.waiting_feedback != null || runtime?.waiting_slots != null">
              待规划 {{ runtime?.stage_distribution?.['0'] ?? 0 }} · 待反馈 {{ runtime?.waiting_feedback ?? 0 }} · 待槽位 {{ runtime?.waiting_slots ?? 0 }}
            </div>
            <div v-if="runtime?.completed != null || runtime?.blocked != null">
              已完成 {{ runtime?.completed ?? 0 }} · 阻塞 {{ runtime?.blocked ?? 0 }}
            </div>
            <div v-if="runtime?.unresolved != null">待完成项：{{ runtime.unresolved }}</div>
          </div>
          <div v-if="sourceHosts.length || roundBudgetText || formattedFilterParams || runtime?.reason" class="detail-section">
            <div v-for="group in sourceHosts" :key="'host:' + group.key">
              来源主机：{{ group.source_task }}（{{ group.source_remote ? '远程' : '本地' }}）
            </div>
            <div v-if="roundBudgetText">{{ roundBudgetText }}</div>
            <div v-if="formattedFilterParams">筛选条件：{{ formattedFilterParams }}</div>
            <div v-if="runtime?.reason">状态原因：{{ formatPriorityReason(runtime.reason) }}</div>
          </div>
        </div>
      </details>
    </div>

    <div v-if="taskMutationIssue(task)" style="font-size: 12px; margin: 4px 0"><n-text type="warning">{{ taskMutationIssue(task) }}</n-text></div>
    <n-space align="center" style="margin-top: 6px">
      <n-switch
        :value="task.isRemote"
        :disabled="!!taskMutationIssue(task)"
        @update:value="(val) => $emit('update:isRemote', val)"
        :checked-value="true"
        :unchecked-value="false"
      >
        <template #checked>远程</template>
        <template #unchecked>本地</template>
      </n-switch>
      <n-tag v-if="task.auth_profile" size="small" :bordered="false" type="info" style="background-color: #e3f2fd; color: #1976d2;">
        {{ task.auth_profile }}
      </n-tag>
      <n-tag v-else size="small" :bordered="false" type="info" style="background-color: #e3f2fd; color: #1976d2;">
        user1
      </n-tag>
      <n-tag size="small" :bordered="false" type="warning" :title="PRIORITY_SCHEDULING_HINT">
        优先级 {{ priorityConfig?.priority ?? 1 }}
      </n-tag>
    </n-space>
    <n-space style="margin-top: 10px" justify="center">
      <n-button size="small" @click="$emit('view')">详情</n-button>
      <n-button size="small" type="success" :disabled="!!taskMutationIssue(task)" @click="$emit('start')">
        <template #icon>>></template>启动
      </n-button>
      <n-button size="small" :disabled="!!taskMutationIssue(task)" @click="$emit('update')">
        <template #icon>↻</template>更新
      </n-button>
      <n-button size="small" type="warning" :disabled="!!taskMutationIssue(task)" @click="$emit('pause')">
        <template #icon>■</template>停止
      </n-button>
      <n-button size="small" type="error" :disabled="!!taskMutationIssue(task) || operationBusy" @click="$emit('delete')">
        <template #icon>x</template>删除
      </n-button>
    </n-space>
  </n-card>
</template>

<script>
// Pure event boundary; a different task/source/campaign cannot reuse statistics.
export function acceptPriorityRuntime(event, task, previous) {
  const id = typeof task?._id === 'object' ? task._id?.$oid : task?._id;
  return event?.collection === task?.name && event.task_id === id &&
    event.is_remote === (task.isRemote === true) &&
    Number.isSafeInteger(event.updated_at) && event.updated_at >= 0 &&
    (!Number.isSafeInteger(previous?.updated_at) || event.updated_at >= previous.updated_at);
}

export function mergePriorityRuntime(event, previous) {
  const sameIdentity = previous?.task_id === event.task_id && previous?.is_remote === event.is_remote;
  // A metadata transport failure doesn't establish a new campaign. Keep the
  // last confirmed campaign/stage/counts visibly stale until a successful read.
  const incoming = sameIdentity && event.reason !== 'root_pool_not_registered' &&
    event.last_error && !event.campaign_id && !event.pool_id
    ? { ...previous, ...event, campaign_id: previous.campaign_id, pool_id: previous.pool_id,
        mode: previous.mode, stage_distribution: previous.stage_distribution, root_count: previous.root_count,
        waiting_feedback: previous.waiting_feedback, waiting_slots: previous.waiting_slots,
        completed: previous.completed, blocked: previous.blocked, source_tasks: previous.source_tasks,
        source_summaries: previous.source_summaries,
        stage: previous.stage, status: previous.status, reason: previous.reason,
        current_round: previous.current_round, max_rounds: previous.max_rounds,
        max_per_round: previous.max_per_round, unresolved: previous.unresolved }
    : event;
  const same = sameIdentity && previous?.pool_id === incoming.pool_id &&
    previous?.campaign_id === incoming.campaign_id && previous?.mode === incoming.mode;
  const counts = incoming.stats_confirmed ? incoming.counts : (same ? previous?.counts : null);
  const unresolved = incoming.stats_confirmed ? incoming.unresolved : (same ? previous?.unresolved : null);
  return { ...incoming, counts: counts ?? null, unresolved: unresolved ?? null };
}

// Groups belong to source task + logical source target, not the Priority host.
// Old single-source metadata can use the aggregate; never copy it to multiple sources.
export function prioritySourceGroups(runtime, configuredSources, activeTaskNames = null) {
  const names = [...new Set(runtime?.source_tasks?.length ? runtime.source_tasks
    : (Array.isArray(configuredSources) ? configuredSources : []))];
  const summaries = runtime?.source_summaries;
  const activeSet = Array.isArray(activeTaskNames) ? new Set(activeTaskNames) : null;
  let groups = Array.isArray(summaries) ? summaries.map(group => ({ ...group })) : [];
  if (!groups.length) {
    const singleFallback = names.length === 1 && summaries == null;
    const emptyPool = Array.isArray(summaries) && runtime?.root_count === 0;
    groups = names.map(source_task => ({ key: source_task, source_task, source_remote: null,
      root_count: emptyPool ? 0 : singleFallback ? runtime?.root_count : null,
      stage_distribution: emptyPool ? { '0': 0, '1': 0, '2': 0, '3': 0 }
        : singleFallback ? runtime?.stage_distribution : null }));
  } else {
    for (const source_task of names) {
      if (!groups.some(group => group.source_task === source_task)) {
        groups.push({ source_task, source_remote: null, root_count: null, stage_distribution: null });
      }
    }
  }
  if (activeSet) {
    groups = groups.filter(group => activeSet.has(group.source_task));
  }
  return groups.map(group => ({ ...group, key: JSON.stringify([group.source_task, group.source_remote]),
    distinguishHost: groups.filter(other => other.source_task === group.source_task).length > 1 }));
}

const PRIORITY_REASON_LABELS = {
  awaiting_consumer: '等待来源任务消费',
  no_eligible_source_results: '暂无符合条件的来源结果',
  no_eligible_real_source_results: '暂无符合条件的来源结果',
  root_pool_not_registered: '尚未初始化 Root 池',
  feedback_incomplete_or_wait_timeout: '来源反馈超时或未完整返回',
  source_consumer_upgrade_required: '来源任务需升级至 protocol3 消费者',
  round_limit_reached: '已达阶段上限',
  root_stage_limit_reached: '已达阶段上限',
  no_improvement: '本轮无更优结果',
  no_new_legal_variants: '无新的合法变体',
  campaign_outcome_unknown: '阶段结果未确认',
};

export function formatFilterParams(params) {
  if (!params || typeof params !== 'object' || Array.isArray(params)) return '';
  const parts = [];
  for (const [key, value] of Object.entries(params)) {
    if (value == null || value === '') continue;
    if (key === 'sharpe_th') parts.push(`Sharpe ≥ ${value}`);
    else if (key === 'fitness_th') parts.push(`Fitness ≥ ${value}`);
    else if (key === 'usage') parts.push(String(value));
    else parts.push(`${key}=${typeof value === 'object' ? JSON.stringify(value) : value}`);
  }
  return parts.join(' · ');
}

export function formatPriorityReason(reason) {
  if (!reason) return '';
  return PRIORITY_REASON_LABELS[reason] || String(reason);
}

export function priorityDisplayStatus(runtime, roundEnabled, controlStatus, stopStatus) {
  // Research events cannot confirm process exit or replace an operation result.
  if (stopStatus) return stopStatus === 'stopping' ? '停止中' : stopStatus;
  if (controlStatus === 'paused') return 'paused';
  const status = runtime?.status || runtime?.stage || (roundEnabled ? 'waiting' : controlStatus);
  if (status === 'paused') return '研究已暂停';
  if (runtime && ['completed', 'done', 'success'].includes(status) &&
      (!runtime.counts || runtime.unresolved !== 0)) return 'waiting';
  return String(status).toLowerCase() === 'unknown' ? '研究状态未知' : status;
}

// unresolved includes ordinary pending/processing and cannot identify UNKNOWN.
// Only explicit abnormal metadata is promoted out of the collapsed details.
export function priorityRuntimeWarning(runtime) {
  const status = String(runtime?.status || runtime?.stage || '').toLowerCase();
  const abnormal = ['blocked', 'error', 'failed', 'unknown'].includes(status) || runtime?.blocked > 0;
  const routineReasons = ['awaiting_consumer', 'no_eligible_source_results', 'no_eligible_real_source_results',
    'round_limit_reached', 'root_stage_limit_reached', 'no_eligible_successful_feedback',
    'no_improvement', 'no_new_legal_variants'];
  if (runtime?.reason && (abnormal || !routineReasons.includes(runtime.reason))) return formatPriorityReason(runtime.reason);
  if (status === 'unknown') return runtime?.last_error || '研究状态未知，请刷新状态';
  if (runtime?.blocked > 0) return `有 ${runtime.blocked} 个 Root 阻塞，请检查来源反馈`;
  return null;
}

export function priorityStatusType(status) {
  if (['completed', 'done', 'success'].includes(status)) return 'success';
  if (/失败|超时|不匹配|无效|异常/.test(status) || ['error', 'failed'].includes(status)) return 'error';
  if (['stopping', '停止中', '停止核验中断', '研究已暂停', 'blocked', 'waiting', 'waiting_feedback', 'waiting_slots', 'dispatching', 'running', 'initializing', 'idle', 'active'].includes(status)) return 'warning';
  return 'default';
}
</script>

<script setup>
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { listen } from '@tauri-apps/api/event';
import { invoke } from '@tauri-apps/api/core';
import { PRIORITY_SCHEDULING_HINT } from '../../utils/taskConfig.js';
import { taskMutationIssue, RUNTIME_MAX_AGE, regularDisplayStatus, taskDiagnosticDetails, nextRuntimeExpiry } from '../../utils/taskDiagnostics.js';
import { taskStopDisplayStatus } from '../../stores/taskStore.js';

const props = defineProps({
  task: {
    type: Object,
    required: true,
  },
  taskRuntimeStatus: {
    type: Object,
    default: null,
  },
  progress: {
    type: Object,
    default: () => ({}),
  },
  operationBusy: Boolean,
  stopOperation: {
    type: Object,
    default: null,
  },
  activeTaskNames: {
    type: Array,
    default: null,
  },
});

defineEmits(['view', 'update:isRemote', 'start', 'update', 'pause', 'delete']);

const runtime = ref(null);
watch(() => JSON.stringify([typeof props.task._id === 'object' ? props.task._id?.$oid : props.task._id,
  props.task.name, props.task.isRemote === true]), () => { runtime.value = null; });
// Cached metadata makes remounts truthful before the next background snapshot.
watch(() => props.progress?.priority_campaign, (payload) => {
  if (payload && acceptPriorityRuntime(payload, props.task, runtime.value)) {
    runtime.value = mergePriorityRuntime(payload, runtime.value);
  }
}, { immediate: true });
const legacyRuntime = computed(() => runtime.value?.mode === 'legacy' || (!runtime.value?.pool_id && !!runtime.value?.campaign_id));
const sourceNames = computed(() => {
  const names = runtime.value?.source_tasks?.length ? runtime.value.source_tasks : priorityConfig.value?.source_tasks;
  if (!Array.isArray(names) || !names.length) return '自动跟踪活跃任务';
  const activeSet = Array.isArray(props.activeTaskNames) ? new Set(props.activeTaskNames) : null;
  const filtered = activeSet ? names.filter(name => activeSet.has(name)) : names;
  return filtered.length ? filtered.join(', ') : '自动跟踪活跃任务';
});
const sourceGroups = computed(() =>
  prioritySourceGroups(runtime.value, priorityConfig.value?.source_tasks, props.activeTaskNames)
);
const hasInFlightRoots = (group) => {
  const dist = group?.stage_distribution;
  if (!dist) return false;
  return ['0', '1', '2', '3'].some((stage) => (dist[stage] ?? 0) > 0);
};
const orderedSourceGroups = computed(() => {
  const rank = (group) => (hasInFlightRoots(group) ? 0 : group.root_count != null ? 1 : 2);
  return [...sourceGroups.value].sort((a, b) => rank(a) - rank(b));
});
const sourceGroupsUnconfirmed = computed(() => sourceGroups.value.length > 0 &&
  sourceGroups.value.some(group => group.root_count == null));
const runtimeWarning = computed(() => priorityRuntimeWarning(runtime.value));
const roundEnabled = computed(() => priorityConfig.value?.rounds?.enabled === true);
const formattedFilterParams = computed(() => formatFilterParams(priorityConfig.value?.filter_params));
const roundBudgetText = computed(() => {
  if (!roundEnabled.value && !runtime.value?.max_rounds) return '';
  const maxRounds = runtime.value?.max_rounds ?? priorityConfig.value?.rounds?.max_rounds ?? 3;
  const maxPerRound = runtime.value?.max_per_round ?? priorityConfig.value?.rounds?.max_simulations_per_round ?? 60;
  return `每 Root 上限：${maxRounds} 轮 × ${maxPerRound} 次/轮（累计 ${maxRounds * maxPerRound}）`;
});
const hasPoolMetrics = computed(() => !legacyRuntime.value && !!(runtime.value && (
  runtime.value.root_count != null || runtime.value.stage_distribution ||
  runtime.value.waiting_feedback != null || runtime.value.waiting_slots != null ||
  runtime.value.completed != null || runtime.value.blocked != null || runtime.value.unresolved != null
)));
const sourceHosts = computed(() => sourceGroups.value.filter(g => typeof g.source_remote === 'boolean'));
const hasDetailsContent = computed(() =>
  hasPoolMetrics.value || sourceHosts.value.length > 0 || Boolean(roundBudgetText.value) ||
  Boolean(formattedFilterParams.value) || Boolean(runtime.value?.reason));
const displayProgress = computed(() => {
  if (roundEnabled.value || runtime.value) return runtime.value?.counts ?? null;
  const p = props.progress;
  return p && (!p.stale || p.total > 0) ? p : null;
});
const progressStale = computed(() => props.progress?.stale || runtime.value?.stale || !displayProgress.value);
const progressError = computed(() => runtime.value?.last_error || props.progress?.lastError);
const stopStatus = computed(() => taskStopDisplayStatus(props.task, props.stopOperation));
const runtimeNow = ref(Date.now());
let expiryTimer;
const refreshRuntimeExpiry = () => {
  clearTimeout(expiryTimer);
  runtimeNow.value = Date.now();
  if (disposed || !props.taskRuntimeStatus) return;
  const remaining = nextRuntimeExpiry(props.task, props.taskRuntimeStatus, runtimeNow.value) - runtimeNow.value;
  if (remaining > 0 && remaining <= RUNTIME_MAX_AGE) expiryTimer = setTimeout(refreshRuntimeExpiry, remaining);
};
const stopExpiryWatch = watch(() => props.taskRuntimeStatus, refreshRuntimeExpiry, { deep: true });
const consumerStatus = computed(() => regularDisplayStatus(props.task, props.taskRuntimeStatus, stopStatus.value, runtimeNow.value));
const diagnosticDetails = computed(() => taskDiagnosticDetails(props.task, props.taskRuntimeStatus, props.stopOperation, stopStatus.value, runtimeNow.value));
const researchStatus = computed(() => priorityDisplayStatus(runtime.value, roundEnabled.value, props.task.status));
// A research snapshot cannot mask the current operation's actual process check.
const hasProcessDiagnostic = computed(() => props.task.status === 'running' && props.taskRuntimeStatus &&
  typeof props.taskRuntimeStatus === 'object' &&
  (props.taskRuntimeStatus.state !== 'running' || /检查/.test(consumerStatus.value)));
const displayStatus = computed(() => stopStatus.value || hasProcessDiagnostic.value ? consumerStatus.value
  : (roundEnabled.value || runtime.value) ? researchStatus.value : consumerStatus.value);
const displayRuntimeStatus = computed(() => displayStatus.value);

let disposed = false;
let unlisten;
onMounted(async () => {
  refreshRuntimeExpiry();
  try {
    const cleanup = await listen('task-priority-runtime-update', ({ payload }) => {
      if (!disposed && acceptPriorityRuntime(payload, props.task, {
        updated_at: Math.max(runtime.value?.updated_at ?? 0, props.progress?.updated_at ?? 0),
      })) {
        runtime.value = mergePriorityRuntime(payload, runtime.value);
      }
    });
    if (disposed) { cleanup(); return; }
    unlisten = cleanup;
    // A card mounted after the global snapshot needs its own metadata refresh.
    await invoke('refresh_task_progress');
  } catch (error) {
    if (!disposed) runtime.value = { ...runtime.value, stale: true, last_error: `Root池状态加载失败：${String(error)}` };
  }
});
onUnmounted(() => { disposed = true; clearTimeout(expiryTimer); stopExpiryWatch(); unlisten?.(); });

const progressBarStyle = computed(() => {
  const p = displayProgress.value || {};
  const success = typeof p.success === "number" ? p.success : 0;
  const error = typeof p.error === "number" ? p.error : 0;
  const total = typeof p.total === "number" && p.total > 0 ? p.total : 1;

  const greenPercent = (success / total) * 100;
  const redPercent = (error / total) * 100;

  const mainColor = "#ffb74d"; // Orange for priority success
  const errorColor = "#ff5252"; // Red for error
  const bgColor = "#fffaf2"; // Light orange background

  const layers = [];
  const sizes = [];
  const positions = [];

  layers.push(`linear-gradient(to right, ${mainColor}, ${mainColor})`);
  sizes.push(`${greenPercent}% 100%`);
  positions.push(`left top`);

  layers.push(`linear-gradient(to right, ${errorColor}, ${errorColor})`);
  sizes.push(`${redPercent}% 100%`);
  positions.push(`${greenPercent}% 0`);

  return {
    position: "absolute",
    top: "0",
    left: "0",
    height: "100%",
    width: "100%",
    zIndex: 0,
    borderRadius: "10px 10px 0 0",
    overflow: "hidden",
    pointerEvents: "none",
    backgroundColor: bgColor,
    backgroundImage: layers.join(", "),
    backgroundSize: sizes.join(", "),
    backgroundPosition: positions.join(", "),
    backgroundRepeat: "no-repeat",
  };
});

// Helper function to safely get nested properties
function getNested(obj, pathArray) {
  return pathArray.reduce(
    (acc, key) => (acc && acc[key] != null ? acc[key] : undefined),
    obj
  );
}

const priorityConfig = computed(() => {
  const cfg = getNested(props.task, ["mission_config"]) ?? getNested(props.task, ["startConfig"]) ?? getNested(props.task, ["config"]);
  try { return typeof cfg === 'string' ? JSON.parse(cfg) : cfg; } catch { return null; }
});

const getStatusType = priorityStatusType;
</script>

<style scoped>
.card-line {
  margin-top: 3px;
  line-height: 1.45;
  overflow-wrap: anywhere;
}
.source-group {
  margin-top: 4px;
  line-height: 1.45;
  overflow-wrap: anywhere;
}
.source-stages {
  color: #666;
  font-size: 11.5px;
}
.more-sources {
  margin-top: 4px;
  color: #666;
}
.more-sources > summary {
  cursor: pointer;
}
.more-sources-body {
  margin-top: 4px;
  padding-left: 8px;
  border-left: 2px solid #f0e6d2;
  max-height: 220px;
  overflow-y: auto;
}
.diagnostic-body {
  margin-top: 4px;
  padding-left: 8px;
  border-left: 2px solid #f0c078;
  display: flex;
  flex-direction: column;
  gap: 4px;
  line-height: 1.5;
}
.runtime-details {
  margin-top: 6px;
  color: #666;
}
.runtime-details > summary {
  cursor: pointer;
}
.details-body {
  margin-top: 4px;
  padding-left: 8px;
  border-left: 2px solid #f0e6d2;
  line-height: 1.5;
}
.detail-section + .detail-section {
  margin-top: 6px;
  padding-top: 6px;
  border-top: 1px solid #f0e6d2;
}
.task-card {
  max-width: 300px;
  min-height: 180px;
  border-radius: 12px;
  box-shadow: 0 1px 6px rgba(0, 0, 0, 0.05);
  transition: all 0.2s ease;
}
.task-card:hover {
  box-shadow: 0 4px 24px rgba(0, 0, 0, 0.08);
  transform: translateY(-2px);
}
.task-card.priority-task {
  border: 2px solid #ff9800; /* 橙色边框 */
  box-shadow: 0 4px 12px rgba(255, 152, 0, 0.3); /* 橙色阴影 */
  background-color: #fffaf2; /* 浅橙背景 */
}
.card-header {
  position: relative;
  width: 100%;
  min-height: 40px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 12px;
  box-sizing: border-box;
  z-index: 1;
}
.progress-background {
  position: absolute;
  top: 0;
  left: 0;
  height: 100%;
  width: 100%;
  background-color: #f0f0f0;
  z-index: 0;
  border-radius: 10px 10px 0 0;
  pointer-events: none;
}
.header-content {
  position: relative;
  z-index: 1;
  display: flex;
  justify-content: space-between;
  width: 100%;
  padding: 0 12px;
  font-weight: bold;
  font-size: 14px;
  gap: 6px;
  align-items: center;
}
.runtime-badge {
  max-width: 72%;
  height: auto;
  min-height: 20px;
  padding-top: 2px;
  padding-bottom: 2px;
  flex-shrink: 0;
}
.runtime-badge :deep(.n-tag__content) {
  white-space: normal;
  overflow-wrap: anywhere;
  line-height: 1.35;
}
.task-name {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
</style>
