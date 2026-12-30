# RobanLab Console

> RobanLab Doctor 的本地客户端：把只读自检、知识库修复、零位标定、关节识别和视觉诊断，做成一个
> 会话式诊断工作台。风格参考 Claude / Codex / dsh 客户端，但把机器人安全边界做成了界面的一等公民。
>
> 可选接入 Anthropic Messages 兼容模型：像 DSH 里的 coding agent 一样，模型可多轮自主调用只读工具
> （机器人 SSH 执行 `robot_exec`[全权限，高危需人工批准]、靶向实测、只读工作流、学生代码诊断、手册/知识库/仓库源码）收集证据，再提交动作卡；
> 高危命令、控制读、真实修复与代码写入必须由用户在确认弹窗/动作卡中批准。
>
> 同契约的原生 macOS 版（SwiftUI，无 WebView）见 [../macos/RobanLabConsole/README.md](../macos/RobanLabConsole/README.md)，后端复用本服务的 HTTP/SSE。

![RobanLab Console](docs/screenshots/02-welcome-light.png)

## 为什么是“本地 Web 客户端”

- **零运行时依赖**：与后端 `workflow/`、`skills/` 的零依赖原则一致，不需要 Electron/Tauri 也能跑。
- **直接复用现有能力**：通过新的 `workflow/ui-adapter.js` 复用同一批 skill 和 workflow，
  不改变原有 CLI、dsh 技能和测试的行为。
- **跨平台**：Windows / macOS / Linux，只要有 Node 18+ 和浏览器。
- **易演示**：课程答辩时一条命令启动，手机也能打开（`CLIENT_HOST=0.0.0.0`，仅限可信局域网）。
- **可选桌面外壳**：`desktop/` 用 Electron 包装同一个本地服务，提供窗口、菜单、单实例和
  退出警告，可打包成免安装 exe；业务逻辑与安全门禁没有第二份实现。见
  [desktop/README.md](../desktop/README.md)。

![桌面版](docs/screenshots/25-desktop-welcome.png)
![连接即时验证](docs/screenshots/26-connect-verified.png)

## 功能一览

| 能力 | 界面入口 | 是否接触机器人 |
|---|---|---|
| 只读自检 + 归因 | 会话输入 / 快捷卡 / `/selfcheck` | 只读 |
| 修复计划（知识库检索） | `/plan` 或修复计划卡 | 只读 |
| 自动修复 dry-run | `/auto` / “运行完整 dry-run” | 只读 |
| 真实执行修复 | 计划卡 → “确认执行修复…” → 二次确认 | 白名单动作，需服务端二次校验 |
| 零位标定 | 侧栏“零位标定” | 只读 offset + 生成补丁；apply 由人工完成 |
| 关节 ID 识别 | 零位标定 → “关节 ID 识别” | 逐次批准的控制读 |
| 视觉诊断 | 侧栏“视觉诊断”或上传图片 | 可选只读 probe；不上传外部服务 |
| 知识库 / 报告 / 安全规则 | 侧栏 | 只读本地文件 |
| 演示模式 | 首页“运行一次演示” / `/demo` | 不连接、不执行、不写文件 |
| 模型对话与自主调查 | 顶栏模型 chip / `/model` / 自由文本 | 多轮工具循环：`robot_exec`（读/改/运行全权限；高危需人工批准）、靶向实测、只读工作流、学生代码诊断、手册/KB/源码 |
| 模型动作卡 | 模型回复内的“下一步”卡片 | 点击后仍走客户端原有门禁，模型不会自动确认修复/写入/连接 |

![修复计划](docs/screenshots/04-plan.png)

![模型设置与 API Key](docs/screenshots/14-model-test-ok.png)
![模型动作卡](docs/screenshots/19-model-proposal.png)

## 快速开始

要求：Node.js **18+**（仓库在 Node 24 上验证），能免密 SSH 到机器人时才需要真实执行。

```bash
cd RobanLab_Doctor
node client/server.js
# 或
npm run client
```

打开终端打印的地址（默认 <http://127.0.0.1:8790>）。

- **没有机器人**：点击首页“运行一次演示”，用合成证据 + 真实规则/知识库体验完整流程。
- **连接机器人**：在首页或顶部“连接机器人”里输入**当前** IP。IP 只保存在本次进程内存。
  未配置免密公钥时可在连接弹窗填写 **SSH 密码（可选）**：仅保存在本次会话服务进程/页面内存，不写入设置、磁盘、日志、报告或知识库，断开连接即清除；可勾选“同时把本机公钥安装到机器人”把公钥写入 `~/.ssh/authorized_keys` 后丢弃临时密码，下次免密连接。
- **接入模型（可选）**：点顶栏模型chip，或输入 `/model`，填写 API Key、Base URL 和模型名。
  Key 只进入本地客户端服务进程内存；保存后浏览器不再携带它，也不会写入磁盘、`localStorage`、
  报告或知识库。重启客户端后需要重新输入（服务端环境变量密钥除外）。
  Key 必须是服务商提供的纯 ASCII 密钥（英文/数字/符号）；中文、全角或空白字符会在提交前被拒绝。
  DeepSeek 的 Base URL 应填 `https://api.deepseek.com/anthropic`；只填域名会自动补全 `/anthropic`，
  避免请求错误的 `/v1/messages` 得到 404。
  **OpenCode Console / Go**：按量付费端点填 `https://opencode.ai/inference/anthropic`，
  Go 订阅端点填 `https://opencode.ai/inference/go/anthropic`（客户端会自动补 `/v1/messages`）。
  模型 ID 例如 `deepseek-v4.1-flash`、`deepseek-v4.1-flash-ultra-fast`；带 `-free` 的免费模型
  只能在 OpenCode 客户端内使用，第三方客户端会收到 403。模型代理会自动附带 OpenCode 要求的
  `x-opencode-session` 会话头与 `user-agent`；Go 端点还要求工作区在 Settings › Privacy 中允许
  对应模型区域（DeepSeek V4.1 Flash 需选择 Global）。若报 “billed from your balance … balance is
  empty”，说明当前用的是按量付费端点且余额不足：充值，或改用 Go 端点。
- **换端口**：`CLIENT_PORT=8791 node client/server.js`。
- **局域网访问（手机/答辩投屏）**：`CLIENT_HOST=0.0.0.0 node client/server.js`。
  客户端没有登录鉴权，只应在可信局域网使用。

也可以在启动前用环境变量提供模型配置（推荐 `ROBAN_MODEL_*`，避免与其它工具混淆）：

```bash
ROBAN_MODEL_BASE_URL=https://api.deepseek.com/anthropic \
ROBAN_MODEL=deepseek-flash[1m] \
ROBAN_MODEL_API_KEY=<your-key> \
npm run client
```

兼容读取 `ANTHROPIC_BASE_URL` / `ANTHROPIC_MODEL` / `ANTHROPIC_AUTH_TOKEN` / `ANTHROPIC_API_KEY`。
启动日志只显示 provider、模型名和来源（env/memory），不会打印 Key。未配置密钥时，
自由文本自动回退到本地确定性意图路由，只读/修复/标定流程仍可正常使用。

> 机器人 IP 必须来自你当前知道的地址；不要从历史报告、知识库或旧会话里找 IP。
> API Key 也不要粘贴到聊天、报告或截图中。

## 安全设计：界面不是提示词，是门禁

| 规则 | 客户端行为 |
|---|---|
| IP 不得写入知识库 | 地址只存在会话内存；不写 `localStorage`、日志、知识库；历史报告中的 IP 只作为证据展示，不用于连接 |
| 确认地址即验证 SSH | 点击“连接并验证”后立即执行只读 `hostname`；成功才登记为“SSH 已验证”，失败保留弹窗并显示 stderr 摘要 |
| SSH 失败不得伪造故障 | SSH 探测失败时只报告连接问题，跳过其余检查，避免把空数据误判为硬件故障 |
| 执行前必须确认 | 真实修复必须先有 ≤20 分钟的只读计划；服务端校验计划存在、地址一致、无 blocked/violation、已勾选确认；**一次计划只消费一次**，执行后必须重新计划 |
| 运动必须逐次批准 | 含运动动作时，确认框强制“运动批准”勾选 + 立即停止方式；关闭网页/断开 SSH 明确不算停止 |
| 控制读逐次批准 | 关节识别每个阶段单独弹窗，说明 `StateJump setStatus → reset` 的影响、前置条件与退出保护 |
| 不得自行重启/卸力 | 界面没有这些按钮；标定 apply 脚本只生成、不执行，必须由人工运行并手动重启 BodyHub |
| ATTENTION 最高优先级 | 每次运行前由后端重新读取；不可读取时欢迎页和执行入口都会阻止 |
| 模型不得绕过门禁 | 模型可用 `robot_exec` 在机器人上执行任意 shell 命令（含改文件/运行脚本）；高危命令返回 `APPROVAL_REQUIRED` → `exec_confirm` 动作卡 → 用户勾选确认后 `/api/robot/exec` 才执行；ATTENTION 规则 3 禁止项（重启/卸力/写零位/写寄存器等）始终拒绝。控制读、修复与连接仍必须走原有计划/确认门禁。机器人地址只由服务端持有，模型上下文不含 IP，工具结果做 IPv4 脱敏；冒烟/焦味等高风险描述时服务端拒绝所有远程工具 |
| API Key 最小化 | Key 只存于客户端服务进程内存或启动环境变量；不写磁盘、`localStorage`、日志、报告、知识库，也不会回显给浏览器 |

安全色语义：

- **薄荷绿**：只读、安全、可继续。
- **安全橙**：真正接触/运动、需要二次确认。
- **红 / 琥珀**：故障、阻止、警告。
- **石板灰**：未知/不判故障。

![确认执行](docs/screenshots/09-approval.png)

## 交互与页面

- **会话时间线**：用户请求 → 运行卡（阶段、耗时、实时日志）→ 结论/证据/计划/修复/复检卡片。
- **右侧上下文栏**：运行轨迹、机器人指标、知识库命中、报告。
- **命令**：`/selfcheck`、`/plan`、`/auto`、`/repair`、`/calibrate`、`/identify`、`/diagnose`、
  `/report`、`/kb`、`/safety`、`/connect`、`/demo`、`/model`。
- **自然语言意图**：配置模型后，自由文本交给模型 Agent：描述故障时会主动调用只读工具取证/诊断，
  再给出结论并提议下一步动作；未配置时使用本地确定性路由，例如“先自检”“看一下修复计划”“确认执行修复”“右臂抬不起来”。
- **模型消息**：思考过程可折叠、增量流式文本、工具 chip、动作提案卡、停止按钮；
  提案卡明确标注“由客户端安全流程执行；模型不会自动运行”，真实修复/代码写入仍需用户在确认框批准。
  Agent 工具：`robot_exec`（机器人 SSH 全权限执行；高危需 `exec_confirm` 人工确认）、`robot_run_tests`（自选靶向实测项）、
  `run_diagnosis_workflow`（只读工作流）、`diagnose_student_code`（学生代码诊断+补丁草案）、
  `search_manuals`、`read_repo_file`、`search_kb`、`inspect_student_script`、`render_widget` 等；工具循环默认不限制轮数，
  由模型自行收尾或用户点击“停止”中止（如需调试限制可显式设置 `ROBAN_AGENT_MAX_ROUNDS` 为正整数）。
  对声明 `supportsWidgets` 的客户端（macOS Swift / Windows 原生客户端），`render_widget` 会在回答下方渲染只读活动窗口
  （`choices` 快捷回复 / `motion_panel` 运动测试规划 / `fleet_panel` 实验室台账总览，SSE `widget` 事件，每次回复最多 3 个）；
  窗口交互由客户端完成，不执行运动、不修改台账，工具结果不含机器人 IP。
- **零位标定**：关节选择、期望/实测角、capture JSON、候选 offset、备份/补丁/apply 脚本、复检。
- **关节识别**：基线 → 手动转动 → 识别变化量 → 手动归零 → 生成 offset。
- **视觉诊断**：描述 + 图片 + 结构化视觉观察 + 可选只读 probe/selfcheck。
- **知识库 / 报告**：案例详情、审计日志、Markdown 阅读器、下载。
- **安全规则**：完整 ATTENTION + 界面门禁说明。
- **视觉**：Hypergryph 招聘站式工业编辑风：纸面网格、墨黑、酸绿 `#c5e801`、
  1px 硬边、Bahnschrift 展示字、编号快捷卡、巨型描边水印与硬投影；
  浅色档案（默认）/ 深色战术双主题，实现在 `public/theme-hypergryph.css`，不改变任何功能选择器。
- **响应式**：桌面三栏；≤1220px 右侧栏变抽屉；≤980px 侧栏变抽屉；移动端精简首屏视觉。

![知识库](docs/screenshots/06-kb.png)
![安全规则](docs/screenshots/07-safety.png)

## 架构

```text
浏览器 (client/public, 原生 ES Modules)
   │  fetch / SSE（运行事件 + 模型流）
   ▼
client/server.js（零依赖 HTTP）
   ├── spawn + env(ROBAN_HOST…)，仅白名单参数
   │      ▼
   │   workflow/ui-adapter.js（NDJSON 事件）
   │      │  runTask / skills
   │      ▼
   │   workflow.js · calibration-workflow.js · general-diagnosis-workflow.js
   │      │
   │      ├── skills/*（ssh-run、selfcheck、diagnose、repair-parallel、learn…）
   │      ├── kb/ · reports/ · calibration/ · diagnosis/
   │      └── ATTENTION/ATTENTION.md（每次运行前重新读取）
   └── client/model.js（可选 Anthropic Messages 兼容代理 · 自主诊断 Agent 循环）
          ├── 只读本地工具：get_attention / get_last_run / search_kb / search_manuals /
          │                list_reports / read_report / read_repo_file / inspect_student_script
          ├── 只读机器人工具（仅当前会话已连接机器人，地址不进模型上下文）：
          │   robot_exec（读/改/运行全权限，高危经 exec_confirm 人工确认）/ robot_run_tests / run_diagnosis_workflow（永不带 --confirm）
          ├── diagnose_student_code → 多轮学生代码诊断 Agent + 补丁草案（不写文件）
          ├── render_widget → 活动窗口（choices 快捷回复 / motion_panel 运动规划 / fleet_panel 台账总览，仅声明支持的客户端）
          └── propose_action → 动作卡 → 用户点击 → 上面同一套安全门禁
```

模型只收到压缩后的会话上下文和工具结果：不含机器人 IP/主机名，结果中的 IPv4
还会在服务端脱敏。模型不能直接连接机器人、写文件或执行任意 shell：远程查询只放行
`skills/robot-read.js` 风险分级：普通读取/修改/运行直接执行；StateJump/rostopic pub/rosparam set/roslaunch/sudo 等高危操作需用户在 `exec_confirm` 弹窗逐次批准；重启/卸力/写舵机寄存器/写 offset.yaml 等 ATTENTION 禁止项永不执行。

适配层只把现有的确定性 workflow 变成流式事件，不改变安全逻辑：

- `phase`：阶段开始/结束/跳过；
- `log`：skill 日志（适配层对常见 IPv4 做脱敏）；
- `patch`：阶段快照（checks / plans / safety / offset…）；
- `result`：最终结构化结果；
- `done`：退出状态。

服务端把它们通过 SSE 转发给浏览器，并强制执行：

- 同一时间只允许一个机器人任务；
- 真实修复必须先有计划（20 分钟有效）；
- 控制读必须带 `controlApproved`；
- 文件读取只允许报告/标定/诊断目录，拒绝路径穿越；
- 不提供任意命令或任意 shell 入口（Agent 远程工具也只接受只读白名单内的单条命令）；
- 默认只监听 `127.0.0.1`，CSP 禁止外部脚本；
- 非 GET API 校验 `Origin` 与 `Host` 一致，降低本地服务被跨站页面触发的风险；
- 模型 Key 只存在服务进程内存/启动环境变量；API 响应、页面和日志都不回显；
- 模型工具是固定白名单：只读本地/远程工具 + 动作卡提议；`propose_action` 的参数按枚举解析，非法动作直接拒绝；
- Agent 的只读工作流复用同一套 `startRun` 互斥锁（同一时间仍只允许一个机器人任务），停止对话会取消其尚未结束的工作流；
- 同时最多 2 个模型流，避免本地服务被并发拖垮。

## 主要 API

| 方法 | 路径 | 作用 |
|---|---|---|
| GET | `/api/status` | 服务、安全规则、报告/KB 计数、活动任务 |
| GET | `/api/attention` | 完整 ATTENTION + SHA-256 |
| POST | `/api/sessions` | 新建内存会话 |
| POST | `/api/connect` | 登记地址前立即执行只读 SSH 验证（`hostname`，支持密钥或内存临时密码 `password`；可选 `installKey` 安装公钥），成功才写入会话内存，响应不回显密码 |
| POST | `/api/runs` | 白名单运行：workflow / calibration / joint-identify / visual / demo |
| GET | `/api/runs/:id/events` | SSE 事件流（支持重连回放） |
| POST | `/api/runs/:id/cancel` | 终止本地进程（物理停止请使用现场急停或断电） |
| GET | `/api/kb` | 案例 + 审计日志（IP 脱敏） |
| GET | `/api/reports` · `/api/report` | 报告列表 / Markdown |
| GET | `/api/calibration` | 标定产物索引 |
| POST | `/api/uploads` · `/api/observations` | 本地图片 / 视觉观察 JSON |
| GET | `/api/model` | 模型是否配置、来源（env/memory）、provider、模型名；不含 Key |
| POST | `/api/model/config` | 保存 Base URL/模型/可选的新 Key（只进进程内存） |
| POST | `/api/model/test` | 用当前配置做一次真实连通性测试 |
| POST | `/api/model/clear` | 清除内存 Key，回退到环境变量（如果有） |
| POST | `/api/chat` | 模型流式对话（SSE：start/thinking/delta/tool/widget/proposal/done；`widget` 仅在客户端上下文声明 `supportsWidgets=true` 时出现） |

## 测试

```bash
# 客户端服务集成测试（假装连接 192.0.2.x，不接触机器人）
npm run client:test

# 后端原有测试
node --test tests/auto-repair.test.js
node --test tests/safety.test.js
node --test tests/calibration.test.js
node --test tests/general-diagnosis.test.js
```

集成测试覆盖（10 项）：静态页面、ATTENTION、计划门禁（428 PLAN_REQUIRED）、控制读门禁、
单任务串行、演示 SSE 全链路、路径穿越、知识库脱敏、未知 action 拒绝、跨站 POST 拒绝，
以及模型配置不回显 Key、未配置时 428、非法 Base URL/Key 拒绝、DeepSeek 根地址自动补全 `/anthropic`。

默认测试显式清空模型环境变量，不会调用真实模型端点。本次交付另用 Playwright + 真实
DeepSeek 端点做了 UI 实测：保存/测试/清除 Key、流式回复、知识库工具、自检动作卡 →
连接门禁、演示动作卡 → 实际运行、停止回复、新会话隔离和移动端弹窗；截图为
`docs/screenshots/13-*` 到 `24-*`。

## 目录

```text
client/
├── server.js                  # HTTP 启停与桌面端调用入口
├── server/                    # 路由、会话、任务、设备互斥、Agent 服务与文件访问
├── model.js                   # 模型服务入口与配置
├── model/                     # 协议、工具目录、调用分派、流式消息、动作卡与活动窗口（widgets.js）
├── public/
│   ├── index.html             # 应用壳 + SVG 图标
│   ├── styles.css             # 基础布局与组件
│   ├── theme-hypergryph.css   # Hypergryph 式工业编辑视觉层（双主题）
│   └── js/                    # app.js 启动，controllers/ 处理交互，views/ 生成页面
├── test/server.test.js        # node:test 集成测试
├── docs/
│   ├── DESIGN.md              # 设计说明书
│   └── screenshots/           # 设计稿截图
└── README.md
desktop/                       # 可选 Electron 外壳（main.js / 图标 / 桌面说明）
workflow/ui-adapter.js         # 新增：面向客户端的 NDJSON 适配层
```

## 已知边界

- **模型是自主诊断 Agent，但不是执行器**：配置 Key 后自由文本走模型；模型可多轮调用只读工具
  （含 `robot_exec` 全权限 SSH、靶向实测、只读工作流、学生代码诊断）自主取证；高危命令、控制读、真实修复与代码写入
  仍必须由用户在确认弹窗/动作卡中批准。未配置 Key 时回退本地确定性路由/固定脚本。模型可能出错或编造，
  检查结果仍以 workflow/工具证据为准。
- **Key 生命周期**：只存在客户端服务进程内存或启动环境变量；重启客户端后内存 Key 失效。
  不要把 Key 放进聊天、报告、截图或共享终端历史。
- **模型端点必须兼容 Anthropic Messages API**：默认 DeepSeek Anthropic 端点；也支持其它兼容网关。
  Base URL 必须 HTTPS（仅 localhost 允许 HTTP）。
- **会话不落盘**：刷新页面会丢失会话与地址，这是有意的 IP 最小化设计。
- **历史报告可能含 IP**：报告页有提示，这些 IP 不会被用于连接。
- **取消运行**：只终止本地 workflow 进程；机器人端已排队的指令可能继续执行，界面会明确提示。
- **SSH 失败诊断**：自检会展示 `ssh` 的退出码和 stderr 摘要（IP 脱敏），并提示超时/拒绝/认证/主机密钥/算法等常见原因；
  连接失败时不再继续生成相机、ROS、舵机等伪故障。桌面版在 Windows 上优先使用 Git for Windows 的
  OpenSSH，可用 `ROBAN_SSH_BIN` 覆盖。
- **安全最终真值在机器人现场**：软件只是证据，任何运动都必须现场有人能执行急停/断电。
- **Windows 行尾**：远端 bash 脚本通过 stdin 发送前会统一转成 LF（`ssh-run.normalizeInput`），
  避免 CRLF 导致 Linux 端出现 `$'\r': command not found`；`.gitattributes` 也固定 `*.sh` 使用 LF。
- **不提供鉴权/HTTPS**：默认仅本机；绑定 `0.0.0.0` 时请自行评估局域网风险。
- **桌面包未签名**：`npm run desktop:dist` 生成的便携 exe 没有代码签名，Windows SmartScreen
  可能提示“未知发布者”；桌面外壳只负责窗口与进程生命周期，安全门禁仍在本地服务端。

更完整的设计取舍、信息架构、流程与视觉规范见 **[docs/DESIGN.md](docs/DESIGN.md)**。
