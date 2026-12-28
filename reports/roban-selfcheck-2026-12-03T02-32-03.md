# Roban 自检报告

- 机器人：lemon-NUC8i3BEH ([REDACTED_IP].186)
- 采集时间：2026-12-03 10:31:15 +0800
- BodyHub：preReady，masterID=0
- 总览：OK 24 / WARN 3 / FAIL 3 / UNKNOWN 5

## 检查项

| 状态 | 检查 | 说明 |
|---|---|---|
| OK | ssh | SSH 连接正常 |
| OK | robot_model | 机型 Roban 1.0（Ubuntu 16.04.6 LTS，ROS kinetic） |
| OK | ros_env | ROS 发行版：kinetic |
| OK | code_freshness | 代码仓库时间 2024-08-08，符合官方要求 |
| OK | boot_autologin | 自动登录配置正常（autologin-user=lemon, timeout=0） |
| OK | boot_autostart | 开机自启脚本存在，roscore/roslaunch 进程 2 个 |
| OK | boot_window | 开机运行 6390 s，基线判定有效 |
| OK | zero_point_backup | 零点参数文件存在（~/.lejuconfig/offset.yaml，23 行） |
| WARN | realsense_usb | lsusb 未看到 RealSense：检查 USB3 线缆与供电（《使用入门》p.6） |
| OK | chin_launch_path | 下巴相机 launch 文件存在（白名单修复可用） |
| OK | official_check_coverage | 官方 check 的脚底压感项有可读 topic：/leftFootPR/measure, /leftFootPR/reference, /rightFootPR/measure, /rightFootPR/reference，可纳入自动检测 |
| UNKNOWN | mic_array | 麦克风阵列 /micarrays/wakeup 短窗口无数据（官方说明为唤醒事件式发布，6 麦克风阵列） |
| OK | master_unreachable_logs | 日志中未见 master 不可达报错 |
| OK | disk | 根分区使用率 37% |
| OK | ros_master | ROS Master 可访问，节点 20 个 |
| FAIL | expected_nodes | 缺少期望节点：/keyboards_node, /chin_camera |
| OK | bodyhub_state | BodyHub 状态机：preReady |
| OK | bodyhub_owner | 当前无人占用 BodyHub |
| OK | bodyhub_queues | 姿势/关节队列均为 0 |
| OK | joint_cache | GetJointAngle 返回 22 个缓存角 |
| OK | servo_scan | 总线扫描到 1–22 全部舵机 |
| FAIL | servo_temperature | 舵机最高温度 80°C，超过 70°C |
| OK | camera_color | RealSense 彩色图：15.0 Hz |
| FAIL | camera_chin | 下巴相机无数据且节点不可访问；/dev/usb_cam 存在时是安全重启候选 |
| UNKNOWN | battery_topic | 电池话题：无数据 |
| OK | usb_servo_device | /dev/usb_servo 存在 |
| OK | usb_cam_device | /dev/usb_cam 存在 |
| UNKNOWN | battery_voltage | 无法读取电池电压 |
| OK | servo_bus_errors | 未发现 dxlBulkRead 错误 |
| WARN | dead_processes | roslaunch 记录了 2 个进程退出 |
| OK | time_sync | NTP 已同步 |
| WARN | chin_camera_node | /chin_camera 节点不可访问 |
| OK | realsense_node | /camera/realsense2_camera 可访问 |
| UNKNOWN | imu_torso | IMU /imu/Torso：无数据（可能事件式或未接入） |
| UNKNOWN | sensor_hub_temperature | SensorHub 温度：无数据 |

## 安全审查

- 规则文件：E:\Lemon\大作业\RobanLab_Doctor\ATTENTION\ATTENTION.md
- SHA-256：45d6db67769a1e900cfb97c78824161e33dfc5def54407a2c77ab2c71997d950
- 读取时间：2026-12-03T02:31:56.378Z
- 结论：通过（dry-run 计划）
- 动作分类：
  - restart-chin-camera：允许（非运动节点重启；不触碰 BodyHub、舵机扭矩或关节位置）

## 自动修复（知识库优先 + 并行）

### 故障单元与知识库检索

| 组件 | 严重度 | 检查项 | 知识库 | 匹配案例 | 计划来源 | 计划状态 |
|---|---|---|---|---|---|---|
| camera.chin | FAIL | expected_nodes, camera_chin, dead_processes, chin_camera_node | 1.00 | camera-chin-startup-order | kb | ready |
| servo.temperature | FAIL | servo_temperature | 0.90 | servo-temperature-zero-readings | kb-manual | manual |
| camera.realsense | WARN | realsense_usb | 未命中 | — | none | manual |
| audio.mic | UNKNOWN | mic_array | 未命中 | — | none | manual |
| power.battery | UNKNOWN | battery_topic, battery_voltage | 未命中 | — | none | manual |
| sensor.imu | UNKNOWN | imu_torso | 1.00 | sensor-imu-no-data | kb-manual | manual |
| sensor.sensorhub | UNKNOWN | sensor_hub_temperature | 0.95 | sensor-sensorhub-no-data | kb-manual | manual |

- 执行模式：dry_run；并发上限 3；实际最大并发 1；耗时 7398 ms
- 结果：成功 0 / 失败 0 / 阻止 0 / 人工 6 / dry-run 1

| 组件 | 状态 | 执行来源 | 知识库案例 | 动作（尝试） | 耗时 ms |
|---|---|---|---|---|---|
| camera.chin | dry_run | kb | camera-chin-startup-order | restart-chin-camera=dry_run | 7397 |
| servo.temperature | manual_required | kb-manual | — | — | 0 |
| camera.realsense | manual_required | none | — | — | 0 |
| audio.mic | manual_required | none | — | — | 0 |
| power.battery | manual_required | none | — | — | 0 |
| sensor.imu | manual_required | kb-manual | — | — | 0 |
| sensor.sensorhub | manual_required | kb-manual | — | — | 0 |


## 诊断

### 发现

- [FAIL] 缺少期望节点：/keyboards_node, /chin_camera（software，置信度 high）
- [FAIL] 舵机最高温度 80°C，超过 70°C（hardware，置信度 high）
- [FAIL] 下巴相机无数据且节点不可访问；/dev/usb_cam 存在时是安全重启候选（software，置信度 high）
- [WARN] lsusb 未看到 RealSense：检查 USB3 线缆与供电（《使用入门》p.6）（hardware，置信度 medium）
- [WARN] roslaunch 记录了 2 个进程退出（software，置信度 medium）
- [WARN] /chin_camera 节点不可访问（software，置信度 medium）
- [UNKNOWN] 麦克风阵列 /micarrays/wakeup 短窗口无数据（官方说明为唤醒事件式发布，6 麦克风阵列）（sensor，置信度 low）
- [UNKNOWN] 电池话题：无数据（sensor，置信度 low）
- [UNKNOWN] 无法读取电池电压（power，置信度 low）
- [UNKNOWN] IMU /imu/Torso：无数据（可能事件式或未接入）（sensor，置信度 low）
- [UNKNOWN] SensorHub 温度：无数据（sensor，置信度 low）

### 候选原因

- **chin-camera-startup-order**：下巴相机节点可能在 /dev/usb_cam 建立之前启动，随后退出；设备节点现在存在，重启非运动相机节点可以验证这个假设。（置信度 high）
  - 证据：camera_chin=fail；chin_camera_node=warn；usb_cam=OK；dead_processes=2
- **imu_torso-no-data**：短窗口内没有数据，可能是低频/事件式发布，也可能是传感器未接入；不能直接判故障。（置信度 low）
  - 证据：imu_torso=unknown
- **sensor_hub_temperature-no-data**：短窗口内没有数据，可能是低频/事件式发布，也可能是传感器未接入；不能直接判故障。（置信度 low）
  - 证据：sensor_hub_temperature=unknown
- **realsense-usb-missing**：lsusb 未看到 RealSense（USB 设备总数 9）：《ROBAN机器人使用入门》p.6 规格为 Intel RealSense d435 深度摄像头，缺失通常是 USB3 线缆/接口/供电问题；agent 不自动拔插、不重启采集节点，需人工现场确认。（置信度 medium）
  - 证据：realsense_usb=MISSING；usb_device_count=9；realsense_node=OK
- **mic-array-no-wakeup**：/micarrays/wakeup 短窗口无数据（实测 无数据）：《所有节点 topic 和 service 整理》p.2 说明该 topic 为唤醒事件式发布，无数据不等于链路故障；《Roban拆机培训》p.7 说明麦克风阵列为 6 个麦克风共用一条数据线，排线松动会导致无数据。需人工现场唤醒测试确认，agent 不重启音频节点。（置信度 low）
  - 证据：micWakeup=null；bodyhubStatus=null；mic_array=unknown

### 修复候选

- **restart-chin-camera**（L2）：重启下巴相机节点；需确认=true
  - 前置条件：{"bodyhub_state":"preReady","master_id":0,"usb_cam":"OK"}
  - 复检：{"topic":"/chin_camera/image","min_hz":5,"min_seconds":5}

## 人工待办

- 测量/充电电池；电池判断以电压为准，不使用 percentage。
- 人工待办（agent 不执行）：人工检查 RealSense 的 USB3 线缆、接口与供电（《使用入门》p.6 规格），重新插拔后由用户确认，再重跑 selfcheck 复检 realsense_usb / camera_color。
- 人工待办（agent 不执行）：现场对机器人说唤醒词，同时用 rostopic hz /micarrays/wakeup 观察是否有消息；若始终无数据，按《Roban拆机培训》p.7 人工检查六麦克风阵列数据线（拆机属人工操作，agent 不执行）。

## 数据来源说明

- `GetJointAngle` 返回软件缓存角，不是电机实测位置。
- 温度 0 表示无读数，不是 0°C；电池用电压判断，不用 percentage。
- BodyHub 的 Status / ServoPositions / joint 话题是事件式发布，短窗口无消息不等于故障。
