# SensorHub 与官方 HealthChecker 传感器检测源码摘要

> 来源：`roban_backup/src/sensorhub/scripts/SensorHubNode.py` 与 `roban_backup/src/leju_test_nodes/scripts/healthy_checker.py`
> 类型：本地备份源码摘要（K3 `source_digest`）

## 1. SensorHub 传感器发布与 IMU 切换机制（`SensorHubNode.py`）

`SensorHubNode` 订阅 `MediumSize/BodyHub/SensorRaw` 与 `/jy901Module_node/jy901Data`，对外发布：
- `MediumSize/SensorHub/Imu`（`sensor_msgs/Imu`）
- `MediumSize/SensorHub/MagneticField`（`sensor_msgs/MagneticField`）
- `MediumSize/SensorHub/BatteryState`（`sensor_msgs/BatteryState`）
- `MediumSize/SensorHub/Range`、`Illuminance`、`Temperature`、`Humidity`、`sensor_CF1`

关键故障排查真值：
1. **JY901 外接 IMU 与板载 IMU 自动切换**：
   - `JY901_Imudata.is_available()` 要求距离上次更新不超过 `0.1s` 且连续相同数据帧不超过 `50` 帧。
   - JY901 可用时直接转发到 `MediumSize/SensorHub/Imu` 并阻断板载 IMU；不可用时回退到板载 IMU（`BaseBoardDataProcess` 寄存器偏移 38–49）。
2. **电池电压计算**：
   - `AdcDataProcess` 中 `battData.voltage = rawData[0] / 10.0`、`battData.present = True`，**没有写入 `percentage` 字段**。
   - 因此诊断电池电量**必须只看 `voltage`**（官方 3S 锂电标称 11.1V，满电约 12.6V，低于 10.8V 判低电压故障），不能把 `percentage=0` 误报成没电。
3. **SensorHub 无数据的常见原因**：
   - 依赖 `MediumSize/BodyHub/SensorRaw` 推送与 `sensorNameID.yaml` 配置；若 `SensorHubNode` 未启动或 `BodyHub` 未下发原始传感器帧，则 `BatteryState` 与 `Imu` 均无消息。

## 2. 官方 HealthChecker 检测逻辑对照（`healthy_checker.py`）

厂家测试节点 `HealthChecker` 的只读核验方式：
- **舵机扫描 (`check_servo_id`)**：调用 `/MediumSize/BodyHub/ScanServo` 传入 `"torso"`，比对是否齐全 ID `1..22`（重试 3 次）。
- **舵机温度 (`check_servo_temperature`)**：调用 `/MediumSize/BodyHub/PresentTemperature`，源码默认告警阈值为 `65°C`（自检脚本工程阈值一般为 `70°C` fail）；注意未安装或不支持回读的舵机返回 `0`，不是 `0°C`。
- **脚底压感 (`check_fsr`)**：调用 `/MediumSize/BodyHub/FSR`，读取 `leftFSR` 与 `rightFSR`；若数组中含 `0` 则在站立承重检测里标异常（悬空时为 0 属正常）。
- **麦克风阵列 (`check_mic`)**：执行 `arecord -l | grep -qE "Bothlent"` 检查 USB 声卡/六麦阵列枚举。
- **双相机 (`check_camera`)**：分别 `wait_for_message` 等待 `/camera/color/image_raw`（RealSense）和 `/chin_camera/image`（下巴相机），并用 `CvBridge().imgmsg_to_cv2(..., "bgr8")` 检查图像维度非空。
