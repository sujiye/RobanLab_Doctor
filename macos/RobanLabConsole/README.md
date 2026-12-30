# RobanLab Console（macOS 原生版）

`client/public` 网页前端的 SwiftUI 原生转写。界面、会话流、运行卡片、审批门禁、知识库/报告/标定/视觉诊断页面与模型对话全部由 Swift 绘制，不再使用 WebView；后端仍然是仓库里的 `client/server.js`（本机 127.0.0.1:8790），所有安全门禁（ATTENTION、20 分钟计划、一次性确认、控制读逐次批准、白名单 action）都由它在服务端强制执行。

## 构建

要求：macOS 13+，Xcode 15+（或 Command Line Tools）。

```bash
cd macos/RobanLabConsole
swift build                # 开发构建
swift run -c release       # 运行（无 .app 壳；3D 预演软件光栅器在 release 下 30fps，debug 构建会明显变慢）
bash scripts/make-app.sh   # 生成 dist/RobanLab Console.app（仓库根）
open "../../dist/RobanLab Console.app"
```

打包产物在仓库根 `dist/RobanLab Console.app`，带图标，双击即可启动。首次启动时应用会：

1. 自动探测仓库根目录（设置 → `.app` 位置向上 → 构建期固化路径）；
2. 若本地服务未运行，自动用 node 拉起 `client/server.js`（Finder 启动 PATH 很精简，
   会依次尝试 Homebrew / usr-local / nvm 等常见 node 位置，找不到时退回登录 shell）；
3. 之后正常进入工作台。也可以在设置里手动指定仓库路径与「启动本地服务」。

关闭窗口（或 ⌘Q）会**完全退出 App**：先结束由 App 启动的本地服务进程（手动 `npm run client` 启动的实例不受影响）。
若退出时有机器人任务在运行（含运动测试执行中），会先提示风险；确认后会先请求 `/api/motion/cancel` 中止运动测试、
再取消本地运行任务（并杀掉 adapter），然后退出。**关闭客户端不能替代停止**：物理停止请使用现场硬件急停或断电开关。

## 运行前提

机器人与 workflow 都在 Node 侧，先启动本地服务：

```bash
cd <仓库根>
node client/server.js        # 或 npm run client
```

应用默认连接 `http://127.0.0.1:8790`。也可以在设置里改服务地址，或填写仓库路径后点「启动本地服务」由 App 代起 `node client/server.js`。

## 与网页版的关系

- 相同：全部 HTTP / SSE 契约、事件字段、安全流程、文案与颜色体系（Hypergryph 纸张 + 酸性黄绿）。
- 不同：原生窗口、原生文件选择器、原生菜单（⌘N 新会话、⌘K 聚焦输入、⌘R 刷新）。
- 会话、机器人 IP 依然只存进程内存；偏好（主题 / SSH 默认 / 并发 / 服务地址）存 UserDefaults，不存机器人地址。

### 模型权限与受控修复（与 `client/model.js` 同步）

- 模型新增只读工具 `list_motion_tests`、`get_motion_result`、`inspect_student_script`，工具轨迹在对话里按服务端标签直接显示；
- 模型可提议 `code_repair` 动作卡（`targetPath` + 最小替换 `edits`）；点击后先调用 `/api/code/preview`
  展示 Unified Diff 与语法预检，再明确「确认写入并静态复测」调用 `/api/code/apply`（`confirm=true`、一次性
  `planId`、`expectedBaseHash`），写入前自动备份，写入后只做静态复测，绝不自动运行脚本；
- 弹窗内可查看本会话备份并二次确认 `/api/code/rollback` 回滚；
- 模型可提议 `exec_confirm` 动作卡（`params.command`）：卡片原样展示待批准的高危 SSH 命令，点击后打开
  确认弹窗（显示目标机器人、原因与原样命令，不可编辑），必须勾选确认才调用 `/api/robot/exec`
  （`confirm=true`，单次有效）；`ATTENTION` 规则 3 禁止的操作即使批准也会被服务端 403 拒绝，
  结果显示退出码与输出片段并写入对话。
- 连接地址由服务端在 `/api/connect` 先做一次只读 SSH 验证（默认账户 `lemon`；优先纯免密公钥，未配置公钥时使用用户输入的临时密码或本机 `.env.local` / `.env` / `ROBAN_DEFAULT_SSH_PASSWORDS` 环境变量，仅保留在本次进程内存、不落盘），失败不登记地址并保留连接弹窗。
- **连接增强（与上游动态地址/主机指纹同步）**：
  - 连接弹窗可选填临时密码（`SecureField`，仅本次尝试与 `password_memory` 机器人的会话内存重连使用，断开即清除）、
    可勾选「连接成功时自动安装本机公钥」（调用 `/api/connect` 的 `installKey`，后续免密）；
  - 可从 `/api/fleet` 实验室台账选择机器人（自动带出地址/用户/端口/代理）或手填机器人编号绑定台账；
    动态换址时按 `fleetSync` 同步并清理旧地址的内存密码与旧计划；
  - 已连接列表显示 `本次会话已连接 N / 8 台机器人（robot-1 为主机器人）`，每行展示别名、`SSH 已验证` / `本次会话`、
    `内存密码` / `免密` 与 hostname/主机指纹；连接弹窗副标题为「支持同时连接多台（最多 8 台）· 地址与凭据仅本次会话」；
  - 连接/换址成功会使该机器人的旧计划失效（`plansByHost` 清除）；无 `robots` 响应的 fallback 也会补齐
    `sshOk/authMode` 并按最小未占用分配 `robot-N` 别名；
  - 服务端返回 `409 SSH_HOST_KEY_CHANGED / SSH_HOST_KEY_UNVERIFIED` 时，弹窗展示新旧指纹核对卡（保留原输入不覆写多地址），
    「确认指纹并更新重连」只针对 `challenge.host`（带 `challenge.robotId`）以 `resetHostKey + expectedFingerprint` 刷新并重连，
    「暂不更新」关闭挑战；改地址/端口/台账编号或切换台账设备会清空旧临时密码、确认勾选、安装公钥勾选、指纹挑战并递增连接代次；
  - 多地址连接逐台验证：全部失败提示「连接失败」，部分成功提示「部分连接失败」（保留弹窗与原输入）；非数字 SSH 端口直接提示「SSH 端口不合法」。
- **发给模型的对话历史与自动回喂文本里的 IPv4 一律脱敏为 `[REDACTED_IP]`**（与 Web/Windows 一致）；
  服务端 `/api/chat` 也会再做一次脱敏，模型只看到机器人别名。

### 多机器人会话（同一对话框对比与修复）

- **一次输入多个 IP**：连接弹窗的 IP 输入框支持空格、逗号、分号或换行分隔的多地址（最多 8 台），
  逐个经 `/api/connect`（`append: true`）只读 SSH 验证后登记（默认账户 `lemon`，优先公钥认证，未配公钥时使用临时密码或本机环境回退口令）；服务端分配稳定别名 `robot-1`、`robot-2`…
  （同地址重连原地更新并保留别名）。面板列出全部已连接机器人，可逐台「断开」或「断开全部…」。
- **断开为服务端权威**：`disconnectRobot` 先调用 `POST /api/disconnect`，成功后以响应 `session.robots` 为准并清掉被移除机器人的
  内存密码与计划；`404` 视为服务端会话已重置，回退本地清除并提示「服务端会话已重置，本地连接已清除」；
  其他错误（如 `409 RUN_IN_PROGRESS`）保留本地连接并提示「当前无法断开」。
- **服务端会话重同步**：`ensureServerSessionReady` 发现 `serverConnectKey` 过期或 `(host, port)` 集合不一致时，
  按本地顺序逐台 `POST /api/connect`（第一台不带 `append` 以替换服务端残留，其余 `append: true`），
  因此同地址改端口/用户/代理也能真正重建；随后以最后响应更新本地别名。
- **消息里带 IP 自动连接**：消息描述故障且包含 IPv4 时，先只读 SSH 验证并自动连接这些 IP（追加到
  当前会话），再交给模型；之后的对话历史里 IP 已脱敏。
- **模型多机协作**：`/api/chat` 上下文注入机器人别名列表；模型在同一对话中调用新工具
  `compare_robots`（只读横向对比：逐台探测/自检并给出矩阵与 `ok / isolated / common / unknown` 判定），
  再用 `robot_exec` / `robot_run_tests` / `run_diagnosis_workflow` / `inspect_student_script` /
  `diagnose_student_code` 的可选 `robot` 别名对异常机器人深入取证，对比正常机器人定位局部故障。
- **按机器人计划与修复**：每台机器人的只读计划按 host 分开保存（`plansByHost`），互不覆盖；
  `propose_action` 携带 `robot` 时，`selfcheck` / `plan` / `auto_dry_run` 运行、修复确认弹窗、
  代码修复弹窗与高危命令确认都指向该机器人；`/api/runs` 响应回带 `robot{alias,host}`，
  运行卡片标注机器人别名，自动跟随回喂文本注明是哪台机器人的结果。对话中按别名逐台给出结论与下一步。

### 自主执行（自动跟随 + 服务端 Agent）

模型本身仍然只有只读工具与 `propose_action`（不能直接连机器人或改文件）。自主能力来自客户端的两条链路：

- **自动跟随**：输入框旁的「自动跟随」开关（偏好持久化）。开启后，模型提议的**安全动作**
  （`selfcheck` / `plan` / `auto_dry_run` / `demo`）会自动进入客户端安全流程运行；运行结束后把该次
  运行的真实结果（检查计数、计划单元、异常项、BodyHub 状态）作为新一轮用户消息**回喂给模型**，
  由它继续判断下一步，最多连续 4 轮。`repair_confirm`、`code_repair`、连接与页面类动作仍由你点击；
  运行失败、模型不再提议动作、模型未接入或已有任务在跑时自动停止并提示。
- **服务端自主诊断 Agent 与受控修改**：代码修复弹窗（也可从欢迎页「代码修复与修改」快捷动作、
  顶栏「代码检查」、斜杠 `/code` 或自然语言「代码修复/修改学生代码/检查动作帧」主动打开）支持：
  - 目标脚本路径、模式（自动/本地/远端）可编辑，支持选择已连接机器人别名；切换目标/模式/机器人会作废
    旧补丁计划、备份与在途请求；任务模式可选「故障修复」或「按需求修改」，并可填写修改需求/现场现象；
  - 「只读检查」调用 `/api/code/inspect` 展示语法、静态发现与**课程动作帧静态安全分析**
    （调用/帧数、阻断项及前 10 条发现）；
  - 「AI 生成修复补丁」先调用 `/api/code/diagnose`（服务端多轮 Agent：只读检查脚本、查官方手册、查知识库、
    读本会话最近自检，得出软硬件分流结论）再调用 `/api/code/generate-fix`（学生软件问题才生成补丁）；
    「AI 按需求生成补丁」以 `taskMode: modify` + 自然语言 `instruction` 直接生成受控修改补丁（≤2000 字）；
    响应返回一次性 `planId`；弹窗展示诊断结论、候选根因、手册依据与工具调用轨迹；
  - 预览展示 `actionAnalysis` 与 `newActionBlocking`；新增动作帧阻断时预览为 `blocked_motion_limit`
    且服务端以 `422 UNSAFE_ACTION_PATCH` 拒绝写入；写入仍需明确「确认写入并静态复测」，
    客户端不会自动落盘，也不会自动运行脚本；写入后校验失败会刷新失败备份以便回滚；
  - 请求显式带 `protocol: anthropic`，与 `/api/chat` 使用同一套 Messages 接口，避免在只配置
    Anthropic 兼容端点时被误判成 OpenAI 协议；模型动作卡 `code_repair` 支持 `mode`/`taskMode`/`instruction`/`robot`。

### 会话内活动窗口（render_widget）

会话里模型可以在回答下方嵌入可交互的小型「活动窗口」（GPT 式问答选项 + 迷你应用面板），
不再只是纯文本。客户端在 `/api/chat` 的 `context` 中声明 `supportsWidgets=true`；服务端仅对声明支持的客户端
向模型提供 `render_widget` 工具，旧客户端（Web/Windows 未更新时）提示词与工具列表保持原样，不会收到未知事件。

- 服务端 `render_widget` 校验并生成 `{ id, kind, title, ... }` 窗口，通过 SSE `widget` 事件随流下发（每次回复最多 3 个），
  同时把只读摘要作为工具结果交回模型继续作答；窗口本身不进入模型上下文（模型只看到摘要）。
- 三种窗口：
  - `choices`（快捷回复）：2–5 个可点击选项（GPT 式追问/选择）；点击后选项文字作为下一条用户消息直接发送给模型
    （回复期间禁用，避免并发）。
  - `motion_panel`（运动测试规划）：模型给出建议隔离关节/支撑工况/用例与故障原话；卡片内可点选 22 关节、切换支撑工况、
    更换 78 个标准用例（显示生命周期与实时用例摘要），实时调用只读 `/api/motion/plan-suite` 展示标准/降级验机队列
    （步骤、需悬吊/降级标记、人工维修项）；「填入运动测试页」把隔离关节/工况/用例/故障描述填进运动页并刷新方案，
    「打开运动测试页」直接跳转。**活动窗口只做只读规划，不确认故障、不生成预演、不执行运动、不驱动电机**；
    真实执行仍必须在运动测试页完成预演、逐次审批、现场停止确认与立即停止保障。
  - `fleet_panel`（实验室台账）：只读展示 `/api/fleet` 总览与设备列表（全部/正常/注意/异常/不可达/带隔离关节、状态灯、
    隔离关节数、模型、SSH 验证），支持刷新、选择设备查看隔离关节与最近自检/运动摘要、「生成验收报告」
    （调用 `/api/fleet/report` 并在卡片内展开报告全文/推荐/运动汇总，生成后刷新台账）、「在台账页管理」跳转并选中该设备。
    台账修改、连接、批量体检、多机对比与修复仍需到台账页按流程确认；模型工具结果不含任何 IP/用户名/端口。
- 模型动作卡新增 `fleet_manage`（只打开台账页，不修改台账/不连接机器人）。
- 模型历史会带回 `[已向用户展示活动窗口：…]` 提示，便于后续追问引用；窗口内数据（运动目录/方案、台账）由客户端实时读取，
  降低模型上下文与 IP 暴露面。
- 新增 `client/model/widgets.js` 与 `tests/model-widgets.test.js`（options 校验、规划、台账脱敏、工具门控、3 个上限、
  不支持客户端的 `WIDGET_UNSUPPORTED` 拒绝）。

### 运动测试与实验室台账（与 Web / Windows 同步）

- **运动测试页**（侧栏「检测与标定」→ 子导航「运动测试」，或 `/motion`、自然语言「运动测试 / 动作测试 / 关节运动 / 3D 预演 / 降级验机」，
  以及模型动作 `motion_test` 与 `motion_fault_review`）：
  - 页首为「检测与标定」子导航（运动测试 / 视觉诊断 / 零位标定），以及「实机运行」连接卡：
    连接状态（`未连接机器人` / `已连接 N 台 · 主 robot-1`）、机器人 pills、「连接机器人 / 管理连接」、仿真演练/实机运行切换、
    四步指引（连接机器人 → 选择用例并生成预演 → 逐项审批并填停机方式 → 执行并回填观察）；切到实机模式时若未连接会自动打开连接弹窗；
  - 加载 `/api/motion/registry` 的 78 个标准用例与 22 关节目录，支持搜索用例编号/标题/关节；
    隔离关节面板提供整组选择（左腿/右腿/右臂/左臂/双手/头部），标出需要悬吊保护的关节；切换模式/支撑模式/预设/参数会统一作废预演与全部审批；
  - 故障申报支持常见症状点击填入、支撑模式与解析方式（自动判断 / 总是复核 / 仅本机解析），调用
    `POST /api/motion/parse-faults` 展示来源（本机解析 / DeepSeek 语义复核 / 联合语义复核）、匹配依据、歧义/分歧候选（点击加入或移除）、
    已排除与未识别片段；`POST /api/motion/confirm-faults` 确认隔离（可选写入台账 `disabledJointIds`），确认后自动生成降级验机队列；
    「清除临时隔离」先 `GET /api/fleet` 严格校验台账（重复记录/未登记/地址不一致/字段异常均阻断，不发送 clear），
    只清除台账之外的临时关节并保留台账固有故障关节（`confirmedJointIds = 台账关节`）；
  - 验机队列展示步骤、推荐参数、降级/悬吊标记、人工处理或修复、当前支撑模式受限项、切到悬吊后的升级步骤与决策树；
  - 用例预演展示轨迹参数、关节清单、阶段时间线、立即停止方式与 **3D 实体机器人预演播放器**
    （`MotionRobotRenderer` 生成全部部件三维多边形网格，由 `MotionRobotRaster` 逐像素 Z-Buffer 光栅化后绘入 Canvas：
    圆角倒边长方体头/足板/鞋底/骨盆/背包/颈座、带圆角与上下倒边的梯形胸甲、胸前面板/眼条/足尖贴面，
    多边锥形圆柱四肢与袖环、UV 球肩/髋/腕/踝/指尖关节、肘/膝/肩驱动盖铰链圆盘及双指手爪；
    部件可自由穿插，遮挡由逐像素深度测试裁决，不使用部件级排序，也没有任何轮廓描边/勾线；
    曲面用解析法线做连续漫反射着色、倒角与平面用逐面色阶，2x 超采样降采样抗锯齿；
    头部水平/俯仰（J21/J22）与足部朝向由
    `previewFrames.anglesDeg` 驱动；支持拖动旋转（左右方向与视觉一致）、双指缩放、等轴测/正面/侧面/俯视预设、
    播放/倍速/时间轴；配色沿用系统 Palette，正式检测轴/避碰辅助轴/已隔离关节以带旋转轴销的定位环 + 标签叠加，
    橙色末端轨迹按当前时间区分已走实线与未来虚线，并带地面转台、软阴影、悬空吊挂与双脚距 HUD）；
  - **按轨迹类型校验并过滤参数**（`MotionParamValidator`，与 Windows `_validate_motion_params` 一致）：
    `trajectorySpec.targetWaypoints` 非空时只接受 `scale`（0.25–1）+ `speedDegPerSec`，否则只接受 `amplitudeDeg`（≥2）+ `speedDegPerSec`（≥2 且 ≤ `maxSpeedDegPerSec`）；
    实机试运行（remote 且未获批/已启用/实机已批准且 `allowCommissioning`）额外限制幅度 ≤20°、速度 ≤20°/s；
    校验错误以中文提示并在本地阻断（不发请求）；提供「填入安全参数」与「清空参数」；参数编辑/模式变化会清空旧预演与审批；
  - `POST /api/motion/prepare` 支持 `simulate` / `remote` 与 debug 产物，使用 `prepareGeneration` 丢弃过期响应；失败时展示受阻关节、
    判定原因与推荐替代用例（可一键切换）；成功提示「预演计划已生成」；
  - 预演审批逐项确认（确认执行本用例 / 批准本次运动（逐次审批）/ 已核对预演轨迹与现场净空 / 现场操作员在场监护 / 工作区清空、人员远离 /
    支撑/防跌/吊挂已确认 / 调试试运行批准 + 立即停止方式；需要悬吊时展示可展开/收起的 7 项吊挂安全清单），
    执行按钮由 `readyToExecute` 门控（全部必需审批 + 悬吊清单 + 停止方式，执行/预演中禁用），
    客户端先校验，服务端仍强制执行 `SUSPENSION_REQUIRED` / `MOTION_APPROVAL_REQUIRED` 等门禁；
    执行请求的 `disabledJointIds` 使用生成预演时的快照（`prepared.disabledJointIds`）；
  - 执行使用 300s 独立超时会话；执行中在页内、页面顶部全局横幅「运动测试运行中：<testId> … 立即取消运动」乃至任意弹窗顶部都提供
    「立即取消运动」（canceling → 「正在中止…」），调用 `/api/motion/cancel`（planId 回退到已生成预演，代次守卫丢弃迟到响应），
    并展示取消请求与 `cancelState` / `controlReleased` 状态；`hasRunningRun` 把 `motion.executing` 视为运行中，
    Composer 运行行、确认停止弹窗（「停止当前任务？」）、聊天命令 `/stop` 与退出保护都会触发运动取消；
  - 执行结束按 Windows 判定树提示：停止状态未知 / 控制权未释放 / 运动已安全中止 / 实机运动测试中止 / 仿真预演中止（错误码附中文提示）/
    实机运动测试完成 / 仿真演练完成（判定 + 归因）；`MotionTestOptions.motionErrorHint` 覆盖
    `PUBLISHER_DISCONNECTED`、`STREAM_LATE`（先匹配旧的 `STREAM_LATE_OR_DISCONNECTED`）、`CONTROL_LOST`、`FEEDBACK_TIMEOUT`、`OVER_TEMP` 等错误码；
  - 执行结果展示 verdict（含 `aborted → 已中止`）/ triage / softwareStatus、停止与取消状态、执行错误 `code（中文提示）`、评估依据、关节指标表
    （最大误差 / RMSE / 终点 / 保持漂移 / 回位 / 延迟 / 采样率 / 阈值）与 IMU 摘要；`remote` 且 `controlReleased != true` 也显示控制权告警；
    人工观察备注最长 2000 字，`POST /api/motion/observe` 重新评估结论与归因；历史执行（本次会话 + 台账机器人持久化）可回看并回填观察表单。
- **实验室台账页**（侧栏「实验室台账」、`/fleet`、自然语言「台账 / 批量体检 / 多机对比 / 验收报告」）：
  - 登记设备（编号、地址、名称、机型与可选初始隔离关节）、编辑设备（地址/名称/机型/用户/端口/代理/备注与 22 关节
    `disabledJointIds` 整体替换）、删除前确认；临时 SSH 密码只保存在页面内存，切走页面立即清空；
  - 台账表格展示地址、机型、隔离关节、最近自检（含旧地址 stale 提示）与最近运动，并提供生成/读取验收报告、编辑、删除；
  - 多机只读对比（勾选 2–20 台）：`POST /api/fleet/compare` 展示在线状态、差异矩阵（仅非 ok 行）、原因与报告路径；
    存在单机修复候选时需勾选批准后调用 `/api/fleet/compare/repair`（一次性计划）并展示复检结果；
  - 批量只读体检：`POST /api/fleet/selfcheck` + 1.2s 轮询（最多 900 次），展示每台状态/摘要/错误，支持重试失败项；
  - 单机综合验收报告（`POST/GET /api/fleet/report`）Markdown 预览与保存；
  - 导出 Markdown 与 CSV（CSV 使用 `getRaw` 保留服务端 UTF-8 BOM 原始字节），经 `NSSavePanel` 保存到本机；
  - 公钥安装面板（`POST /api/ssh/bootstrap`），可从台账选择机器人自动带出地址/用户/端口/代理。
- 路由与入口：`Route.motion` / `Route.fleet`，侧栏台账显示设备数；新增 `/motion`、`/fleet` 斜杠命令与欢迎页快捷动作；
  模型动作 `motion_fault_review` 会打开运动测试页并填入 `text` / `resolvedJointIds` / `supportMode` /
  `draftId`（或拉取服务端草稿），`motion_test` 直接打开运动测试页，均不会自动批准或执行运动。

### 知识库四层浏览、安全须知与界面精简（Windows Round 4 同步）

- **检测与标定分组**：侧栏把运动测试 / 视觉诊断 / 零位标定收进「检测与标定」（记住最近访问页 `lastInspectRoute`），
  三个页面顶部共享 `InspectSubNav` 子导航；安全页从侧栏移到底部「操作安全须知」按钮，仍支持 `/safety`。
- **知识库页（重写）**：
  - 页面说明精简为「集中浏览与检索 Roban 机型档案、课程实验资料、官方手册源码与历史排障案例。」，
    移除顶部统计 tile 与旧目录摘要；首次加载展示加载中/失败（含错误信息）状态；
  - **跨层知识检索**：`GET /api/knowledge/search?q=&limit=8`，展开 K1–K4（每层取前 4 条）按分数排序展示前 8 条，点击打开条目摘要；
  - **四层知识目录浏览**（`GET /api/knowledge/catalog`）：K1 设备档案（核对状态 pill、系统/ROS/Python）、K2 课程实验
    （周次、实机/仿真模式、关联包）、K3 官方手册与源码（全部/官方手册/官方速查索引/源码摘要/项目设计筛选、展开全部）、
    K4 故障案例（搜索 + 全部/可自动/人工/暂停自动/习得筛选，`可自动` 排除 degraded，默认展示前 5 条可展开，点击打开案例详情）；
  - **知识调用热力图**（`GET /api/knowledge/heatmap?limit=80&days=`）：全部/7/30/90 天切换 + 刷新；4 个统计 tile
    （检索请求/真实文档引用/覆盖条目/单格峰值）；知识层 × 故障域矩阵，按强度着色并用 WCAG 对比度在黑/白之间选择格内文字颜色，
    点击单元格打开引用条目摘要并提示命中统计；高频引用条目（前 8）与最近引用记录（前 20）；
  - **条目摘要弹窗**：点击 K1/K2 条目先由本地目录合成主条目（机型档案/课程实验），再以 `recordTelemetry=0` 检索相关资料
    （K3 附带 `doc=` 过滤），展示主条目 + 相关资料（最多 4 条）；请求代次守卫防过期响应；关闭/换页清理；
  - 「修复历史记录」在无事件时隐藏，状态 pill 中文化（成功/失败/已阻断），复发文案为「短时间内再次出现」；
  - 报告页 `reportError`：读取失败时清空内容并展示「报告读取失败：…」内联提示，不再无限转圈。
- **操作安全须知页（重写）**：`SAFETY GUIDE` 标题 + 刷新状态按钮；ATTENTION 读取失败时显示阻断提示；
  左栏 5 条「实验室操作要点」、右栏 5 行「操作确认分级」表；顶栏不再常驻 ATTENTION pill，仅在 `attention.ok == false` 时显示
  「安全配置异常」，并移除顶栏副标题；路由标题为「检测与标定 · 运动测试/视觉诊断/零位标定」与「操作安全须知」。
- **主题对比度**：浅/深强调色板按 WCAG AA（≥4.5:1）重调 muted/faint/line/lineStrong/orange/red/amber/warn；
  `Palette` 增加 `accentFg` 与 `isDark`，amber 按钮前景与 danger 按钮底色按深浅主题分层；`Pill` 默认不再强制大写，
  支持 `maxTextWidth` 截断（顶栏模型/机器人 pill、检查器命令 pill）。
- **文案精简与安全细节**：欢迎页、诊断/标定/报告/聊天/运行消息/检查器（移除规则 tab 与 rules 哈希）、结果与标定卡片（中文化 pill、
  移除 SHA/路径内部细节）、代码修复弹窗（移除哈希显示与内部说明）按上游改写；确认/审批/控制读/高危命令/设置/模型/案例详情弹窗同步精简
  （停止确认按是否运动执行中切换标题与文案，立即停止文案改为「硬件急停/断电优先 + 客户端点击「立即取消运动」」）；
  诊断图片硬上限 6 张（选择器与 Composer 合并时都提示「最多上传 6 张图片」）；
  斜杠别名与大小写不敏感（`apply/visual/code-repair/modify/reports`，`/VISUAL` 等），未知命令提示对齐上游；
  意图标签更新（零位标定/视觉诊断/安全须知/修复 · 安全演练/代码修改）；`safety.stopInstructions` 解析并在通用审批弹窗展示。

## 测试

```bash
swift test   # 93 个测试
```

- 单元：意图解析（含 `/code`、`/motion`、`/fleet` 与相关自然语言）、Markdown 表格、JSONValue、RunData 增量合并、
  计划快照门禁、斜杠命令匹配、`code_repair` 动作卡参数与 `/api/code/*` 响应模型解码
  （含 `/api/code/inspect` 动作帧分析、modify 模式补丁与 `newActionBlocking`），自主 Agent 诊断与补丁生成响应解码，
  连接请求体/台账解码与主机指纹挑战解析、代码修复目标切换作废计划、
  多机会话/别名解码、`exec_confirm` 提案与 `/api/robot/exec` 响应解码、IPv4 提取/脱敏与故障描述识别、
  按机器人隔离的计划与审批目标选择、高危命令确认弹窗流程、运动/台账路由与意图、
  运动故障草稿/持久化执行/取消状态解码、台账批量与对比行判定、`FleetRobotBody` 省略 nil 契约；
- 端到端：自动启动真实的 `client/server.js`（随机端口，并用 `ROBAN_DATA_DIR` 独立沙箱隔离台账与报告写入），
  验证 PLAN_REQUIRED 428、CONTROL_APPROVAL_REQUIRED 428、文档路径读取、demo 运行的 NDJSON→SSE 全链路，
  学生脚本 preview → apply（一次性 planId）→ backups → rollback 与 Swift 状态机完整闭环，
  只读检查动作帧分析、引入越界动作帧的补丁预览被 `blocked_motion_limit` 拦截且不落盘，
  自动跟随把安全动作自动运行后把结果回喂给模型；一次输入两个 IP 的多机器人连接（别名 robot-1 /
  robot-2、断开主机器人后剩余机器人接任主机器人）；`exec_confirm` 弹窗勾选后经 `/api/robot/exec`
  执行并回显退出码与输出（假 SSH）；运动测试全链路（目录→故障解析 [4,14]→确认隔离→降级队列→预演→
  缺悬吊清单 428→仿真执行→人工观察转 pass→历史→无活动取消 409）与 Swift 状态机；
  台账登记/重复 409/编辑/导出 MD 与 CSV BOM/验收报告/对比校验与双离线对比/删除、
  台账 Swift 状态机（登记→编辑→报告→对比校验→删除确认）；
  知识库 API（`/api/knowledge/catalog` 四层目录、`/api/knowledge/heatmap` 全部与 7 天窗口、`/api/knowledge/search` 跨层/分层与非法 `layers` 400）；
  运动同步单测（参数校验与全部中文错误文案、实机试运行 20° 上限、安全参数、错误码提示顺序、轨迹 `targetWaypoints` 解码、
  `stagingPoseDeg` 对象/空值兼容（修复 CP-* 等新轨迹用例预演页「响应格式错误」）、
  3D 预演相机投影/拖动方向（右拖与视觉方向一致）/俯仰与缩放限幅、`endEffectors` 解码与帧间插值、
  `skeleton.parent` 骨骼拓扑与末端轨迹映射、`previewFrames.anglesDeg` 插值与 Rodrigues 旋转（头部/足部朝向）、
  台账严格校验各错误分支、`invalidateMotionPrepared`、参数 setter、切实机模式自动打开连接弹窗、备注 2000 字截断）；
  同步对齐单测（斜杠别名与大小写、意图标签、`updateConnectRobotId` 清除凭据/递增代次、机器人 fallback 别名与合并、
  6 张图片上限、`hasRunningRun` 计入 `motion.executing`、KB 模型解码、`SafetyInfo.stopInstructions`）；
  会话活动窗口（`widget` SSE 解码/去重/未知类型忽略、choices/运动/台账字段、`supportsWidgets` 上下文声明、
  快捷回复写入用户消息并回退本地意图路由、真实服务下的活动窗口只读规划 → 填入运动页（不确认/不预演/不执行）→ 台账读取流程）；
  Z-Buffer 光栅器（重叠三角形提交顺序无关的逐像素遮挡、透明背景、预乘 Alpha 半透明边缘、远原点小三角形无透明孔洞、极端投影坐标安全裁剪）；
- 渲染冒烟：用 `ImageRenderer` 离屏渲染欢迎页、RootView、结果卡片、视觉/标定卡片、代码修复弹窗、
  高危命令确认弹窗、多机器人连接弹窗、运动测试页与实验室台账页、知识库页（含四层目录/检索/热力图）、
  条目摘要弹窗、操作安全须知页、全局运动取消横幅、会话活动窗口（快捷回复/运动规划/台账总览）与
  3D 实体机器人预演（真实 SJ-01 `schematicFrames` + 角度帧，浅色+深色；全网格建模 + 圆角长方体）与四视角（正面/侧面/背面/俯视）快照，
  快照写到 `/tmp/robanlab-render-*.png` 便于人工检查；
- 生命周期：关窗即退出（`applicationShouldTerminateAfterLastWindowClosed`），退出时真正终止
  由 App 启动的 node 服务（测试会实际拉起并确认端口被释放）；SSH 不可达时连接被拒绝且保留弹窗，
  验证成功时登记地址、关闭弹窗且不再额外启动探测运行。

SSE 解析是字节级手写的：`URLSession.AsyncBytes.lines` 不保留空行，会把相邻帧的 JSON
拼在一起，因此不能用于本协议。
