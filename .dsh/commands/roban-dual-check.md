---
description: 输入两台 Roban 机器人 IP，互相对照自检，并以「本机异常、对侧正常」的差异项为准修复（默认 dry-run）
argument-hint: "[机器人 A 的 IP] [机器人 B 的 IP] [--confirm]"
---
双机对照自检与修复。两台机器人互为对照：只有一台异常、另一台正常的检查项才允许自动修复；两台同时异常按共因/环境问题转人工。

工作目录：/Users/sujiye/Documents/GitHub/RobanLab_Doctor

步骤：
0. 先完整读取 `ATTENTION/ATTENTION.md`；缺失/为空/无法读取就停止。
   - 两个 IP 都必须来自用户当前输入；缺一个就先问用户；
   - 不得从知识库、历史会话、报告或默认值取 IP；
   - 两个 IP 必须不同；如果用户只给了一台，先补齐第二台，不能改成单机模式。
1. 先运行 dry-run 对照（只读探测 + 自检 + 差异矩阵 + 修复预检，不动机器人）：
   cd "/Users/sujiye/Documents/GitHub/RobanLab_Doctor" && node workflow/dual-adapter.js auto --host-a <IP_A> --host-b <IP_B>
2. 读取终端 `[report] <路径>` 指向的 Markdown，向用户总结：
   - 两台各自 OK/WARN/FAIL/UNKNOWN 与 BodyHub 状态；
   - 检查项差异矩阵：仅 A 异常 / 仅 B 异常 / 两台均异常 / 无数据；
   - 关键数值对照：电压、相机帧率、温度、磁盘、节点数等离群项；
   - 差异确认的故障单元、计划来源、被转人工的共因项。
3. 只有用户在**当前消息**里明确说“确认/执行修复/真修/apply”时，才运行：
   cd "/Users/sujiye/Documents/GitHub/RobanLab_Doctor" && node workflow/dual-adapter.js auto --host-a <IP_A> --host-b <IP_B> --confirm
   否则不要加 `--confirm`。上次批准不算本次批准。
4. 执行后读取报告，说明每台的修复结果、复检结论和知识库写入情况；两台同时异常的项必须列为人工待办。
5. 禁止：
   - 任一机器人 SSH 不可达时继续或回退单机；应立即停止并让用户确认两台都在线；
   - 对「两台均异常」或「仅 unknown」的单元自动修复；
   - 任何运动、重启机器人、关节上下电/卸力、写 offset；
   - 绕过 `blocked`、冷却期复发、白名单或安全审查。

用户输入：$ARGUMENTS
