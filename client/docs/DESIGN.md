# RobanLab Console · 客户端设计说明书

> 版本：1.6 · 2026-12-10（确认地址即 SSH 验证；失败诊断；Electron 桌面外壳与 Windows 便携包）
> 配套后端：RobanLab Doctor（Node workflow + skills，零运行时依赖）
> 实现位置：`client/` · 桌面壳：`desktop/`

![欢迎页](screenshots/02-welcome-light.png)

## 1. 产品定位

### 1.1 一句话

**一个面向 Roban 人形机器人的本地诊断工作台**：用会话式界面驱动只读自检、知识库修复、
零位标定和视觉诊断，并把“什么能做、什么必须人工确认、什么绝对不能做”变成可操作的界面。

### 1.2 参考对象与取舍

| 参考 | 借鉴 | 不照搬 |
|---|---|---|
| **Claude 客户端** | 会话时间线、工具调用卡、权限确认、流式思考/停止 | 不做通用聊天为主入口；模型是诊断任务的解释与提议层 |
| **Codex** | 工作台式布局、运行日志、项目/会话导航、状态透明 | 不做代码 diff/IDE；用“证据/计划/复检”替代代码变更 |
| **dsh（DeepSeek Harness）** | 命令优先、斜杠入口、确定性 workflow、安全边界 | 不做终端 TUI；自由文本在配置模型后交给模型，未配置时本地路由 |

设计目标不是“再做一个聊天框”，而是让**证据链**、**知识库命中**、**安全门禁**和
**人工在环**在界面上同样清晰。

### 1.3 三个设计原则

1. **证据先于结论**：先展示 OK/WARN/FAIL/UNKNOWN 与原始检查项，再给候选原因；未知不等于故障。
2. **安全先于效率**：只读默认、执行必确认、控制读逐次批准、运动必须有停止方案。
3. **人工在环**：软件不假装能读到物理真值；标定、重启、写入 offset 都明确交给人工。
4. **模型自主调查，但不改状态**：模型像 DSH 里的 coding agent 一样，可多轮调用只读工具
   （robot_exec 全权限 SSH、靶向实测、只读工作流、学生代码诊断、手册/源码/KB）自主取证；
   普通命令/写文件/运行脚本直接执行，高危命令先返回 APPROVAL_REQUIRED，经 exec_confirm 动作卡由用户逐次批准；
   ATTENTION 禁止项（重启/卸力/零位/寄存器）始终拒绝。

## 2. 用户与核心任务

| 用户 | 目标 | 界面支持 |
|---|---|---|
| 课程学生 / 实验者 | 快速确认机器人是否正常、演示完整闭环 | 演示模式、自检结果、知识库和报告 |
| 现场维护者 | 判断故障、选择修复方案、保留审计证据 | 故障单元、KB 命中、dry-run、二次确认、复检 |
| 标定操作者 | 在不写机器人的前提下生成候选 offset | 人工测量、capture、备份/patch/apply 脚本、复检 |
| 教师 / 评审 | 看懂系统如何遵守安全边界 | ATTENTION 页面、审批弹窗、测试覆盖 |

## 3. 信息架构

```text
┌───────────────┬──────────────────────────────────────┬─────────────────┐
│ 侧栏            │ 主工作区（会话 / 页面）                │ 运行上下文        │
│                │                                      │                 │
│ 品牌            │ 顶栏：会话名 · 机器人 · ATTENTION      │ 运行 / 机器人      │
│ 新建会话        │                                      │ 知识库 / 报告      │
│ 会话列表        │ 欢迎页 / 消息时间线                    │                 │
│ 知识库          │ 运行卡 + 结果卡                       │ 实时阶段           │
│ 报告            │                                      │ 指标 / 日志        │
│ 零位标定        │ 编辑器：输入 / 附件 / 命令             │ 命中 / 报告        │
│ 视觉诊断        │                                      │                 │
│ 安全规则        │                                      │                 │
│ 机器人状态      │                                      │                 │
└───────────────┴──────────────────────────────────────┴─────────────────┘
```

### 3.1 路由

| 路由 | 页面 | 说明 |
|---|---|---|
| `#/` | 会话 | 欢迎页 + 消息时间线 |
| `#/kb` | 知识库 | 案例卡片、搜索/筛选、审计日志 |
| `#/reports` | 报告 | 报告列表 + Markdown 阅读器 |
| `#/calibration` | 零位标定 | 标定表单、识别流程、产物 |
| `#/diagnosis` | 视觉诊断 | 描述/图片/观察 → 候选原因 |
| `#/safety` | 安全规则 | ATTENTION 全文 + 界面门禁说明 |

### 3.2 会话模型

- 一个会话 = 一组消息 + 一个当前机器人地址 + 若干运行记录 + 最近一次修复计划。
- **会话只存在内存**：刷新页面会丢失地址和会话，这是 IP 最小化设计。
- 一个运行 = `phases[] + logs[] + patches + result`；结果卡从 `run.result` 渲染。
- 模型消息是另一种消息：`kind:"model"`，带流式文本、思考过程、工具 chip、动作卡和用量；
  与运行消息共用时间线，但不会伪造运行结果。
- 左栏会话状态点：灰色空闲、薄荷绿运行中、绿色成功、红色失败。

## 4. 核心流程

### 4.1 只读自检

```mermaid
flowchart LR
  A[用户: 输入 IP 并确认] --> B[立即只读 SSH 验证<br/>hostname]
  B --> C[安全审查]
  C --> D[只读 probe]
  D --> E[规则自检]
  E --> F[归因]
  F --> G[结论/检查/候选原因]
  G --> H[可选: 查看修复计划]
```

- 结果第一屏是**结论**（发现 2 项故障），第二屏是**检查明细**，异常优先；
- 未知项写明“事件式发布/未接入，不判故障”，避免被当成故障；
- 右上上下文栏可查看机器人指标和历史运行。

![自检结果](screenshots/03-demo-result.png)

### 4.2 修复计划 → 二次确认 → 并行修复 → 复检

```mermaid
flowchart TD
  A[只读计划] --> B[故障单元归并 + KB 检索]
  B --> C[计划卡: ready / manual / blocked]
  C --> D{dry-run?}
  D -- 是 --> E[完整演练，不接触机器人]
  C --> F[确认执行]
  F --> G[确认弹窗: 动作/KB/安全/计划年龄]
  G --> H[勾选确认]
  H --> I{含运动?}
  I -- 是 --> J[运动批准 + 停止方式]
  I -- 否 --> K[POST auto --confirm]
  J --> K
  K --> L[服务端二次校验]
  L --> M[并行执行 + 整体复检]
  M --> N[经验回写 KB + 报告]
```

关键 UI：

- **计划卡**把“可执行 / 人工 / 阻止”分开，不把人工项混入执行队列；
- 知识库命中显示案例名与 score，`degraded`、复发、冷却期都有显式标签；
- “确认执行修复…”在没有计划、没有连接、计划过期、安全未通过或演示模式下**直接禁用**，
  并给出 title 原因；
- 确认弹窗展示：动作、知识库依据、安全审查、计划年龄、复检承诺、服务端二次校验说明；
- **一次计划只消费一次**：开始真实执行后，客户端与服务端都会清空该计划；再次执行必须重新运行只读计划，
  避免同一份计划被重复确认；
- 真实执行后仍要**整体复检**，复检通过才写“有效经验”。

![确认执行](screenshots/09-approval.png)
![修复计划](screenshots/05-plan-actions.png)

### 4.3 零位标定（人工在环）

```mermaid
flowchart LR
  A[选择关节/层] --> B[人工测角或 capture]
  B --> C[生成候选 offset]
  C --> D[备份 + patch + apply 脚本]
  D --> E[人工 apply]
  E --> F[人工重启 BodyHub]
  F --> G[只读复检 offset]
  G --> H[人工复测机械角度]
```

- 表单有 `sign`、期望/实际角、capture JSON、现场备注；
- 偏差 >15° 警告机械问题，>45° 直接阻止软件补偿；
- 候选 offset 卡用“当前 5.00° → 候选 8.20°”的视觉对比；
- 三个文件（备份/补丁/apply 脚本）可点击查看原文；
- 明确写出 **agent 不执行 apply、不重启 BodyHub、不移动关节**；
- 标定页提供常驻的“apply 之后复检”入口：即使刷新页面或隔天回来，也能直接输入关节与候选 offset
  做只读复检，不需要重新生成一次补丁；
- “复检”只读读取 offset 并比对，强调“数值匹配 ≠ 机械零点正确”。

![零位标定](screenshots/08-calibration.png)

### 4.4 关节 ID 识别（控制读）

- 三步：基线 → 手动转动一个关节 → 读取零点；
- 每一步都弹**控制读批准**窗口：说明 `StateJump setStatus → reset`、前置条件、trap 释放、
  立即停止方式；批准是逐次有效的；
- 识别结果展示 Top 5 变化量条形图；`ambiguous` / `no_clear_motion` 明确不猜；
- 零点读取后可一键带入标定表单（`actualAngle = zeroAngle`, `sign = -1`）。

![关节识别](screenshots/10-identify-light.png)

### 4.5 视觉诊断

- 描述 + 部位 + 时间 + 变化 + 报错 + 图片；
- **视觉观察由人填写**：场景、姿态、受影响部位、线缆、接头、LED、屏幕、损伤、
  可见事实、无法确认；
- 图片只保存到本地 `diagnosis/images/`，不上传外部服务；
- 结果把“可见事实 / 无法确认 / 候选原因 / 下一步检查 / 白名单动作”分开；
- 冒烟/焦味/过热/跌落等红旗先阻止后续动作。

### 4.6 演示模式

- 用合成证据 + 真实规则 + 真实知识库跑一遍完整 dry-run；
- 不连接机器人、不执行修复、不写报告/知识库；
- 所有结果卡标注“演示”，计划卡的“确认执行”被禁用；
- 适合课堂演示和没有机器人时的 UI 验收。

### 4.7 模型对话与动作提案（可选）

模型层默认不启用；用户可在顶栏模型 chip 或 `/model` 里填写 API Key、Base URL 和模型名。
接口按 Anthropic Messages API 组织，默认指向 DeepSeek 的 Anthropic 兼容端点。

- **输入与保存**：密码输入框、显示/隐藏、保存并测试、清除内存密钥；保存后立即重建弹窗，
  输入过的 Key 不再留在 DOM；状态卡显示来源（进程内存 / 服务端环境变量）。
- **流式消息**：`thinking` 折叠、增量文本、工具 chip（运行中/完成/失败）、用量和耗时；
  可以随时停止，停止只中止模型流，不触碰机器人。
- **只读工具**：本地 `get_attention`、`get_last_run`、`search_kb`、`search_manuals`、`list_reports`、
  `read_report`、`read_repo_file`、`inspect_student_script`；机器人侧 `robot_exec`（任意 shell 命令；高危操作返回 APPROVAL_REQUIRED）、
  `robot_run_tests`（模型自选靶向实测项）、`run_diagnosis_workflow`（只读工作流，永不带 `--confirm`）；
  以及 `diagnose_student_code`（既有学生代码诊断 Agent + 补丁草案）。工具结果截断并在服务端做 IPv4 脱敏。
- **动作卡**：模型只能通过 `propose_action` 提交一个白名单动作（自检、计划、dry-run、
  修复确认、代码修复、标定、识别、视觉诊断、演示、连接、打开页面）。卡片必须由用户点击；
  点击后走与手动入口完全相同的连接/计划/确认/控制批准流程。
- **上下文**：只发送压缩后的 UI 上下文（安全规则 SHA、机器人连接状态、最近运行摘要、
  最近计划/标定/诊断摘要）和历史对话，不发送机器人 IP、主机名、用户名或端口。

![模型设置与 API Key](screenshots/14-model-test-ok.png)
![模型动作卡](screenshots/19-model-proposal.png)

## 5. 安全交互设计

### 5.1 门禁状态机

```mermaid
flowchart TD
  R[ATTENTION 可读?] -- 否 --> X[阻止所有运行]
  R -- 是 --> P[只读计划]
  P --> F{20 分钟内? 地址一致? ready>0? 无违规?}
  F -- 否 --> Y[428/409，要求重新计划]
  F -- 是 --> C[确认弹窗]
  C --> K{勾选确认?}
  K -- 否 --> C
  K -- 是 --> M{含运动?}
  M -- 是 --> S[运动批准 + 停止方案]
  M -- 否 --> E[提交 confirm]
  S --> E
  E --> V[服务端再次校验]
  V --> Z[执行 + 复检]
```

### 5.2 界面层的安全规则映射

| ATTENTION 规则 | UI 实现 |
|---|---|
| 1. 知识库不记录/不采用 IP | 会话内存地址；localStorage 只存主题/SSH 用户/端口/并发；KB API 掩码 IPv4；设置页明示不保存 IP |
| 2. 运动必须逐次批准 | 确认弹窗强制运动 checkbox + 停止方案；服务端校验 `motionApproved`/`stopPlan` |
| 3. 不得自行重启/卸力 | 无相关按钮；标定只生成 apply 脚本；控制读逐次批准；取消提示“本地终止 ≠ 机器人停止” |
| 4. 指令显式、可立即停止 | 运行卡显示阶段与日志；停止弹窗明确硬件急停优先、Ctrl-C、断连不算停止 |

### 5.3 模型层边界

| 风险 | 处理 |
|---|---|
| 模型直接执行机器人动作 | 没有写入/运动/控制读工具；只能提交动作卡，点击后走客户端原有门禁 |
| 模型滥用远程命令 | `robot_exec` 普通命令直接执行；高危命令（StateJump/rostopic pub/rosparam set/roslaunch/rosrun/重启非机器人服务/sudo/后台/厂商脚本等）必须经 `exec_confirm` 动作卡由用户勾选批准后 `/api/robot/exec` 才执行；ATTENTION 规则 3 禁止项始终返回 ATTENTION_FORBIDDEN；远端 timeout 限时；输出截断脱敏；grep 模式不参与关键词误报 |
| 模型看到机器人地址 | 客户端上下文不提供 IP/主机名/用户名/端口；机器人工具按会话内已连接地址在服务端执行；工具结果由服务端脱敏 |
| 高风险描述下继续实测 | 最近用户消息含冒烟/焦味/过热/火花/跌落时，服务端直接拒绝全部远程工具（`RED_FLAG_BLOCKED`） |
| 只读工作流被滥用 | `run_diagnosis_workflow` 仅允许 probe/baseline/selfcheck/diagnose/plan/auto，永不带 `--confirm`；复用 `startRun` 单任务锁；停止对话即取消 |
| 模型编造检查结果 | 系统提示明确“工具结果才是证据”；界面不把模型文本当运行结果，检查仍由 workflow 产生 |
| API Key 泄漏到磁盘/浏览器 | Key 只进服务端进程内存或启动环境变量；保存后弹窗重建；API 状态只返回 provider/model/source |
| 模型端点被恶意替换 | Base URL 必须 HTTPS（仅 localhost 允许 HTTP）；拒绝 URL 内嵌用户名/密码、查询串和锚点 |
| 模型流拖垮本地服务 | 同时最多 2 个模型流；上游超时 120 秒；可随时停止 |

### 5.4 文案原则

- 说“会真正接触机器人”，不说“安全执行”；
- 说“白名单动作不会让关节运动”，而不是泛泛的“安全”；
- 对未知/无数据明确写“不判故障”；
- 对 dry-run 明确“没有接触机器人”；
- 对演示明确“不会写入报告或知识库”；
- 对取消明确“机器人端已排队指令可能继续”。

## 6. 视觉系统

### 6.1 主题与参考

- **浅色档案**（默认）：`#f2f2ec` 纸面 + 墨黑 + 酸绿 `#c5e801`，适合白天与投影；
- **深色战术**：近黑网格 + 酸绿 + 白色机读标签，适合实验室与夜间；
- 双主题共享语义色，不靠颜色单独承载信息（同时有图标/文字）；
- 视觉参考：[Hypergryph 招聘官网](https://career.hypergryph.com/) 的工业编辑气质——
  纸面/网格、黑白灰、酸绿大色块、压缩大写标题、硬边与巨大水印。只学习构图、色彩与字体节奏，
  不使用其图片、Logo、代码或文案；
- 视觉层集中在 `client/public/theme-hypergryph.css`，在基础样式之后加载，不改任何功能选择器。

### 6.2 色彩语义

| Token | 浅色档案 | 深色战术 | 语义 |
|---|---|---|---|
| `--accent` | 酸绿 `#c5e801` | 酸绿 `#c5e801` | 只读、通过、可继续（黑字） |
| `--orange` | `#ff5c00` | `#ff7a1a` | 真实执行、物理动作 |
| `--fail` | `#c62525` | `#ff5a4a` | 故障、阻止 |
| `--warn` | `#8a6100` | `#e0b000` | 警告、人工 |
| `--unknown` | `#74746b` | `#8d8d82` | 未知、不判故障 |
| `--violet` | `#5b4b8a` | `#b9a6ff` | 知识库/习得/多证据 |

酸绿只用于实心块、选中态与状态标签，块内文字一律使用墨黑 `#141410`；不使用酸绿小字压在纸上。

### 6.3 字体与排版

- 展示：Bahnschrift SemiBold Condensed / Bahnschrift / DIN Alternate / Arial Narrow，
  中文回退 Microsoft YaHei / PingFang SC；
- UI：Helvetica Neue / Arial / Segoe UI / Microsoft YaHei；
- 数据与机读标签：Cascadia Mono / SF Mono / Consolas，小号、宽字距、全大写；
- 首屏：超大压缩标题，第二行放在酸绿块中；导语左侧有 3px 墨线；
- 正文 13.5px，中文行高 1.6–1.7；说明 9–11px；不使用衬线字体和渐变文字。

### 6.4 图形语言

- **全幅三栏**：无外边距、无圆角，侧栏与上下文栏用 1px 墨线分隔；
- **技术网格**：主区 24px/96px 两级淡网格，模拟工程图纸；
- **硬边与硬投影**：按钮、卡片、弹窗全部直角；关键弹窗与编辑器使用 4–12px 无模糊硬投影；
- **酸绿块**：选中导航、高亮标题、表头、关键状态和大 CTA 使用实心酸绿；
- **首屏构图**：酸绿竖条 + 黑色多边形碎片 + 黑/酸线稿机器人 + 巨型描边 “ROBAN” 水印；
- **编号快捷卡**：01–05 编号、黑色图标块、hover 整卡变酸绿；
- 线稿机器人：22 个关节、扫描线、测量弧、基座参考线，黑白线稿 + 酸绿关节；
- 状态：方形标签 + 图标 + 文字，不只靠颜色。

### 6.5 动效

- 机械式短缓动 `cubic-bezier(0.2, 0.75, 0.2, 1)`，140–220ms；
- 阶段运行：旋转图标 + 酸绿分段进度条；运行中使用斜纹进度；
- 结果滚动：完成后平滑滚到结果卡顶部；
- 机器人扫描线 / 悬浮标签：缓慢循环；移动端隐藏悬浮标签；
- 尊重 `prefers-reduced-motion`：关闭动画并移除背景模糊。

## 7. 技术架构

```mermaid
flowchart LR
  B[浏览器 / Electron 渲染进程<br/>原生 ES Modules] -->|fetch / EventSource| S[client/server.js]
  E[Electron 主进程<br/>可选桌面外壳] -->|启动 / 停止| S
  E -->|BrowserWindow<br/>sandbox + 无 Node| B
  S -->|spawn + 白名单参数| U[workflow/ui-adapter.js]
  U --> W[workflow.js / calibration / general]
  W --> K[skills/*]
  S --> D[(reports / kb / calibration / diagnosis)]
  S -->|SSE: phase / log / patch / result| B
  S --> M[client/model.js]
  M -->|HTTPS + 内存 Key| L[Anthropic Messages<br/>兼容模型端点]
  M -->|只读工具| D
  M -->|SSE: thinking / delta / tool / proposal| B
  A[ATTENTION.md] --> S
  A --> W
```

### 7.1 Web 核心与可选 Electron 外壳

- **核心仍是零运行时依赖的本地 Web**：现有后端就是 Node CLI，本地 Web 已覆盖需求；
  无构建、跨平台，课程答辩时一条命令即可启动；
- **桌面版没有第二套业务逻辑**：`desktop/main.js` 只启动同一个 `client/server.js`，
  用随机 `127.0.0.1` 端口加载同一套页面；安全门禁、模型代理、API Key 处理全部复用；
- **桌面边界**：渲染进程 `sandbox:true`、`contextIsolation:true`、无 Node；只允许导航到
  本地 origin；单实例锁；有活动任务时退出弹警告；窗口位置写入 `userData`，运行数据写入
  `%APPDATA%\RobanLab Doctor\workspace\`；
- 不用 Tauri 是因为 Electron 与现有 Node 服务、SSE、spawn 生命周期最接近，
  且 `asar:false` 能让 adapter/skill/template 继续按文件路径读取。

### 7.2 NDJSON 适配层

`workflow/ui-adapter.js` 不修改原 workflow，只复用同一批 skill 和 task，把运行变成事件：

| 事件 | 内容 |
|---|---|
| `hello` / `rules` | 任务信息 / ATTENTION SHA |
| `phase` | `start / done / skipped / error` + 耗时 |
| `log` | skill 日志（适配层脱敏常见 IPv4） |
| `patch` | 阶段快照（checks/plans/safety/offset…） |
| `result` | 结构化最终结果 |
| `done` | 退出码与总耗时 |

服务端通过 SSE 转发，支持断线重放。

### 7.3 服务端安全

- 默认只监听 `127.0.0.1`；
- 不继承 shell 中可能存在的 `ROBAN_*` 环境变量；
- 同一时间只允许一个机器人任务；
- 运行参数白名单，不接受任意 shell；
- 文件读取限制在报告/标定/诊断目录，拒绝路径穿越；
- 请求体大小限制、上传类型/大小校验；
- 非 GET API 校验 `Origin` 与 `Host` 一致，降低本地服务被跨站页面 POST 的风险；
- CSP `default-src 'self'`，不加载外部字体/脚本；
- 不把 IP 写入磁盘；会话在内存，进程退出即丢失；
- 模型 Key 只存在进程内存/启动环境变量，响应和日志不包含 Key；
- 模型工具固定白名单：本地只读工具 + `robot_exec`（风险分级：normal / approval / forbidden）+ 动作卡；动作卡参数按枚举校验，未知 action 返回 400。

### 7.4 模型代理与流式协议

`client/model.js` 是浏览器和模型端点之间的本地代理：

| 端点 | 作用 |
|---|---|
| `GET /api/model` | 配置状态（configured/source/provider/model/baseHost），不含 Key |
| `POST /api/model/config` | 保存 Base URL/模型/可选新 Key；空 Key 表示保持当前 Key；DeepSeek 根地址自动补 `/anthropic` |
| `POST /api/model/test` | 发送一次最小请求验证连通性，返回延迟与模型名 |
| `POST /api/model/clear` | 清除内存 Key，回退环境变量 |
| `POST /api/chat` | SSE 流：`start` → `thinking`/`delta`/`tool_start`/`tool_done` → `proposal` → `done` |

流式解析兼容 Anthropic Messages SSE：`thinking_delta`、`text_delta`、`input_json_delta`、
`message_delta`、`error`。Agent 工具循环默认不限制轮数，模型可连续多轮调用工具直到给出最终回答或
`propose_action`（由用户点击动作卡走安全流程）；仅在用户点击“停止”/连接中断时中止。可通过环境变量
`ROBAN_AGENT_MAX_ROUNDS` 显式设置正整数启用调试用轮数上限（达到上限的最后一轮关闭工具并强制文字结论）。`run_diagnosis_workflow`
会在工具调用内通过 `startRun` 启动只读工作流并等待其完成，返回与“最近运行”同结构的紧凑证据。
请求失败会清洗错误文本，避免把 Key 带进错误消息。

### 7.5 运行生命周期

```text
POST /api/runs
  → 服务端门禁（计划/控制批准/单任务）
  → spawn ui-adapter（env: ROBAN_HOST…）
  → SSE: run-start / rules / phase / log / patch / result / run-end
  → 浏览器更新运行卡与结果卡
  → 完成后刷新会话状态、报告计数、标定产物
```

## 8. 数据与卡片

| 结果 | 卡片 |
|---|---|
| 自检 | 结论（OK/WARN/FAIL/UNKNOWN + 分段条）→ 检查明细（异常优先，可展开） |
| 归因 | 发现列表、候选原因（置信度/证据标签）、待确认项 |
| 计划 | 单元表（组件/严重度/KB/来源/状态）→ dry-run 与确认执行 |
| SSH 失败 | 顶部显示“SSH 连接失败”，检查明细含退出码/脱敏 stderr 与原因提示；跳过其余检查 |
| 修复 | 并行结果（success/failed/blocked/manual/dry-run）、来源、尝试次数 |
| 复检 | 目标项 before → after、PASS/FAIL |
| 安全 | 规则 SHA、动作分类、运动警告、违规 |
| 知识库写入 | 新增事件/案例/更新案例；dry-run 时说明未写入 |
| 标定 | 规划、offset 差异、备份/patch/script、人工步骤、复检 |
| 关节识别 | 状态、Top 5 变化量、22 关节读数、下一步 |
| 视觉 | 症状、视觉证据（图片+可见事实/不确定性）、候选原因、报告 |
| 模型 | 思考折叠、流式文本、只读工具 chip、动作卡、用量/耗时、错误与停止状态 |

## 9. 响应式与可访问性

- **≥1220px**：三栏（侧栏 264 / 主区 / 上下文 372）；
- **≤1220px**：上下文栏变右侧抽屉，遮罩点击关闭；
- **≤980px**：侧栏变抽屉，主区全宽；
- **≤720px**：单列表单、2×2 状态、横向滚动表格、计划按钮换行；
- 键盘：`/` 命令、`↑↓` 选择、`Enter` 执行、`Esc` 关闭、`Ctrl/Cmd+K` 聚焦输入、
  `Ctrl/Cmd+N` 新会话；
- 所有状态同时有文字/图标；按钮/输入有 focus 样式；reduced-motion 支持。

## 10. 测试与验收

- **服务端集成测试**：`npm run client:test`（10 项）
  - 静态页面、ATTENTION、计划门禁、控制读门禁、单任务串行、演示 SSE 全链路、
    路径穿越、KB 脱敏、未知 action、跨站 POST；
  - 模型配置不回显 Key、未配置 428、非法 Base URL/Key 拒绝、DeepSeek 根地址自动补全 `/anthropic`；
- **后端原有测试**：auto-repair 26 项 / safety / calibration / general-diagnosis；
  SSH 失败短路用例确保连接失败不会被误报成相机/ROS/舵机故障；
- **真实模型 UI 实测（Playwright + DeepSeek）**：Key 保存/测试/清除、流式回复、
  知识库工具、动作卡 → 连接门禁、演示动作卡 → 实际运行、停止、新会话隔离、移动端；
- **手工视觉验收**：1440×1000 深/浅主题、390×844 移动端、连接/设置/审批/控制读/模型弹窗、
  知识库/报告/标定/识别/诊断/安全页；
- **桌面验收（Electron 45 + Windows 便携包）**：渲染进程无 Node、随机端口、单实例、
  演示任务子进程、API Key 弹窗、用户数据目录写入、退出警告取消/确认与临时目录清理；
- **演示模式**：没有机器人即可验证全部结果卡与安全文案。

## 11. 已知边界与后续

### 11.1 已知边界

- **模型可选但不可执行**：未配置 Key 时自由文本走本地确定性路由；配置后模型也只能只读与提议，
  不能绕过连接、计划、确认、控制批准。模型可能出错或编造，结论仍以 workflow/工具证据为准；
- **Key 生命周期有限**：只在进程内存/启动环境变量；重启客户端后内存 Key 失效，需要重新输入；
- 会话不持久化，刷新即丢失（IP 最小化）；
- 取消运行只终止本地进程，机器人端已排队指令可能继续；
- 历史报告可能包含 IP，界面会提示但不当作连接地址；
- 默认无鉴权/HTTPS，绑定 `0.0.0.0` 时需评估局域网风险；
- 桌面便携包未做代码签名，Windows SmartScreen 可能显示“未知发布者”；
- 视觉诊断的“看图”仍由具备视觉能力的操作者/上游代理填写观察，workflow 不自称能看图。

### 11.2 后续

1. **模型评测与成本控制**：为只读问答/动作提议建立小评测集，记录延迟、token 与误提议率；
2. **会话持久化**：加密本地存储，只存标题/消息/运行元数据，不存 IP 与 Key；
3. **桌面打包（已完成）**：Electron 外壳复用本地服务，提供随机端口、沙箱渲染进程、
   单实例锁、退出警告与 Windows 便携包；详见 [`desktop/README.md`](../../desktop/README.md)；
4. **实时遥测**：关节角/温度/话题频率的只读图表；
5. **手机测量整合**：一键启动 `tools/phone-camera` 并回填 capture；
6. **更多白名单动作**：沿用同一确认/复检/知识库演化模型；
7. **多机器人**：每个机器人独立资源锁与任务队列；
8. **可访问性审计**：键盘闭环、对比度、屏幕阅读器标签；
9. **PDF/打印导出**：把报告做成现场交付物。

## 12. 截图索引

| 文件 | 内容 |
|---|---|
| `01-welcome-dark.png` | 深色欢迎页 / 连接入口 |
| `02-welcome-light.png` | 浅色档案主题 |
| `03-demo-result.png` | 演示自检结论 + 检查明细 |
| `04-plan.png` / `05-plan-actions.png` | 修复计划与动作区 |
| `06-kb.png` | 知识库案例与审计日志 |
| `07-safety.png` | ATTENTION 安全规则 |
| `08-calibration.png` | 零位标定表单 |
| `09-approval.png` | 真实执行确认弹窗（示例数据，测试网段 IP） |
| `10-identify-light.png` | 关节 ID 识别（浅色） |
| `11-mobile-welcome.png` / `12-mobile-sidebar.png` | 移动端欢迎页 / 侧栏 |
| `13-model-settings.png` | 模型与 API Key 设置（进程内存来源） |
| `14-model-test-ok.png` | 保存到进程内存并连通成功 |
| `16-model-streaming.png` | 模型流式回复中的停止入口 |
| `17-model-chat.png` | 完整模型回复、思考折叠与用量 |
| `18-model-tools.png` | 只读知识库工具 chip 与回答 |
| `19-model-proposal.png` | 只读自检动作卡 |
| `20-model-proposal-gate.png` | 点击动作卡后进入连接门禁 |
| `21-model-demo-proposal.png` | 演示模式动作卡 |
| `22-model-demo-done.png` | 动作卡经客户端安全流程实际运行完成 |
| `23-model-stopped.png` | 停止模型回复（不触碰机器人） |
| `24-model-mobile.png` | 移动端模型设置弹窗 |
| `25-desktop-welcome.png` | Electron 便携版窗口（同一界面，无浏览器地址栏） |
| `26-connect-verified.png` | 确认 IP 后立即 SSH 验证成功（测试网段示例地址） |
