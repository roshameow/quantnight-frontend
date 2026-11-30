<template>
  <n-modal
    v-model:show="showModal"
    preset="dialog"
    title="添加 Priority 精炼任务"
    :style="{ width: '700px' }"
  >
    <n-form label-placement="top">
      <n-form-item label="任务名称（可自定义）">
        <n-input v-model:value="form.taskName" placeholder="pipeline__priority" />
      </n-form-item>
      <n-form-item label="Auth Profile">
        <n-input v-model:value="form.authProfile" placeholder="user1" />
      </n-form-item>
      <n-form-item label="运行位置">
        <n-switch v-model:value="form.isRemote">
          <template #checked>远程</template>
          <template #unchecked>本地</template>
        </n-switch>
      </n-form-item>
      <n-p depth="3">
        使用内置 pipeline 模板自动精炼活跃普通任务中的达标 Alpha，启动后按配置持续运行。
      </n-p>
      <n-form-item label="配置 JSON">
        <n-input type="textarea" v-model:value="form.configText" :autosize="{ minRows: 10, maxRows: 24 }" />
      </n-form-item>
      <details class="config-help">
        <summary style="cursor: pointer">配置参数说明</summary>
        <div style="white-space: pre-line; margin-top: 6px; line-height: 1.6; color: #666; font-size: 12px">{{ PRIORITY_CONFIG_HINT }}</div>
      </details>
    </n-form>
    <template #action>
      <n-button @click="showModal = false">取消</n-button>
      <n-button type="primary" @click="handleSubmit">创建任务</n-button>
    </template>
  </n-modal>
</template>

<script setup>
import { ref, watch } from "vue";
import { useMessage } from "naive-ui";
import { priorityDefaultConfig, priorityTaskPayload, PRIORITY_CONFIG_HINT } from "@/utils/taskConfig";

const props = defineProps({ show: Boolean });
const emit = defineEmits(["update:show", "add-priority-task"]);
const showModal = ref(props.show);
const form = ref({
  taskName: "pipeline__priority",
  authProfile: "user1",
  isRemote: true,
  configText: JSON.stringify(priorityDefaultConfig(), null, 2),
});
const message = useMessage();
watch(() => props.show, (value) => (showModal.value = value));
watch(showModal, (value) => emit("update:show", value));

const handleSubmit = () => {
  try {
    const task = priorityTaskPayload(form.value.taskName, form.value.authProfile, form.value.configText, form.value.isRemote);
    emit("add-priority-task", task);
    // Parent reports persistence success/failure after awaiting the command.
    showModal.value = false;
  } catch (error) {
    message.error("配置无效: " + error.message);
  }
};
</script>
