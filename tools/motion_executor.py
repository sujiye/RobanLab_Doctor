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


def check(condition, message):
    if not condition:
        raise ValueError(message)


def finite(x):
    return type(x) in (int, float) and not math.isnan(x) and not math.isinf(x)


def validate(p):
    ids, samples = p['jointIds'], p['samples']
    check(p['executionId'] and p['testId'] and p['version'], 'IDENTITY')
    check(ids and all(type(i) is int and 1 <= i <= 22 for i in ids)
          and len(ids) == len(set(ids)), 'JOINT_IDS')
    check(p.get('ctlId', 98) == 98 and (p['transport'] == 'jointControl' or
          (p['transport'] == 'headPosition' and ids == [21, 22])), 'TRANSPORT')
    speed = p['maxSpeedDegPerSec']
    check(finite(speed) and 0 < speed <= (12 if min(ids) <= 12 else 25), 'SPEED')
    check(finite(p['startPoseToleranceDeg']) and 0 <= p['startPoseToleranceDeg'] <= 5, 'TOLERANCE')
    check(finite(p['timeoutSec']) and 0 < p['timeoutSec'] <= 65 and 2 <= len(samples) <= 6000, 'TIMEOUT')
    keys = set(map(str, ids))
    for i in ids:
        lo, hi = p['softLimits'][str(i)]
        r = 15 if i <= 12 else 30 if i <= 18 else 25
        q = INIT[i-1]
        check(finite(lo) and finite(hi) and q-r-1e-6 <= lo < hi <= q+r+1e-6, 'LIMIT_EXCEEDED')
    prev = None
    for sample in samples:
        t, targets = sample['t'], sample['targets']
        check(finite(t) and (0.00999 <= t-prev['t'] <= 0.02001 if prev else t == 0), 'TIMING')
        check(set(targets) == keys, 'JOINT_SET')
        for k, q in targets.items():
            lo, hi = p['softLimits'][k]
            check(finite(q) and lo <= q <= hi, 'LIMIT_EXCEEDED')
            if prev:
                check(abs(q-prev['targets'][k]) <= speed*(t-prev['t'])+1e-7, 'SPEED_EXCEEDED')
            else:
                check(abs(q-INIT[int(k)-1]) < 1e-6, 'START_POSE')
        prev = sample
    check(t < p['timeoutSec'] and targets == samples[0]['targets'], 'RETURN_REQUIRED')


def simulate(p, out, fault):
    out['feedbackSource'] = 'simulated_kinematics'
    busy = fault == 'precondition_busy'
    out['preflight'] = dict(status='running' if busy else 'preReady',
                            masterId=7 if busy else 0, maxTemperature=75 if fault == 'over_temp' else 36)
    out['postState'] = dict(out['preflight'])
    check(not busy, 'BUSY')
    check(fault != 'over_temp', 'OVER_TEMP')
    start = p['samples'][0]['targets']
    actual = dict(start)
    for s in p['samples']:
        out['targetSeries'].append(s)
        for k, q in s['targets'].items():
            if fault == 'stuck_joint' and k == str(p['jointIds'][0]):
                continue
            goal = start[k] + (q-start[k])*(1.6 if fault == 'overshoot' else 1)
            actual[k] += (goal-actual[k])*(.035 if fault == 'tracking_lag' else .55)
        out['feedbackSeries'].append(dict(t=s['t'], angles=dict(actual),
                                          ageMs=500 if fault == 'stale_feedback' else 0))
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
            if not acquired.is_set():
                return
            acquired.clear()
            for attempt in range(3):
                try:
                    jump('stop')
                    break
                except Exception as exc:
                    if attempt == 2:
                        out['errors'].append('STOP: '+str(exc))
                    else:
                        time.sleep(.3)
            for attempt in range(3):
                try:
                    reset = jump('reset')
                    out['postState'] = dict(status=status().data, masterId=master())
                    check(reset == 21 and out['postState'] == dict(status='preReady', masterId=0), 'RELEASE_FAILED')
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
            out['feedbackSeries'].append(dict(t=clock()-epoch, ageMs=0,
                angles=dict((str(i), msg.angle[i-1]) for i in ids)))

    def interrupt(signum, frame):
        cancelled.set()

    for sig in [signal.SIGINT, signal.SIGTERM] + ([signal.SIGHUP] if hasattr(signal, 'SIGHUP') else []):
        signal.signal(sig, interrupt)
    rospy.init_node('roban_motion_test', anonymous=True, disable_signals=True)
    rospy.on_shutdown(cleanup)
    pub = rospy.Publisher(root+('HeadPosition' if head else 'jointControl'),
                          JointControlPoint if head else JointState, queue_size=1)
    sub = rospy.Subscriber(root+'ServoPositions', ServoPositionAngle, receive, queue_size=1)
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
        first = p['samples'][0]['targets']
        delta = dict((str(i), pre['angles'][i-1]-first[str(i)]) for i in ids)
        check(max(map(abs, delta.values())) <= p['startPoseToleranceDeg'], 'START_POSE')
        # Translate the entire curve to start and finish at the observed cache pose.
        for sample in p['samples']:
            for k, d in delta.items():
                sample['targets'][k] += d
                lo, hi = p['softLimits'][k]
                check(lo <= sample['targets'][k] <= hi, 'LIMIT_EXCEEDED')
        current = status()
        check(current.data == 'preReady' and master() == 0 and
              current.jointQueueSize == 0 and current.poseQueueSize == 0 and
              call('GetHeadQueueSize', srv.SrvString, 'get_head_status').poseQueueSize == 0, 'BUSY')
        with lock:
            guard()
            acquired.set()
            check(jump('setStatus') == 22 and master() == 98, 'ACQUIRE_FAILED')
        epoch = clock()
        streaming.set()
        for n, s in enumerate(p['samples']):
            if n % 25 == 0:
                state = status()
                check(master() == 98 and state.data in ('ready', 'running', 'pause')
                      and state.jointQueueSize < 12, 'CONTROL_LOST')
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


def main():
    parser = argparse.ArgumentParser()
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument('--simulate', action='store_true')
    mode.add_argument('--ros', action='store_true')
    parser.add_argument('--plan')
    parser.add_argument('--fault', default='normal', choices=['normal', 'tracking_lag', 'stuck_joint',
                        'overshoot', 'stale_feedback', 'precondition_busy', 'over_temp'])
    args = parser.parse_args()
    out = dict(preflight={}, targetSeries=[], feedbackSeries=[], feedbackSource=None,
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
