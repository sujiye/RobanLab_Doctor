# RobanLab Console（macOS 原生版）

`client/public` 网页前端的 SwiftUI 原生转写。界面、会话流、运行卡片、审批门禁、知识库/报告/标定/视觉诊断页面与模型对话全部由 Swift 绘制，不再使用 WebView；后端仍然是仓库里的 `client/server.js`（本机 127.0.0.1:8790），所有安全门禁（ATTENTION、20 分钟计划、一次性确认、控制读逐次批准、白名单 action）都由它在服务端强制执行。

## 构建

要求：macOS 13+，Xcode 15+（或 Command Line Tools）。

```bash
cd macos/RobanLabConsole
swift build                # 开发构建
swift run                  # 开发运行（无 .app 壳）
bash scripts/make-app.sh   # 生成 dist/RobanLab Console.app（仓库根）
open "../../dist/RobanLab Console.app"
```

打包产物在仓库根 `dist/RobanLab Console.app`，带图标，双击即可启动。首次启动时应用会：

1. 自动探测仓库根目录（设置 → `.app` 位置向上 → 构建期固化路径）；
2. 若本地服务未运行，自动用 node 拉起 `client/server.js`（Finder 启动 PATH 很精简，
   会依次尝试 Homebrew / usr-local / nvm 等常见 node 位置，找不到时退回登录 shell）；
3. 之后正常进入工作台。也可以在设置里手动指定仓库路径与「启动本地服务」。

关闭窗口（或 ⌘Q）会**完全退出 App**：先结束由 App 启动的本地服务进程（手动 `npm run client` 启动的实例不受影响）。
若退出时有机器人任务在运行，会先提示风险；确认后会请求服务端取消任务（并杀掉 adapter），再退出。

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
- 连接地址由服务端在 `/api/connect` 先做一次只读 SSH 验证（默认账户 `lemon`；优先纯免密公钥，未配置公钥时使用用户输入的临时密码或本机 `.env` / `ROBAN_DEFAULT_SSH_PASSWORDS` 环境变量，仅保留在本次进程内存、不落盘），失败不登记地址并保留连接弹窗。
- **发给模型的对话历史与自动回喂文本里的 IPv4 一律脱敏为 `[REDACTED_IP]`**（与 Web/Windows 一致）；
  服务端 `/api/chat` 也会再做一次脱敏，模型只看到机器人别名。

### 多机器人会话（同一对话框对比与修复）

- **一次输入多个 IP**：连接弹窗的 IP 输入框支持空格、逗号、分号或换行分隔的多地址（最多 8 台），
  逐个经 `/api/connect`（`append: true`）只读 SSH 验证后登记（默认账户 `lemon`，优先公钥认证，未配公钥时使用临时密码或本机环境回退口令）；服务端分配稳定别名 `robot-1`、`robot-2`…
  （同地址重连原地更新并保留别名）。面板列出全部已连接机器人，可逐台「断开」或「断开全部」。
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
- **服务端自主诊断 Agent**：代码修复弹窗里的「Agent 自主诊断」按钮依次调用
  `/api/code/diagnose`（服务端多轮 Agent：只读检查脚本、查官方手册、查知识库、读本会话最近自检，
  得出软硬件分流结论）与 `/api/code/generate-fix`（仅学生软件问题才生成补丁，返回一次性 `planId`）。
  弹窗展示诊断结论、候选根因、手册依据与工具调用轨迹；写入仍需明确「确认写入并静态复测」，
  客户端不会自动落盘，也不会自动运行脚本。请求显式带 `protocol: anthropic`，与 `/api/chat`
  使用同一套 Messages 接口，避免在只配置 Anthropic 兼容端点时被误判成 OpenAI 协议。

## 测试

```bash
swift test   # 36 个测试
```

- 单元：意图解析、Markdown 表格、JSONValue、RunData 增量合并、计划快照门禁、斜杠命令匹配、
  `code_repair` 动作卡参数与 `/api/code/*` 响应模型解码，自主 Agent 诊断与补丁生成响应解码，
  多机会话/别名解码、`exec_confirm` 提案与 `/api/robot/exec` 响应解码、IPv4 提取/脱敏与故障描述识别、
  按机器人隔离的计划与审批目标选择、高危命令确认弹窗流程；
- 端到端：自动启动真实的 `client/server.js`（随机端口），验证 PLAN_REQUIRED 428、
  CONTROL_APPROVAL_REQUIRED 428、文档路径读取、demo 运行的 NDJSON→SSE 全链路，
  学生脚本 preview → apply（一次性 planId）→ backups → rollback 与 Swift 状态机完整闭环，
  自动跟随把安全动作自动运行后把结果回喂给模型；一次输入两个 IP 的多机器人连接（别名 robot-1 /
  robot-2、断开主机器人后剩余机器人接任主机器人）；`exec_confirm` 弹窗勾选后经 `/api/robot/exec`
  执行并回显退出码与输出（假 SSH）；
- 渲染冒烟：用 `ImageRenderer` 离屏渲染欢迎页、RootView、结果卡片、视觉/标定卡片、代码修复弹窗、
  高危命令确认弹窗与多机器人连接弹窗，快照写到 `/tmp/robanlab-render-*.png` 便于人工检查；
- 生命周期：关窗即退出（`applicationShouldTerminateAfterLastWindowClosed`），退出时真正终止
  由 App 启动的 node 服务（测试会实际拉起并确认端口被释放）；SSH 不可达时连接被拒绝且保留弹窗，
  验证成功时登记地址、关闭弹窗且不再额外启动探测运行。

SSE 解析是字节级手写的：`URLSession.AsyncBytes.lines` 不保留空行，会把相邻帧的 JSON
拼在一起，因此不能用于本协议。
