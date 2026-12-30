# RobanLab Doctor 架构和维护指南

用户从 Web、Windows、macOS 或 Electron 进入同一套本地 HTTP 服务。HTTP 层负责校验请求、管理会话和任务，工作流负责安排每一步，领域模块负责判断和处理结果。客户端保留自己的显示状态，机器人操作的最终审批在后端完成。

## 从功能找到代码

| 想改什么 | 入口 | 具体实现 |
|---|---|---|
| 服务启动、关闭、运行状态 | [client/server.js](../client/server.js) | [配置](../client/server/config.js)、[共享运行状态及互斥](../client/server/runtime.js)、[HTTP 分派](../client/server/router.js) |
| 连接与任务进度 | [连接路由](../client/server/routes/connections.js)、[运行路由](../client/server/routes/runs.js) | [会话](../client/server/sessions.js)、[启动与 SSE 生命周期](../client/server/runs/lifecycle.js)、[运行参数](../client/server/runs/config.js) |
| 单机、双机、批量体检与差异修复 | [批量体检](../client/server/routes/batch.js)、[多机对比与验收](../client/server/routes/fleet.js) | [工作流入口](../workflow/)、[多机判断](../workflow/fleet-compare.js)、[多机操作](../workflow/fleet-operations.js)、[诊断规则](../skills/diagnostics/) |
| 综合报告与台账 | [验收报告接口](../skills/acceptance-report.js) | [历史、覆盖率和报告正文](../skills/inspection/)、[台账与导出](../skills/fleet-registry.js) |
| 知识检索和学习 | [知识接口](../client/server/routes/knowledge.js) | [分词、索引、手册、档案、案例、事件与热力图](../skills/knowledge/)，对外继续使用 `skills/knowledge-engine.js`、`kb.js`、`knowledge-telemetry.js` |
| 学生代码 | [代码路由](../client/server/routes/code.js)、[备份路由](../client/server/routes/backups.js) | [预览计划](../client/server/code/plans.js)、[路径、ROS、Diff、预检与写入](../skills/code/) |
| 模型对话 | [模型入口](../client/model.js)、[对话路由](../client/server/routes/chat.js) | [协议、流式回复、工具目录与分派](../client/model/)、[后端 Agent 工具](../client/server/agent/) |
| 指令与修复审批 | [安全规则](../ATTENTION/ATTENTION.md)、[安全审查](../skills/safety.js) | [指令解析和分级](../skills/commands/)、[远端命令入口](../skills/robot-read.js)、[修复单元及资源锁](../skills/repair/) |
| 标准运动与替代用例 | [运动路由](../client/server/routes/motion.js) | [注册表与轨迹](../skills/motion-registry.js)、[降级决策树](../skills/motion-degrade.js)、[原始数据](../motion/)、[审批门禁](../skills/motion-gate.js) |

## 客户端的分工

- **Web** 使用原生 ES 模块。[app.js](../client/public/js/app.js) 启动页面，[controllers](../client/public/js/controllers/) 处理事件、会话、加载和动作，[views](../client/public/js/views/) 组织页面、卡片、弹窗和框架。原 components、pages、cards、modals 文件保留同名导出。HTML、CSS、图标和主题资源沿用原文件。
- **Windows** 继续把一个 [AppState](../windows/RobanLabConsole/py/state.py) 暴露给原有 QML。各功能在 [console_state](../windows/RobanLabConsole/py/console_state/) 中共享这一对象、信号和线程派发。新增控制器应复用已有 UI 线程更新方式。
- **macOS** 使用 [SwiftPM 源码目录](../macos/RobanLabConsole/Sources/RobanLabConsole/) 下的 State、Services、Models、Presentation、Views。弹窗和结果卡各有子目录。`BuildDefaults.swift` 根据自己的源文件位置推导仓库路径，保留原层级。
- **Electron** 的 [main.js](../desktop/main.js) 负责窗口和服务生命周期。菜单、窗口位置和用户数据目录分别位于 menu、window-state、workspace。菜单回调在点击时取得当前窗口，避免持有已关闭的窗口。

## 模块约定

1. HTTP 请求由 [router.js](../client/server/router.js) 按顺序交给 14 组处理器。匹配后返回 true，包括长连接。没有处理的请求最终统一返回 404。跨站检查与顶层错误响应保留在服务入口。
2. 服务内的会话、任务、设备锁、运动忙态由同一个 runtime 模块持有。新增入口不应另建锁或复制活动状态。CLI 及工作流通过原有 ctx 接收数据路径和远端参数。
3. [ui-adapter.js](../workflow/ui-adapter.js) 保留旧命令行入口。[workflow/ui](../workflow/ui/) 处理参数、NDJSON 事件、结果提取、工作流及演示。领域模块不依赖客户端。
4. [skills/index.js](../skills/index.js) 继续按原路径注册技能。公开模块和底层文件分开，方便保留原导出以及测试替身。不要从界面直接调用底层执行器。
5. `fleet/` 与 `reports/fleet/` 为本机私有数据目录。验收源代码使用 `skills/inspection/`，避免被 Git 忽略规则或打包过滤规则排除。不要将密码、真实台账、设备地址或个人密钥带入测试数据。

## 迁移和发布

- `node client/server.js`、原有 npm 脚本、CLI、API 地址和桌面启动路径保留。没有新增生产运行依赖或数据迁移步骤。
- `workflow/*.test.js` 已移入 [tests](../tests/)，文件名不变。旧的直接测试路径需要更新。客户端集成测试仍在 [client/test](../client/test/)。
- 调研原稿移到 [docs/reference](reference/)，配图和绘图脚本移到 [docs/figures](figures/)。报告脚本相对自身定位资料。可通过 `ROBAN_REPORT_FONT` 指定绘图字体。DSH 模板使用当前仓库路径，工作流参数包含 `cwd`。
- Windows 构建会收集 `client/server.js`、`client/model.js` 及同名目录，Electron 会收集整个客户端。更新时请使用完整分支重新构建，单独替换两个入口文件会漏掉依赖。

## 离线检查

项目根目录执行以下命令。Node 测试不需要安装 Electron，Python 测试需要 PySide6 和 requests。

```text
npm run test:offline
python -B windows/RobanLabConsole/tests/shell_offline.py
python -B windows/RobanLabConsole/tests/fleet_offline.py
```

第一项检查静态依赖、路由、模拟 HTTP、Web 渲染和模拟多机流程。两项 Python 检查覆盖双主题页面和多机窗口。它们不连接机器人，不启用真实 SSH 或动作执行器。全量测试与这些离线检查的范围不同。

本轮以 `89566e5` 为对照。45 个 HTTP 判断分支在统一共享状态变量名后语法树一致。Web 的 8 个页面状态在模拟接口下生成相同的 DOM 和请求序列。Windows 的 146 个方法、Qt 接口和双主题 12 帧画面已对照，多机窗口点击测试通过。两版在离屏环境中均出现 22 条 Qt 警告，涉及控件样式、布局锚点和占位文字绑定。Swift 拆分的 107 个顶层声明原文一致。未用这些结果代替真实机器人、macOS 编译、Electron 实机启动或 Windows 干净机安装验收。
