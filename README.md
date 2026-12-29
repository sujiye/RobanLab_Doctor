# RobanLab Doctor

Windows 原生版的 **报告 → 多机对比** 支持 2–20 台并行只读对照与单台下巴相机差异修复。参见[使用说明和安全限制](docs/fleet-compare.md)及[收尾验收逐项核查](docs/acceptance-review.md)。

Roban 机器人（Ubuntu 16.04 + ROS Kinetic + BodyHub）的**故障自检 / 知识库驱动自动修复 Agent**。
整套能力由「确定性 Node workflow + 可注册 skill + 本地经验知识库 + 官方手册知识库」组成，
后端与 Web 客户端运行时零 npm 依赖；Electron 仅作为桌面封装的可选 devDependency。
设计上是 **DeepSeek Harness（DSH）里的项目级 Agent 工具链**。

一句话：连接机器人 → 只读证据采集 → 规则自检 → 归因 → 检索知识库经验 → 并行修复（白名单、默认 dry-run）→ 复检 → 经验回写 → 生成报告。

> 详细使用手册：[agent/USAGE.md](agent/USAGE.md)；技术说明（阶段、安全边界、扩展方式）：[agent/README.md](agent/README.md)。
>
> 配套本地客户端：[client/README.md](client/README.md) · [设计说明书](client/docs/DESIGN.md) ·
> [桌面版说明](desktop/README.md) · [Windows 原生版说明](windows/RobanLabConsole/README.md)。
> 一条命令打开会话式诊断工作台，可选接入 Anthropic Messages 兼容模型；模型可自主调用只读工具取证并提交动作卡，写操作/修复仍需用户确认。
> 桌面版是可打包的 Electron 外壳，功能与安全门禁不变。
>
> 原生 macOS 版（SwiftUI 转写，无 WebView）：[macos/RobanLabConsole](macos/RobanLabConsole/README.md)，后端复用同一个 `client/server.js`。

![RobanLab Console](client/docs/screenshots/02-welcome-light.png)

---

## 1. 能力概览

| 能力 | 入口 | 是否动机器人 |
|---|---|---|
| 只读自检 + 归因（含官方基线对照） | `node workflow/harness-adapter.example.js selfcheck / baseline / plan` | 否 |
| 知识库驱动的自动修复 | `... auto`（dry-run）→ `... auto --confirm` | 仅白名单动作，需 `--confirm` |
| 双机对照自检 + 差异修复 | `node workflow/dual-adapter.js auto --host-a <IP-A> --host-b <IP-B>` | 仅差异项、白名单动作，需 `--confirm` |
| 零位标定（人工在环 + 手机测量） | `node workflow/calibrate-adapter.js ...` | 否；只生成候选 offset / 补丁 / apply 脚本 |
| 不知道关节 ID：手动转动识别 | `node workflow/joint-identify-adapter.js ...` | 控制读（短暂占用状态机），需逐次批准 |
| 泛用视觉诊断（描述 + 图片） | `node workflow/visual-diagnosis-adapter.js ...` | 否；可完全离线运行 |
| 本地会话式客户端 + 可选模型层 | `npm run client`（见第 4 节） | 只读默认；真实执行仍走同一套门禁 |
| 原生 macOS 客户端（SwiftUI） | `npm run mac` → 双击 `dist/RobanLab Console.app`（见第 4 节） | 与 Web 客户端完全一致 |

**明确不能做**（由 `skills/safety.js` 强制执行，规则见 [ATTENTION/ATTENTION.md](ATTENTION/ATTENTION.md)）：

- 不重启机器人 / 不 `killall roslaunch` / 不重启 BodyHub、roscore；
- 不让关节上电、卸力、运动（运动类指令必须逐次获得用户批准并给出立即停止方式）；
- 不自动写 `offset.yaml`（只生成补丁与人工 apply 脚本）；
- 知识库永不记录机器人 IP；当前 IP 只能来自用户当前对话的明确输入；
- 不凭图片断言硬件损坏，不假装 `GetJointAngle`（软件缓存角）是机械真值。

**双机对照**：输入两台机器人 IP，两边互为对照。只有「本机异常、对侧正常」的检查项才进入自动修复；
两台同时异常按共因/环境问题转人工；仅 `unknown` 的差异证据不足，也转人工。默认 dry-run，
`--confirm` 才执行；任一机器人 SSH 不可达时停止，不回退为单机模式。

## 2. 目录结构

```text
RobanLab_Doctor/
├── ATTENTION/ATTENTION.md          # 最高优先级安全规则，每次执行前必读
├── agent/                          # README（技术说明） + USAGE（使用手册）
├── client/                         # 本地诊断客户端（零依赖 Web + 可选模型层）
│   ├── server.js                   # HTTP / SSE / 安全门禁
│   ├── model.js                    # Anthropic Messages 兼容模型代理
│   ├── public/                     # 原生 ES Modules + Hypergryph 式双主题 UI
│   ├── test/server.test.js         # 客户端集成测试
│   └── README.md / docs/DESIGN.md  # 使用说明 / 设计说明书
├── desktop/                        # Electron 桌面外壳（复用 client，不复制业务逻辑）
│   ├── main.js                     # 本地服务生命周期 / 窗口 / 菜单 / 退出警告
│   ├── assets/icon.*               # 应用图标
│   └── README.md                   # 运行、打包、数据目录与安全模型
├── macos/RobanLabConsole/          # 原生 SwiftUI 客户端（同 HTTP/SSE 契约，无 WebView）
├── windows/RobanLabConsole/        # Windows 原生客户端（PySide6 + Qt Quick/QML，同后端契约）
├── .dsh/
│   ├── commands/                   # DSH 斜杠命令（6 个 /roban-* 命令文档）
│   └── skills/roban-auto-repair/   # DSH 项目级技能入口（SKILL.md）
├── workflow/
│   ├── workflow.js                 # roban-selfcheck / roban-auto-repair 编排
│   ├── calibration-workflow.js     # 零位标定编排
│   ├── general-diagnosis-workflow.js # 泛用视觉诊断编排
│   ├── dual-check-workflow.js      # 双机对照编排（只修差异项）
│   ├── harness-adapter.example.js  # 主 CLI + ctx 适配
│   ├── calibrate-adapter.js        # 零位标定 CLI
│   ├── joint-identify-adapter.js   # 关节 ID 识别 CLI
│   ├── visual-diagnosis-adapter.js # 视觉诊断 CLI
│   ├── dual-adapter.js             # 双机对照 CLI（--host-a / --host-b）
│   ├── ui-adapter.js               # 面向客户端的 NDJSON 流式适配层
│   ├── dsh-workflow.js             # DSH workflow 工具的多代理编排脚本体
│   └── *.test.js                   # 六组 node:test 单测（含 ssh-run / dual-check）
├── skills/                         # 25 个同构 skill + 辅助模块（安全、SSH、判定、修复、标定、KB、双机对照）
├── kb/                             # 经验知识库：cases/*.json + events.jsonl（不含 IP）
├── knowledge/                      # 官方手册知识库：12 份 PDF → 可搜索 Markdown + 索引/对照表
├── tools/
│   ├── phone-camera/               # 手机拍照测量页（零依赖本地 HTTP 服务）
│   ├── extract_manuals.py / manual_search.py / render_manual_pages.py
├── calibration/ diagnosis/ reports # 标定产物 / 诊断产物 / 报告输出
├── docs/ docs_figures/             # 技术调研报告渲染脚本与架构图
└── RobanLab_Doctor_技术调研报告_v1.0.docx
```

## 3. 快速开始（纯 CLI）

前提：本机能免密 SSH 到机器人（默认用户 `lemon`）。

```bash
ssh lemon@<ROBOT_IP> hostname
```

```bash
# 只读自检 + 归因（不动机器人、不写知识库）
ROBAN_HOST=<ROBOT_IP> node workflow/harness-adapter.example.js selfcheck

# 官方基线对照（机型/版本/开机/零点/硬件/topic 清单）
ROBAN_HOST=<ROBOT_IP> node workflow/harness-adapter.example.js baseline

# 看故障分组、知识库命中、修复计划（只读）
ROBAN_HOST=<ROBOT_IP> node workflow/harness-adapter.example.js plan

# 完整流程 dry-run（不动机器人、不写知识库）
ROBAN_HOST=<ROBOT_IP> node workflow/harness-adapter.example.js auto

# 真正执行修复（必须先得到用户明确确认）
ROBAN_HOST=<ROBOT_IP> node workflow/harness-adapter.example.js auto --confirm
```

可用模式：`probe | selfcheck | baseline | diagnose | all | plan | repair | verify | auto`。
报告写入 `reports/roban-selfcheck-<时间戳>.md`；知识库审计日志为 `kb/events.jsonl`。

主要环境变量：

| 变量 | 作用 | 默认 |
|---|---|---|
| `ROBAN_HOST` | 机器人 IP（必填，无默认） | — |
| `ROBAN_USER` / `ROBAN_PORT` / `ROBAN_PROXY` | SSH 用户 / 端口 / 代理 | `lemon` / `22` / 无 |
| `ROBAN_KB_DIR` / `ROBAN_REPORT_DIR` | 知识库 / 报告目录 | `kb/` / `reports/` |
| `ROBAN_REPAIR_CONCURRENCY` | 并行修复并发上限 | `3` |
| `ROBAN_MOTION_APPROVED` / `ROBAN_STOP_PLAN` | 运动批准 / 立即停止方式 | 未设置 |

测试（不需要机器人）：

```bash
node --test workflow/auto-repair.test.js workflow/safety.test.js \
            workflow/calibration.test.js workflow/general-diagnosis.test.js \
            workflow/dual-check.test.js

npm run test:ssh      # 远端 stdin 脚本 CRLF → LF 归一化
npm run client:test   # 客户端集成测试（不调用真实模型）
```

## 4. 本地诊断客户端（可选模型层）

`client/` 是一个零依赖本地 Web 工作台，把同一批 skill 做成会话时间线、运行卡、证据卡、
计划/审批门禁、知识库/报告/标定/识别/视觉诊断页面。界面采用 Hypergryph 招聘站式的
纸面 / 墨黑 / 酸绿硬边双主题，默认浅色档案，可切换深色战术。

```bash
npm run client
# 打开 http://127.0.0.1:8790
```

- **没有机器人**：点“运行一次演示”，用合成证据 + 真实规则/知识库体验完整流程；
- **连接机器人**：输入当前 IP（只存在本次会话内存）并确认后，客户端**立即执行一次只读 SSH 验证**
  （`hostname`；默认账户 `lemon`，优先免密公钥，未配置公钥的新机器人会自动依次尝试实验室默认密码
  `softdev` → `123456`，密码只保留在本次服务进程内存、不落盘不输出），验证成功才登记为“SSH 已验证”，然后才进入自检；SSH 失败时保留连接弹窗并展示
  stderr 摘要，不会把空数据误判成硬件故障；
- **可选模型（自主诊断 Agent）**：顶栏模型 chip 或 `/model` 填写 API Key，接入 Anthropic Messages 兼容端点。
  Key 只存在客户端服务进程内存或启动环境变量，不写磁盘、`localStorage`、日志或报告。
  模型像 DSH 里的 coding agent 一样，可多轮自主调用工具收集证据：`robot_run_tests`（自己选靶向实测项）、
  `robot_exec`（在机器人上执行任意 shell 命令，读/改/运行全权限；高危操作需人工批准）、`run_diagnosis_workflow`（只读工作流 probe/baseline/selfcheck/diagnose/plan/auto）、
  `diagnose_student_code`（多轮学生代码诊断 + 补丁草案）、`search_manuals`、`search_kb`、`read_repo_file`、`inspect_student_script` 等；
  写操作、控制读与真实修复仍只能通过 `propose_action` 动作卡，由用户点击并在原有计划/确认门禁中批准。
- **截图与设计**：`client/docs/screenshots/01–26`；设计说明书见
  [`client/docs/DESIGN.md`](client/docs/DESIGN.md)。

客户端还强制：真实修复必须先在 20 分钟内生成只读计划并二次确认；控制读每个阶段单独批准；
同一时间只允许一个机器人任务；文件读取限制在报告/标定/诊断目录；不提供任意 shell 入口
（Agent 的 `robot_exec` 拥有完整读写/运行权限，但高危操作会先返回 `APPROVAL_REQUIRED` 并在客户端弹窗由用户逐次批准，ATTENTION 规则 3 禁止项始终拒绝，见 `skills/robot-read.js`）。

### 桌面版（Electron）

不想开终端时，可以运行：

```bash
npm install
npm run desktop          # 开发启动
npm run desktop:dist     # 生成 release/RobanLab-Doctor-2.0.2-portable.exe
```

桌面版在随机 `127.0.0.1` 端口启动同一个 `client/server.js`，渲染进程启用
`sandbox` 且没有 Node 权限；关闭窗口或有任务运行时的退出都会提示“本地进程结束 ≠ 机器人停止”。
打包版把报告/知识库/标定/诊断产物写到 `%APPDATA%\RobanLab Doctor\workspace\`，
API Key 仍然只存在本地服务进程内存或启动环境变量。详见 [desktop/README.md](desktop/README.md)。

### Windows 原生客户端（PySide6 + Qt Quick/QML）

`windows/RobanLabConsole/` 是按 macOS SwiftUI 源码 1:1 复刻的 Windows 原生客户端：界面由 QML 绘制，
状态与 API/SSE 由 Python `AppState` 驱动，后端复用 `client/server.js`，安全门禁不变；支持
「描述问题（附当前 IP）→ 自动 SSH 验证 → 现场实测」与逐次批准的控制读实测。

```powershell
cd windows\RobanLabConsole
python py\main.py           # 开发运行
python package_native.py    # PyInstaller 打包（含 backend/ 与 runtime/node.exe）
```

详见 [windows/RobanLabConsole/README.md](windows/RobanLabConsole/README.md)。

### 原生 macOS 客户端（SwiftUI）

`macos/RobanLabConsole/` 是同一前端的 SwiftUI 原生转写：会话流、运行卡、审批/控制读弹窗、
知识库/报告/标定/视觉诊断页面与模型对话全部由 Swift 绘制，后端仍是 `client/server.js`，
所有安全门禁在服务端原样生效。

```bash
npm run mac           # swift build + 组装 dist/RobanLab Console.app
open "dist/RobanLab Console.app"
```

打包后的 `.app` 带图标，**双击即可启动**：应用会自动探测仓库路径并拉起本地服务
（`node client/server.js`），不需要先开终端；也可以在设置里手动指定仓库路径。
手动启动服务的等价命令是 `npm run client`。

关闭窗口或 ⌘Q 会**完全退出 App**，并结束由 App 启动的本地服务（手动启动的实例不受影响）；
若退出时有机器人任务在运行，会先提示风险，确认后请求服务端取消任务再退出。
`npm run mac:test` 运行 18 个 Swift 测试（含对真实 server 的 PLAN_REQUIRED 门禁与 demo 运行 SSE 端到端、
主要视图的离屏渲染冒烟、关窗退出与本地服务清理）。会话与机器人 IP 同样只存进程内存；偏好只存主题、
SSH 默认、并发与服务地址。

## 5. 在 DSH（DeepSeek Harness）中使用

本仓库就是 DSH 的「项目级工具链」：把 DSH 会话的工作目录指向本仓库根目录，
`.dsh/` 下的技能与命令会被自动发现。有四种使用方式：

### 方式 A：项目技能 `roban-auto-repair`（推荐日常入口）

`.dsh/skills/roban-auto-repair/SKILL.md` 注册为 DSH 技能。在 DSH 会话里用自然语言即可触发：

> “检测机器人” / “机器人自检” / “自动修复故障” / “看看知识库有没有经验” / “dry-run 一下”

技能会按意图路由到对应 CLI（只读默认，`--confirm` 必须先得到用户明确确认），
回答“官方怎么做 / 规格是什么”时先查 `knowledge/INDEX.md`。

### 方式 B：斜杠命令（需安装 `dsh-slash-command-filesystem` 插件）

`.dsh/commands/*.md` 被该插件注册成原生命令：

| 命令 | 作用 |
|---|---|
| `/roban-detect [IP] [说明]` | 只读检测（selfcheck + plan），不修复 |
| `/roban-dual-check [IP-A] [IP-B] [dry-run\|confirm]` | 双机对照自检：只修复「本机异常、对侧正常」的差异项 |
| `/roban-workflow [IP] [confirm\|dry-run]` | 调用 DSH `workflow` 工具执行完整修复编排，默认 dry-run |
| `/roban-calibrate [IP] joint=7 expected=0 actual=3.2 sign=1` | 零位标定：生成候选 offset / 补丁 / apply 脚本 |
| `/roban-calibrate-motion [IP]` | 手动转动识别关节 ID → 手动归零 → 生成补丁 |
| `/roban-visual-diagnosis [IP] [故障描述]` | 泛用视觉诊断：描述 + 图片 + 可选只读证据 |

命令文档是普通 Markdown（frontmatter 写 `description` / `argument-hint`，正文是给模型的提示词，
`$ARGUMENTS` 接收参数），新增/修改即时生效。

### 方式 C：DSH `workflow` 工具（多代理编排）

在 DSH 里明确要求“用 workflow 跑机器人自动修复”，模型读取
[workflow/dsh-workflow.js](workflow/dsh-workflow.js) 作为 `script`，传：

```json
{ "host": "<用户提供的 IP>", "confirm": false, "motionApproved": false, "stopPlan": "" }
```

编排链路：读取 ATTENTION → 检测代理 → 并行分析（根因 / 知识库）→ 修复代理（`confirm=true` 才真修）→ 报告代理。
确定性逻辑仍在 Node workflow 里执行，编排层不绕过安全审查、冷却期与 `blocked` 状态。
`templates/dsh-analysis-workflow.js` 则是只做解释/排序的 LLM 分析层模板。

### 方式 D：直接 bash 跑 Node CLI

DSH 会话内直接执行第 3 节的命令，再把 `reports/` 里的 Markdown 报告提炼给用户。

> **路径说明**：除新增的 `roban-dual-check.md` 外，其余 `.dsh/commands/*.md` 与
> `workflow/dsh-workflow.js` 仍写死旧工作目录 `/Users/sujiye/Documents/大三上/智能交互机器人实验/final`。
> 克隆到别处使用时，把这些路径换成本仓库根目录即可（`cd` 到仓库根后相对路径本身不变）。

## 6. 知识库

| 目录 | 内容 | 用途 |
|---|---|---|
| `kb/` | 故障签名 → 修复剧本 → 复检判据（JSON），人工种子 + agent 习得 | 自动修复决策（K4 案例层） |
| `knowledge/` | 12 份官方/项目 PDF 转成的可搜索 Markdown、页码索引、官方自检项对照表 | 查“官方怎么做 / 官方规格”（K1 官方手册 / K5 基线 / K6 话题词表） |
| `knowledge/course/` | 核心课程脚本与官方接口示例模式（K2，5 篇） | 代码诊断、课程脚本排错 |
| `knowledge/archives/` | 常见实验/复测档案（K3，已脱敏 4 篇） | 历史实测事实与经验参考 |

知识库规则：只存经验不存命令，剧本动作必须命中 `skills/repair.js` 白名单；成功/失败都写 `kb/events.jsonl`；连续失败 ≥2 次标记 `degraded`；修复成功后冷却期内复发直接 `blocked` 转人工；所有写入自动 IP 脱敏。

**分层检索与调用热力图**（第二阶段）：

- `skills/knowledge-usage.js` 统一记录 4 个入口（手册检索 / 官方基线 / 话题纠错 / 案例库命中）与 K2/K3 检索埋点
  （`<ROBAN_DATA_DIR>/knowledge/usage-events.jsonl`，查询词与引用片段 IPv4 自动脱敏）；
- `GET /api/knowledge/heatmap` 返回 `axes`（K1–K6 × 故障域）、`matrix`（调用次数与命中率）、`recentCitations`（文档/页码/案例/时间）；
- 手册检索 `searchManualsLocal` 已升级为多关键词打分排序（同义词归一、页码级打分、官方手册优先），主对话 `search_manuals` 与代码诊断自动受益；
- 详细接口字段见 [`docs/PHASE2_BACKEND_CONTRACT.md`](docs/PHASE2_BACKEND_CONTRACT.md)。

**实验室 20 台验机底座**（第二阶段）：

- 设备台账（编号 ↔ IP ↔ 机型 ↔ 已知坏损关节）与批量并行只读体检：`/api/ledger*` 接口，`tools/ledger.example.json` 为 20 台模板；
- 批量体检（`workflow/ledger-batch.js`）按 IP 分锁并行（同 IP 串行），结果写入台账 `lastCheck` 并自动识别同名主机冲突；
- 单机综合报告 `GET /api/ledger/report?id=`（编号、IP、静态体检、健康关节运动检测与肉眼观察、坏损隔离说明、故障定性与换机建议、6 步验机向导）
  与 20 台总览台账 `GET /api/ledger/overview?save=1`（Markdown / CSV）；
- SSH 免密公钥批量部署/核对：`node tools/ssh-bootstrap.js --ledger ledger/devices.json [--check]`（临时密码只驻留内存）。

## 7. 安全边界（摘要）

四条硬规则（完整见 [ATTENTION/ATTENTION.md](ATTENTION/ATTENTION.md)，代码层每次执行前重新读取并强制）：

1. **知识库不得记录机器人 IP**，也不得从知识库/历史会话/报告取 IP；
2. **可能让机器人运动的指令必须逐次询问用户**，说明动作、范围、风险与立即停止方式；
3. **不得自行重启机器人或让关节断电/卸力**，只能建议用户手动处理；
4. **所有指令显式、可立即停止**：硬件急停/断电优先，其次终端 Ctrl-C；关闭网页或断开 SSH 不算停止。

当前唯一白名单自动修复动作：`restart-chin-camera`（非运动节点），前置条件为 BodyHub 不在
`walking/running/error`、`masterID=0`、`/dev/usb_cam` 存在，且修复后 `/chin_camera/image` ≥5 Hz 持续 5 秒。

客户端额外保证：

- 真实执行修复必须先有 ≤20 分钟的只读计划，且由服务端二次校验；一次计划只消费一次；
- 控制读每个阶段单独批准；取消运行只终止本地进程，界面明确提示机器人端可能继续执行；
- 模型上下文不含机器人 IP，工具结果做 IPv4 脱敏；API Key 只存在进程内存/环境变量；
- 默认只监听 `127.0.0.1`，非 GET API 校验同源，不提供任意命令入口；
- Agent 远程工具只作用于当前会话已连接的机器人（地址由服务端持有）；普通命令直接执行，高危命令需用户在 `exec_confirm` 弹窗批准，ATTENTION 禁止项（重启/卸力/写零位等）不执行；
  运行只读工作流永远不带 `--confirm`；用户描述含冒烟/焦味/过热/火花/跌落时服务端直接拒绝所有远程工具。

## 8. 已知基线（2026-11-19 实测）

- 机型 lemon-NUC8i3BEH / Ubuntu 16.04 / ROS Kinetic；BodyHub `preReady`，`masterID=0`；
- 22 个 ROS 节点、22 个关节角、`ScanServo` 1–22 全部在线；RealSense 16.5 Hz，下巴相机 13.3 Hz；
- 下巴相机存在启动竞态（知识库 `camera-chin-startup-order` 命中并修复成功），约 2.4 分钟后因 USB 链路复发——复发被冷却期识别并转人工；
- `dxlBulkRead` 间歇错误、温度 0 为无读数、IMU/SensorHub 短窗口无数据：均不判故障，人工确认优先。
