# 22 关节标准运动测试

本目录有 22 个单轴用例和 13 个扩展用例。结构覆盖和定义覆盖按关节数除以 22 计算。已验收覆盖只统计 hardware_approved 和 enabled，模式覆盖统计这些用例的不同动作模式数。当前实机验收数为零。轴向、正负号、软限位、速度及误差阈值均待现场核验。骨架以 0 表示躯干，偏移与长度单位为米，仅供示意。

## 离线复现

在仓库根目录使用 PowerShell 和 Node.js 22，仿真只依赖 Python 标准库。

```powershell
npm run test:motion
npm run motion-test -- list
npm run motion-test -- prepare SJ-21
'{"mode":"simulate","confirm":true,"motionApproved":true,"stopPlan":"仅离线仿真，结束本地进程","operatorPresent":true,"workspaceClear":true,"supportConfirmed":true,"fault":"tracking_lag"}' | node workflow/motion-test-adapter.js execute SJ-21
```

CLI 从标准输入读取 JSON。observe 接收 record 和 observation，report 接收 record，输出脱敏 Markdown。独立执行器从标准输入或 --plan 文件读取 prepare 返回的 plan 加 executionId，时间 t 单位为秒。--simulate 支持 normal、tracking_lag、stuck_joint、overshoot、stale_feedback、precondition_busy、over_temp。--ros 是底层传输入口，现场使用应经过会话审批。

## HTTP 约定

1. GET /api/motion/registry 获取 joints、cases、coverage、suspensionKeys。GET /api/motion/case?id=SJ-21 只供预览。
2. POST /api/motion/prepare 提交 sessionId、testId、mode 和可选 params。mode 默认 simulate。amplitudeDeg 表示相对初始角的幅度，speedDegPerSec 为峰值速度。两者下限均为 2，幅度严格位于软限位内，速度上限见用例。waypoints 按 jointIds 顺序给出幅度系数。previewFrames 的 anglesDeg 按 ID 1 至 22 排列。检查方向、范围、持续时间、支撑和 stopInstructions。
3. POST /api/motion/execute 提交 sessionId、motionPlanId、相同 mode、trajectoryHash、逐项布尔确认 confirm、motionApproved、operatorPresent、workspaceClear、supportConfirmed 及具体 stopPlan。计划 20 分钟内有效，开始执行即消耗，切换连接后失效。客户端无法下发任意轨迹。fault 只用于仿真。
4. POST /api/motion/observe 提交 sessionId、executionId 和 observation。观察字段为 physicalMotionMatchesPreview、directionCorrect、visiblePoseOffset、unusualNoiseOrSlip、inabilityToHold 和 notes。未知项可省略。每次提交替换本次观察。GET /api/motion/executions?sessionId=... 返回会话内最近 20 次记录，含原始序列、指标和报告。服务重启后内存记录失效。
5. Agent 仅有 list_motion_tests 与 get_motion_result 两个只读工具。

## 实机边界

先确认现场具备独立有效的停止方式和全身支撑。关闭页面或断开 SSH 不能保证立即停止。BodyHub 状态切换可能影响全身姿态。通信失败且停止状态未知时，应立即现场核实，禁止自动重试。执行器不会关闭扭矩。

remote 在预演前需要已经连接目标设备。现场核验映射、起始姿态、活动范围、支撑和停止方式后，只有标记 allowCommissioning 的 simulation_checked 单轴用例可通过 commissioningApproved 逐次试运行，幅度最多 5°、速度最多 8°/s。每次必须回传对应 trajectoryHash。试运行不会提升生命周期。腿部仍为 draft，禁止实机试运行。未来实机批准的用例只允许批准时的默认参数。

腿部用例另需 suspensionChecklist 七项全部为 true。dynamicLoadApproved 表示教师或实验室明确批准动态负载，anchorInspected 表示检查锚点、吊具及连接，legClearance 表示全程运动净空，cablesClear 表示线缆无牵扯，stableSuspension 表示固定稳定无摆荡，supervisorAndEmergencyStop 表示现场监护及应急停止可用，suspendedOnly 表示仅做获批的无接地测试。结果不适用于承重、步态或平衡。

执行器要求 preReady、主控空闲、22 路有效温度低于 70°C、队列为空、所测轴缓存起点偏差不超过 1°。实际下发曲线按缓存起点平移，重新核对限位，原始预演与下发序列分别保留。BodyHub 当前源码的 ServoPositions 与 GetJointAngle 可共享命令缓存，时间戳为本机单调时钟接收时刻，无法证明传感器采样时间。仿真结果只验证软件链路。suspected_device 是排查建议，需结合控制、供电、通信、保护状态与现场观察复核。
