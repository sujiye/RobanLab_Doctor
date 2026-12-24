# RobanLab Doctor Desktop

RobanLab Doctor 的 Windows 桌面外壳。界面与安全门禁完全复用 `client/`，Electron 只负责：

- 启动并持有本地 `client/server.js`（随机 `127.0.0.1` 端口）；
- 创建受沙箱保护的窗口、原生菜单、单实例锁与窗口位置记忆；
- 在退出时先停止本地服务；有机器人任务在运行时弹出显式警告。

桌面壳不改变任何诊断逻辑，也不把模型 Key 或机器人 IP 带出原有边界。

![桌面版窗口](../client/docs/screenshots/25-desktop-welcome.png)

## 运行

要求：Node.js 20+（已在 Node 24 / Electron 45 验证）。

```bash
cd RobanLab_Doctor
npm install
npm run desktop
```

首次运行 `electron` 时会下载对应平台的 Electron 二进制（约 100 MB）。
开发模式下窗口直接加载本地客户端，使用仓库内的 `reports/`、`kb/`、`calibration/`、
`diagnosis/`，与 `npm run client` 看到的是同一份数据。

## 打包

```bash
npm run desktop:dist
```

产物：`release/RobanLab-Doctor-2.0.2-portable.exe`。这是免安装单文件版本，
双击即可运行；不需要用户另装 Node.js 或浏览器。

`npm run desktop:dir` 可只生成未压缩的目录版，便于排查打包问题。

> 当前构建未做代码签名，Windows SmartScreen 可能显示“未知发布者”。
> 只应运行自己构建的产物；需要分发时请自行签名。

## 数据与 API Key

| 数据 | 开发模式 | 便携版 / 安装版 |
|---|---|---|
| 报告、知识库、标定、诊断产物 | 仓库根目录 | `%APPDATA%\RobanLab Doctor\workspace\` |
| 窗口位置 | `%APPDATA%\RobanLab Doctor\window-state.json` | 同左 |
| 机器人 IP | 仅进程内存 | 仅进程内存 |
| 模型 API Key | 进程内存或启动环境变量 | 同左 |

打包版首次启动时，会把安装目录中的 `reports/`、`kb/`、`calibration/`、`diagnosis/`
种子文件复制到用户数据目录；之后所有写入都发生在 `workspace/`，升级或移动 exe 不会丢数据。
删除这个目录即可恢复出厂数据（请先自行备份报告）。

API Key 不会被写入用户数据目录、`window-state.json`、报告、知识库或日志；它只存在于
本地 `server.js` 进程内存（或启动时通过 `ROBAN_MODEL_API_KEY` 等环境变量提供）。
关闭客户端后内存 Key 消失，需要重新输入。

Windows 下如果检测到 Git for Windows，会优先使用其中的 OpenSSH（与 Git Bash 里手工
`ssh` 的客户端一致），否则回退系统 PATH。可用 `ROBAN_SSH_BIN` 指定其它 `ssh.exe`：

```bash
set ROBAN_SSH_BIN=C:\Program Files\Git\usr\bin\ssh.exe
RobanLab-Doctor-2.0.2-portable.exe
```

## 桌面安全模型

- 渲染进程：`nodeIntegration:false`、`contextIsolation:true`、`sandbox:true`，页面拿不到 Node；
- 仅允许导航到本次启动的本地服务 origin，其它 http(s) 链接交给系统浏览器；
- 拒绝摄像头、麦克风、定位等所有浏览器权限请求；
- 单实例锁，避免两个窗口同时争抢同一个机器人任务；
- 用户确认 IP 后立即执行一次只读 `hostname` SSH 验证；成功才标记“SSH 已验证”，失败保留连接弹窗并显示原因；
- 关闭窗口 / 退出应用前检查 `runtimeStatus().activeRun`，有活动任务时默认“取消”；
- 退出只终止本地进程，**不等于机器人停止**；界面与退出对话框都会明确提示；
- 不新增任意 shell、任意文件路径或绕过计划/审批的入口。

机器人安全门禁仍由 `client/server.js` 与 `workflow/ui-adapter.js` 执行：

- 真实修复先计划、后确认，计划一次性消费；
- 控制读逐次批准；
- 同一时间只允许一个机器人任务；
- 每次运行重新读取 `ATTENTION/ATTENTION.md`。

## 目录

```text
desktop/
├── main.js              # Electron 主进程：服务生命周期、窗口、菜单、退出警告
├── assets/icon.png      # 窗口 / 任务栏图标
├── assets/icon.ico      # Windows 构建图标
└── README.md
```

## 排错

- **端口/启动失败**：本地服务使用随机端口，通常不会冲突；先看终端里的 `[desktop] local server:` 日志。
- **Electron 下载慢**：可设置镜像后重试，例如
  `ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ npm install`。
- **打包时下载 NSIS/WinCodeSign 失败**：设置
  `ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/`
  后重新执行 `npm run desktop:dist`。
- **仍想用浏览器版**：`npm run client`，功能不变；桌面版只是它的受控外壳。
