# BodyHub 控制接口、状态机与副作用源码摘要

> 来源：`roban_backup/src/bodyhub_new`（`include/bodyhub/bodyhubStatus.h`、`doc/BodyHub状态机.md`、`doc/BodyHub话题和服务.md`、`src/BodyHubNode.cpp`）
> 类型：本地备份源码摘要（K3 `source_digest`）

## 1. BodyHub 状态机枚举与独占控制权

`bodyhubStatus.h` 中的 `StateEnum::StateStyle` 定义：

- `20 = init`：节点初始化中
- `21 = preReady`：空闲状态，等待上层占用（`masterID = 0`）
- `22 = ready`：已被某一控制节点占用（`masterID != 0`）
- `23 = running`：正在执行 `MotoPosition` / `HeadPosition` / `jointControl` 队列中的运动指令
- `24 = pause`：当前运动队列已处理完，等待下一次请求
- `25 = stoping`：收到 `stop` 后清空运动队列的过渡状态；源码 `BodyHubNode.cpp` 在 `ClearTimerQueue()` 后立即切回 `ready`（此时控制权仍被占用），需继续调用 `reset` 才会把 `currentControlId` 清零并回到 `preReady`
- `26 = error`：状态机错误
- `27 = directOperate`：正在响应直接舵机读写（DirectMethod）等次要功能请求
- `28 = walking`：步态行走状态
- `29 = external_control`：外部控制状态

关键排查点：
- BodyHub 是**独占服务**。上层节点通过 `/MediumSize/BodyHub/StateJump` 传入 `(masterID, "setStatus")` 占用；若当前 `masterID != 0` 且不等于请求者 ID，会占用失败并提示 `bodyhub busy`。
- 停止与释放分两步：`stop` 清空队列并回到 `ready`（保留 `currentControlId`）；`reset` 在非 `stoping` 状态下将状态切回 `preReady` 并将 `currentControlId` 清零。若脚本只调用了 `stop` 或异常退出未调用 `reset`，控制权仍被占用。

## 2. GetJointAngle 与 GetServoPositionAll 的关键区别（常见误解）

1. **`/MediumSize/BodyHub/GetJointAngle`（只读缓存）**：
   - `BodyHubNode.cpp` 中 `GetJointAngleCallback` 直接返回 `ServoStore.angle`。
   - 当下发 `MotoPosition`、`HeadPosition` 或 `jointControl` 时，程序把目标角度写入 `ServoStore.angle` 缓存。
   - **诊断意义**：`GetJointAngle` 是**软件缓存角**，不是真实电机编码器反馈！即使舵机卡死、齿轮打滑或供电断开，软件缓存角仍可能显示到达目标角度，因此必须配合独立运动测试和现场肉眼观察确认真实机械状态。
2. **`/MediumSize/BodyHub/DirectMethod/GetServoPositionAll`（有状态切换副作用）**：
   - `BodyHubNode.cpp` 中 `GetServoPositionAllCallback` 开头包含 `if (bodyhubState == StateEnum::ready) UpdateState(StateEnum::directOperate);`。
   - 非仿真分支（`!SimControll::simEnable`）会调用 `ServoBulkRead(..., "Present_Position", ...)` 读取真实舵机位置；仿真分支读取 `SimControll::SimRobotData`。
   - 若不在 `directOperate` 或 `external_control` 状态，直接返回 `false` 并打印 `YOU ARE NOT IN directOperate`。
   - **安全意义**：该接口会改变 BodyHub 状态，不属于无条件 R0 静态自检接口。

## 3. 主要控制话题与风险分级

- `/MediumSize/BodyHub/Status`（`std_msgs/UInt16`）：状态变化时事件式发布，短窗口无更新不代表故障。
- `/MediumSize/BodyHub/ServoPositions`（`bodyhub/ServoPositionAngle`）：控制或状态更新时发布 `ServoStore.angle`，同为事件式发布。
- `/MediumSize/BodyHub/MotoPosition`（`bodyhub/JointControlPoint`）：全身关节队列控制，属于 R3 运动接口。
- `/MediumSize/BodyHub/HeadPosition`（`bodyhub/JointControlPoint`）：头部 2 轴舵机（ID 21/22）队列控制，属于 R3 运动接口。
- `/MediumSize/BodyHub/jointControl`（`sensor_msgs/JointState`）：可按指定关节 ID 列表发布目标角，最后一个 `name` 元素通常携带 `ctl_id`，属于 R3 运动接口。
- `/MediumSize/BodyHub/DirectMethod/SetServoLockState` / `SetServoLockStateAll`：控制 MX-28 力矩使能（`Torque_Enable`），**严禁 Agent 自动调用**（ATTENTION 规则 3）。
