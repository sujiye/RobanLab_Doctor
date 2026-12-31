# RobanLab Console · Windows 原生版

按 macOS SwiftUI 源码（`RobanLabConsole/Sources/RobanLabConsole`）1:1 复刻的 Windows 桌面客户端。
界面用 **PySide6 + Qt Quick / QML** 编写，业务流程由 Python `AppState` 驱动，后端仍复用仓库里的
`client/server.js`（Node，零第三方运行时依赖），所有机器人安全门禁保持不变。

## 目录结构

```
windows/RobanLabConsole/
├─ py/
│  ├─ main.py              QMainWindow + QQuickWidget，菜单、窗口状态、关闭警告
│  ├─ state.py             AppState 组合入口、信号、共享状态、UI 线程派发
│  ├─ console_state/       会话、运行 SSE、审批、模型、标定、诊断、知识库（含热力图/检索）、运动测试、报告、多机台账与会话活动窗口
│  ├─ api.py               APIClient：requests JSON + 字节级 SSE 解析
│  ├─ server_launcher.py   本地 Node 服务启动与工作区播种（%APPDATA%\RobanLab Doctor\workspace）
│  ├─ theme.py             Hypergryph 浅色/深色双主题调色板（QML 上下文属性 pal）
│  ├─ formatting.py        Fmt：时间、时长、数字、文件名（QML 上下文属性 fmt）
│  ├─ intents.py           斜杠命令与意图解析
│  └─ markdown_util.py     SwiftUI Markdown.swift 的 Python 移植
├─ qml/
│  ├─ Main.qml             三栏骨架：Sidebar 246 / 内容 / Inspector 296 + sheet + toast
│  ├─ components/          Sidebar、Topbar、Welcome、ChatView、ModelMessage、ChatWidget（会话内联活动窗口）、Composer、Inspector、各类结果卡、MotionPreview（内置 3D 预演与轨迹弧线）、MotionDecisionTree（降级决策树）、MotionRuleCard 等
│  ├─ pages/               KBPage（热力图/跨层检索）、ReportsPage（含多机台账弹窗）、FleetPage（独立实验室台账页）、CalibrationPage、MotionPage（含总览数据 motionOverviewData.js）、DiagnosisPage、SafetyPage
│  └─ sheets/              Connect / Settings / Model / Approval / Control / Confirm / Artifact / CaseDetail
├─ assets/icon.ico         应用图标
└─ package_native.py       PyInstaller 打包脚本（含 backend 与 node.exe）
```

## 开发运行

```powershell
cd windows\RobanLabConsole
python py\main.py
```

依赖：Python 3.11+（本机为 3.13）、`PySide6`、`requests`；打包另需 `PyInstaller`。
本地后端从仓库自动定位（`client/server.js`）；也可在「设置」里指定仓库路径。

### 诊断参数（仅用于排查/截图）

| 参数 | 说明 |
| --- | --- |
| `--screenshot PATH` | 抓取窗口界面到 PNG 后退出 |
| `--screenshot-delay MS` | 截图前等待毫秒数（默认 2200） |
| `--no-boot` | 不自动启动本地服务 |
| `--route NAME` | 启动后跳转 `kb` / `reports` / `calibration` / `motion` / `diagnosis` / `safety` |
| `--sheet KIND` | 启动后打开指定弹窗（`connect` / `settings` / `model` / …） |
| `--demo` | 启动后运行一次合成证据演示（不接触机器人） |
| `--theme light\|dark` | 临时指定主题（不写入设置） |
| `--debug-sizes [--dump-tree]` | 截图时打印关键控件尺寸/对象树 |

## 打包 Windows 独立程序

```powershell
cd windows\RobanLabConsole
python package_native.py
```

脚本会：

1. 把 `client/server.js`、`client/model.js`、`workflow/`、`skills/`、`templates/`、`ATTENTION/`、`kb/`、
   `knowledge/`（仅运行所需 JSON/Markdown）、`calibration/`、`diagnosis/`、`reports/`、`tools/` 复制到 `build/stage/backend`；
2. 复制 `node.exe` 到 `build/stage/runtime`；
3. 用 PyInstaller 生成 `build/dist/RobanLab Console/RobanLab Console.exe`（onedir，`_internal`）；
4. 把 `backend/` 与 `runtime/` 放进程序目录，并整体复制到
   `E:\Lemon\大作业\RobanLab_Console_Native\`。

打包后的目录可直接拷到没有安装 Python / Node 的 Windows 机器运行。后端查找顺序：
设置里的仓库路径 → `ROBANLAB_REPO` 环境变量 → 程序目录 `backend/`；Node 查找顺序：
`ROBAN_NODE` → PATH → 程序目录 `runtime/node.exe`。SSH 优先使用 Git 自带的
`usr/bin/ssh.exe`（可用 `ROBAN_SSH_BIN` 覆盖）。

## 运行时数据

- 设置/窗口/日志：`%APPDATA%\RobanLab Console\`（`settings.json`、`window.json`、`native.log`）
- 报告/知识库/标定/诊断工作区：`%APPDATA%\RobanLab Doctor\workspace\`（与 Electron 版共用；`ROBAN_NATIVE_WORKSPACE` 可覆盖）
- 机器人 IP 仅保存在当前进程会话内存；API Key 仅保存在本地服务进程内存或启动环境变量，不写入磁盘。

## 与 SwiftUI 源版的对应

- 布局尺寸、配色、文案、卡片与弹窗与 `Sources/RobanLabConsole/Views/*.swift` 一一对应；
  字体使用 Windows 的 Segoe UI / Consolas 替代 SF Pro / SF Mono；SF Symbols 以 Lucide 图标 + data URI 渲染。
- 「连接」沿用新逻辑：确认地址后立即执行只读 SSH `hostname` 验证，成功才登记会话地址；
  失败在弹窗内保留并由 toast 展示 stderr；确认后仍不会自动自检或修复。
  未配置免密公钥的机器人可在连接弹窗填写 **SSH 密码（可选）**：密码只保存在本地服务进程 / 客户端内存中
  （不写入设置、磁盘、日志、报告或知识库），断开连接或关闭客户端即清除；勾选「同时把本机公钥安装到机器人」
  后会在验证阶段写入 `~/.ssh/authorized_keys`（不覆盖已有内容）并随即丢弃临时密码，下次可免密连接。
- 「学生代码受控修复」：模型提出 `code_repair` 动作卡（targetPath + edits）后，点击按钮打开修复弹窗，
  显示服务端内存生成的 Unified Diff 预览；点击“确认写入并静态复测”后走一次性 `planId`（20 分钟有效）写入，
  写入前自动备份到目标目录 `.roban-doctor-backups/`，写入后只做静态复测，不会运行脚本；可在“本会话备份”中回滚。
  目标脚本支持**多文件**且**不再受目录白名单限制**（本地/远端任意可访问路径均可检查、预览、写入与回滚；仍会阻断路径穿越及 `offset.yaml`、`bodyhub`、系统/密钥等敏感文件）：可点击「浏览文件…」多选、「浏览文件夹…」递归收集脚本，或把文件/文件夹直接拖入弹窗任意位置，
  也可手动输入/粘贴多行路径（每行一个）；本地文件会自动切换到「本地」模式，远端脚本仍需手动输入机器人上的路径。
  多文件下「只读检查」逐文件检查并在结果列表汇总通过/需关注/未通过状态（点击行可切换当前脚本查看动作帧安全分析）；
  AI 补丁按列表顺序逐文件生成预览，确认后依次写入通过预检的文件（每个文件独立备份与静态复测，失败/未通过预检的文件会单独标注并跳过）。
- 「弹窗（Sheet）」交互：弹窗打开时半透明遮罩独占鼠标/滚轮/键盘焦点，底层页面不可交互；按住弹窗标题栏可拖动弹窗，
  移动范围限制在窗口内（保留 8px 边距），切换弹窗类型或重新打开时恢复居中。
- 「实验室台账」独立页面：侧栏「实验室台账」或首页快捷动作（共 8 项，含运动测试与实验室台账）进入，支持设备登记/编辑/删除、隔离关节设置、临时 SSH 密码、勾选多机只读对比与受控修复复检、批量体检与失败重试、生成/读取验收报告、公钥安装和 Markdown/CSV 导出；`/fleet`（别名 `ledger`）与自然语言「台账 / 批量体检 / 多机对比 / 验收报告」均可直达。检测与标定三个页面（运动测试/视觉诊断/零位标定）以及实验室台账页统一使用 1180 最大宽度居中布局。
- 「会话内联活动窗口」：客户端在 `/api/chat` 上下文中声明 `supportsWidgets=true`，模型可调用 `render_widget`
  在回答下方嵌入可交互窗口，经 SSE `widget` 事件下发并即时渲染（每次回复最多 3 个）：
  - `choices`：快捷回复选项，点击即作为下一条用户消息发送（模型未配置时按普通意图处理）；
  - `motion_panel`：22 关节隔离点选、支撑工况切换、用例选择与只读降级验机队列（自动刷新 `/api/motion/plan-suite`），
    「填入运动测试页」只填状态并重新生成方案，不确认故障、不生成预演、不执行运动；
  - `fleet_panel`：实验室台账总览、设备状态/隔离关节、单机验收报告生成与全文预览，可跳转到台账弹窗并定位设备；
  - 窗口只调用只读接口，修改台账/执行运动仍需用户在对应页面按流程确认，工具结果不含机器人 IP/用户名/端口。
- 「描述问题 → 自主诊断 Agent」：已配置模型时，描述故障（消息带当前 IP 如 `192.0.2.10 右臂抬不起来`，
  或会话已连接）会先把地址做只读 SSH 验证自动连接，然后交给模型 Agent：它可多轮自主调用
  `robot_run_tests`（自选靶向实测项）、`robot_exec`（机器人 SSH 全权限执行：读/改/运行；高危命令经 `exec_confirm` 弹窗人工批准）、`run_diagnosis_workflow`
  （只读工作流）、`diagnose_student_code`（学生代码诊断+补丁草案）、`search_manuals`、`read_repo_file` 等工具
  取证后再给结论与动作卡；写操作/控制读/真实修复仍需用户点击动作卡并在弹窗确认。
  未配置模型时回退为固定脚本路径：自动发起 `visual` 工作流，由 `skills/active-probe.js` +
  `templates/active-tests.sh` 按症状选择并发出针对性的只读实测指令（相机首帧元数据/话题频率、
  关节缓存角与温度、ScanServo、IMU/电池/温度采样、脚底压感、音频链路、ROS 节点与 rosout 日志等）。
  两条路径在描述含冒烟/焦味/过热/跌落等红旗时都不发任何远程指令。
  结果卡还提供「批准控制读 · 实测关节角」按钮：经逐次批准后执行 StateJump setStatus→reset
  刷新并读取 22 个关节实测角（不运动、不改扭矩）；任意运动指令仍受 ATTENTION 约束，不会自动发出。
- 计划一次性消费、20 分钟有效、二次确认、运动停止方案、控制读逐次批准、ATTENTION 每次重读等门禁全部由服务端强制。
