# Roban 课程实验高频故障与软件排障速查摘要

> 来源：课程实验记录与实机排障沉淀（K3 `source_digest`，已严格脱敏，不含机器人 IP 与凭据）
> 用途：帮助 Agent 在学生代码诊断、现场问答与实验前准备时快速做软硬件分流。

## 1. Python 解释器与 ROS Kinetic 环境冲突（最高频）

- **现象**：在 Roban 1.0（Ubuntu 16.04 + ROS Kinetic）直接运行 `python3 xxx.py` 报 `ImportError: No module named rospy` 或 `No module named cv2 / bodyhub`。
- **原因**：ROS Kinetic 编译绑定 Python 2.7（命令为 `python`），系统自带的 `python3`（常为 3.5）未安装 ROS Python 包。
- **排查**：
  1. 用 `lsb_release -a` 和 `echo $ROS_DISTRO` 区分 Roban 1.0（Kinetic → `python`）与 Roban 2.0（Noetic → `python3`）。
  2. 先 `source /opt/ros/kinetic/setup.bash` 与 `~/robot_ros_application/catkin_ws/devel/setup.bash`（注意不要在 `source` 前开 `set -u`）。
  3. 仅在确认学生脚本使用了 Python 3 专属语法（如 f-string、类型注解）时，才调整语法兼容 Python 2.7 或切换对应运行环境。

## 2. 视觉实验常见问题（颜色识别 / 红球检测 / 人脸手势）

- **下巴相机黑屏、无图像或频繁报错**：
  - 先区分四类常见场景，避免把环境或启动过程误判为硬件损坏：
    1. **ROS 环境未加载或 Master 未就绪**：Roban 1.0（Kinetic）与 Roban 2.0（Noetic）需分别加载对应 `/opt/ros/<distro>/setup.bash`，工作空间需同时兼容 `~/robot_ros_application` 与 `~/robot_ros_application_newest`。
    2. **开机宽限期内**：上电约 40–120 秒内节点仍在依次启动，短暂未出图应稍后复检。
    3. **节点退出但 `/dev/usb_cam` 存在**：常为启动顺序竞态，可在空闲态通过专用 `chin_cam.launch` 重启 `/chin_camera` 验证；注意不要拿整机 `camera.launch` 替代（会同时重启深度相机）。
    4. **重启后短时间复发或 `/dev/usb_cam` 消失**：若 `rosout` 出现 `VIDIOC_DQBUF error 19 (No such device)` 且 `dmesg` 出现 USB 断开重枚举，通常是 USB 线缆、接口或供电接触不良，需人工检查硬件。
- **头部 RealSense D435 识别提醒**：
  - 老版 `usb.ids` 下 `lsusb` 常显示 `8086:0b07 Intel Corp.`，只要彩色流 `/camera/color/image_raw` 正常（>= 5 Hz），不属于线缆故障。
- **有画面但识别失败（算法/参数层）**：
  - 检查 `CvBridge` 转换编码（`bgr8` vs `rgb8`）、HSV 阈值是否受实验室灯光/反光影响、以及调用的是 `/chinCamera_color_recognition`（下巴）还是 `/color_recognition`（头部眼睛）。

## 3. 运动/关节类实验的软硬件分流原则

- **先查软件与控制链**：语法/导入 → ROS Master 与 BodyHub 节点 → `masterID == 0` 且状态机处于 `preReady`/`pause` → 话题名拼写正确（如 `/MediumSize/BodyHub/jointControl`）。
- **静态数据不能代替实机观测**：`GetJointAngle` 只返回软件缓存角；若代码、状态机与总线均正常但关节仍不动或幅度明显不对，应通过前端 3D 理想预演 + 安全确认后运行独立标准运动用例，并结合现场肉眼观察区分软件参数问题与疑似硬件故障。
- **疑似硬件故障边界**：一旦确认某舵机持续失联、超温（>= 70°C）、机械卡死或单关节坏损（例如常见右肩外展 ID 14 异常），不建议学生继续通过调大参数强行驱动，应输出诊断报告向教师汇报并更换健康机器人实验。

## 4. 语音与仿真实验常见误区

- **麦克风唤醒无输出**：`/micarrays/wakeup` 仅在唤醒瞬间发布消息，空闲时 `rostopic hz` 无输出不是故障；先查 `arecord -l` 是否存在 `Bothlent` 及 `ros_mic_arrays` 节点是否在线。
- **CoppeliaSim 仿真与真机隔离**：仿真环境下的运动轨迹和反馈结果不能直接当作实机健康基准或安全限位依据。
