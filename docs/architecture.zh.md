## 系统架构

> ⚠️ **对开发者/Agent 最重要的一节**：量化回测是**状态驱动**的分布式系统——UI 与执行解耦，数据跨库流动。**"本地/远程"不是固定的机器，而是由设置配置出来的角色概念**；任何部署形态（单机、双机、异地）都通过配置表达，不要硬编码机器名或路径。

本文说明**启用 runtime 登记（schema 2）** 后的源码契约（不构成安装或上线采用证明；未启用登记的 schema 1 保留原有模式）。构建、登记与安全升级见 [taskctl 手册](../crates/taskctl/README.md#runtime-enrollment-and-safe-adoption)，业务命令见 [CLI 使用手册](cli-usage.md)。

---

### 1. 配置驱动的“本地/远程”模型

| 配置项 | 位置 | 含义 |
|---|---|---|
| `mongodb.local_uri` | 后端原 `MongoConfig` / 私有 `credentials.yaml` | local 角色连接（TOML 中的旧 URI 字段不是传输权威） |
| `mongodb.remote_uri` | 后端原 `MongoConfig` / 私有 `credentials.yaml` | remote 角色连接（隧道或直连端口随部署变化） |
| `env.working_dir` | Settings / `config.toml` | 后端 Python 脚本的工作目录 |
| `scripts.local_workdir` | `credentials.yaml` | 本地执行工作目录 |
| `scripts.remote_host` / `remote_workdir` | `credentials.yaml` | 远程执行主机与目录 |

- **单机部署**：`remote_uri` 指向本机或留空，`isRemote` 保持为 `false`。
- **双机部署（推荐）**：桌面端负责 UI 与任务管理，执行机运行 Python 回测，`remote_uri` 与 `remote_host` 指向执行机。

**配置绑定规则**：
- 通过 `--app-config`（规范 TOML）登记 runtime 时，调用链为 `loader → resolve_gui_binding → MongoConfig`；任务库 namespace 与 `check_task_status` 描述必须与 host 匹配，IPC 不传递全量配置或明文 URI。
- `--backend-root` 仍为纯 CLI 模式；非任务类 Alpha / Data / PnL / UI 变更不触发 `task_settings` 兼容性变更。
- 仅更新二进制的 schema 2 升级沿用既有配置选择器；若需要更换选择器（`AppConfig` 路径等），须先安全停止并 drain 旧 binding，再重新发布登记。

---

### 2. 双数据库模型

启用 runtime 登记后，**headless 任务 host** 持有原 Mongo 工厂的共享 lazy client slots：local 与 remote 连接各自按需初始化一次，并在任务控制面、查询、诊断与进度订阅间共享；任务数据按 `isRemote` 分流，连接地址始终以后端原 `MongoConfig` 为准。

GUI 中非任务类功能（Alpha 库、数据分析、PnL 与相关性）保留各自独立的数据池与 namespace 设置，不与后端任务默认值强耦合。

| 数据库 | 内容 | 读写位置 |
|---|---|---|
| `simulation_mission.tasks` | 任务配置与控制状态（**唯一权威来源**） | **永远在本地库** |
| `simulation_db.<task>` | 模拟条目数据（settings / regular / feat / 结果） | 按 `isRemote` 分流：本地库 或 远程库 |
| `alpha_db` | 核心 Alpha 结果 / PnL / 平台数据 | 本地库 |

---

### 3. 任务数据流

```mermaid
graph TD
    UI["GUI WebView → Tauri 任务适配层"] --> C["公共 task-core RuntimeClient<br/>统一 Unix codec / 身份校验 / 错误语义"]
    CLI["CLI / Python 薄壳直接调用独立 runtime client"] --> C
    C --> S["用户级 macOS launchd socket<br/>按需拉起（非 MCP）"]
    S --> H["独立 taskctl headless host<br/>单一 Runtime / TaskControl / client slots"]
    H --> T["原任务 core / list 与 remote-only 缓存<br/>运行诊断 / 进度投影"]
    T --> B["本地 simulation_mission.tasks / 原锁与 CAS"]
    T --> E["按 isRemote 路由实际执行库<br/>系统 tmux / SSH / Python runner"]
    E --> P["task_progress 订阅 → socket → Tauri emit → UI"]
    UI -.-> N["非任务 Alpha / Data / PnL 独立 GUI 数据池"]
```

1. **创建与生成**：由原 core 与模板/writer owner 负责；候选条目始终先写入本地集合，完整保留配置、类型、来源与 generation token。
2. **初始远程同步与启动**：沿用原 core 的身份校验、insert-only/digest 校验、launch/CAS 与系统 tmux/SSH 机制；GUI 不直接执行裸同步或改写 `isRemote`，也不迁移已有回执。
3. **任务查询与进度推送**：统一由 host 承担，保留“本地记录优先 + remote-only 展示缓存”、generation 核验、单调递增事件版本号（`updated_at`）及原错误语义。运行诊断不替代控制状态；`list` / `status` 在生命周期核验时可能按原规则执行安全回写，并非全部为纯只读。
4. **Priority Root 池进度与来源过滤契约**：
   - **阶段分布口径（`R0–R3`）**：`R0–R3` 仅统计在途 Root，而 `root_count` 包含已完成与无候选 Root；因此 `crates/task-core/src/task_progress.rs` 按每个来源校验 `R0 + R1 + R2 + R3 <= root_count`，同时保持各来源累加与总池 `root_count` 及各阶段分布一致。
   - **已删除（`deactive`）来源剔除**：`task_progress` 按“本地记录优先于远端”的规则查询 `simulation_mission.tasks`，从发布的 `source_tasks` 与 `source_summaries` 中剔除 `status == "deactive"` 的来源任务；当池文档已包含 `source_summaries` 时，`query_root_counts` 不会把 `priority_root_stages` 中的历史旧来源重新注入 `source_tasks`。该过滤仅清理展示列表，不改动精确账本项计数（`✓ / ✗ / Σ`）或总池 `root_count` / `R0–R3`。前端 `TaskManager.vue` 在列表加载后同步向 `PriorityTaskCard.vue` 传入 `activeTaskNames`，使新删除的来源立即从卡片中消失。
   - **两阶段推送与防闪烁缓存**：`emit_progress` 会先推送池元数据事件（`stats_confirmed: false`、`counts: null`、`unresolved: null`），在账本汇总完成后再推送确认事件（含完整 `counts` 与 `unresolved`）。前端 `PriorityTaskCard.vue`（`mergePriorityRuntime`）与 `taskStore.js`（`campaignMetadata`）在同一 `(task_id, is_remote, pool_id, campaign_id, mode)` 身份下收到未确认刷新时，会同步沿用上一帧的 `counts` 与 `unresolved`；一旦任务、主机、池或活动身份变化，立即重置为 `null`。
   - **卡片展示层级**：主卡面固定展示总池 `Roots`、`R0 / R1 / R2 / R3` 及 `完成 / 阻塞`；所有活跃来源任务明细统一折叠在 `来源分布（N 个）` 中（在途优先）；次要池计数器（`待规划 / 待反馈 / 待槽位`、`待完成项`）、来源主机、`每 Root 上限` 与 `筛选条件` 收拢在 `更多详情` 中。
5. **模拟执行、结果与通知**：仍由原 Python runner、平台 API、业务 writer、recovery 与通知模块负责；公共 host 不是 MCP、远端守护进程或新的模拟队列。
6. **Host 生命周期与安全采用**：
   - 关闭 GUI 不会停止运行中的 host 或 runner。
   - macOS host 通过用户级 `launchd` socket 按需启动，不设 `KeepAlive` / `RunAtLoad` / 自动空闲退出；崩溃后仅在下次请求时重新拉起监听，不重放历史调用。
   - 写操作在发出 Call 后若发生断线，不会自动重发或退回直连；host 仅在内存保存 inflight `JoinHandle`，不另建传输账本或结果副本，需核对原业务回执。
   - 修改任务配置或共享源码后，须先重新构建并用 `register-dev-host.mjs` / `taskctl` 安全 drain 旧 host 再启用新版本；仅重开 GUI 不会更新后台 host，而纯 UI 改动也不要求重启 host。GUI 与 host 各自校验自身可执行文件的加载 UUID。

---

### 4. 前端数据来源速查（Agent 排查用）

| UI 内容 | 命令 / 机制 | 读取库 |
|---|---|---|
| 任务列表 / 状态 | Tauri `get_all_tasks` → 公共 client → host 任务查询 | 本地 `simulation_mission.tasks` 为权威（本地优先，含 remote-only 缓存） |
| 任务卡片 `✓ / ✗ / Σ` 进度 | host 共享 `task_progress` 订阅 → Unix socket → Tauri emit | 按 `isRemote` 路由 `simulation_db.<task>` |
| Priority Root 池与来源分布 | `task-priority-runtime-update` + `task-progress-update` | Priority 主机读 `priority_root_pools` / `priority_root_stages`，条目统计按各来源不可变 `source_remote` 路由，并按 `tasks` 剔除 `deactive` 来源 |
| 数据分析（Data 页） | `datas.rs` 各查询 | 本地库 `simulation_db` / `alpha_db` |
| `isRemote` / 同步 | GUI 适配 → 原 `task-core` 同步与绑定校验 | 禁止裸改字段或绕过停止 / 回执保护 |

---

### 5. `isRemote` 字段语义

- `false`（本地）：任务模拟数据在本地 `simulation_db`，Python runner 在本地执行。
- `true`（远程）：任务模拟数据已同步至远程 `simulation_db`，Python runner 通过 SSH 在远程执行。
- ⚠️ `isRemote` 不是可随意切换的迁移开关：初始同步与标记须由原 core 校验身份、停止状态、回执与 digest 后完成，不得手工篡改字段或裸同步覆盖已有结果。

---

### 6. 脚本执行模型与超时预算

- **执行路径**：界面按钮 → Tauri 参数/回执/事件适配 → 与 CLI 共用的 Unix client → headless host 唯一 dispatcher → 原 `task-core` 锁/CAS → 原脚本或专业 Python 执行模块（本机与 SSH 执行规则不变；WebView `invoke` 不等同外部 CLI IPC）。
- **超时与配额边界**：启动连接 / Hello 握手预算为 10 秒；短读每阶段保留 30 秒、写操作保留 8 秒、`generate` 保留 900 秒，不设全命令 30 秒总 deadline 或完整导出数量上限。
- **子进程 PATH**：从 Finder / Dock 或 launchd 启动的 GUI 与 `taskctl runtime-host` 只继承最小 PATH（`/usr/bin:/bin:/usr/sbin:/sbin`），找不到 `~/.local/bin/uv`。两者在启动时、其他线程创建前各调用一次 `task-core` 的 `config::extend_path_from_login_shell()`：执行 `$SHELL -l -c` 读取登录 shell 的 PATH（5 秒超时），把缺少的目录追加到末尾，原有顺序不变；读取失败时改为追加本机存在的 `~/.local/bin`、`~/.cargo/bin`、`/opt/homebrew/bin`、`/usr/local/bin`。因此 `config.toml` 中脚本命令保持 `command = "uv"`，不写绝对路径。任务操作的子进程使用**调用方**捕获的 PATH（`OperationalEnvironment`），所以从 launchd 任务直接调用 `taskctl` 时，调用方自身的 PATH 也必须包含 `uv`。
- **非任务脚本失败提示**：Alpha 列表“计算相关性”失败时以 `message.error` 显示后端原因；部分 alpha 未算出结果（如 `alpha_pnls` 尚未入库）时以 `message.warning` 列出数量与示例 ID，不再只写 console。
- **协议与生命周期真源**：跨端协议与数据结构以 `crates/task-core` 公共源码为准，不在文档中复制第二套 schema；后端详细任务控制生命周期由兼容后端仓库的 `docs/task_control_lifecycle.md` 单点维护。
