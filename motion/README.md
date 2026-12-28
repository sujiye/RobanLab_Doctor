# 22 关节标准运动测试

本目录有 22 个单轴用例和 23 个扩展用例，共 45 项。结构覆盖和定义覆盖按关节数除以 22 计算。已验收覆盖只统计 hardware_approved 和 enabled，模式覆盖统计这些用例的不同动作模式数。当前实机验收数为零。轴向、正负号、软限位、速度及误差阈值均待现场核验。骨架以 0 表示躯干，偏移与长度单位为米，仅供示意。

## 离线复现

在仓库根目录使用 PowerShell 和 Node.js 22，仿真只依赖 Python 标准库。

```powershell
npm run test:motion
npm run motion-test -- list
npm run motion-test -- prepare SJ-21
'{"mode":"simulate","confirm":true,"motionApproved":true,"stopPlan":"仅离线仿真，结束本地进程","operatorPresent":true,"workspaceClear":true,"supportConfirmed":true,"fault":"tracking_lag"}' | node workflow/motion-test-adapter.js execute SJ-21
```

CLI 从标准输入读取 JSON。observe 接收 record 和 observation，report 接收 record，输出脱敏 Markdown。独立执行器从标准输入或 --plan 文件读取 prepare 返回的 plan 加 executionId，时间 t 单位为秒。--simulate 支持 normal、tracking_lag、stuck_joint、overshoot、stale_feedback、precondition_busy、over_temp、torso_tilt。--ros 是底层传输入口，现场使用应经过会话审批。

## HTTP 约定

1. GET /api/motion/registry 获取 joints、cases、coverage、suspensionKeys。GET /api/motion/case?id=SJ-21 只供预览。
2. POST /api/motion/prepare 提交 sessionId、testId、mode 和可选 params。mode 默认 simulate。amplitudeDeg 表示相对初始角的幅度，speedDegPerSec 为峰值速度。两者下限均为 2，幅度严格位于软限位内，速度上限见用例。waypoints 按 jointIds 顺序给出幅度系数。previewFrames 的 anglesDeg 按 ID 1 至 22 排列。检查方向、范围、持续时间、支撑和 stopInstructions。响应同时给出 recommendedAlternatives（备用用例推荐，最多 4 个，避开禁用关节）；命中 disabledJointIds 时返回 409 JOINT_DISABLED，并附带 conflictingJointIds 与 recommendedAlternatives。
3. POST /api/motion/execute 提交 sessionId、motionPlanId、相同 mode、trajectoryHash、逐项布尔确认 confirm、motionApproved、operatorPresent、workspaceClear、supportConfirmed 及具体 stopPlan。计划 20 分钟内有效，开始执行即消耗，切换连接后失效。客户端无法下发任意轨迹。fault 只用于仿真。
4. POST /api/motion/observe 提交 sessionId、executionId 和 observation。观察字段为 physicalMotionMatchesPreview、directionCorrect、visiblePoseOffset、unusualNoiseOrSlip、inabilityToHold 和 notes。未知项可省略。每次提交替换本次观察。GET /api/motion/executions?sessionId=... 返回会话内最近 20 次记录，含原始序列、指标和报告。服务重启后内存记录失效。
5. Agent 仅有 list_motion_tests 与 get_motion_result 两个只读工具。

## 分段轨迹与隔离

CLI 和 HTTP 的 prepare、execute 均接受顶层 disabledJointIds 数组，例如 `{"testId":"CP-ARM-LEFT-FULL","params":{"scale":0.5},"disabledJointIds":[14]}`。预演与执行的禁用集合取并集，命中返回 JOINT_DISABLED（409）并自动推荐备用用例（recommendedAlternatives，首选不含禁用关节的同部位 simulation_checked 用例）。每个新计划需重新提供故障清单。该机制只限制测试目标轴，BodyHub 状态切换仍可能影响其他关节。

### 新增用例（第二阶段）

- **CP-ARM-RIGHT-ALT**（13/15/19，simulation_checked，stable_supported_body）：右臂备用路线。14 号（右肩外展）坏损/屏蔽时不使用 `CP-ARMS-FULL`，改测健康关节 13（右肩前举）、15（右肘）、19（右手）：肩前摆 -75° → 后摆 30° → 回中 → 前摆屈肘 -75° → 伸肘 → 张爪 -30° → 合爪，最高 20°/s。`alternativeFor` 覆盖 CP-ARMS-FULL / RP-ARMS-REFERENCE / AX-R-SHOULDER-ABD / SJ-14。
- **CP-LEGS-SUSPENDED-FULL**（1–12，draft，approved_dynamic_suspension，allowCommissioning=false）：完全悬空态双腿大幅度联动——1/7 髋偏航 ±30°、膝 -10°↔-95°（右侧镜像 10°↔95°）大行程屈伸、髋外展 -28°/28° 分腿与踝联动，最高 12°/s，含 12 秒余量约 65 秒。必须完成 7 项吊挂确认（dynamicLoadApproved / anchorInspected / legClearance / cablesClear / stableSuspension / supervisorAndEmergencyStop / suspendedOnly）才能预演/仿真；仍为 draft，实机试运行会被 CASE_NOT_APPROVED 拒绝，需现场核验与教师批准后升级。平地闭链方案 CP-LEGS-SQUAT-STAND / CP-LEGS-SWAY-STAND 保持不变。

新用例的 targetWaypoints 使用按关节 ID 索引的绝对角度。params.scale 取 0.25 至 1，默认 1，替代 amplitudeDeg。执行时如重传 params，必须与预演一致。各段以 50 Hz 三次平滑插值，默认停留 400 ms，夹爪为 500 ms，侧摆为 600 ms。带 stagingPoseDeg 时，先完整进入预备姿态，再以该姿态为基准缩放扫动，最后经预备姿态回位。其余用例以初始姿态为基准。总时长含 12 秒余量不得超过 120 秒。

1. CP-HEAD-SWEEP 先转头再俯仰。CP-GRIPPERS-SYNC 以最高 18°/s 同步开合两次，默认角度为 0° → −32° → 0° → −32° → 0°。
2. CP-ARMS-FULL 和 CP-ARM-LEFT-FULL 以左肩 J17 为 45°、右肩 J14 为 −45° 准备。默认左肩 J16 依次摆到 75°、−30°、0°，再前摆到 30°，左肘 J18 屈至 75°。伸肘回中后，J17 单独侧展至 10°，再经准备姿态回位。双臂用例中右臂镜像运动。后者只下发 16 至 18 号关节。
3. CP-LEGS-SQUAT-STAND 保持 q3 + q4 − q5 = 0 并镜像右腿。CP-LEGS-SWAY-STAND 保持 2、6、8、12 号增量相等，默认相对初始角度侧摆 ±9°，最高 6°/s。两项均需平地、双足贴地和现场防跌保护。
4. CP-LEGS-ROLL-SPREAD 和 CP-LEGS-YAW-STAGED 先向外分腿，均为吊挂草案。

mirrorPairs 中 [a,b,s] 表示 q_b = s × q_a。result.startSymmetry 和 evaluation.symmetry 给出起点偏差，maxTrackingResidualDeg 为反馈镜像残差扣除计划残差后的最大绝对值。可选 /imu/Torso 的首个有效样本作为基线，imuSummary 记录横滚和俯仰最大漂移。站立用例横滚超过 6° 或俯仰超过 8° 判异常。缺少 IMU 时 available 为 false。该指标仅供事后评估，无法主动防跌。

## 实机边界

先确认现场具备独立有效的停止方式和全身支撑。关闭页面或断开 SSH 不能保证立即停止。BodyHub 状态切换可能影响全身姿态。通信失败且停止状态未知时，应立即现场核实，禁止自动重试。执行器不会关闭扭矩。

remote 在预演前需要已经连接目标设备。现场核验映射、起始姿态、活动范围、支撑和停止方式后，只有标记 allowCommissioning 的 simulation_checked 用例可通过 commissioningApproved 逐次试运行。旧轨迹幅度和速度上限分别为 20°、20°/s，肩外展默认 25° 只供预演与仿真，试运行需显式降低幅度。新轨迹按用例限速和 scale 范围复核。每次必须回传对应 trajectoryHash。试运行不会提升生命周期。未来实机批准的用例只允许批准时的默认参数。

仅上述两项站立联动可在地面保护下进行腿部试运行。其他腿部用例均为 draft，禁止实机试运行，且要求 suspensionChecklist 七项全部为 true。dynamicLoadApproved 表示教师或实验室明确批准动态负载，anchorInspected 表示检查锚点、吊具及连接，legClearance 表示全程运动净空，cablesClear 表示线缆无牵扯，stableSuspension 表示固定稳定无摆荡，supervisorAndEmergencyStop 表示现场监护及应急停止可用，suspendedOnly 表示仅做获批的无接地测试。结果不适用于承重、步态或平衡。

执行器要求 preReady、主控空闲、22 路有效温度低于 70°C、队列为空、所测轴缓存起点偏差不超过 3°。实际下发曲线按缓存起点平移，重新核对限位和站立约束（误差须小于 0.000001°，缓存偏差可能导致拒绝执行），原始预演与下发序列分别保留。BodyHub 当前源码的 ServoPositions 与 GetJointAngle 可共享命令缓存，时间戳为本机单调时钟接收时刻，无法证明传感器采样时间。仿真结果只验证软件链路。suspected_device 是排查建议，需结合控制、供电、通信、保护状态与现场观察复核。

## Debug 记录与视频对齐

在上面的离线示例末尾加 `--debug`，或在 CLI 输入 JSON、`POST /api/motion/execute` 请求体中加入顶层 `"debug":true`。Node 调用可设 `ctx.debug=true` 和 `ctx.debugDir`。环境变量 `ROBAN_MOTION_DEBUG=1` 对该进程的所有执行生效。记录开关只在执行时读取，沿用预演的 trajectoryHash 和审批流程。

默认目录为 `reports/motion-debug/YYYYMMDD-HHMMSS_<testId>_<execId8>/`，目录时间使用 UTC。返回的 debugArtifacts 提供目录和三个脱敏文件的路径，关闭时为 null。写入失败时保留执行结果并返回 debugError。文件保存执行结束时的评估和观察快照。

1. `trace.json` 保存预检、执行后状态、目标、22 轴反馈、IMU、评估和 phaseTimeline。每段包含开始、到达、停留结束时间及目标角。schematicKeyframes 在起点、每段停留中点和终点给出计划姿态及最近反馈姿态。相差超过 100 ms 时反馈姿态为 null。坐标按关节表在躯干坐标系中估算，单位为米，仅供示意，无法证明避碰或足底接触。
2. `trace.csv` 每行对应一帧反馈。按 t_sec 线性插值实际下发目标，未测试轴用 InitPose 补齐。J1 至 J22 各有目标和实际角度列，max_err_deg 仅统计测试轴。仿真中 wall_ms 是生成帧的系统时间，播放进度请使用 t_sec。
3. `summary.md` 列出阶段时间、目标、各测试轴最大误差和双侧对称性。对齐 MP4 时先校正相机与执行器的时钟差，用 startedEpochMs 减去视频起始时间得到轨迹零点在视频中的位置，再加 t_sec 定位画面。没有可靠时钟时，用首次明显摆动及回位帧交叉核对。阶段时间来自计划，实机下发时刻以 targetSeries 为准。
