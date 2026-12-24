'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const flow = require('./motion-test-workflow');
const gate = require('../skills/motion-gate');
const runner = require('../skills/motion-run');
const registry = require('../skills/motion-registry');
const safety = require('../skills/safety');
const approval = { mode:'simulate', confirm:true, motionApproved:true, stopPlan:'现场停止 192.0.2.3',
  supportConfirmed:true, operatorPresent:true, workspaceClear:true };
const good = { physicalMotionMatchesPreview:true, directionCorrect:true };
const suspensionChecklist = Object.fromEntries(gate.suspensionKeys.map(k => [k,true]));
const prepare = (testId = 'SJ-21',params) => flow.prepare({},{testId,params});

test('22 joint identities, coverage and all trajectories through standalone Python',async () => {
  const { joints,cases,coverage } = flow.list({});
  assert.equal(cases.length,35);
  assert.equal(new Set(cases.map(c => c.testId)).size,35);
  assert.deepEqual(coverage,{structureCoverage:1,definitionCoverage:1,hardwareApprovedCoverage:0,modeCoverage:0});
  assert.deepEqual(joints.map(j => j.id),Array.from({length:22},(_,i) => i+1));
  for (const j of joints) {
    assert.deepEqual(prepare('SJ-'+String(j.id).padStart(2,'0')).plan.jointIds,[j.id]);
    assert.equal(j.requiresSuspension,j.id <= 12);
    assert.equal(j.mappingStatus,'pending_hardware_check');
    assert.ok(j.skeleton.parent < j.id);
  }
  for (const c of cases) {
    const p = prepare(c.testId), { samples, maxSpeedDegPerSec:speed } = p.plan;
    assert.equal(c.lifecycle,c.requiresSuspension ? 'draft':'simulation_checked');
    assert.deepEqual(samples[0].targets,samples.at(-1).targets);
    assert.equal(p.previewFrames[0].anglesDeg.length,22);
    for (const { id, provisionalSoftLimitsDeg:[lo,hi] } of p.joints) {
      samples.forEach(({targets},i) => {
        assert.ok(lo < targets[id] && targets[id] < hi);
        if (i) assert.ok(Math.abs(targets[id]-samples[i-1].targets[id])*50 <= speed+1e-6);
      });
    }
    const r = await flow.execute({},p,{...approval,suspensionChecklist});
    assert.deepEqual(r.result.errors,[],c.testId);
    assert.equal(flow.observe({},r,good).verdict,'pass',c.testId);
  }
});
test('bounds and Python revalidation even when JS is bypassed',async () => {
  const p = prepare();
  assert.equal(p.trajectoryHash,prepare().trajectoryHash);
  assert.notEqual(p.trajectoryHash,prepare('SJ-21',{amplitudeDeg:3}).trajectoryHash);
  for (const params of [{amplitudeDeg:25},{speedDegPerSec:21},{speedDegPerSec:0},{amplitudeDeg:NaN}])
    assert.throws(() => prepare('SJ-21',params),/LIMIT_EXCEEDED/);
  for (const [q,reason] of [[26,'LIMIT_EXCEEDED'],[2,'SPEED_EXCEEDED']]) {
    p.plan.samples[1].targets[21] = q;
    const out = JSON.parse((await runner.simulate({...p.plan,executionId:'x'})).stdout);
    assert.deepEqual(out.errors,[reason]);
    assert.equal(out.targetSeries.length,0);
    assert.throws(() => gate.run({},{prepared:p,approval}),/PLAN_MISMATCH/);
  }
});
test('safety classification, binding, approval, lifecycle and all seven suspension items',() => {
  for (const name of ['motion-preview','motion-evaluate']) assert.equal(safety.classifyAction(name).level,'L0');
  assert.equal(safety.classifyAction('motion-execute-standard').level,'L3');
  for (const key of Object.keys(approval).slice(1))
    assert.throws(() => gate.run({},{prepared:prepare(),approval:{...approval,[key]:undefined}}),/APPROVAL/);
  const ctx = {remote:{host:'example.invalid'}};
  const prepared = flow.prepare(ctx,{testId:'SJ-04',mode:'remote'});
  const a = {...approval,mode:'remote',trajectoryHash:prepared.trajectoryHash,commissioningApproved:true,suspensionChecklist};
  assert.throws(() => gate.run(ctx,{prepared,approval:a}),/NOT_APPROVED/);
  assert.throws(() => gate.run({},{prepared,approval:a}),/ROBOT_CHANGED/);
  const approved = {...prepared.testCase,lifecycle:'hardware_approved'};
  assert.equal(gate.suspensionKeys.length,7);
  for (const k of gate.suspensionKeys)
    assert.throws(() => gate.checkLifecycle(approved,prepared.params,{...a,suspensionChecklist:{...suspensionChecklist,[k]:false}}),/SUSPENSION/);
  gate.checkLifecycle(approved,prepared.params,a);
  assert.throws(() => gate.checkLifecycle(registry.prepare('SJ-21').testCase,{amplitudeDeg:21,speedDegPerSec:15},a),/NOT_APPROVED/);
});
test('SSH only after commissioning, LF source, payload and release contract',async () => {
  let request;
  const ctx = {remote:{host:'example.invalid'},sshRun:{run:async (_,r) => {
    request = r;
    return {code:0,stdout:JSON.stringify({errors:['BUSY'],feedbackSeries:[],targetSeries:[],stoppedSafely:false})};
  }}};
  const p = flow.prepare(ctx,{testId:'AX-HEAD-TILT',mode:'remote'});
  const a = {...approval,mode:'remote',trajectoryHash:p.trajectoryHash};
  await assert.rejects(flow.execute(ctx,p,a),/NOT_APPROVED/);
  assert.equal(request,undefined);
  const r = await flow.execute(ctx,p,{...a,commissioningApproved:true});
  assert.equal(r.verdict,'aborted');
  assert.equal(request.command,'bash -s');
  assert.ok(!request.input.includes('\r'));
  assert.match(request.input,/jump\('stop'\)[\s\S]*jump\('reset'\)/);
  assert.match(request.input,/rospy.on_shutdown\(cleanup\)/);
  const payload = JSON.parse(Buffer.from(request.input.match(/b64decode\('([^']+)'/)[1],'base64'));
  assert.deepEqual(payload,{...p.plan,executionId:r.executionId});
});
test('four evidence layers and deterministic faults',async () => {
  const r = await flow.execute({},prepare(),approval);
  assert.equal(r.verdict,'inconclusive');
  assert.equal(r.result.feedbackSource,'simulated_kinematics');
  assert.equal(flow.observe({},r,good).triage,'student_software');
  assert.ok(!r.report.includes('192.0.2.3'));
  for (const o of [{physicalMotionMatchesPreview:false},{directionCorrect:false},{visiblePoseOffset:true}]) {
    assert.equal(flow.observe({},r,o).verdict,'abnormal');
    assert.equal(r.triage,'zero_offset_or_mapping');
  }
  assert.equal(flow.observe({},r,{inabilityToHold:true}).triage,'suspected_device');
  for (const fault of ['tracking_lag','stuck_joint','overshoot','stale_feedback','precondition_busy','over_temp']) {
    const record = await flow.execute({},prepare(),{...approval,fault});
    const verdict = fault === 'stale_feedback' ? 'inconclusive' :
      ['precondition_busy','over_temp'].includes(fault) ? 'aborted':'abnormal';
    assert.equal(flow.observe({},record,good).verdict,verdict,fault);
    assert.equal(record.triage,verdict === 'abnormal' ? 'suspected_device':'insufficient_evidence');
  }
});

test('run the SSH Python payload against in-memory ROS services, including failures',() => {
  const {spawnSync} = require('node:child_process');
  const p = {...prepare().plan, executionId:'mock-ros'};
  p.samples = [{t:0,targets:{21:0}},{t:.02,targets:{21:.02}},{t:.04,targets:{21:0}}];
  const script = runner.remoteScript(p).split("<<'ROBAN_EXECUTOR'\n")[1].split('\nROBAN_EXECUTOR')[0];
  const mock = `
import sys, types, signal
from types import SimpleNamespace as Obj
fault = sys.argv[1]
sys.argv = ['motion_executor.py', '--ros']
for name in ['bodyhub','sensor_msgs','bodyhub.msg','sensor_msgs.msg','bodyhub.srv','rospy']:
    sys.modules[name] = types.ModuleType(name)
import rospy, bodyhub
bodyhub.srv = sys.modules['bodyhub.srv']
for name in ['SrvString','SrvTLSstring','SrvServoAllRead','SrvState','SrvPresentTemperature']:
    setattr(bodyhub.srv, name, name)
sys.modules['bodyhub.msg'].ServoPositionAngle = Obj
sys.modules['bodyhub.msg'].JointControlPoint = Obj
sys.modules['sensor_msgs.msg'].JointState = Obj
state = Obj(owner=3 if fault == 'busy' else 0, angles=[0.0]*22)
rospy.init_node = rospy.wait_for_service = rospy.on_shutdown = lambda *a, **kw: None
rospy.is_shutdown = lambda: False

def proxy(path, kind):
    assert path.startswith('/MediumSize/BodyHub/')
    name = path.split('/')[-1]
    def handle(*args):
        if name == 'GetStatus':
            return Obj(data='ready' if state.owner == 98 else 'preReady', jointQueueSize=0, poseQueueSize=0)
        if name == 'GetHeadQueueSize':
            return Obj(poseQueueSize=0)
        if name == 'GetMasterID':
            return Obj(data=state.owner)
        if name == 'PresentTemperature':
            return Obj(presentTemperature=[70 if fault == 'hot' else 30]*22)
        if name == 'GetJointAngle':
            return Obj(getData=state.angles)
        assert name == 'StateJump' and args[0] == 98
        print(args[1],file=sys.stderr)
        state.owner = 0 if args[1] == 'reset' else 98
        return Obj(stateRes=22 if state.owner else 21)
    return handle

def subscribe(path, kind, callback, **kwargs):
    assert path.endswith('/ServoPositions')
    state.callback = callback
    return Obj(get_num_connections=lambda: 1)

def publish(msg):
    assert msg.name == ['21','98'] and state.owner == 98
    if fault == 'publish':
        raise ValueError('PUBLISH_FAILED')
    if fault == 'signal':
        signal.getsignal(signal.SIGTERM)(signal.SIGTERM, None)
    state.angles[20] = msg.position[0]
    state.callback(Obj(angle=state.angles))

rospy.ServiceProxy = proxy
rospy.Subscriber = subscribe
rospy.Publisher = lambda *a, **kw: Obj(get_num_connections=lambda: 1,publish=publish)
exec(compile(sys.stdin.read(), 'motion_executor.py', 'exec'))
`;
  for (const fault of ['ok','busy','hot','publish','signal']) {
    const res = spawnSync(process.platform === 'win32' ? 'python':'python3',['-c',mock,fault],
      {input:script,encoding:'utf8',timeout:8000});
    assert.equal(res.status,0,res.stderr);
    const result = JSON.parse(res.stdout);
    if (['hot','busy'].includes(fault)) {
      assert.equal(res.stderr,'');
      assert.deepEqual(result.errors,[fault === 'hot' ? 'OVER_TEMP':'BUSY']);
    } else {
      assert.deepEqual(res.stderr.trim().split(/\s+/),['setStatus','stop','reset']);
      assert.equal(result.stoppedSafely,true);
      assert.equal(result.postState.masterId,0);
      if (fault === 'ok') {
        assert.deepEqual(result.errors,[]);
        assert.equal(result.feedbackSeries.length,3);
      } else assert.deepEqual(result.errors,[fault === 'signal' ? 'CANCELLED':'PUBLISH_FAILED']);
    }
  }
});
