<template>
  <section class="task-details" aria-label="任务详情">
    <p v-if="!task" class="detail-muted">未找到该任务的活动记录（可能已归档、移除或尚未加载）。</p>
    <template v-else>
      <div class="detail-section">
        <div class="section-title">基本信息</div>
        <div>任务名：{{ task.name }}</div>
        <div>任务 ID：{{ taskId }}</div>
        <div>类型：{{ task.taskType || 'regular' }} · 执行位置：{{ task.isRemote === true ? '远程' : '本地' }} · 账号：{{ task.auth_profile || 'user1' }}</div>
        <div>控制来源：{{ taskControlLabel(task) }}</div>
        <div v-if="task.status === 'deactive'" class="detail-warn">此任务已归档</div>
      </div>

      <div class="detail-section">
        <div class="section-title">运行状态</div>
        <div>控制状态：{{ task.status }}</div>
        <div v-if="runtime || stopOperation">当前观察：{{ regularDisplayStatus(task, runtime, taskStopDisplayStatus(task, stopOperation)) }}</div>
        <div v-if="observationTime">观察时间（UTC）：{{ observationTime }}</div>
        <p v-if="diagnostic" style="white-space: pre-line; margin: 6px 0 0">{{ diagnostic }}</p>
      </div>

      <div class="detail-section">
        <div class="section-title">进度统计</div>
        <div>成功 {{ count('success') }} / 错误 {{ count('error') }} / 总计 {{ count('total') }}</div>
        <div v-if="progress?.stale" class="detail-warn">{{ progress.lastError ? `同步异常：${progress.lastError}` : '进度加载中…' }}</div>
      </div>

      <div class="detail-section">
        <div class="section-title">查看结果</div>
        <div>分页结果命令：<code>taskctl results --name {{ task.name }} --limit 20</code></div>
        <div style="margin-top: 6px">
          <a href="/data" @click.prevent="$emit('browseAlphaLibrary')">前往数据页浏览 Alpha 库</a>
        </div>
      </div>
    </template>
  </section>
</template>

<script setup>
import { computed } from 'vue';
import { taskControlLabel, regularDisplayStatus, taskDiagnosticDetails } from '../../utils/taskDiagnostics.js';
import { taskStopDisplayStatus } from '../../stores/taskStore.js';

const props = defineProps({ taskId: String, task: Object, progress: Object, runtime: Object, stopOperation: Object });
defineEmits(['browseAlphaLibrary']);
const diagnostic = computed(() => props.task ? taskDiagnosticDetails(props.task, props.runtime, props.stopOperation,
  taskStopDisplayStatus(props.task, props.stopOperation), Date.now()) : '');
const observationTime = computed(() => Number.isSafeInteger(props.runtime?.observedAt) && props.runtime.observedAt > 0 && props.runtime.observedAt <= 8640000000000000
  ? new Date(props.runtime.observedAt).toISOString() : '');
const count = (key) => {
  if (!props.progress || (props.progress.stale && props.progress.updated_at == null)) return '—';
  return Number.isSafeInteger(props.progress[key]) && props.progress[key] >= 0 ? props.progress[key] : '—';
};
</script>

<style scoped>
.task-details {
  font-size: 13px;
  line-height: 1.6;
}
.detail-section + .detail-section {
  margin-top: 12px;
  padding-top: 12px;
  border-top: 1px solid #eee;
}
.section-title {
  font-weight: 600;
  margin-bottom: 4px;
  color: #333;
}
.detail-warn {
  color: #d97706;
  margin-top: 2px;
}
.detail-muted {
  color: #666;
}
</style>
