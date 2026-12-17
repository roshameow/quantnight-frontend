// Pure configuration helpers shared by the create/start/update dialogs.
// Keep validation aligned with refine_templates/pipeline.py and rounds.py.
export const PRIORITY_TEMPLATES = Object.freeze([
  "ablation", "turnover_adjust", "operator_transfer", "group_op_add", "event_op_add",
  "datafield_replacement", "change_settings", "fastexpr_to_python", "sign_flip", // legacy-only pure flip
]);
export const DEFAULT_PRIORITY_TEMPLATES = Object.freeze(PRIORITY_TEMPLATES.slice(0, 5));
export const DEFAULT_PRIORITY_ROUNDS = Object.freeze({
  enabled: true, max_rounds: 3, max_simulations_per_round: 60, promote_top_k: 5,
  exploration_fraction: 0.2, wait_timeout: 7200, poll_interval: 30,
});
export const DEFAULT_PRIORITY_FILTER_PARAMS = Object.freeze({
  sharpe_th: 1.2,
  fitness_th: 0.8,
  usage: "check",
  positive_only_regions: Object.freeze(["CHN"]),
  check_is_metrics: true,
  min_positions: 50,
  require_recent_sharpe: true,
  require_non_concentrated: false,
  sub_universe_ratio: 0.3,
  robust_universe_ratio: 0.7,
  asi_jpn_ratio: 0.4,
  investability_ratio: 0.7,
});
export const PRIORITY_SCHEDULING_HINT = '数值越大越优先；高阶段（R3→R2→R1）与已启动 Root 优先调度，不中断运行中的模拟';
export const PRIORITY_CONFIG_HINT = [
  '• 调度优先级：priority（默认 1，正数），数值越大越优先；按任务优先级、阶段 R3→R2→R1、已启动 Root 优先调度。',
  '• 准入筛选：filter_params 与 alpha_prune 共用同一套 IS 质量引擎（默认比入库宽）：positive_only_regions 默认 ["CHN"]（带符号正值准入、不翻转、不晋级负值，传 [] 关闭）；check_is_metrics 默认 true，含 min_positions(50)、require_recent_sharpe(true)、require_non_concentrated(false)、sub_universe_ratio(0.3)、robust_universe_ratio(0.7)、asi_jpn_ratio(0.4)、investability_ratio(0.7)（比例或持仓设 0 可单独关闭，另支持可选 min_margin / max_turnover）。',
  '• 分阶段预算：rounds.enabled 默认 true，每个 Root 最多 3 轮 × 每轮 60 次回测（累计 180 次）；每轮取前 5 名晋级（20% 探索）。',
  '• 精炼模板：refine_templates 默认 "auto"（启用 ablation、turnover_adjust、operator_transfer、group_op_add、event_op_add；每模板默认 10 条，max_variants_per_alpha 默认 40）。可选扩展：datafield_replacement、change_settings、fastexpr_to_python；sign_flip 仅用于旧版模式（rounds 关闭时）。支持数组或对象写法，例如 {"name":"event_op_add","enabled":true,"params":{"num_variants":6,"max_attempts":60},"max_variants":10}，[] 表示全部关闭。',
  '• 来源与主机：source_scope 默认 active（自动跟踪同账号活跃普通任务）；设置 source_tasks 可限定来源列表。Priority 运行主机可独立选本地/远程，来源任务按各自执行端运行（需支持 protocol3）。',
].join('\n');
const RESERVED_PARAMS = new Set(["response", "async_client", "client", "auth_profile", "task_name", "force", "ablation_only"]);

const clone = (value) => JSON.parse(JSON.stringify(value));
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

export function parseTaskConfig(value) {
  const config = typeof value === "string" ? JSON.parse(value) : value;
  if (!isObject(config)) throw new Error("配置必须是 JSON 对象（例如 {}）");
  return clone(config);
}

function positiveInt(value, name) {
  if (!Number.isSafeInteger(value) || value < 1) throw new Error(`${name} 必须为正整数`);
}

export function validatePriorityConfig(value) {
  const config = parseTaskConfig(value);
  // Scheduling weight is independent of generation/stage simulation budgets.
  // Missing legacy values retain the scheduler's default of 1; don't inject it.
  if (Object.hasOwn(config, "priority") &&
      (typeof config.priority !== "number" || !Number.isFinite(config.priority) || config.priority <= 0)) {
    throw new Error("priority（调度优先级）必须为有限正数");
  }
  if (Object.hasOwn(config, "source_scope") && config.source_scope !== "active") {
    throw new Error('source_scope 仅支持 active（所选 Priority 主机 control 同 auth 的活跃 regular 来源）');
  }
  if (Object.hasOwn(config, "source_tasks") && (!Array.isArray(config.source_tasks) ||
      config.source_tasks.length === 0 || config.source_tasks.some((name) => typeof name !== "string" || !name.trim()))) {
    throw new Error("source_tasks 必须为非空字符串列表；省略该字段表示动态 active 来源");
  }
  if (Object.hasOwn(config, "filter_params")) {
    const fp = config.filter_params;
    if (!isObject(fp)) throw new Error("filter_params 必须为 JSON 对象");
    if (Object.hasOwn(fp, "positive_only_regions")) {
      if (!Array.isArray(fp.positive_only_regions) ||
          fp.positive_only_regions.some((r) => typeof r !== "string" || !r.trim())) {
        throw new Error("filter_params.positive_only_regions 必须为非空地区字符串数组（传 [] 表示关闭）");
      }
    }
    for (const key of ["check_is_metrics", "require_recent_sharpe", "require_non_concentrated"]) {
      if (Object.hasOwn(fp, key) && typeof fp[key] !== "boolean") {
        throw new Error(`filter_params.${key} 必须为布尔值`);
      }
    }
    for (const key of ["sharpe_th", "fitness_th", "min_positions", "min_margin",
      "sub_universe_ratio", "robust_universe_ratio", "asi_jpn_ratio", "investability_ratio"]) {
      if (Object.hasOwn(fp, key) && fp[key] !== null) {
        if (typeof fp[key] !== "number" || !Number.isFinite(fp[key]) || fp[key] < 0) {
          throw new Error(`filter_params.${key} 必须为有限非负数`);
        }
      }
    }
    if (Object.hasOwn(fp, "max_turnover") && fp.max_turnover !== null) {
      if (typeof fp.max_turnover !== "number" || !Number.isFinite(fp.max_turnover) || fp.max_turnover <= 0) {
        throw new Error("filter_params.max_turnover 必须为有限正数");
      }
    }
  }
  // Validate rounds before the legacy refine_templates early return.
  if (config.rounds != null) {
    const rounds = config.rounds;
    if (!isObject(rounds) || Object.keys(rounds).some((key) => !Object.hasOwn(DEFAULT_PRIORITY_ROUNDS, key))) {
      throw new Error("rounds 仅支持 enabled / max_rounds / max_simulations_per_round / promote_top_k / exploration_fraction / wait_timeout / poll_interval");
    }
    if (rounds.enabled !== undefined && typeof rounds.enabled !== "boolean") throw new Error("rounds.enabled 必须为布尔值");
    for (const key of ["max_rounds", "max_simulations_per_round", "promote_top_k"]) {
      if (Object.hasOwn(rounds, key)) positiveInt(rounds[key], `rounds.${key}`);
    }
    if (rounds.max_rounds > 3) throw new Error("rounds.max_rounds 上限为3");
    if (rounds.max_simulations_per_round > 60) throw new Error("rounds.max_simulations_per_round 上限为60");
    for (const key of ["exploration_fraction", "wait_timeout", "poll_interval"]) {
      if (!Object.hasOwn(rounds, key)) continue;
      const number = rounds[key];
      if (typeof number !== "number" || !Number.isFinite(number) ||
          (key === "exploration_fraction" ? number < 0 || number > 1 : number <= 0)) {
        throw new Error(`rounds.${key} 必须为有限数值，探索比例范围0..1，等待/轮询时间须大于0`);
      }
    }
  }
  if (config.max_variants_per_alpha !== undefined) {
    positiveInt(config.max_variants_per_alpha, "max_variants_per_alpha");
  }
  if (config.direction_normalization !== undefined && typeof config.direction_normalization !== "boolean") {
    throw new Error("direction_normalization 必须为布尔值");
  }
  const directionMode = config.rounds?.enabled === true || config.direction_normalization === true;
  const raw = config.refine_templates;
  // Only missing retains legacy fallback; null is an invalid explicit value.
  if (raw === undefined) return config;
  if (raw === null) throw new Error("refine_templates 必须为 auto、逗号分隔字符串或数组；使用缺省配置请删除该字段");
  const steps = typeof raw === "string"
    ? (raw === "auto" ? DEFAULT_PRIORITY_TEMPLATES : raw.split(","))
    : raw;
  if (!Array.isArray(steps)) throw new Error("refine_templates 必须为 auto、逗号分隔字符串或数组");
  const seen = new Set();
  for (const item of steps) {
    const step = typeof item === "string" ? { name: item.trim() } : item;
    if (!isObject(step) || Object.keys(step).some((key) => !["name", "enabled", "params", "max_variants"].includes(key))) {
      throw new Error("模板仅支持 name / enabled / params / max_variants");
    }
    if (!PRIORITY_TEMPLATES.includes(step.name)) throw new Error(`未知 refine 模板: ${step.name}`);
    if (seen.has(step.name)) throw new Error(`模板重复: ${step.name}`);
    seen.add(step.name);
    if (step.enabled !== undefined && typeof step.enabled !== "boolean") throw new Error(`${step.name}.enabled 必须为布尔值`);
    if (directionMode && step.name === "sign_flip" && step.enabled !== false) {
      throw new Error("sign flip是免费前置，请用ablation/auto");
    }
    const directionReserved = directionMode ? ["direction_normalization"] : [];
    if (step.params !== undefined && (!isObject(step.params) || Object.keys(step.params).some((key) => RESERVED_PARAMS.has(key) || directionReserved.includes(key)))) {
      throw new Error(`${step.name}.params 必须为模板参数对象；runner 的身份/内部参数由运行器管理`);
    }
    if (step.max_variants !== undefined) positiveInt(step.max_variants, `${step.name}.max_variants`);
    const budgetParams = {
      datafield_replacement: ["max_combos"],
      change_settings: ["max_variants", "max_attempts"],
      group_op_add: ["num_variants"],
      event_op_add: ["num_variants", "max_attempts"],
    }[step.name] || [];
    for (const key of budgetParams) {
      if (step.params?.[key] !== undefined) positiveInt(step.params[key], `${step.name}.params.${key}`);
    }
    if (step.name === "event_op_add") {
      for (const key of ["open_events", "exit_events"]) {
        const events = step.params?.[key];
        if (events !== undefined && (!Array.isArray(events) || events.length === 0 || events.some((event) => typeof event !== "string" || !event.trim()))) {
          throw new Error(`${step.name}.params.${key} 必须为非空字符串列表`);
        }
      }
      if (step.params?.include_regional !== undefined && typeof step.params.include_regional !== "boolean") {
        throw new Error(`${step.name}.params.include_regional 必须为布尔值`);
      }
    }
  }
  return config;
}

export function priorityDefaultConfig(task = { templatefile: "pipeline" }) {
  const config = {
    interval: 600,
    priority: 1,
    filter_params: clone(DEFAULT_PRIORITY_FILTER_PARAMS),
  };
  const template = task.templatefile || (task.name || "").replace(/__priority$/, "");
  if (["pipeline", "auto"].includes(template)) {
    Object.assign(config, { source_scope: "active", mission_tag: "pipeline", refine_templates: "auto", max_variants_per_alpha: 40,
      rounds: { ...DEFAULT_PRIORITY_ROUNDS } });
  }
  return config;
}

export function resolveTaskConfig(task, defaults) {
  // Presence, not truthiness: {} and refine_templates:[] must never expand.
  for (const key of ["mission_config", "startConfig", "config"]) {
    if (task?.[key] !== undefined && task[key] !== null) return parseTaskConfig(task[key]);
  }
  return parseTaskConfig(defaults);
}

export function priorityTaskPayload(name, authProfile, configText, isRemote = true) {
  if (typeof isRemote !== "boolean") throw new Error("运行主机必须为布尔值");
  const taskName = name.trim();
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}$/.test(taskName)) throw new Error("任务名须以字母或数字开头，最多100字符，仅支持字母、数字、下划线和连字符");
  const config = validatePriorityConfig(configText);
  // A newly created pipeline task must not fall back to importing its custom name,
  // even if the user replaced the JSON with {}. Existing tasks are never injected.
  if (config.mission_tag == null) config.mission_tag = "pipeline";
  return {
    name: taskName,
    template: "",
    templatefile: "pipeline",
    mission_config: config,
    auth_profile: authProfile.trim() || "user1",
    status: "pending",
    is_remote: isRemote,
  };
}
