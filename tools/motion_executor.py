#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""Bounded BodyHub playback. t is monotonic elapsed seconds, angles are degrees."""
from __future__ import print_function
import argparse
import json
import math
import signal
import sys
import threading
import time

if hasattr(time, 'monotonic'):
    clock = time.monotonic
elif sys.platform == 'win32':
    clock = time.clock
else:
    import ctypes

    class Timespec(ctypes.Structure):
        _fields_ = [('sec', ctypes.c_long), ('ns', ctypes.c_long)]
    gettime = ctypes.CDLL('librt.so.1').clock_gettime

    def clock():
        ts = Timespec()
        if gettime(1, ctypes.byref(ts)):
            raise RuntimeError('clock_gettime')
        return ts.sec + ts.ns / 1e9

INIT = [0, -1.81067, 19.2848, -34.5006, -15.2158, -1.81067,
        0, 1.81067, -19.2848, 34.5006, 15.2158, 1.81067,
        0, -70, -15, 0, 70, 15, 0, 0, 0, 0]

# (parent, offset_xyz, axis_xyz, length_m, visual_sign, visual_zero_deg)
SKELETON = [
    (0, (-0.06, 0.0, 0.0), (0.0, 1.0, 0.0), 0.03, 1.0, 0.0),
    (1, (0.0, -0.03, 0.0), (0.0, 0.0, 1.0), 0.03, 1.0, 0.0),
    (2, (0.0, -0.03, 0.0), (1.0, 0.0, 0.0), 0.15, -1.0, 0.0),
    (3, (0.0, -0.15, 0.0), (1.0, 0.0, 0.0), 0.15, -1.0, 0.0),
    (4, (0.0, -0.15, 0.0), (1.0, 0.0, 0.0), 0.03, 1.0, 0.0),
    (5, (0.0, -0.03, 0.0), (0.0, 0.0, 1.0), 0.03, -1.0, 0.0),
    (0, (0.06, 0.0, 0.0), (0.0, 1.0, 0.0), 0.03, 1.0, 0.0),
    (7, (0.0, -0.03, 0.0), (0.0, 0.0, 1.0), 0.03, 1.0, 0.0),
    (8, (0.0, -0.03, 0.0), (1.0, 0.0, 0.0), 0.15, 1.0, 0.0),
    (9, (0.0, -0.15, 0.0), (1.0, 0.0, 0.0), 0.15, 1.0, 0.0),
    (10, (0.0, -0.15, 0.0), (1.0, 0.0, 0.0), 0.03, -1.0, 0.0),
    (11, (0.0, -0.03, 0.0), (0.0, 0.0, 1.0), 0.03, -1.0, 0.0),
    (0, (0.15, 0.28, 0.0), (1.0, 0.0, 0.0), 0.03, 1.0, 0.0),
    (13, (0.0, -0.03, 0.0), (0.0, 0.0, 1.0), 0.15, 1.0, -90.0),
    (14, (0.0, -0.15, 0.0), (1.0, 0.0, 0.0), 0.15, 1.0, 0.0),
    (0, (-0.15, 0.28, 0.0), (1.0, 0.0, 0.0), 0.03, -1.0, 0.0),
    (16, (0.0, -0.03, 0.0), (0.0, 0.0, 1.0), 0.15, 1.0, 90.0),
    (17, (0.0, -0.15, 0.0), (1.0, 0.0, 0.0), 0.15, -1.0, 0.0),
    (15, (0.0, -0.15, 0.0), (1.0, 0.0, 0.0), 0.03, 1.0, 0.0),
    (18, (0.0, -0.15, 0.0), (1.0, 0.0, 0.0), 0.03, -1.0, 0.0),
    (0, (0.0, 0.36, 0.0), (0.0, 1.0, 0.0), 0.03, 1.0, 0.0),
    (21, (0.0, 0.04, 0.0), (1.0, 0.0, 0.0), 0.03, 1.0, 0.0),
]


def _fk_end_effectors(angles22):
    origins = [(0.0, 0.0, 0.0)] * 23

    def point(parent, offset):
        vx, vy, vz = offset
        cur = parent
        while cur:
            p_idx, _, axis, _, vsign, vzero = SKELETON[cur - 1]
            rad = vsign * (angles22[cur - 1] - vzero) * math.pi / 180.0
            c = math.cos(rad)
            s = math.sin(rad)
            ax, ay, az = axis
            dot = ax * vx + ay * vy + az * vz
            nx = c * vx + s * (ay * vz - az * vy) + (1.0 - c) * dot * ax
            ny = c * vy + s * (az * vx - ax * vz) + (1.0 - c) * dot * ay
            nz = c * vz + s * (ax * vy - ay * vx) + (1.0 - c) * dot * az
            vx, vy, vz = nx, ny, nz
            cur = p_idx
        ox, oy, oz = origins[parent]
        return (vx + ox, vy + oy, vz + oz)

    ee = {}
    for jid in range(1, 23):
        parent, offset, _, length, _, _ = SKELETON[jid - 1]
        origins[jid] = point(parent, offset)
        if jid in (6, 12, 19, 20):
            ee[jid] = point(jid, (0.0, -length, 0.0))
    return ee


def check_envelope_clearance(base_angles, samples, ids):
    check_legs = any(i <= 12 for i in ids)
    check_arms = any(13 <= i <= 20 for i in ids)
    if not check_legs and not check_arms:
        return {}
    min_foot = float('inf')
    min_rhand = float('inf')
    min_lhand = float('inf')
    ang = list(base_angles)
    id_pairs = [(i - 1, str(i)) for i in ids]
    for sample in samples:
        targets = sample['targets']
        for idx, key in id_pairs:
            ang[idx] = targets[key]
        ee = _fk_end_effectors(ang)
        if check_legs:
            l6, r12 = ee[6], ee[12]
            d = math.sqrt((l6[0] - r12[0]) ** 2 + (l6[1] - r12[1]) ** 2 + (l6[2] - r12[2]) ** 2)
            if d < min_foot:
                min_foot = d
        if check_arms:
            if ee[19][0] < min_rhand:
                min_rhand = ee[19][0]
            if -ee[20][0] < min_lhand:
                min_lhand = -ee[20][0]
    res = {}
    if check_legs:
        res['minFootDistM'] = round(min_foot, 4)
        check(min_foot >= 0.12, 'CLEARANCE_VIOLATION')
    if check_arms:
        res['minRightHandSideClearanceM'] = round(min_rhand, 4)
        res['minLeftHandSideClearanceM'] = round(min_lhand, 4)
        check(min_rhand >= 0.08 and min_lhand >= 0.08, 'CLEARANCE_VIOLATION')
    return res


# Independent mechanical envelope (minimum, maximum, peak speed).
BOUNDS = [(-35, 35, 18), (-30, 15, 18), (-5, 65, 25), (-102, 2, 30), (-45, 5, 25), (-25, 25, 18),
          (-35, 35, 18), (-15, 30, 18), (-65, 5, 25), (-2, 102, 30), (-5, 45, 25), (-25, 25, 18),
          (-120, 60, 30), (-78, 10, 25), (-95, 5, 25), (-60, 120, 30), (-10, 78, 25), (-5, 95, 25),
          (-40, 10, 20), (-10, 40, 20), (-55, 55, 25), (-17, 42, 25)]


def symmetry(p, angles):
    return [dict(jointIds=[a, b], sign=sign, residualDeg=abs(angles[a-1]-sign*angles[b-1]))
            for a, b, sign in p.get('mirrorPairs', [])]


def check_chain(p, q):
    if p['testId'] == 'CP-LEGS-SQUAT-STAND':
        check(abs(q['3']+q['4']-q['5']) < 1e-6 and
              all(abs(q[str(i)]+q[str(i+6)]) < 1e-6 for i in (3, 4, 5)), 'KINEMATIC_CONSTRAINT')
    elif p['testId'] == 'CP-LEGS-SWAY-STAND':
        offsets = [q[str(i)]-INIT[i-1] for i in (2, 6, 8, 12)]
        check(max(offsets)-min(offsets) < 1e-6, 'KINEMATIC_CONSTRAINT')


def check(condition, message):
    if not condition:
        raise ValueError(message)


def finite(x):
    return type(x) in (int, float) and not math.isnan(x) and not math.isinf(x)


def start_epoch(out):
    epoch = clock()
    out.update(startedEpochMs=int(time.time() * 1000),
               startedWallClockIso=time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()))
    return epoch


def validate(p):
    check(isinstance(p.get('debug', False), bool), 'INVALID_DEBUG')
    ids, samples = p['jointIds'], p['samples']
    check(p['executionId'] and p['testId'] and p['version'], 'IDENTITY')
    check(ids and all(type(i) is int and 1 <= i <= 22 for i in ids)
          and len(ids) == len(set(ids)), 'JOINT_IDS')
    check(p.get('ctlId', 98) == 98 and (p['transport'] == 'jointControl' or
          (p['transport'] == 'headPosition' and ids == [21, 22])), 'TRANSPORT')
    speed = p['maxSpeedDegPerSec']
    check(finite(speed) and 0 < speed <= min(BOUNDS[i-1][2] for i in ids), 'SPEED_EXCEEDED')
    check(finite(p['startPoseToleranceDeg']) and 0 <= p['startPoseToleranceDeg'] <= 5, 'TOLERANCE')
    check(finite(p['timeoutSec']) and 0 < p['timeoutSec'] <= 120 and 2 <= len(samples) <= 12000, 'TIMEOUT')
    keys = set(map(str, ids))
    for i in ids:
        lo, hi = p['softLimits'][str(i)]
        lower, upper, _ = BOUNDS[i-1]
        check(finite(lo) and finite(hi) and lower <= lo < hi <= upper, 'LIMIT_EXCEEDED')
    prev = None
    for sample in samples:
        t, targets = sample['t'], sample['targets']
        check(finite(t) and (0.00999 <= t-prev['t'] <= 0.02001 if prev else t == 0), 'TIMING')
        check(set(targets) == keys, 'JOINT_SET')
        for k, q in targets.items():
            lo, hi = p['softLimits'][k]
            check(finite(q) and lo < q < hi, 'LIMIT_EXCEEDED')
            if prev:
                check(abs(q-prev['targets'][k]) <= speed*(t-prev['t'])+1e-7, 'SPEED_EXCEEDED')
            else:
                check(abs(q-INIT[int(k)-1]) < 1e-6, 'START_POSE')
        check_chain(p, targets)
        prev = sample
    check(t < p['timeoutSec'] and targets == samples[0]['targets'], 'RETURN_REQUIRED')


def simulate(p, out, fault):
    out['feedbackSource'] = 'simulated_kinematics'
    busy = fault == 'precondition_busy'
    out['preflight'] = dict(status='running' if busy else 'preReady',
                            masterId=7 if busy else 0, maxTemperature=75 if fault == 'over_temp' else 36)
    out['preflight']['angles'] = INIT
    out['startSymmetry'] = symmetry(p, INIT)
    out['imuSummary'].update(available=True, sampleCount=len(p['samples']), baselineRollDeg=0,
                             baselinePitchDeg=0, maxRollDriftDeg=7 if fault == 'torso_tilt' else .1,
                             maxPitchDriftDeg=.2)
    out['postState'] = dict(out['preflight'])
    check(not busy, 'BUSY')
    check(fault != 'over_temp', 'OVER_TEMP')
    start = p['samples'][0]['targets']
    actual = dict(start)
    start_epoch(out)
    for s in p['samples']:
        out['targetSeries'].append(s)
        for k, q in s['targets'].items():
            if fault == 'stuck_joint' and k == str(p['jointIds'][0]):
                continue
            goal = start[k] + (q-start[k])*(1.6 if fault == 'overshoot' else 1)
            actual[k] += (goal-actual[k])*(.035 if fault == 'tracking_lag' else .55)
        frame = dict(t=s['t'], angles=dict(actual), ageMs=500 if fault == 'stale_feedback' else 0)
        if p.get('debug'):
            angles = list(INIT)
            for key, value in actual.items():
                angles[int(key)-1] = value
            frame.update(allAngles=angles, wallMs=int(time.time() * 1000))
        out['feedbackSeries'].append(frame)
    out.update(stoppedSafely=True, durationMs=int(s['t']*1000))


def ros_run(p, out):
    import rospy
    import bodyhub.srv as srv
    from bodyhub.msg import ServoPositionAngle, JointControlPoint
    from sensor_msgs.msg import JointState
    root = '/MediumSize/BodyHub/'
    deadline = clock() + p['timeoutSec']
    cancelled = threading.Event()
    acquired = threading.Event()
    ownership = dict(state='idle')
    lock = threading.RLock()
    streaming = threading.Event()
    ids = p['jointIds']
    head = p['transport'] == 'headPosition'
    out['feedbackSource'] = 'ServoPositions_topic'
    out['cacheSource'] = 'GetJointAngle_cache'
    out['independentMeasurement'] = False
    out['timestampSource'] = 'monotonic_receipt_no_sensor_stamp'

    def guard():
        check(not cancelled.is_set() and not rospy.is_shutdown(), 'CANCELLED')
        check(clock() < deadline, 'WATCHDOG')

    # rospy.wait_for_service does not bound the RPC itself.
    def call(name, typ, *args):
        result = []

        def rpc():
            try:
                rospy.wait_for_service(root+name, timeout=.5)
                result.append(rospy.ServiceProxy(root+name, typ)(*args))
            except Exception as exc:
                result.append(exc)
        thread = threading.Thread(target=rpc)
        thread.daemon = True
        thread.start()
        thread.join(6 if name == 'StateJump' else 2)
        check(result, 'RPC_TIMEOUT_'+name)
        if isinstance(result[0], Exception):
            raise result[0]
        return result[0]

    def master():
        return call('GetMasterID', srv.SrvTLSstring, 'get').data

    def status():
        return call('GetStatus', srv.SrvString, 'get')

    def cache():
        data = list(call('GetJointAngle', srv.SrvServoAllRead, list(range(1, 23)), 22).getData)
        check(len(data) == 22 and all(finite(x) for x in data), 'INVALID_CACHE')
        return data

    def jump(op):
        return call('StateJump', srv.SrvState, 98, op).stateRes

    def cleanup():
        cancelled.set()
        streaming.clear()
        with lock:
            if not acquired.is_set() and ownership['state'] not in ('acquiring', 'partial_acquire', 'held'):
                return
            prev_state = ownership['state']
            acquired.clear()
            try:
                cur_master = master()
            except Exception as exc:
                out['errors'].append('CLEANUP_MASTER_CHECK: ' + str(exc))
                ownership['state'] = 'unknown'
                return
            if cur_master != 98:
                if cur_master == 0:
                    try:
                        cur_status = status().data
                    except Exception:
                        cur_status = 'unknown'
                    out['postState'] = dict(status=cur_status, masterId=0)
                    if prev_state == 'held' and cur_status == 'preReady':
                        out['stoppedSafely'] = True
                        ownership['state'] = 'released'
                    else:
                        ownership['state'] = 'idle'
                else:
                    ownership['state'] = 'lost'
                    out['postState'] = dict(status='unknown', masterId=cur_master)
                    out['errors'].append('CONTROL_LOST_SKIP_RESET: masterId=' + str(cur_master))
                return
            if prev_state == 'held':
                for attempt in range(3):
                    try:
                        if master() != 98:
                            ownership['state'] = 'lost'
                            out['errors'].append('CONTROL_LOST_BEFORE_STOP')
                            return
                        jump('stop')
                        break
                    except Exception as exc:
                        if attempt == 2:
                            out['errors'].append('STOP: '+str(exc))
                        else:
                            time.sleep(.3)
            for attempt in range(3):
                try:
                    if master() != 98:
                        ownership['state'] = 'lost'
                        out['errors'].append('CONTROL_LOST_BEFORE_RESET')
                        return
                    reset = jump('reset')
                    out['postState'] = dict(status=status().data, masterId=master())
                    check(reset == 21 and out['postState'] == dict(status='preReady', masterId=0), 'RELEASE_FAILED')
                    ownership['state'] = 'released'
                    if prev_state == 'held':
                        out['stoppedSafely'] = True
                    out['postState']['angles'] = cache()
                    break
                except Exception as exc:
                    if attempt == 2:
                        out['errors'].append('RESET_OR_VERIFY: '+str(exc))
                    else:
                        time.sleep(.3)

    def receive(msg):
        if streaming.is_set() and len(msg.angle) == 22 and all(finite(x) for x in msg.angle):
            frame = dict(t=clock()-epoch, ageMs=0, angles=dict((str(i), msg.angle[i-1]) for i in ids))
            if p.get('debug'):
                frame.update(allAngles=list(msg.angle), wallMs=int(time.time() * 1000))
            out['feedbackSeries'].append(frame)

    def receive_imu(msg):
        if not streaming.is_set() or len(msg.data) < 9:
            return
        roll, pitch = msg.data[6:8]
        if not (finite(roll) and finite(pitch)):
            return
        imu = out['imuSummary']
        if not imu['available']:
            imu.update(available=True, baselineRollDeg=roll, baselinePitchDeg=pitch)
        imu['sampleCount'] += 1
        for axis, value in [('Roll', roll), ('Pitch', pitch)]:
            drift = abs(value-imu['baseline'+axis+'Deg'])
            key = 'max'+axis+'DriftDeg'
            imu[key] = max(imu[key], drift)

    def interrupt(signum, frame):
        cancelled.set()

    for sig in [signal.SIGINT, signal.SIGTERM] + ([signal.SIGHUP] if hasattr(signal, 'SIGHUP') else []):
        signal.signal(sig, interrupt)
    rospy.init_node('roban_motion_test', anonymous=True, disable_signals=True)
    rospy.on_shutdown(cleanup)
    pub = rospy.Publisher(root+('HeadPosition' if head else 'jointControl'),
                          JointControlPoint if head else JointState, queue_size=1)
    sub = rospy.Subscriber(root+'ServoPositions', ServoPositionAngle, receive, queue_size=1)
    try:
        from std_msgs.msg import Float64MultiArray
        imu_sub = rospy.Subscriber('/imu/Torso', Float64MultiArray, receive_imu, queue_size=1)
    except Exception:
        pass  # Optional telemetry. Never wait for an IMU publisher.

    def watchdog():
        out['errors'].append('WATCHDOG')
        cleanup()

    timer = threading.Timer(max(0, deadline-clock()), watchdog)
    timer.daemon = True
    timer.start()
    try:
        pre = out['preflight']
        pre.update(status=status().data, masterId=master())
        check(pre['status'] == 'preReady' and pre['masterId'] == 0, 'BUSY')
        temps = call('PresentTemperature', srv.SrvPresentTemperature).presentTemperature
        check(len(temps) == 22 and any(t > 0 for t in temps), 'INVALID_TEMPERATURE')
        pre['maxTemperature'] = max(temps)
        pre['zeroTempIds'] = [i + 1 for i, t in enumerate(temps) if t <= 0]
        check(max(temps) < 70, 'OVER_TEMP')
        while not pub.get_num_connections() or not sub.get_num_connections():
            guard()
            time.sleep(.02)
        pre['angles'] = cache()
        out['startSymmetry'] = symmetry(p, pre['angles'])
        disabled_ids = p.get('disabledJointIds') or []
        if disabled_ids and not p.get('allowOffsetDisabledJoints'):
            same_region = []
            has_leg = any(i <= 12 for i in ids)
            has_arm = any(13 <= i <= 20 for i in ids)
            has_head = any(i >= 21 for i in ids)
            for d in disabled_ids:
                if (has_leg and d <= 12) or (has_arm and 13 <= d <= 20) or (has_head and d >= 21):
                    same_region.append(d)
            default_tol = p.get('disabledPoseToleranceDeg', 5)
            offset_disabled = []
            for d in same_region:
                # Hip roll/yaw disabled joints affect foot spacing closely; tighten default check to 3 deg.
                tol = min(default_tol, 3) if d in (1, 2, 7, 8) else default_tol
                if abs(pre['angles'][d - 1] - INIT[d - 1]) > tol:
                    offset_disabled.append(d)
            if offset_disabled:
                pre['offsetDisabledJointIds'] = offset_disabled
                check(False, 'DISABLED_JOINT_OFFSET')
        support_ids = p.get('supportJointIds') or []
        if support_ids:
            bad_support = [
                sid for sid in support_ids
                if isinstance(sid, int) and 1 <= sid <= 22 and abs(pre['angles'][sid - 1] - INIT[sid - 1]) > p['startPoseToleranceDeg']
            ]
            if bad_support:
                pre['offsetSupportJointIds'] = bad_support
                check(False, 'SUPPORT_POSE')
        first = p['samples'][0]['targets']
        delta = dict((str(i), pre['angles'][i-1]-first[str(i)]) for i in ids)
        check(max(map(abs, delta.values())) <= p['startPoseToleranceDeg'], 'START_POSE')
        # Translate the entire curve to start and finish at the observed cache pose.
        for sample in p['samples']:
            for k, d in delta.items():
                sample['targets'][k] += d
                lo, hi = p['softLimits'][k]
                check(lo < sample['targets'][k] < hi, 'LIMIT_EXCEEDED')
            check_chain(p, dict((k, sample['targets'][k] - d) for k, d in delta.items()))
        # Always verify full translated 50Hz envelope clearance against actual observed 22-axis start pose.
        pre['envelopeCheck'] = check_envelope_clearance(pre['angles'], p['samples'], ids)
        current = status()
        has_head_queue_srv = True
        if hasattr(rospy, 'get_master'):
            try:
                code, _, state = rospy.get_master().getSystemState()
                if code == 1 and isinstance(state, (list, tuple)) and len(state) >= 3:
                    srv_names = set(item[0] for item in state[2] if item)
                    has_head_queue_srv = (root + 'GetHeadQueueSize') in srv_names
            except Exception:
                # Never skip head queue check when ROS master query fails.
                has_head_queue_srv = True
        pre['hasHeadQueueService'] = has_head_queue_srv
        head_queue_zero = (
            call('GetHeadQueueSize', srv.SrvString, 'get_head_status').poseQueueSize == 0
            if (has_head_queue_srv or head) else True
        )
        check(current.data == 'preReady' and master() == 0 and
              current.jointQueueSize == 0 and current.poseQueueSize == 0 and
              head_queue_zero, 'BUSY')
        with lock:
            guard()
            ownership['state'] = 'acquiring'
            jump_res = jump('setStatus')
            cur_master = master()
            if jump_res == 22 and cur_master == 98:
                ownership['state'] = 'held'
                acquired.set()
            elif cur_master == 98:
                ownership['state'] = 'partial_acquire'
            else:
                ownership['state'] = 'lost'
            check(jump_res == 22 and cur_master == 98, 'ACQUIRE_FAILED')
        epoch = start_epoch(out)
        streaming.set()
        for n, s in enumerate(p['samples']):
            if n % 25 == 0:
                state = status()
                check(state.data in ('ready', 'running', 'pause') and state.jointQueueSize < 12, 'CONTROL_LOST')
            due = epoch+s['t']
            if n:
                previous = out['targetSeries'][-1]
                step = max(abs(q-previous['targets'][k]) for k, q in s['targets'].items())
                due = max(due, epoch+previous['t']+step/p['maxSpeedDegPerSec'])
            time.sleep(max(0, due-clock()))
            guard()
            elapsed = clock()-epoch
            check(elapsed-s['t'] < .25 and pub.get_num_connections(), 'STREAM_LATE_OR_DISCONNECTED')
            feedback = out['feedbackSeries']
            if elapsed > .25:
                check(elapsed-(feedback[-1]['t'] if feedback else 0) <= .35, 'FEEDBACK_TIMEOUT')
            values = [s['targets'][str(i)] for i in ids]
            msg = (JointControlPoint(positions=values, mainControlID=98) if head else
                   JointState(name=list(map(str, ids+[98])), position=values))
            cur_master = master()
            with lock:
                guard()
                if cur_master != 98:
                    ownership['state'] = 'lost'
                    acquired.clear()
                    check(False, 'CONTROL_LOST')
                elapsed = clock()-epoch
                check(elapsed-s['t'] < .25 and pub.get_num_connections(), 'STREAM_LATE_OR_DISCONNECTED')
                feedback = out['feedbackSeries']
                if elapsed > .25:
                    check(elapsed-(feedback[-1]['t'] if feedback else 0) <= .35, 'FEEDBACK_TIMEOUT')
                pub.publish(msg)
            out['targetSeries'].append(dict(t=elapsed, targets=s['targets']))
        while True:
            guard()
            check(clock()-epoch-(feedback[-1]['t'] if feedback else 0) <= .35, 'FEEDBACK_TIMEOUT')
            pending = (call('GetHeadQueueSize', srv.SrvString, 'get_head_status').poseQueueSize
                       if head else status().jointQueueSize)
            if not pending:
                break
            time.sleep(.01)
        check(master() == 98 and feedback and clock()-epoch-feedback[-1]['t'] <= .35, 'FEEDBACK_TIMEOUT')
    finally:
        timer.cancel()
        cleanup()
        timer.join()


def main():
    parser = argparse.ArgumentParser()
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument('--simulate', action='store_true')
    mode.add_argument('--ros', action='store_true')
    parser.add_argument('--plan')
    parser.add_argument('--fault', default='normal', choices=['normal', 'tracking_lag', 'stuck_joint',
                        'overshoot', 'stale_feedback', 'precondition_busy', 'over_temp', 'torso_tilt'])
    args = parser.parse_args()
    imu = dict(available=False, sampleCount=0, baselineRollDeg=None, baselinePitchDeg=None,
               maxRollDriftDeg=0, maxPitchDriftDeg=0)
    out = dict(imuSummary=imu, startSymmetry=[], preflight={}, targetSeries=[], feedbackSeries=[], feedbackSource=None,
               postState={}, stoppedSafely=False, errors=[])
    begin = clock()
    stdout = sys.stdout
    sys.stdout = sys.stderr
    try:
        if args.plan:
            with open(args.plan) as stream:
                p = json.load(stream)
        else:
            p = json.load(sys.stdin)
        validate(p)
        out.update(executionId=p['executionId'], testId=p['testId'], version=p['version'])
        if args.simulate:
            simulate(p, out, args.fault)
        else:
            ros_run(p, out)
    except Exception as exc:
        out['errors'].append(str(exc))
    out.setdefault('durationMs', int((clock()-begin)*1000))
    print(json.dumps(out, allow_nan=False), file=stdout)


if __name__ == '__main__':
    main()
