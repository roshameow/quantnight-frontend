## System Architecture

> ⚠️ **Most important section for developers and agents**: Quantitative backtesting is a **state-driven** distributed system—the UI is decoupled from execution, and data flows across databases. **"Local/Remote" is a configuration-driven role concept, not a fixed machine.** Any deployment topology (single-machine, dual-machine, remote) is expressed through settings; never hardcode machine names or paths.

This document specifies the source contract when **runtime enrollment (schema 2)** is active (enrollment status itself must still be verified against the host; un-enrolled schema 1 keeps the legacy direct mode). See the [taskctl build & adoption guide](../crates/taskctl/README.md#runtime-enrollment-and-safe-adoption) for deployment and [CLI usage](cli-usage.md) for business commands.

---

### 1. Configuration-Driven "Local/Remote" Model

| Config Key | Location | Meaning |
|---|---|---|
| `mongodb.local_uri` | Backend `MongoConfig` / private `credentials.yaml` | Local role endpoint (legacy TOML URI fields are not transport authority) |
| `mongodb.remote_uri` | Backend `MongoConfig` / private `credentials.yaml` | Remote role endpoint (tunnel or direct host/port by deployment) |
| `env.working_dir` | Settings / `config.toml` | Working directory for backend Python scripts |
| `scripts.local_workdir` | `credentials.yaml` | Local execution working directory |
| `scripts.remote_host` / `remote_workdir` | `credentials.yaml` | Remote execution host and directory |

- **Single-machine deployment**: `remote_uri` points locally or stays empty; `isRemote` remains `false`.
- **Dual-machine deployment (recommended)**: The desktop app manages the UI and task control plane while an execution host runs Python backtests via `remote_uri` / `remote_host`.

**Configuration binding rules**:
- When enrolled with `--app-config` (canonical TOML), resolution follows `loader → resolve_gui_binding → MongoConfig`; task DB namespaces and the `check_task_status` descriptor must match the host, and full configs/URIs are never passed over IPC.
- `--backend-root` remains a pure CLI mode. Non-task Alpha / Data / PnL / UI changes do not alter `task_settings` compatibility.
- Executable-only schema 2 upgrades retain the existing selector; stop and drain the old binding before publishing a changed selector.

---

### 2. Dual-Database Model

Once runtime enrollment is active, the **headless task host** owns shared lazy Mongo client slots from the original Mongo factory—initialized once per local/remote role and shared across task control, queries, diagnostics, and progress subscriptions. Task simulation payloads route by `isRemote`, while connection endpoints always come from backend `MongoConfig`.

Non-task GUI features (Alpha library, Data analysis, PnL, and correlation) retain their independent GUI data pool and namespace settings.

| Database | Content | Read/Write Location |
|---|---|---|
| `simulation_mission.tasks` | Task configuration & control state (**single source of truth**) | **Always local DB** |
| `simulation_db.<task>` | Simulation items (settings / regular / feat / results) | Routed by `isRemote`: local or remote DB |
| `alpha_db` | Core alpha results / PnL / platform data | Local DB |

---

### 3. Task Data Flow

```mermaid
graph TD
    UI["GUI WebView → Tauri task adapter"] --> C["Common task-core RuntimeClient<br/>shared Unix codec / identity / errors"]
    CLI["CLI / Python shim directly execs runtime client"] --> C
    C --> S["User-level macOS launchd socket<br/>on-demand start (not MCP)"]
    S --> H["Independent taskctl headless host<br/>single Runtime / TaskControl / client slots"]
    H --> T["Original task core / list & remote-only cache<br/>runtime diagnostics / progress projections"]
    T --> B["Local simulation_mission.tasks / original locks & CAS"]
    T --> E["Execution DB selected by isRemote<br/>system tmux / SSH / Python runner"]
    E --> P["task_progress subscription → socket → Tauri emit → UI"]
    UI -.-> N["Non-task Alpha / Data / PnL independent GUI pool"]
```

1. **Create & Generate**: Owned by the original core, templates, and writers. Candidates are always written to the local collection first, preserving configuration, types, provenance, and generation tokens.
2. **Initial Remote Sync & Start**: Follows the original core identity, insert-only/digest checks, launch/CAS, and system tmux/SSH owners. The GUI never runs raw syncs, mutates `isRemote` directly, or migrates existing receipts.
3. **Task Queries & Progress**: Owned by the host, preserving local-precedence list resolution, remote-only display cache, generation reconciliation, monotonic event versions (`updated_at`), and original error semantics. Diagnostics is not an alias for control status; `list` / `status` may perform original lifecycle reconciliation writes rather than being strictly read-only.
4. **Priority Root Pool Progress & Source Filtering Contract**:
   - **Stage distribution (`R0–R3`)**: `R0–R3` counts in-flight roots only while `root_count` includes completed and no-candidate roots; `crates/task-core/src/task_progress.rs` therefore validates `R0 + R1 + R2 + R3 <= root_count` per source while requiring cross-source sums to match pool totals.
   - **Deleted (`deactive`) source pruning**: `task_progress` queries `simulation_mission.tasks` with local-shadows-remote precedence and strips `deactive` tasks from published `source_tasks` and `source_summaries`. When `source_summaries` is present, `query_root_counts` does not re-inject historical `priority_root_stages` ledger-only sources into `source_tasks`. Pruning affects display lists only—exact ledger item counts (`✓ / ✗ / Σ`) and pool-level `root_count` / `R0–R3` remain unchanged. On the UI side, `TaskManager.vue` passes `activeTaskNames` to `PriorityTaskCard.vue` so newly deleted tasks vanish immediately.
   - **Two-phase updates & anti-flicker cache**: `emit_progress` emits `task-priority-runtime-update` first with pool metadata (`stats_confirmed: false`, `counts: null`, `unresolved: null`) and then with confirmed ledger `counts` and `unresolved`. Both `PriorityTaskCard.vue` (`mergePriorityRuntime`) and `taskStore.js` (`campaignMetadata`) retain the previous `counts` and `unresolved` across unconfirmed updates for the same `(task_id, is_remote, pool_id, campaign_id, mode)` identity, and reset both to `null` whenever identity, host, pool, or campaign changes.
   - **Card layout**: The card face always displays pool-level `Roots`, `R0 / R1 / R2 / R3`, and `完成 / 阻塞`; all active per-source breakdowns fold inside `来源分布（N 个）` (in-flight first); secondary pool counters (`待规划 / 待反馈 / 待槽位`, `待完成项`), source hosts, per-root round limits, and filter criteria fold inside `更多详情`.
5. **Simulation, Results & Notifications**: Owned by the original Python runner, platform API client, business writers, recovery, and notification owners. The shared host is not MCP, a remote daemon, or a separate simulation queue.
6. **Host Lifecycle & Safe Adoption**:
   - Closing the GUI does not stop the running host or Python runners.
   - On macOS, the host starts on demand via a user-level `launchd` socket (no `KeepAlive`, `RunAtLoad`, or automatic idle exit); after a crash, the next socket request restarts the listener without replaying prior calls.
   - If a write call disconnects after the request leaves the client, it is never auto-retried or fallen back to direct DB access; the host holds only in-memory inflight `JoinHandle`s without a transport ledger or result copy, so recovery reconciles original business receipts.
   - Changes to task configuration or shared host code require rebuilding and safely draining/adopting the host via `register-dev-host.mjs` / `taskctl`. Reloading only the GUI does not upgrade the background host, whereas UI-only changes do not require restarting the host. Both images verify their own executable UUID independently.

---

### 4. Frontend Data Source Cheat-Sheet (for Debugging)

| UI Content | Command / Mechanism | DB Read |
|---|---|---|
| Task list / status | Tauri `get_all_tasks` → shared client → host task query | Local `simulation_mission.tasks` is authoritative (local precedence, with remote-only display cache) |
| Task card `✓ / ✗ / Σ` progress | Host `task_progress` subscription → Unix socket → Tauri emit | Routed by `isRemote` to `simulation_db.<task>` |
| Priority root pool & sources | `task-priority-runtime-update` + `task-progress-update` | Priority control host reads `priority_root_pools` / `priority_root_stages`; item counts follow each source's immutable `source_remote`; `deactive` sources are pruned via `tasks` |
| Data analysis (Data page) | `datas.rs` queries | Local `simulation_db` / `alpha_db` |
| `isRemote` / sync | GUI adapter → original `task-core` sync/binding checks | No direct field edits or bypassing stop/receipt guards |

---

### 5. `isRemote` Semantics

- `false` (local): simulation data resides in local `simulation_db`; Python executes locally.
- `true` (remote): simulation data has been synced to remote `simulation_db`; Python executes remotely over SSH.
- ⚠️ `isRemote` is not an arbitrary migration toggle. Original core checks identity, stop/receipts, and digests before initial sync and marking—never edit the field manually or run raw syncs that could overwrite existing results.

---

### 6. Script Execution Model & Timeout Budgets

- **Execution path**: Task action button → Tauri parameter/receipt/event adapter → the same Unix client used by CLI → headless host's sole dispatcher → original `task-core` locks/CAS → original scripts/Python owners (local and SSH execution rules stay unchanged; WebView `invoke` is not external CLI IPC).
- **Timeout budgets**: 10s budget covers startup connect/Hello handshake only; original 30s per-read-stage, 8s write, and 900s `generate` budgets remain, with no global 30s command deadline or full-export cap.
- **Child-process PATH**: When started from Finder/Dock or launchd, the GUI and `taskctl runtime-host` inherit only the minimal PATH (`/usr/bin:/bin:/usr/sbin:/sbin`) and cannot find `~/.local/bin/uv`. Each calls `task-core`'s `config::extend_path_from_login_shell()` once at startup, before any other thread exists: it reads the login-shell PATH via `$SHELL -l -c` (5s timeout) and appends missing directories without reordering existing ones. If that fails, it appends whichever of `~/.local/bin`, `~/.cargo/bin`, `/opt/homebrew/bin`, `/usr/local/bin` exist. Script commands in `config.toml` therefore stay `command = "uv"` rather than absolute paths. Task-operation children use the **caller's** captured PATH (`OperationalEnvironment`), so a launchd job that invokes `taskctl` directly must itself have `uv` on its PATH.
- **Non-task script failure feedback**: When "compute correlation" fails in the Alpha list, `message.error` shows the backend reason. When some alphas return no result (for example, PnL not yet in `alpha_pnls`), `message.warning` lists the count and sample IDs instead of logging only to the console.
- **Single source of truth**: Wire protocol and shared types live in `crates/task-core` (do not duplicate schemas in docs). Detailed backend control-plane lifecycle semantics are maintained in the compatible backend's `docs/task_control_lifecycle.md`.
