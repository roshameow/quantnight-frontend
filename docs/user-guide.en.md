## First-Time Use and Configuration

Before you begin, please ensure your environment is configured correctly.

### 1. Environment Setup

- **MongoDB Database**: The application needs to connect to a running MongoDB instance. Please ensure the following three databases have been created in the instance:
  1.  `simulation_mission`
  2.  `simulation_db`
  3.  `alpha_db`
- **Create `tasks` Collection**: In the `simulation_mission` database, you **must** manually create an empty collection named `tasks`, otherwise the application will not start correctly.

### 2. Configuration Management

- **Connections & Credentials**: The application TOML configures `env.working_dir` (backend root), UI database/collection names, and script mappings. MongoDB endpoints come from the backend's `credentials.yaml` (MongoConfig). Never upload credentials or task receipts.
- **macOS Background Host**: When runtime enrollment is enabled on macOS, the GUI and CLI share a single headless task host managed by a user-level `launchd` socket. Closing the GUI does not stop running tasks or cancel accepted platform requests; reopening reconnects automatically.
- **Applying Changes**: UI and non-task data settings reload when restarting the GUI. Changes to backend bindings or shared task-host code require safely draining and upgrading the task host per the [build/deployment guide](../crates/taskctl/README.md#runtime-enrollment-and-safe-adoption); restarting only the GUI does not update the running host.

---

## Usage Guide

### Task Manager

The main page lists all active tasks, grouped into **Regular / Super Tasks** and **Priority Tasks**:

- **Regular / Super Task Cards**:
  - **Status & Progress**: The header badge shows the current task/process state (such as `ready`, `运行中`, `派发暂停（待核验）`, `派发暂停（等配额）`, or `paused`). The progress bar and counters show `✓ success | ✗ error | cancelled | Σ total` (`normal+priority`).
  - **Diagnostics**: Click `运行诊断` for a read-only process and dispatch check without affecting execution. Diagnostic details, generation errors, and quota info are collapsed inside `诊断详情` when available.
  - **Actions**: `查看` (opens the details modal), `生成list`, `发送到远程`, `启动`, `暂停`, and `删除` (archives the task while preserving results and receipts).

- **Priority Task Cards**:
  - **Sources & Root Pool**: Always displays overall `Roots` counts, stage distributions (`R0 / R1 / R2 / R3`), and `完成 / 阻塞` counts on the card face. All per-source breakdowns fold by default into `来源分布（N 个）` (in-flight first), and deleted/archived tasks are automatically excluded from the source list. The footer shows the `本地/远程` switch, auth profile, and `优先级` tag (hover for scheduling rules).
  - **Collapsible Details**: Secondary pool counters (`待规划 / 待反馈 / 待槽位`, `待完成项`), source execution hosts, per-root round budgets, and filter criteria are grouped inside the `更多详情` disclosure.
  - **Configuration Help**: In the `添加Priority任务`, start, and update modals, parameter documentation is collapsed under `配置参数说明`.

- **Task Details Modal**: Click `详情` / `查看` to inspect structured sections for basic info, runtime state, progress counts, and the `taskctl results` pagination command, plus a shortcut to the Data page.

### Creating New Tasks

Click the `+ Add Task` button in the top right corner to create one of three task types:

- **Add Task**: Creates a regular quantitative task.
- **Add Super Task**: Creates a super task for more complex combinations or workflows.
- **Add Priority Task**: Creates a high-priority task.

In the dialog, enter a task name and select a template file. On start, you can set task parameters in the "Config JSON" (e.g. the `adaptive` adaptive-scheduling config).

### Data Analysis

Switch to the `Data` page to analyze results in depth.

- **Select result set**: Choose a data collection from the dropdown (e.g. `alpha_results`).
- **Use filters**: Filter data with the filter boxes (ID, Region, Turnover, etc.).
- **Compute correlation**: After filtering, click `Compute Correlation` to run correlation analysis.

### Settings

Click the gear icon `⚙️` to open the settings panel:

- **Frontend config**:
  - **Template Paths**: Set the folder paths for template files used to create different task types.
  - **Data Filter Options**: Customize the result-set dropdown options on the Data analysis page.

- **Backend config**:
  - **MongoDB Settings**: Keep UI database/collection settings; endpoints come from original backend MongoConfig, not legacy TOML URI overrides. Task namespaces must match enrollment; non-task Alpha/data/PNL settings remain independent.
  - **Python Settings**: Set the Python interpreter path and working directory.
  - **Script Mapping**: Manage button-to-script mappings, with support for custom scripts.

> **Note**: The GUI non-task pool and task host load configuration separately. Adopt task endpoint/shared-source changes safely through the guide above; reopening only the GUI does not replace the task host.

---

## Installation

These steps install the desktop package, not runtime enrollment/adoption. Follow
the guide above for explicit macOS task-host adoption; desktop installation alone
does not prove launchd registration.

### macOS

1.  **Download**: Get the latest `.dmg` from the Releases page.
2.  **Install**: Open the `.dmg` and drag `QuantNight.app` into `Applications`.
3.  **Security notice**: If macOS says the app is damaged or can't be opened, run:
    ```bash
    sudo xattr -r -d com.apple.quarantine /Applications/QuantNight.app
    ```

### Windows

1.  **Download**: Get the latest `.msi` installer from the Releases page.
2.  **Install**: Run the `.msi` and follow the wizard.
3.  **Security notice**: If Windows SmartScreen blocks it, click `More info` -> `Run anyway`.
