'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const flow = require('../workflow/motion-test-workflow');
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
  assert.ok(cases.length >= 69);
  assert.equal(new Set(cases.map(c => c.testId)).size,cases.length);
  assert.deepEqual(coverage,{
    structureCoverage:1,
    definitionCoverage:1,
    commissioningCoverage:1,
    hardwareApprovedCoverage:0,
    modeCoverage:0
  });
  assert.deepEqual(joints.map(j => j.id),Array.from({length:22},(_,i) => i+1));
  for (const j of joints) {
    assert.deepEqual(prepare('SJ-'+String(j.id).padStart(2,'0')).plan.jointIds,[j.id]);
    assert.equal(j.requiresSuspension,j.id <= 12);
    assert.equal(j.mappingStatus,'pending_hardware_check');
    assert.ok(j.skeleton.parent < j.id);
  }
  for (const c of cases) {
    const p = prepare(c.testId), { samples, maxSpeedDegPerSec:speed } = p.plan;
    assert.equal(c.lifecycle, c.requiresSuspension && !c.allowCommissioning ? 'draft' : 'simulation_checked');
    assert.deepEqual(samples[0].targets,samples.at(-1).targets);
    assert.equal(p.previewFrames[0].anglesDeg.length,22);
    assert.equal(p.schematicFrames.length,p.previewFrames.length);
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
  for (const params of [{amplitudeDeg:55},{speedDegPerSec:21},{speedDegPerSec:0},{amplitudeDeg:NaN}])
    assert.throws(() => prepare('SJ-21',params),/LIMIT_EXCEEDED/);
  for (const [q,reason] of [[55,'LIMIT_EXCEEDED'],[2,'SPEED_EXCEEDED']]) {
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
if fault == 'imu':
    sys.modules['std_msgs'] = types.ModuleType('std_msgs')
    sys.modules['std_msgs.msg'] = types.ModuleType('std_msgs.msg')
    sys.modules['std_msgs.msg'].Float64MultiArray = Obj
import rospy, bodyhub
bodyhub.srv = sys.modules['bodyhub.srv']
for name in ['SrvString','SrvTLSstring','SrvServoAllRead','SrvState','SrvPresentTemperature']:
    setattr(bodyhub.srv, name, name)
sys.modules['bodyhub.msg'].ServoPositionAngle = Obj
sys.modules['bodyhub.msg'].JointControlPoint = Obj
sys.modules['sensor_msgs.msg'].JointState = Obj
state = Obj(owner=3 if fault == 'busy' else 0, angles=[0.0]*22)
rospy.init_node = rospy.on_shutdown = lambda *a, **kw: None
rospy.is_shutdown = lambda: False
def wait_for_service(path, timeout=None):
    if fault == 'roban2_no_head_srv' and path.endswith('/GetHeadQueueSize'):
        raise RuntimeError('timeout exceeded while waiting for service ' + path)
rospy.wait_for_service = wait_for_service
rospy.get_master = lambda: Obj(getSystemState=lambda: (_ for _ in ()).throw(RuntimeError('master down')) if fault == 'master_error' else (1, '', [[], [], [] if fault == 'roban2_no_head_srv' else [['/MediumSize/BodyHub/GetHeadQueueSize', ['/BodyHubNode']]]]))

def proxy(path, kind):
    assert path.startswith('/MediumSize/BodyHub/')
    name = path.split('/')[-1]
    def handle(*args):
        if name == 'GetStatus':
            return Obj(data='ready' if state.owner == 98 else 'preReady', jointQueueSize=0, poseQueueSize=0)
        if name == 'GetHeadQueueSize':
            if fault == 'master_error':
                raise RuntimeError('RPC_ERROR_HEAD_QUEUE')
            if fault == 'head_queue_busy':
                return Obj(poseQueueSize=2)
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
    if path == '/imu/Torso':
        state.imu = callback
        return Obj(get_num_connections=lambda: 0)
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
    if fault == 'imu':
        state.imu(Obj(data=[0]*6+[2+msg.position[0]*100, -3, 0]))

rospy.ServiceProxy = proxy
rospy.Subscriber = subscribe
rospy.Publisher = lambda *a, **kw: Obj(get_num_connections=lambda: 1,publish=publish)
exec(compile(sys.stdin.read(), 'motion_executor.py', 'exec'))
`;
  for (const fault of ['ok','roban2_no_head_srv','head_queue_busy','master_error','imu','busy','hot','publish','signal']) {
    const res = spawnSync(process.platform === 'win32' ? 'python':'python3',['-c',mock,fault],
      {input:script,encoding:'utf8',timeout:8000});
    assert.equal(res.status,0,res.stderr);
    const result = JSON.parse(res.stdout);
    if (['hot','busy','head_queue_busy','master_error'].includes(fault)) {
      assert.equal(res.stderr,'');
      assert.deepEqual(result.errors,[fault === 'hot' ? 'OVER_TEMP' : (fault === 'master_error' ? 'RPC_ERROR_HEAD_QUEUE' : 'BUSY')]);
    } else {
      assert.deepEqual(res.stderr.trim().split(/\s+/),['setStatus','stop','reset']);
      assert.equal(result.stoppedSafely,true);
      assert.equal(result.postState.masterId,0);
      if (fault === 'ok' || fault === 'imu' || fault === 'roban2_no_head_srv') {
        assert.equal(result.imuSummary.available,fault === 'imu');
        if (fault === 'roban2_no_head_srv') assert.equal(result.preflight.hasHeadQueueService,false);
        if (fault === 'imu') assert.deepEqual(result.imuSummary,{available:true,sampleCount:3,
          baselineRollDeg:2,baselinePitchDeg:-3,maxRollDriftDeg:2,maxPitchDriftDeg:0});
        assert.deepEqual(result.errors,[]);
        assert.equal(result.feedbackSeries.length,3);
      } else assert.deepEqual(result.errors,[fault === 'signal' ? 'CANCELLED':'PUBLISH_FAILED']);
    }
  }
});

test('arm pitch and flexion keep clearance before the separate lateral spread',() => {
  for (const scale of [.25,.5,1]) for (const id of ['CP-ARM-LEFT-FULL','CP-ARMS-FULL']) {
    const p = prepare(id,{scale});
    const q = p.plan.holds.map(h => h.targets);
    assert.equal(q[0][17],45);
    assert.deepEqual(q.slice(1,4).map(t => t[16]),[75*scale,-30*scale,0]);
    assert.equal(q[5][18],15+60*scale);
    assert.equal(q[5][16],30*scale);
    assert.equal(q.at(-3)[17],45-35*scale);
    for (const {targets:t} of p.plan.samples) {
      if (t[16] || t[18] !== 15) assert.equal(t[17],45);
      assert.ok(t[17] >= 10);
      if (id === 'CP-ARMS-FULL') for (const j of [13,14,15]) assert.equal(t[j]+t[j+3],0);
    }
    assert.deepEqual(q.at(-2),p.stagingPoseDeg);
    assert.deepEqual(q.at(-1),p.plan.samples[0].targets);
  }
  const g = prepare('CP-GRIPPERS-SYNC').plan;
  assert.equal(g.maxSpeedDegPerSec,18);
  assert.deepEqual(g.holds.map(h => h.targets[13]),[-25,-25,-25,-25,-25,0]);
  assert.deepEqual(g.holds.map(h => h.targets[16]),[25,25,25,25,25,0]);
  assert.deepEqual(g.holds.map(h => h.targets[19]),[0,-30,0,-30,0,0]);
  assert.deepEqual(g.holds.map(h => h.targets[20]),[0,30,0,30,0,0]);
  assert.ok(g.holds.every(h => Math.abs(h.end-h.start-.5)<1e-9));
  for (const params of [{scale:0},{scale:1.1},{scale:'1'},{amplitudeDeg:2},{other:0}])
    assert.throws(() => prepare('CP-ARMS-FULL',params),/LIMIT|INVALID/);
  assert.throws(() => prepare('SJ-14',{scale:.5}),/INVALID_PARAMS/);
  for (const [id,expected] of [[14,[-45,-70]],[17,[45,70]],[15,[-35,-5,-15]],[18,[35,5,15]],
    [19,[-20,0]],[20,[20,0]]])
    assert.deepEqual(prepare('SJ-'+id).plan.holds.map(h => h.targets[id]),expected);
});

test('standing constraints hold throughout interpolation and holds',() => {
  for (const scale of [.25,.5,1]) {
    const squat = prepare('CP-LEGS-SQUAT-STAND',{scale}).plan;
    for (const {targets:q} of squat.samples) {
      assert.ok(Math.abs(q[3]+q[4]-q[5]) < 1e-10);
      for (const i of [3,4,5]) assert.equal(q[i+6],-q[i]);
    }
    const sway = prepare('CP-LEGS-SWAY-STAND',{scale}).plan;
    assert.equal(sway.maxSpeedDegPerSec,6);
    assert.ok(sway.holds.every(h => Math.abs(h.end-h.start-.6)<1e-9));
    for (const [i,d] of [9,-9,0].entries())
      assert.ok(Math.abs(sway.holds[i].targets[2]+1.81067-d*scale)<1e-9);
    for (const {targets:q} of sway.samples) {
      const deltas = sway.jointIds.map(i => q[i]-sway.samples[0].targets[i]);
      assert.ok(Math.max(...deltas)-Math.min(...deltas) < 1e-10);
    }
  }
});

test('isolation applies at preview and execute, standing approval never exempts suspended cases',async () => {
  const ctx = {remote:{host:'example.invalid'},disabledJointIds:[14]};
  assert.throws(() => flow.prepare(ctx,{testId:'CP-ARMS-FULL',disabledJointIds:[]}),{code:'JOINT_DISABLED',statusCode:409});
  await assert.rejects(flow.execute({},prepare('CP-ARMS-FULL'),{...approval,disabledJointIds:[14]}),/JOINT_DISABLED/);
  for (const testId of ['CP-ARM-LEFT-FULL','CP-HEAD-SWEEP','CP-LEGS-SQUAT-STAND','CP-LEGS-SWAY-STAND']) {
    const prepared = flow.prepare(ctx,{testId,mode:'remote',params:{scale:.5}});
    const a = {...approval,mode:'remote',commissioningApproved:true,trajectoryHash:prepared.trajectoryHash};
    gate.run(ctx,{prepared,approval:a});
    for (const key of ['commissioningApproved','trajectoryHash','supportConfirmed'])
      assert.throws(() => gate.run(ctx,{prepared,approval:{...a,[key]:undefined}}));
  }
  for (const id of ['SJ-04','CP-LEGS-ROLL-SPREAD','CP-LEGS-YAW-STAGED']) {
    const prepared = prepare(id);
    for (const k of gate.suspensionKeys)
      assert.throws(() => gate.run({},{prepared,approval:{...approval,suspensionChecklist:{...suspensionChecklist,[k]:false}}}),/SUSPENSION/);
  }
});

test('symmetry accounts for commanded sway and optional IMU flags standing drift',async () => {
  const r = await flow.execute({},prepare('CP-LEGS-SWAY-STAND'),{...approval,fault:'torso_tilt'});
  assert.equal(r.verdict,'abnormal');
  assert.equal(r.result.startSymmetry.length,2);
  assert.ok(r.evaluation.symmetry.every(pair => pair.startAsymmetryDeg === 0 && pair.maxTrackingResidualDeg < .5));
  Object.assign(r.result.imuSummary,{maxRollDriftDeg:6,maxPitchDriftDeg:8});
  assert.equal(flow.observe({},r,good).verdict,'pass');
  r.result.imuSummary.maxPitchDriftDeg = 9;
  assert.equal(flow.observe({},r,good).verdict,'abnormal');
  r.result.imuSummary.available = false;
  r.result.preflight.angles[1] += 2;
  assert.equal(flow.observe({},r,good).verdict,'pass');
  assert.equal(r.evaluation.symmetry[0].startAsymmetryDeg,2);
});

test('debug bundle aligns all joints, phases and schematic poses without leaking addresses',async t => {
  const fs = require('node:fs'), path = require('node:path');
  const debugDir = fs.mkdtempSync(path.join(require('node:os').tmpdir(),'motion-test-'));
  t.after(() => fs.rmSync(debugDir,{recursive:true,force:true}));
  const p = prepare('CP-ARMS-FULL');
  const hash = registry.hash(p.plan);
  const r = await flow.execute({debugDir},p,{...approval,debug:true});
  assert.equal(registry.hash(p.plan),hash);
  assert.equal(r.debugError,undefined);
  const {jsonPath,csvPath,summaryPath,dir} = r.debugArtifacts;
  assert.equal(path.dirname(dir),debugDir);
  const [json,csv,md] = [jsonPath,csvPath,summaryPath].map(file => {
    const content = fs.readFileSync(file,'utf8');
    assert.ok(!content.includes('192.0.2.3'));
    return content;
  });
  const trace = JSON.parse(json);
  assert.match(trace.startedWallClockIso,/^\d{4}-.*Z$/);
  assert.ok(Math.abs(Date.parse(trace.startedWallClockIso)-trace.startedEpochMs)<1000);
  assert.deepEqual(trace.phaseTimeline,p.phaseTimeline);
  assert.equal(trace.schematicKeyframes.length,p.phaseTimeline.length+2);
  assert.ok(trace.schematicKeyframes.every(f => f.actual.joints.length === 22 && Number.isFinite(f.target.endEffectors[20].z)));
  assert.ok(trace.feedbackSeries.every(f => f.allAngles.length === 22 && Number.isInteger(f.wallMs)));
  const [header,...rows] = csv.trim().split('\n');
  assert.equal(rows.length,trace.feedbackSeries.length);
  assert.deepEqual(header.split(','),['t_sec','wall_ms','phase','label',
    ...['target','actual'].flatMap(k => Array.from({length:22},(_,i) => 'J'+(i+1)+'_'+k)),'max_err_deg']);
  assert.ok(rows.every(row => row.split(',').slice(4).every(x => x && Number.isFinite(Number(x)))));
  for (const {label} of p.phaseTimeline) assert.ok(csv.includes(label) && md.includes(label));
  assert.match(json,/REDACTED_IP/);
  const normal = await flow.execute({debugDir},prepare(),approval);
  if (process.env.ROBAN_MOTION_DEBUG !== '1') {
    assert.equal(normal.debugArtifacts,null);
    assert.ok(!('allAngles' in normal.result.feedbackSeries[0]));
  }
  assert.ok(normal.result.startedEpochMs);
});

test('ssh without logger reaches host validation without opening a connection',async () => {
  await assert.rejects(require('../skills/ssh-run').run({remote:{}},{command:'hostname'}),/ctx\.remote\.host/);
});

test('CSV interpolates issued targets at off-grid feedback times',async t => {
  const fs = require('node:fs'), path = require('node:path');
  const debugDir = fs.mkdtempSync(path.join(require('node:os').tmpdir(),'motion-interpolation-'));
  t.after(() => fs.rmSync(debugDir,{recursive:true,force:true}));
  const p = prepare('SJ-21');
  const actual = registry.list().joints.map(j => j.initPoseDeg);
  actual[20] = 4;
  t.mock.method(runner,'run',async () => ({
    errors:[],stoppedSafely:true,preflight:{},postState:{},
    targetSeries:[{t:0,targets:{21:2}},{t:.02,targets:{21:8}}],
    feedbackSeries:[{t:.01,wallMs:123,angles:{21:4},allAngles:actual}]
  }));
  const r = await flow.execute({debugDir,debug:true},p,approval);
  const row = fs.readFileSync(r.debugArtifacts.csvPath,'utf8').trim().split('\n')[1].split(',');
  assert.equal(Number(row[5]),actual[1]);
  assert.equal(Number(row[24]),5);
  assert.equal(Number(row[46]),4);
  assert.equal(Number(row[48]),1);
});
