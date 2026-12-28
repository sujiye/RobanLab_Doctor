# RobanLab Console（macOS 原生版）

`client/public` 网页前端的 SwiftUI 原生转写。界面、会话流、运行卡片、审批门禁、知识库/报告/标定/视觉诊断页面与模型对话全部由 Swift 绘制，不再使用 WebView；后端仍然是仓库里的 `client/server.js`（本机 127.0.0.1:8790），所有安全门禁（ATTENTION、20 分钟计划、一次性确认、控制读逐次批准、白名单 action）都由它在服务端强制执行。

## 构建

SwiftPM 递归发现 `Sources/RobanLabConsole/` 中的源码。应用入口与 `BuildDefaults.swift` 保留在该目录，状态扩展、请求与响应类型、网络服务、格式化和视图分别位于 `State/`、`Models/`、`Services/`、`Presentation/` 和 `Views/`。结果卡与弹窗在 `Views/Cards/`、`Views/Sheets/` 中按功能查找。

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
- 连接地址由服务端在 `/api/connect` 先做一次只读 SSH 验证，失败不登记地址并保留连接弹窗。

## 测试

```bash
swift test   # 26 个测试
```

- 单元：意图解析、Markdown 表格、JSONValue、RunData 增量合并、计划快照门禁、斜杠命令匹配、
  `code_repair` 动作卡参数与 `/api/code/*` 响应模型解码；
- 端到端：自动启动真实的 `client/server.js`（随机端口），验证 PLAN_REQUIRED 428、
  CONTROL_APPROVAL_REQUIRED 428、文档路径读取、demo 运行的 NDJSON→SSE 全链路，以及
  学生脚本 preview → apply（一次性 planId）→ backups → rollback 与 Swift 状态机完整闭环；
- 渲染冒烟：用 `ImageRenderer` 离屏渲染欢迎页、RootView、结果卡片、视觉/标定卡片与代码修复弹窗，
  快照写到 `/tmp/robanlab-render-*.png` 便于人工检查；
- 生命周期：关窗即退出（`applicationShouldTerminateAfterLastWindowClosed`），退出时真正终止
  由 App 启动的 node 服务（测试会实际拉起并确认端口被释放）；SSH 不可达时连接被拒绝且保留弹窗，
  验证成功时登记地址、关闭弹窗且不再额外启动探测运行。

SSE 解析是字节级手写的：`URLSession.AsyncBytes.lines` 不保留空行，会把相邻帧的 JSON
拼在一起，因此不能用于本协议。
