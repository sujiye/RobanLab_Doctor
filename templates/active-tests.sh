#!/usr/bin/env bash
# Targeted, strictly read-only live tests for Roban diagnosis.
# Executed by skills/active-probe.js via: ssh <robot> 'bash -s' < script
# Never moves joints, never changes torque, never calls StateJump, never restarts nodes,
# never writes files on the robot. Uses only ROS read/query commands already used by probe.sh.

ACTIVE_TESTS="${ACTIVE_TESTS:-}"
has_test() { case ",$ACTIVE_TESTS," in *",$1,"*) return 0 ;; esac; return 1; }

export ROS_MASTER_URI="${ROS_MASTER_URI:-http://localhost:11311}"
for distro in kinetic noetic melodic; do
  if [ -f "/opt/ros/$distro/setup.bash" ]; then
    . "/opt/ros/$distro/setup.bash"
    break
  fi
done
for ws in "$HOME/robot_ros_application/catkin_ws/devel/setup.bash" "$HOME/robot_ros_application_newest/catkin_ws/devel/setup.bash"; do
  if [ -f "$ws" ]; then
    . "$ws"
    break
  fi
done

echo "LIVE_HOST=$(hostname 2>/dev/null)"
echo "LIVE_TIME=$(date '+%F %T %z' 2>/dev/null)"
echo "LIVE_TESTS_RUN=$ACTIVE_TESTS"
echo "LIVE_ROS_ENV=$(command -v rosnode >/dev/null 2>&1 && echo OK || echo MISSING)"
echo "LIVE_ROS_MASTER=$(timeout 4 rosnode list >/dev/null 2>&1 && echo OK || echo FAIL)"

# ---- BodyHub 状态（只读服务调用） ----
if has_test bodyhub || has_test joints || has_test servo_scan; then
  STATUS="$(timeout 5 rosservice call /MediumSize/BodyHub/GetStatus 'str: live-test' 2>/dev/null)"
  STATE="$(printf '%s\n' "$STATUS" | awk '/^data:/{gsub(/"/,"",$2); print $2; exit}')"
  POSE_Q="$(printf '%s\n' "$STATUS" | awk '/poseQueueSize:/{print $2; exit}')"
  JOINT_Q="$(printf '%s\n' "$STATUS" | awk '/jointQueueSize:/{print $2; exit}')"
  MASTER_ID="$(timeout 5 rosservice call /MediumSize/BodyHub/GetMasterID 'str: live-test' 2>/dev/null | awk '/^data:/{print $2; exit}')"
  echo "LIVE_BH_STATE=${STATE:-UNKNOWN}"
  echo "LIVE_BH_POSE_QUEUE=${POSE_Q:-UNKNOWN}"
  echo "LIVE_BH_JOINT_QUEUE=${JOINT_Q:-UNKNOWN}"
  echo "LIVE_BH_MASTER_ID=${MASTER_ID:-UNKNOWN}"
fi

# ---- 关节缓存角 + 舵机温度（只读） ----
if has_test joints; then
  SERVO_IDS='[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22]'
  ANGLE_LINE="$(timeout 5 rosservice call /MediumSize/BodyHub/GetJointAngle "$SERVO_IDS" 22 2>/dev/null | head -1)"
  echo "LIVE_JOINT_ANGLES=${ANGLE_LINE:-NO_DATA}"
  if [ -n "$ANGLE_LINE" ]; then
    echo "LIVE_JOINT_COUNT=$(printf '%s' "$ANGLE_LINE" | grep -oE -- '-?[0-9]+(\.[0-9]+)?' | wc -l | tr -d ' ')"
  else
    echo "LIVE_JOINT_COUNT=0"
  fi
  TEMP_LINE="$(timeout 5 rosservice call /MediumSize/BodyHub/PresentTemperature 2>/dev/null | grep 'presentTemperature' | head -1)"
  TEMP_VALUES="$(printf '%s' "$TEMP_LINE" | sed -n 's/.*\[\(.*\)\].*/\1/p')"
  echo "LIVE_TEMPS=${TEMP_VALUES:-NO_DATA}"
  if [ -n "$TEMP_VALUES" ]; then
    echo "LIVE_TEMP_ZERO_IDS=$(printf '%s' "$TEMP_VALUES" | tr ',' '\n' | awk '{gsub(/ /,"")} $1=="0"{ids=ids (ids?",":"") NR} END{print ids}')"
  fi
fi

# ---- 舵机总线扫描（仅 BodyHub 空闲 preReady 时；只读扫描） ----
if has_test servo_scan; then
  SCAN_STATE="$(timeout 5 rosservice call /MediumSize/BodyHub/GetStatus 'str: live-test' 2>/dev/null | awk '/^data:/{gsub(/"/,"",$2); print $2; exit}')"
  if [ "$SCAN_STATE" = "preReady" ]; then
    SCAN_LINE="$(timeout 15 rosservice call /MediumSize/BodyHub/ScanServo torso 2>/dev/null | head -1)"
    echo "LIVE_SERVO_SCAN=${SCAN_LINE:-NO_DATA}"
  else
    echo "LIVE_SERVO_SCAN=SKIPPED_STATE_${SCAN_STATE:-UNKNOWN}"
  fi
fi

# ---- 相机：设备 / 节点 / 话题频率 / 首帧元数据（读取后立即截断，不保存图片） ----
if has_test camera_chin || has_test camera_realsense; then
  echo "LIVE_USB_CAM=$([ -e /dev/usb_cam ] && echo OK || echo MISSING)"
  echo "LIVE_VIDEO_NODES=$(ls /dev/video* 2>/dev/null | wc -l | tr -d ' ')"
  LSUSB="$(lsusb 2>/dev/null)"
  echo "LIVE_REALSENSE_USB=$(printf '%s' "$LSUSB" | grep -iqE 'RealSense|8086:0ad[1-6a-f]|8086:0b0[037]|8086:0b3a|8086:0b5[bc]' && echo OK || echo MISSING)"
  echo "LIVE_CAM_NODES=$(timeout 5 rosnode list 2>/dev/null | grep -iE 'cam|image' | head -8 | tr '\n' ',' | sed 's/,$//')"
fi

if has_test camera_chin; then
  if timeout 5 rosnode ping -c 1 /chin_camera 2>&1 | grep -q 'xmlrpc reply'; then echo "LIVE_CHIN_NODE=OK"; else echo "LIVE_CHIN_NODE=UNREACHABLE"; fi
  CHIN_HZ="$(timeout 5 rostopic hz /chin_camera/image 2>/dev/null | awk '/average rate/{print $3; exit}')"
  echo "LIVE_CHIN_HZ=${CHIN_HZ:-NO_DATA}"
  CHIN_FRAME="$(timeout 6 rostopic echo -n1 /chin_camera/image 2>/dev/null | head -20 | awk '/^(height|width|encoding|format|step):/{printf "%s=%s; ", $1, $2}')"
  echo "LIVE_CHIN_FRAME=${CHIN_FRAME:-NO_DATA}"
fi

if has_test camera_realsense; then
  if timeout 5 rosnode ping -c 1 /camera/realsense2_camera 2>&1 | grep -q 'xmlrpc reply'; then echo "LIVE_REALSENSE_NODE=OK"; else echo "LIVE_REALSENSE_NODE=UNREACHABLE"; fi
  RS_HZ="$(timeout 5 rostopic hz /camera/color/image_raw 2>/dev/null | awk '/average rate/{print $3; exit}')"
  echo "LIVE_REALSENSE_HZ=${RS_HZ:-NO_DATA}"
  RS_FRAME="$(timeout 6 rostopic echo -n1 /camera/color/image_raw 2>/dev/null | head -20 | awk '/^(height|width|encoding|format|step):/{printf "%s=%s; ", $1, $2}')"
  echo "LIVE_REALSENSE_FRAME=${RS_FRAME:-NO_DATA}"
fi

# ---- 音频 / 麦克风阵列 ----
if has_test audio; then
  echo "LIVE_AUDIO_NODES=$(timeout 5 rosnode list 2>/dev/null | grep -iE 'mic|audio|voice|asr|tts|speak|sound' | head -8 | tr '\n' ',' | sed 's/,$//')"
  echo "LIVE_AUDIO_TOPICS=$(timeout 5 rostopic list 2>/dev/null | grep -iE 'mic|audio|voice|asr|tts|speak|wake' | head -12 | tr '\n' ',' | sed 's/,$//')"
  WAKE_HZ="$(timeout 5 rostopic hz /micarrays/wakeup 2>/dev/null | awk '/average rate/{print $3; exit}')"
  echo "LIVE_WAKEUP_HZ=${WAKE_HZ:-NO_DATA}"
  WAKE_SAMPLE="$(timeout 5 rostopic echo -n1 /micarrays/wakeup 2>/dev/null | head -12 | tr '\n' ' ' | tr -d '\r' | cut -c1-240)"
  echo "LIVE_WAKEUP_SAMPLE=${WAKE_SAMPLE:-NO_DATA}"
  echo "LIVE_SND_DEVICES=$(ls /dev/snd 2>/dev/null | head -12 | tr '\n' ',' | sed 's/,$//')"
  echo "LIVE_ALSA_CARDS=$(cat /proc/asound/cards 2>/dev/null | head -4 | tr '\n' ' ' | tr -d '\r' | cut -c1-240)"
fi

# ---- IMU 采样（只读首条消息） ----
if has_test imu; then
  IMU_HZ="$(timeout 5 rostopic hz /imu/Torso 2>/dev/null | awk '/average rate/{print $3; exit}')"
  echo "LIVE_IMU_HZ=${IMU_HZ:-NO_DATA}"
  echo "LIVE_IMU_BEGIN"
  timeout 5 rostopic echo -n1 /imu/Torso 2>/dev/null | head -36
  echo "LIVE_IMU_END"
fi

# ---- SensorHub 温度采样 ----
if has_test sensor_temp; then
  ST_HZ="$(timeout 5 rostopic hz /MediumSize/SensorHub/Temperature 2>/dev/null | awk '/average rate/{print $3; exit}')"
  echo "LIVE_SENSOR_TEMP_HZ=${ST_HZ:-NO_DATA}"
  echo "LIVE_SENSOR_TEMP_BEGIN"
  timeout 5 rostopic echo -n1 /MediumSize/SensorHub/Temperature 2>/dev/null | head -24
  echo "LIVE_SENSOR_TEMP_END"
fi

# ---- 电池实时采样 ----
if has_test battery; then
  BATTERY_RAW="$(timeout 5 rostopic echo -n1 /MediumSize/SensorHub/BatteryState 2>/dev/null | head -40)"
  if [ -n "$BATTERY_RAW" ]; then
    printf '%s\n' "$BATTERY_RAW" | awk -F': ' '/^[A-Za-z_]+:/{if ($2 != "") {k=toupper($1); gsub(/[^A-Z0-9_]/,"_",k); print "LIVE_BAT_" k "=" $2}}'
  fi
fi

# ---- 脚底压感话题 ----
if has_test foot; then
  FOOT_TOPICS="$(timeout 5 rostopic list 2>/dev/null | grep -iE 'foot|pressure|sole|bump' | head -6)"
  echo "LIVE_FOOT_TOPICS=$(printf '%s\n' "$FOOT_TOPICS" | tr '\n' ',' | sed 's/,$//')"
  IDX=0
  printf '%s\n' "$FOOT_TOPICS" | while read -r TOPIC; do
    [ -z "$TOPIC" ] && continue
    [ "$IDX" -ge 2 ] && break
    SAMPLE="$(timeout 4 rostopic echo -n1 "$TOPIC" 2>/dev/null | head -8 | tr '\n' ' ' | tr -d '\r' | cut -c1-200)"
    echo "LIVE_FOOT_${IDX}_TOPIC=$TOPIC"
    echo "LIVE_FOOT_${IDX}_SAMPLE=${SAMPLE:-NO_DATA}"
    IDX=$((IDX+1))
  done
fi

# ---- ROS 节点（只读列表） ----
if has_test nodes; then
  NODES_LIVE="$(timeout 5 rosnode list 2>/dev/null)"
  if [ -n "$NODES_LIVE" ]; then
    echo "LIVE_ROS_MASTER=OK"
    echo "LIVE_NODES=$(printf '%s\n' "$NODES_LIVE" | tr '\n' ',' | sed 's/,$//')"
  else
    echo "LIVE_ROS_MASTER=FAIL"
    echo "LIVE_NODES="
  fi
fi

# ---- 最近 rosout/roslaunch 错误（只读日志） ----
if has_test roslog; then
  LOG_DIR="$(readlink -f "$HOME/.ros/log/latest" 2>/dev/null || echo "$HOME/.ros/log/latest")"
  if [ -r "$LOG_DIR/rosout.log" ]; then
    ERR_LINES="$(grep -h '\[ERROR\]' "$LOG_DIR/rosout.log" 2>/dev/null | tail -6 | tr '\n' '|' | tr -d '\r' | cut -c1-900)"
    echo "LIVE_ROSLOG_ERROR_COUNT=$(grep -h '\[ERROR\]' "$LOG_DIR/rosout.log" 2>/dev/null | wc -l | tr -d ' ')"
    echo "LIVE_ROSLOG_ERRORS=${ERR_LINES:-NONE}"
  else
    echo "LIVE_ROSLOG_ERROR_COUNT=UNAVAILABLE"
    echo "LIVE_ROSLOG_ERRORS=UNAVAILABLE"
  fi
  LAUNCH_LOGS=""
  for f in "$LOG_DIR"/roslaunch-*.log; do
    if [ -r "$f" ]; then LAUNCH_LOGS="$LAUNCH_LOGS $f"; fi
  done
  if [ -n "$LAUNCH_LOGS" ]; then
    echo "LIVE_ROSLOG_DEAD_COUNT=$(grep -h 'process has died' $LAUNCH_LOGS 2>/dev/null | wc -l | tr -d ' ')"
    echo "LIVE_ROSLOG_DEAD=$(grep -h 'process has died' $LAUNCH_LOGS 2>/dev/null | tail -3 | tr '\n' '|' | tr -d '\r' | cut -c1-600)"
  else
    echo "LIVE_ROSLOG_DEAD_COUNT=UNAVAILABLE"
    echo "LIVE_ROSLOG_DEAD=UNAVAILABLE"
  fi
fi

# ---- 主机资源 ----
if has_test host; then
  echo "LIVE_UPTIME=$(uptime -p 2>/dev/null | tr ' ' '_')"
  echo "LIVE_LOADAVG=$(awk '{print $1","$2","$3}' /proc/loadavg 2>/dev/null)"
  echo "LIVE_MEM_AVAIL_MB=$(free -m 2>/dev/null | awk '/^Mem:/{print $7}')"
  echo "LIVE_DISK_PCT=$(df -P / 2>/dev/null | awk 'NR==2{gsub("%","",$5); print $5}')"
fi
echo "LIVE_DONE=OK"
