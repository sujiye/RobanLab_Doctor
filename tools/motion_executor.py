#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""Bounded BodyHub playback. t is monotonic elapsed seconds, angles are degrees."""
from __future__ import print_function
import argparse
import json
import math
import os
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
    constraint = p.get('kinematicConstraint')
    tid = p['testId']
    if constraint == 'closed_chain_stand_combined' or tid == 'CP-LEGS-STAND-FULL':
        check(abs(q['3'] + q['4'] - q['5']) < 1e-6 and
              abs(q['9'] + q['10'] - q['11']) < 1e-6 and
              all(abs(q[str(i)] + q[str(i + 6)]) < 1e-6 for i in (3, 4, 5)), 'KINEMATIC_CONSTRAINT')
        offsets = [q[str(i)] - INIT[i - 1] for i in (2, 6, 8, 12)]
        check(max(offsets) - min(offsets) < 1e-6, 'KINEMATIC_CONSTRAINT')
        pitch_active = any(abs(q[str(i)] - INIT[i - 1]) > 1e-6 for i in (3, 4, 5, 9, 10, 11))
        roll_active = any(abs(q[str(i)] - INIT[i - 1]) > 1e-6 for i in (2, 6, 8, 12))
        check(not (pitch_active and roll_active), 'KINEMATIC_CONSTRAINT')
    elif constraint == 'closed_chain_squat' or tid == 'CP-LEGS-SQUAT-STAND':
        check(abs(q['3']+q['4']-q['5']) < 1e-6 and
              all(abs(q[str(i)]+q[str(i+6)]) < 1e-6 for i in (3, 4, 5)), 'KINEMATIC_CONSTRAINT')
    elif constraint == 'parallelogram_lateral_sway' or tid == 'CP-LEGS-SWAY-STAND':
        offsets = [q[str(i)]-INIT[i-1] for i in (2, 6, 8, 12)]
        check(max(offsets)-min(offsets) < 1e-6, 'KINEMATIC_CONSTRAINT')


def is_stand_combined(p):
    return p.get('kinematicConstraint') == 'closed_chain_stand_combined' or p.get('testId') == 'CP-LEGS-STAND-FULL'


def axis_step_speed_limit(p, k, base_limit):
    limit = base_limit
    if is_stand_combined(p) and k in ('2', '6', '8', '12'):
        limit = min(limit, 6.0)
    elif p.get('testId') == 'CP-ARMS-FULL' and k in ('19', '20'):
        limit = min(limit, 18.0)
    return limit


def validate_phase_timeline(p, samples, speed, max_axis_speed):
    timeline = p.get('phaseTimeline')
    if is_stand_combined(p):
        check(isinstance(timeline, list) and len(timeline) >= 6, 'TIMING')
    if timeline is None:
        return
    check(isinstance(timeline, list), 'TIMING')
    if not timeline:
        check(not is_stand_combined(p), 'TIMING')
        return
    prev_end = 0.0
    has_sub_speed = False
    for idx, seg in enumerate(timeline):
        check(isinstance(seg, dict), 'TIMING')
        start_s = seg.get('startSec')
        reach_s = seg.get('reachSec')
        end_s = seg.get('holdEndSec')
        check(finite(start_s) and finite(end_s) and start_s <= end_s, 'TIMING')
        if reach_s is not None:
            check(finite(reach_s) and start_s - 1e-6 <= reach_s <= end_s + 1e-6, 'TIMING')
        if idx == 0:
            check(abs(start_s) < 1e-6, 'TIMING')
        else:
            check(abs(start_s - prev_end) < 1e-6, 'TIMING')
        seg_speed = seg.get('speedDegPerSec')
        if is_stand_combined(p):
            check(seg_speed is not None, 'SPEED_EXCEEDED')
        if seg_speed is not None:
            check(finite(seg_speed) and 0 < seg_speed <= speed and seg_speed <= max_axis_speed, 'SPEED_EXCEEDED')
            if seg_speed < speed - 1e-9:
                has_sub_speed = True
        prev_end = end_s
    if is_stand_combined(p) or has_sub_speed:
        check(abs(prev_end - samples[-1]['t']) < 1e-6, 'TIMING')


def segment_speed_limit(p, t_cur):
    limit = p['maxSpeedDegPerSec']
    timeline = p.get('phaseTimeline')
    if isinstance(timeline, list) and timeline:
        for seg in timeline:
            start_s = seg.get('startSec')
            end_s = seg.get('holdEndSec')
            if finite(start_s) and finite(end_s) and start_s < t_cur <= end_s + 1e-9:
                seg_speed = seg.get('speedDegPerSec')
                return min(limit, seg_speed) if finite(seg_speed) else limit
        if is_stand_combined(p):
            raise ValueError('TIMING')
    return limit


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
    max_axis_speed = min(BOUNDS[i-1][2] for i in ids)
    check(finite(speed) and 0 < speed <= max_axis_speed, 'SPEED_EXCEEDED')
    check(finite(p['startPoseToleranceDeg']) and 0 <= p['startPoseToleranceDeg'] <= 5, 'TOLERANCE')
    check(finite(p['timeoutSec']) and 0 < p['timeoutSec'] <= 120 and 2 <= len(samples) <= 12000, 'TIMEOUT')
    validate_phase_timeline(p, samples, speed, max_axis_speed)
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
        step_speed = segment_speed_limit(p, t) if prev else speed
        for k, q in targets.items():
            lo, hi = p['softLimits'][k]
            check(finite(q) and lo < q < hi, 'LIMIT_EXCEEDED')
            if prev:
                k_limit = axis_step_speed_limit(p, k, step_speed)
                check(abs(q-prev['targets'][k]) <= k_limit*(t-prev['t'])+1e-7, 'SPEED_EXCEEDED')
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
        check(not cancelled.is_set() and not _cancel_marker_present() and not rospy.is_shutdown(), 'CANCELLED')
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
                        try:
                            final_angles = cache()
                            out['postState']['angles'] = final_angles
                            max_final = max([0.0] + [abs(final_angles[i - 1] - INIT[i - 1]) for i in range(1, 23) if i not in disabled_set])
                            out['postState']['maxInitOffsetDeg'] = round(max_final, 2)
                        except Exception:
                            pass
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
                    final_angles = cache()
                    out['postState']['angles'] = final_angles
                    dis_set = set(d for d in (p.get('disabledJointIds') or []) if isinstance(d, int))
                    out['postState']['maxInitOffsetDeg'] = round(
                        max([0.0] + [abs(final_angles[i - 1] - INIT[i - 1]) for i in range(1, 23) if i not in dis_set]),
                        2
                    )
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
        guard()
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
            due = epoch + s['t']
            if n:
                previous = out['targetSeries'][-1]
                step_speed = segment_speed_limit(p, s['t'])
                min_dt = max(
                    abs(q - previous['targets'][k]) / axis_step_speed_limit(p, k, step_speed)
                    for k, q in s['targets'].items()
                )
                due = max(due, epoch + previous['t'] + min_dt)
            # 控制权检查放在等待之前：服务调用耗时由剩余等待时间吸收，
            # 避免逐帧累积为指令流延迟（原实现 sleep 后才调用 master()，
            # 帧耗时会持续叠加，运行约 8~10 秒后触发延迟中止）。
            cur_master = master()
            with lock:
                guard()
                if cur_master != 98:
                    ownership['state'] = 'lost'
                    acquired.clear()
                    check(False, 'CONTROL_LOST')
            wait = due - clock()
            if wait > 0:
                time.sleep(wait)
            guard()
            elapsed = clock() - epoch
            check(pub.get_num_connections(), 'PUBLISHER_DISCONNECTED')
            check(elapsed - s['t'] < .25, 'STREAM_LATE')
            feedback = out['feedbackSeries']
            if elapsed > .25:
                check(elapsed - (feedback[-1]['t'] if feedback else 0) <= .35, 'FEEDBACK_TIMEOUT')
            values = [s['targets'][str(i)] for i in ids]
            msg = (JointControlPoint(positions=values, mainControlID=98) if head else
                   JointState(name=list(map(str, ids + [98])), position=values))
            with lock:
                guard()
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
        _cleanup_pid_file(p)
        if _cancel_marker_present():
            _cleanup_cancel_file()


def _cleanup_pid_file(p):
    pid_file = (p.get('pidFile') if isinstance(p, dict) else None) or os.environ.get('ROBAN_PIDFILE')
    if not pid_file:
        return
    try:
        if os.path.isfile(pid_file):
            with open(pid_file) as f:
                recorded = f.read().strip().split('|', 1)[0].strip()
            if recorded == str(os.getpid()):
                os.remove(pid_file)
    except Exception:
        pass


def _cancel_marker_present():
    cancel_file = os.environ.get('ROBAN_CANCELFILE')
    if not cancel_file:
        return False
    try:
        return os.path.isfile(cancel_file)
    except Exception:
        return False


def _cleanup_cancel_file():
    cancel_file = os.environ.get('ROBAN_CANCELFILE')
    if not cancel_file:
        return
    try:
        if os.path.isfile(cancel_file):
            os.remove(cancel_file)
    except Exception:
        pass


def _reset_axis_speed_cap(jid, req_speed):
    # 腿部承重/悬空轴统一更柔和限速（<=8°/s），上肢与头部 <=12°/s，且绝不超过机械单轴峰值
    region_cap = 8.0 if jid <= 12 else 12.0
    return min(req_speed, region_cap, float(BOUNDS[jid - 1][2]))


def _check_reset_leg_closed_chain(angles22, label_err='RESET_LEG_CHAIN_VIOLATION'):
    q3, q4, q5 = angles22[2], angles22[3], angles22[4]
    q9, q10, q11 = angles22[8], angles22[9], angles22[10]
    check(abs(q3 + q4 - q5) <= 3.0 and abs(q9 + q10 - q11) <= 3.0, label_err)


def _build_reset_stages(current_angles, disabled_ids, max_speed_deg_per_sec=10.0):
    check(isinstance(current_angles, list) and len(current_angles) == 22 and all(finite(x) for x in current_angles),
          'INVALID_CACHE')
    disabled = set()
    for d in (disabled_ids or []):
        check(isinstance(d, int) and not isinstance(d, bool) and 1 <= d <= 22, 'INVALID_DISABLED_JOINTS')
        disabled.add(d)
    req_speed = float(max_speed_deg_per_sec if max_speed_deg_per_sec is not None else 10.0)
    check(finite(req_speed) and 2.0 <= req_speed <= 15.0, 'INVALID_RESET_SPEED')

    # P0-2：存在已隔离腿部关节且腿部（含隔离轴本身）偏离初姿时，禁止自动分轴复位或误报已在初姿
    disabled_legs = [d for d in disabled if d <= 12]
    offset_disabled_legs = [d for d in disabled_legs if abs(current_angles[d - 1] - INIT[d - 1]) > 0.5]
    moved_ids = [i for i in range(1, 23) if i not in disabled and abs(current_angles[i - 1] - INIT[i - 1]) > 0.5]
    if offset_disabled_legs or (disabled_legs and any(i <= 12 for i in moved_ids)):
        check(False, 'RESET_LEG_DISABLED_CONFLICT')

    for i in moved_ids:
        lo, hi, _ = BOUNDS[i - 1]
        # P1-6：禁止下发超出机械边界的起点或目标角
        check(lo <= current_angles[i - 1] <= hi, 'RESET_START_OUT_OF_RANGE')
        check(lo <= INIT[i - 1] <= hi, 'LIMIT_EXCEEDED')
    if not moved_ids:
        return [], [], []

    # 避碰分级回位：若上肢前举/屈肘偏离初姿 >5° 且肩外展处于外展净空侧，先回前举/屈肘，再收回肩外展，避免手臂扫擦躯干
    hold_r_abd = (
        14 in moved_ids
        and current_angles[13] > INIT[13] + 3.0
        and any(j in moved_ids and abs(current_angles[j - 1] - INIT[j - 1]) > 5.0 for j in (13, 15))
    )
    hold_l_abd = (
        17 in moved_ids
        and current_angles[16] < INIT[16] - 3.0
        and any(j in moved_ids and abs(current_angles[j - 1] - INIT[j - 1]) > 5.0 for j in (16, 18))
    )
    stage_targets = []
    if hold_r_abd or hold_l_abd:
        s1 = dict((i, INIT[i - 1]) for i in moved_ids)
        if hold_r_abd:
            s1[14] = current_angles[13]
        if hold_l_abd:
            s1[17] = current_angles[16]
        stage_targets.append(('arm_clearance_return', s1))
        stage_targets.append(('shoulder_adduct_init', dict((i, INIT[i - 1]) for i in moved_ids)))
    else:
        stage_targets.append(('return_to_init', dict((i, INIT[i - 1]) for i in moved_ids)))

    samples = []
    stages_meta = []
    cur_q = dict((i, float(current_angles[i - 1])) for i in moved_ids)
    t_cursor = 0.0
    dt = 0.02
    has_leg_motion = any(i <= 12 for i in moved_ids)
    start_leg_closed = False
    if has_leg_motion:
        start_leg_closed = (
            abs(current_angles[2] + current_angles[3] - current_angles[4]) <= 3.0
            and abs(current_angles[8] + current_angles[9] - current_angles[10]) <= 3.0
        )

    for label, tgt_q in stage_targets:
        dur = 0.4
        for i in moved_ids:
            delta = abs(tgt_q[i] - cur_q[i])
            if delta > 1e-6:
                # 三次平滑插值 3s^2 - 2s^3 的峰值速度为 1.5 * delta / T，因此 T >= 1.5 * delta / v_max 可严格保证瞬时限速
                dur = max(dur, 1.5 * delta / _reset_axis_speed_cap(i, req_speed))
        steps = max(20, int(math.ceil(dur / dt)))
        start_t = t_cursor
        for k in range(steps + 1):
            if k == 0 and samples:
                continue
            s = float(k) / float(steps)
            u = 3.0 * s * s - 2.0 * s * s * s
            t_val = round(start_t + k * dt, 4)
            q_frame = {}
            full_ang = list(current_angles)
            for i in moved_ids:
                val = cur_q[i] + (tgt_q[i] - cur_q[i]) * u
                lo, hi, _ = BOUNDS[i - 1]
                check(lo <= val <= hi, 'LIMIT_EXCEEDED')
                q_frame[str(i)] = val
                full_ang[i - 1] = val
            if start_leg_closed:
                _check_reset_leg_closed_chain(full_ang)
            samples.append(dict(t=t_val, targets=q_frame))
        reach_t = samples[-1]['t']
        # 末段 0.2s 稳态保持
        for h in range(1, 11):
            t_val = round(reach_t + h * dt, 4)
            q_frame = dict((str(i), tgt_q[i]) for i in moved_ids)
            samples.append(dict(t=t_val, targets=q_frame))
        t_cursor = samples[-1]['t']
        stages_meta.append(dict(label=label, startSec=round(start_t, 3), reachSec=round(reach_t, 3), holdEndSec=round(t_cursor, 3)))
        cur_q = dict(tgt_q)

    check(t_cursor <= 90.0, 'RESET_DURATION_EXCEEDED')
    # P1-6：在申请控制权前对整条复位轨迹执行完整 50Hz 避碰包络校验（双足间距与手-躯干净空）
    check_envelope_clearance(current_angles, samples, moved_ids)
    return moved_ids, samples, stages_meta


def simulate_reset(p, out):
    current = list(p.get('startAngles') or INIT)
    disabled = p.get('disabledJointIds') or []
    req_speed = float(p.get('maxSpeedDegPerSec', 10.0))
    disabled_set = set(d for d in disabled if isinstance(d, int))
    max_init = max([0.0] + [abs(current[i - 1] - INIT[i - 1]) for i in range(1, 23) if i not in disabled_set])
    moved_ids, samples, stages_meta = _build_reset_stages(current, disabled, req_speed)
    out['preflight'] = dict(status='preReady', masterId=0, angles=current, maxInitOffsetDeg=round(max_init, 2))
    out['movedJointIds'] = moved_ids
    out['resetStages'] = stages_meta
    out['feedbackSource'] = 'simulated_reset'
    if not moved_ids:
        out['alreadyAtInit'] = True
        out['stoppedSafely'] = True
        out['postState'] = dict(status='preReady', masterId=0, angles=current, maxInitOffsetDeg=round(max_init, 2))
        return
    final_angles = list(current)
    for s in samples:
        out['targetSeries'].append(dict(t=s['t'], targets=s['targets']))
        out['feedbackSeries'].append(dict(t=s['t'], ageMs=0, angles=dict(s['targets'])))
        for k, v in s['targets'].items():
            final_angles[int(k) - 1] = v
    max_final = max([0.0] + [abs(final_angles[i - 1] - INIT[i - 1]) for i in range(1, 23) if i not in disabled_set])
    out['alreadyAtInit'] = False
    out['stoppedSafely'] = True
    out['resetReached'] = max_final <= 3.0
    if max_final > 3.0:
        out['errors'].append('RESET_INCOMPLETE_OFFSET')
    out['postState'] = dict(status='preReady', masterId=0, angles=final_angles, maxInitOffsetDeg=round(max_final, 2))


def ros_reset(p, out):
    import rospy
    import bodyhub.srv as srv
    from bodyhub.msg import ServoPositionAngle
    from sensor_msgs.msg import JointState
    root = '/MediumSize/BodyHub/'
    timeout_sec = min(120.0, max(25.0, float(p.get('timeoutSec', 95.0))))
    deadline = clock() + timeout_sec
    cancelled = threading.Event()
    acquired = threading.Event()
    ownership = dict(state='idle')
    lock = threading.RLock()
    streaming = threading.Event()
    moved_ids_ref = [[]]
    out['feedbackSource'] = 'ServoPositions_topic'
    out['cacheSource'] = 'GetJointAngle_cache'
    out['independentMeasurement'] = False
    out['timestampSource'] = 'monotonic_receipt_no_sensor_stamp'

    def guard():
        check(not cancelled.is_set() and not _cancel_marker_present() and not rospy.is_shutdown(), 'CANCELLED')
        check(clock() < deadline, 'WATCHDOG')

    def call(name, typ, *args):
        result = []

        def rpc():
            try:
                rospy.wait_for_service(root + name, timeout=.5)
                result.append(rospy.ServiceProxy(root + name, typ)(*args))
            except Exception as exc:
                result.append(exc)
        thread = threading.Thread(target=rpc)
        thread.daemon = True
        thread.start()
        thread.join(6 if name == 'StateJump' else 2)
        check(result, 'RPC_TIMEOUT_' + name)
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

    disabled = list(p.get('disabledJointIds') or [])
    disabled_set = set(d for d in disabled if isinstance(d, int))

    def cleanup():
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
                        try:
                            final_angles = cache()
                            out['postState']['angles'] = final_angles
                            max_final = max([0.0] + [abs(final_angles[i - 1] - INIT[i - 1]) for i in range(1, 23) if i not in disabled_set])
                            out['postState']['maxInitOffsetDeg'] = round(max_final, 2)
                        except Exception:
                            pass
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
                            out['errors'].append('STOP: ' + str(exc))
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
                    final_angles = cache()
                    out['postState']['angles'] = final_angles
                    max_final = max([0.0] + [abs(final_angles[i - 1] - INIT[i - 1]) for i in range(1, 23) if i not in disabled_set])
                    out['postState']['maxInitOffsetDeg'] = round(max_final, 2)
                    break
                except Exception as exc:
                    if attempt == 2:
                        out['errors'].append('RESET_OR_VERIFY: ' + str(exc))
                    else:
                        time.sleep(.3)

    def receive(msg):
        ids = moved_ids_ref[0]
        if streaming.is_set() and ids and len(msg.angle) == 22 and all(finite(x) for x in msg.angle):
            frame = dict(t=clock() - epoch, ageMs=0, angles=dict((str(i), msg.angle[i - 1]) for i in ids))
            out['feedbackSeries'].append(frame)

    def interrupt(signum, frame):
        cancelled.set()

    for sig in [signal.SIGINT, signal.SIGTERM] + ([signal.SIGHUP] if hasattr(signal, 'SIGHUP') else []):
        signal.signal(sig, interrupt)
    rospy.init_node('roban_motion_reset', anonymous=True, disable_signals=True)
    rospy.on_shutdown(cleanup)
    pub = rospy.Publisher(root + 'jointControl', JointState, queue_size=1)
    sub = rospy.Subscriber(root + 'ServoPositions', ServoPositionAngle, receive, queue_size=1)

    def watchdog():
        cancelled.set()
        out['errors'].append('WATCHDOG')
        cleanup()

    timer = threading.Timer(max(0, deadline - clock()), watchdog)
    timer.daemon = True
    timer.start()
    epoch = clock()
    try:
        guard()
        pre = out['preflight']
        cur_status = status().data
        cur_master = master()
        pre.update(status=cur_status, masterId=cur_master)
        # 若此前异常中断残留本工具主控 98，先就地 stop->reset 释放并触发 ReadJointValue 刷新；
        # 若已在 preReady/master=0，做一次短暂控制读 setStatus->reset 确保 GetJointAngle 为真实舵机角度，绝不抢占其他主控
        if cur_master == 98:
            with lock:
                guard()
                ownership['state'] = 'held'
                acquired.set()
            cleanup()
            check(ownership['state'] == 'released', 'RELEASE_FAILED')
            out['stoppedSafely'] = False
        elif cur_master == 0 and cur_status == 'preReady':
            with lock:
                guard()
                ownership['state'] = 'acquiring'
                jr = jump('setStatus')
                cm = master()
                if jr == 22 and cm == 98:
                    ownership['state'] = 'held'
                    acquired.set()
                elif cm == 98:
                    ownership['state'] = 'partial_acquire'
                else:
                    ownership['state'] = 'lost'
                check(jr == 22 and cm == 98, 'ACQUIRE_FAILED')
            cleanup()
            check(ownership['state'] == 'released', 'RELEASE_FAILED')
            out['stoppedSafely'] = False
        else:
            check(False, 'BUSY')

        # 绝不清除 cancelled 事件，避免吞掉刷新期间到达的停止信号
        guard()
        ownership['state'] = 'idle'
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

        current_angles = cache()
        req_speed = float(p.get('maxSpeedDegPerSec', 10.0))
        moved_ids, samples, stages_meta = _build_reset_stages(current_angles, disabled, req_speed)
        moved_ids_ref[0] = moved_ids
        max_init = max([0.0] + [abs(current_angles[i - 1] - INIT[i - 1]) for i in range(1, 23) if i not in disabled_set])
        pre['angles'] = current_angles
        pre['maxInitOffsetDeg'] = round(max_init, 2)
        out['movedJointIds'] = moved_ids
        out['resetStages'] = stages_meta

        if not moved_ids:
            out['alreadyAtInit'] = True
            out['stoppedSafely'] = True
            out['resetReached'] = True
            out['postState'] = dict(status='preReady', masterId=0, angles=current_angles, maxInitOffsetDeg=round(max_init, 2))
            return

        current_st = status()
        has_head_queue_srv = True
        if hasattr(rospy, 'get_master'):
            try:
                code, _, state = rospy.get_master().getSystemState()
                if code == 1 and isinstance(state, (list, tuple)) and len(state) >= 3:
                    srv_names = set(item[0] for item in state[2] if item)
                    has_head_queue_srv = (root + 'GetHeadQueueSize') in srv_names
            except Exception:
                has_head_queue_srv = True
        head_queue_zero = (
            call('GetHeadQueueSize', srv.SrvString, 'get_head_status').poseQueueSize == 0
            if has_head_queue_srv else True
        )
        check(current_st.data == 'preReady' and master() == 0 and
              current_st.jointQueueSize == 0 and current_st.poseQueueSize == 0 and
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
        for n, s in enumerate(samples):
            if n % 25 == 0:
                st_now = status()
                check(st_now.data in ('ready', 'running', 'pause') and st_now.jointQueueSize < 12, 'CONTROL_LOST')
            due = epoch + s['t']
            if n:
                previous = out['targetSeries'][-1]
                min_dt = max(
                    abs(q - previous['targets'][k]) / _reset_axis_speed_cap(int(k), req_speed)
                    for k, q in s['targets'].items()
                )
                due = max(due, epoch + previous['t'] + min_dt)
            cur_master = master()
            with lock:
                guard()
                if cur_master != 98:
                    ownership['state'] = 'lost'
                    acquired.clear()
                    check(False, 'CONTROL_LOST')
            wait = due - clock()
            if wait > 0:
                time.sleep(wait)
            guard()
            elapsed = clock() - epoch
            check(pub.get_num_connections(), 'PUBLISHER_DISCONNECTED')
            check(elapsed - s['t'] < .25, 'STREAM_LATE')
            feedback = out['feedbackSeries']
            if elapsed > .25:
                check(elapsed - (feedback[-1]['t'] if feedback else 0) <= .35, 'FEEDBACK_TIMEOUT')
            values = [s['targets'][str(i)] for i in moved_ids]
            msg = JointState(name=list(map(str, moved_ids + [98])), position=values)
            with lock:
                guard()
                pub.publish(msg)
            out['targetSeries'].append(dict(t=elapsed, targets=s['targets']))
        while True:
            guard()
            feedback = out['feedbackSeries']
            check(clock() - epoch - (feedback[-1]['t'] if feedback else 0) <= .35, 'FEEDBACK_TIMEOUT')
            if not status().jointQueueSize:
                break
            time.sleep(.01)
        out['alreadyAtInit'] = False
        check(master() == 98 and feedback and clock() - epoch - feedback[-1]['t'] <= .35, 'FEEDBACK_TIMEOUT')
        tail_frames = [f for f in feedback if f['t'] >= max(0.0, feedback[-1]['t'] - 0.2)]
        if tail_frames:
            tail_max_err = max(
                abs(f['angles'][str(i)] - INIT[i - 1])
                for f in tail_frames
                for i in moved_ids
                if str(i) in f['angles']
            )
            out['tailMaxOffsetDeg'] = round(tail_max_err, 2)
    finally:
        timer.cancel()
        cleanup()
        timer.join()
        _cleanup_pid_file(p)
        if not out['errors'] and out.get('stoppedSafely') is True:
            post_off = (out.get('postState') or {}).get('maxInitOffsetDeg')
            tail_off = out.get('tailMaxOffsetDeg')
            has_post = isinstance(post_off, (int, float)) and not isinstance(post_off, bool)
            has_tail = isinstance(tail_off, (int, float)) and not isinstance(tail_off, bool)
            reached = (
                has_post and float(post_off) <= 3.0
                and (out.get('alreadyAtInit') is True or (has_tail and float(tail_off) <= 3.0))
            )
            out['resetReached'] = reached
            if not reached:
                out['errors'].append('RESET_INCOMPLETE_OFFSET')
        else:
            out.setdefault('resetReached', False)
        if _cancel_marker_present():
            _cleanup_cancel_file()


def main():
    parser = argparse.ArgumentParser()
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument('--simulate', action='store_true')
    mode.add_argument('--ros', action='store_true')
    mode.add_argument('--ros-reset', action='store_true')
    mode.add_argument('--simulate-reset', action='store_true')
    parser.add_argument('--plan')
    parser.add_argument('--execution-id', default='')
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
        if args.ros_reset or args.simulate_reset:
            out.update(executionId=p.get('executionId') or '', testId='MOTION-RESET', version=1,
                       movedJointIds=[], resetStages=[], alreadyAtInit=False)
            if args.simulate_reset:
                simulate_reset(p, out)
            else:
                ros_reset(p, out)
        else:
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
