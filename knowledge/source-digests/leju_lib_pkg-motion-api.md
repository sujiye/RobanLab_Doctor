# leju_lib_pkg 课程运动控制接口与常见排查摘要

> 来源：`roban_backup/src/leju_lib_pkg/src/motion/bodyhub_client.py` 与 `motionControl.py`
> 类型：本地备份源码摘要（K3 `source_digest`）

## 1. BodyhubClient 核心控制流程（`bodyhub_client.py`）

学生脚本常用的类封装 `BodyhubClient(id)`：
- **发布的话题**：
  - `MediumSize/BodyHub/jointControl`（`sensor_msgs/JointState`）
  - `/gaitCommand`（`std_msgs/Float64MultiArray`）
  - `MediumSize/BodyHub/HeadPosition`（`bodyhub/JointControlPoint`）
- **订阅的话题**：
  - `/requestGaitCommand`（`std_msgs/Bool`）
  - `/MediumSize/BodyHub/WalkingStatus`（`std_msgs/Float64`）
- **调用的服务**：
  - `MediumSize/BodyHub/GetMasterID`、`GetStatus`、`StateJump`、`GetJointAngle`、`GetHeadQueueSize`
- **默认步长上限**：`__step_len_max = [0.1, 0.05, 10.0]`（x, y, theta）

## 2. 常见学生脚本报错与阻塞原因

1. **`bodyhub busy, id is <N>`**：
   - 原因：`__check_id()` 查到当前 `masterID` 不为 0 且不等于本脚本 `ctl_id`。
   - 排查：先用只读 `GetMasterID` 和 `GetStatus` 核对是谁占着 BodyHub（常见是上一个脚本 Ctrl-C 中断或异常报错未调用 `reset()`，或上位机/其它终端仍在占用）。
2. **`wait_for_service GetStatus / GetMasterID / StateJump` 超时（默认 20 秒）**：
   - 原因：ROS Master 未启动、BodyHub 节点未运行，或脚本所在终端未正确加载 ROS 环境。
   - 排查：先做只读自检核对 `ros_master` 与 `expected_nodes`，禁止自动重启 BodyHub。
3. **`set_joint_position(ids, position)` 关节不动作**：
   - 必须先成功执行 `ready()`（把状态机切到 `ready` 或 `pause`）；如果直接发 `jointControl` 话题但未占领控制权，BodyHub 会忽略消息。
   - 注意 `ids` 会被转成字符串数组并在末尾附加 `str(self.ctl_id)`；`position` 长度需与 `ids` 对应。
4. **`wait_joint_done(completely=True)` 或 `wait_head_done()` 死等卡住**：
   - `wait_joint_done(completely=True)` 等待 `GetStatus().data == 'pause'`；若当前根本没进入过 `running`（仍停在 `ready` 或 `preReady`），循环会一直阻塞。
   - `wait_head_done()` 依赖 `/MediumSize/BodyHub/GetHeadQueueSize` 服务响应。
5. **`walking()` 报 `wait_for_service requestGaitCommand timeout!`**：
   - 实际等待的是 `/requestGaitCommand` 话题消息；如果未先进入 `walk()`（`StateJump(..., 'walking')`）或步态引擎未就绪，就会超时返回 1。
6. **`motionControl.py` 的命名拼写留意**：
   - 旧封装函数 `SendJointPsition(controlId, posList)` 原源码即拼为 `Psition`（少了 `o`），学生自己引用时容易拼成 `SendJointPosition` 报 `AttributeError`。
