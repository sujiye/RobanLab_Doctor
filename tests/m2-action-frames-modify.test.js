'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const codeInspect = require('../skills/code-inspect.js');
const codePatch = require('../skills/code-patch.js');
const codeFixer = require('../skills/code-fixer.js');
const { proposalFromTool, toolSummary } = require('../client/model/proposals.js');
const { createToolExecutor } = require('../client/model/tools.js');

const SHAKE_NORMAL_PY = `#!/usr/bin/env python
# coding=utf-8
from lejulib import *
import rospy

def main():
    node_initial()
    try:
        shake_head_frames = [
            ([0,0,0,0,0,0,0,0,0,0,0,0,0,-61,-18,0,61,18,0,0,0,0],1000,0),
            ([0,0,0,0,0,0,0,0,0,0,0,0,7,-49,-24,7,49,24,0,0,-24,0],400,200),
            ([0,0,0,0,0,0,0,0,0,0,0,0,-7,-49,-24,-7,49,24,0,0,24,0],600,300),
            ([0,0,0,0,0,0,0,0,0,0,0,0,7,-49,-24,7,49,24,0,0,-24,0],600,300),
            ([0,0,0,0,0,0,0,0,0,0,0,0,0,-61,-18,0,61,18,0,0,0,0],500,0)
        ]
        client_action.action(shake_head_frames)
        rospy.signal_shutdown("done")
        rospy.spin()
    except Exception as err:
        serror(err)
`;

const SHAKE_OVERLIMIT_PY = `#!/usr/bin/env python
# coding=utf-8
from lejulib import *
import rospy

def main():
    node_initial()
    shake_head_frames = [
        ([0,0,0,0,0,0,0,0,0,0,0,0,0,-61,-18,0,61,18,0,0,0,0],1000,0),
        ([0,0,0,0,0,0,0,0,0,0,0,0,7,-49,-24,7,49,24,0,0,-90,0],400,200),
        ([0,0,0,0,0,0,0,0,0,0,0,0,-7,-49,-24,-7,49,24,0,0,90,0],600,300),
        ([0,0,0,0,0,0,0,0,0,0,0,0,7,-49,-24,7,49,24,0,0,-90,0],600,300),
        ([0,0,0,0,0,0,0,0,0,0,0,0,0,-61,-18,0,61,18,0,0,0,0],500,0)
    ]
    client_action.action(shake_head_frames)
`;

const NOD_UNSAFE_PY = `#!/usr/bin/env python
# coding=utf-8
from lejulib import *
import rospy

def main():
    node_initial()
    shake_head_frames = [
        ([0,0,0,0,0,0,0,0,0,0,0,0,0,90,0,0,90,0,0,0,0,0],1000,0),
        ([14,0,0,0,0,0,-14,0,0,0,0,0,90,0,0,90,0,0,0,0,0,20],400,200),
        ([0,0,0,0,0,0,0,0,0,0,0,0,0,90,0,0,90,0,0,0,0,-5],600,300),
        ([14,0,0,0,0,0,-14,0,0,0,0,0,0,90,0,0,90,0,0,0,0,20],600,300),
        ([0,0,0,0,0,0,0,0,0,0,0,0,0,90,0,0,90,0,0,0,0,0],500,0)
    ]
    client_action.action(shake_head_frames)
`;

const COMPLIANT_SLOW_PY = `#!/usr/bin/env python
# coding=utf-8

def run_slow():
    frames = [
        ([0,0,0,0,0,0,0,0,0,0,0,0,0,-60,-15,0,60,15,0,0,0,0], 1000, 0),
        ([0,0,0,0,0,0,0,0,0,0,0,0,0,-60,-15,0,60,15,0,0,20,0], 1500, 200),
        ([0,0,0,0,0,0,0,0,0,0,0,0,0,-60,-15,0,60,15,0,0,0,0], 1500, 0)
    ]
    client_action.action(frames)
`;

const DYNAMIC_FRAMES_PY = `#!/usr/bin/env python
def run_dynamic(builder):
    frames = builder()
    client_action.action(frames)
`;

test('M2: 动作帧静态分析准确检出三类真实样本超限/速度/镜像/髋偏航且不误拦合规脚本', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'roban-m2-act-'));
  try {
    const fNormal = path.join(dir, 'shake.py');
    const fOver = path.join(dir, 'shake_over.py');
    const fNod = path.join(dir, 'nod_unsafe.py');
    const fSlow = path.join(dir, 'slow_ok.py');
    const fDyn = path.join(dir, 'dyn.py');
    fs.writeFileSync(fNormal, SHAKE_NORMAL_PY, 'utf8');
    fs.writeFileSync(fOver, SHAKE_OVERLIMIT_PY, 'utf8');
    fs.writeFileSync(fNod, NOD_UNSAFE_PY, 'utf8');
    fs.writeFileSync(fSlow, COMPLIANT_SLOW_PY, 'utf8');
    fs.writeFileSync(fDyn, DYNAMIC_FRAMES_PY, 'utf8');

    const ctx = { codeAllowlist: [dir], recordTelemetry: false, log: () => {} };

    // 1) 摇头正常幅度：0 限位阻塞、0 镜像误报、检出 80°/s 速度提示与 shutdown_before_spin
    const rNormal = await codeInspect.run(ctx, { targetPath: fNormal, mode: 'local', allowedRoots: [dir] });
    assert.equal(rNormal.motionRisk.involvesMotion, true);
    assert.equal(rNormal.actionAnalysis.totalFrames, 5);
    assert.equal(rNormal.actionAnalysis.blockingCount, 0);
    assert.equal(rNormal.actionAnalysis.calls[0].mirrorWarnings, 0, '小幅 J13=7/J16=7 不得误报镜像反号');
    assert.ok(rNormal.actionAnalysis.findings.some((f) => f.ruleId === 'ACTION-SPEED-HIGH' && f.jointId === 21 && f.speedDegPerSec === 80));
    assert.ok(rNormal.actionAnalysis.findings.some((f) => f.ruleId === 'ROS-LIFECYCLE-ORDER'));

    // 2) 摇头超限样本：检出第 2-4 帧 J21 ±90° 阻塞超限与 300°/s 速度告警
    const rOver = await codeInspect.run(ctx, { targetPath: fOver, mode: 'local', allowedRoots: [dir] });
    const j21Limits = rOver.actionAnalysis.findings.filter((f) => f.ruleId === 'ACTION-JOINT-LIMIT' && f.jointId === 21);
    assert.equal(j21Limits.length, 3);
    assert.ok(rOver.actionAnalysis.findings.some((f) => f.ruleId === 'ACTION-SPEED-HIGH' && f.jointId === 21 && f.speedDegPerSec === 300));

    // 3) 点头高危样本：检出 J14=+90°、J13=+90°、J17=+90° 超限，225°/s 速度、镜像同号与站立髋偏航
    const rNod = await codeInspect.run(ctx, { targetPath: fNod, mode: 'local', allowedRoots: [dir] });
    const nodLimits = rNod.actionAnalysis.findings.filter((f) => f.ruleId === 'ACTION-JOINT-LIMIT');
    assert.ok(nodLimits.some((f) => f.jointId === 14 && f.actualDeg === 90));
    assert.ok(nodLimits.some((f) => f.jointId === 13 && f.actualDeg === 90));
    assert.ok(nodLimits.some((f) => f.jointId === 17 && f.actualDeg === 90));
    assert.ok(rNod.actionAnalysis.findings.some((f) => f.ruleId === 'ACTION-SPEED-HIGH' && f.speedDegPerSec === 225));
    assert.ok(rNod.actionAnalysis.findings.some((f) => f.ruleId === 'ACTION-MIRROR-SIGN'));
    assert.ok(rNod.actionAnalysis.findings.some((f) => f.ruleId === 'ACTION-HIP-YAW-STANDING' && f.frame === 2));

    // 4) 完全合规慢速脚本：0 阻塞、0 动作告警
    const rSlow = await codeInspect.run(ctx, { targetPath: fSlow, mode: 'local', allowedRoots: [dir] });
    assert.equal(rSlow.actionAnalysis.blockingCount, 0);
    assert.equal(rSlow.actionAnalysis.warningCount, 0);

    // 5) 动态表达式脚本：仅 info 提示，不误判阻塞
    const rDyn = await codeInspect.run(ctx, { targetPath: fDyn, mode: 'local', allowedRoots: [dir] });
    assert.equal(rDyn.actionAnalysis.blockingCount, 0);
    assert.ok(rDyn.actionAnalysis.findings.some((f) => f.ruleId === 'ACTION-DYNAMIC'));

    // 6) AST 边界：历史赋值重绑定不漏检、def->if 单次调用不重复计数、非法单元素帧/None角度/动态角度负时长均阻断、合法变量时长不误报
    const fEdge = path.join(dir, 'edge_ast.py');
    fs.writeFileSync(fEdge, [
      'def run_edge(get_angles):',
      '    ms = 500',
      '    ok_pose = [0]*22',
      '    bad_angles = [0,0,0,0,0,0,0,0,0,0,0,0,0,90,0,0,60,0,0,0,0,0]',
      '    frames = [(bad_angles, ms, 0)]',
      '    bad_angles = [0,0,0,0,0,0,0,0,0,0,0,0,0,-60,0,0,60,0,0,0,0,0]',
      '    if True:',
      '        client_action.action(frames)',
      '    bad_struct = [([0,0,0,0,0,0,0,0,0,0,0,0,0,-60,0,0,60,0,0,0,0,0],)]',
      '    client_action.action(bad_struct)',
      '    none_ang = [([0,0,0,0,0,0,0,0,0,0,0,0,0,None,0,0,60,0,0,0,0,0], 500, 0)]',
      '    client_action.action(none_ang)',
      '    dyn_neg = [(get_angles(), -100, 0)]',
      '    client_action.action(dyn_neg)'
    ].join('\n'), 'utf8');
    const rEdge = await codeInspect.run(ctx, { targetPath: fEdge, mode: 'local', allowedRoots: [dir] });
    assert.equal(rEdge.actionAnalysis.totalCalls, 4, 'def->if 内嵌套调用不得重复计数');
    assert.ok(rEdge.actionAnalysis.findings.some((f) => f.ruleId === 'ACTION-JOINT-LIMIT' && f.jointId === 14 && f.actualDeg === 90), '重绑定变量不得掩盖历史越界帧');
    assert.ok(rEdge.actionAnalysis.findings.some((f) => f.ruleId === 'ACTION-FRAME-STRUCT'), '缺少时长的单元素帧必须阻断');
    assert.ok(rEdge.actionAnalysis.findings.some((f) => f.ruleId === 'ACTION-NON-FINITE' && f.jointId === 14), '含 None 的角度数组必须阻断');
    assert.ok(rEdge.actionAnalysis.findings.some((f) => f.ruleId === 'ACTION-DURATION' && f.durationMs === -100), '动态角度搭配负时长必须阻断');

    // 7) 合法变量时长 ms = 1200 不得误判为阻塞
    const fVarDur = path.join(dir, 'var_dur.py');
    fs.writeFileSync(fVarDur, [
      'def run_var():',
      '    ms = 1200',
      '    frames = [([0,0,0,0,0,0,0,0,0,0,0,0,0,-60,-15,0,60,15,0,0,10,0], ms, 0)]',
      '    client_action.action(frames)'
    ].join('\n'), 'utf8');
    const rVarDur = await codeInspect.run(ctx, { targetPath: fVarDur, mode: 'local', allowedRoots: [dir] });
    assert.equal(rVarDur.actionAnalysis.blockingCount, 0, '合法变量时长 ms=1200 不得误报阻塞');

    // 8) 独立帧变量、列表别名、下标赋值、act_frames= 关键字参数、两元素帧与空帧列表、函数形参遮蔽、非机器人 .action() 不误拦
    const fAdv = path.join(dir, 'adv_ast.py');
    fs.writeFileSync(fAdv, [
      'def run_adv():',
      '    a = [0,0,0,0,0,0,0,0,0,0,0,0,0,-60,-15,0,60,15,0,0,10,0]',
      '    a[20] = 95',
      '    f1 = (a, 1000, 0)',
      '    frames = [f1]',
      '    alias = frames',
      '    client_action.action(act_frames=alias)',
      '    client_action.action([([0,0,0,0,0,0,0,0,0,0,0,0,0,-60,-15,0,60,15,0,0,10,0], 1000)])',
      '    client_action.action([])'
    ].join('\n'), 'utf8');
    const rAdv = await codeInspect.run(ctx, { targetPath: fAdv, mode: 'local', allowedRoots: [dir] });
    assert.ok(rAdv.actionAnalysis.findings.some((f) => f.ruleId === 'ACTION-JOINT-LIMIT' && f.jointId === 21 && f.actualDeg === 95), '独立帧变量+别名+下标赋值+act_frames= 必须检出 J21=95 越界');
    assert.equal(rAdv.actionAnalysis.findings.filter((f) => f.ruleId === 'ACTION-FRAME-STRUCT').length, 2, '两元素帧与空帧列表均必须按 bezier.py 规则阻断');

    const fSafeOther = path.join(dir, 'safe_other.py');
    fs.writeFileSync(fSafeOther, [
      'frames = [([0,0,0,0,0,0,0,0,0,0,0,0,0,90,0,0,90,0,0,0,0,0], 1000, 0)]',
      'def helper(frames, other):',
      '    other.action([1, 2])',
      '    client_action.action(frames)',
      'def posonly_helper(frames, /):',
      '    client_action.action(frames)'
    ].join('\n'), 'utf8');
    const rSafeOther = await codeInspect.run(ctx, { targetPath: fSafeOther, mode: 'local', allowedRoots: [dir] });
    assert.equal(rSafeOther.actionAnalysis.totalCalls, 2, '非机器人 other.action() 不得识别为机器人动作');
    assert.equal(rSafeOther.actionAnalysis.blockingCount, 0, '普通形参与 posonly 形参均必须遮蔽外层同名变量');

    // 9) Python 共享引用语义（b = a; b[20] = 95 / frames = [(a,1000,0)]; a[20] = 95）、两元素帧变量、frames=[] 后 append
    const fRef = path.join(dir, 'ref_alias.py');
    fs.writeFileSync(fRef, [
      'def run_ref():',
      '    a1 = [0,0,0,0,0,0,0,0,0,0,0,0,0,-60,-15,0,60,15,0,0,10,0]',
      '    b1 = a1',
      '    b1[20] = 95',
      '    client_action.action([(a1, 1000, 0)])',
      '    a2 = [0,0,0,0,0,0,0,0,0,0,0,0,0,-60,-15,0,60,15,0,0,10,0]',
      '    fr2 = [(a2, 1000, 0)]',
      '    a2[20] = 95',
      '    client_action.action(act_frames=fr2)',
      '    a3 = [0,0,0,0,0,0,0,0,0,0,0,0,0,-60,-15,0,60,15,0,0,10,0]',
      '    bad_f = (a3, 1000)',
      '    client_action.action([bad_f])',
      '    ok_frames = []',
      '    ok_frames.append((a3, 1000, 0))',
      '    client_action.action(ok_frames)'
    ].join('\n'), 'utf8');
    const rRef = await codeInspect.run(ctx, { targetPath: fRef, mode: 'local', allowedRoots: [dir] });
    assert.equal(rRef.actionAnalysis.findings.filter((f) => f.ruleId === 'ACTION-JOINT-LIMIT' && f.jointId === 21 && f.actualDeg === 95).length, 2, '列表别名与帧内列表共享引用原地修改均必须检出越界');
    assert.equal(rRef.actionAnalysis.findings.filter((f) => f.ruleId === 'ACTION-FRAME-STRUCT').length, 1, '两元素帧变量必须阻断，而 [] 后 append 合法三元组不得误判为空列表');

    // 10) 未调用函数原地修改不得污染外层、混合帧列表 [(a,1000,0), f]、形参构造两元帧、a.clear()/a.append(0)
    const fR3 = path.join(dir, 'round3_edge.py');
    fs.writeFileSync(fR3, [
      'a = [0,0,0,0,0,0,0,0,0,0,0,0,0,-60,-15,0,60,15,0,0,10,0]',
      'a[20] = 95',
      'def reset():',
      '    a[20] = 0',
      'f = (a, 1000, 0)',
      'mixed_frames = [(a, 1000, 0), f]',
      'client_action.action(mixed_frames)',
      'def with_param(p):',
      '    bad_p = (p, 1000)',
      '    client_action.action([bad_p])',
      'def with_len_mutations():',
      '    c1 = [0,0,0,0,0,0,0,0,0,0,0,0,0,-60,-15,0,60,15,0,0,10,0]',
      '    c1.clear()',
      '    client_action.action([(c1, 1000, 0)])',
      '    c2 = [0,0,0,0,0,0,0,0,0,0,0,0,0,-60,-15,0,60,15,0,0,10,0]',
      '    c2.append(0)',
      '    client_action.action([(c2, 1000, 0)])'
    ].join('\n'), 'utf8');
    const rR3 = await codeInspect.run(ctx, { targetPath: fR3, mode: 'local', allowedRoots: [dir] });
    assert.equal(rR3.actionAnalysis.findings.filter((f) => f.ruleId === 'ACTION-JOINT-LIMIT' && f.jointId === 21 && f.actualDeg === 95).length, 2, '未调用函数内修改不得清除外层越界，混合帧列表两帧均须检出 J21=95');
    assert.equal(rR3.actionAnalysis.findings.filter((f) => f.ruleId === 'ACTION-FRAME-STRUCT').length, 1, '函数形参构造的两元素帧必须报 ACTION-FRAME-STRUCT');
    assert.equal(rR3.actionAnalysis.findings.filter((f) => f.ruleId === 'ACTION-FRAME-LEN').length, 2, 'a.clear() 与 a.append(0) 变更角度长度后必须报 ACTION-FRAME-LEN');

    // Web controller: openCodeRepair 切换机器人时立即清空旧备份，防止查询失败残留旧机记录
    const webCtrlSrc = fs.readFileSync(path.join(__dirname, '..', 'client', 'public', 'js', 'controllers', 'code-repair.js'), 'utf8');
    assert.match(webCtrlSrc, /cr\.backups\s*=\s*\[\]/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('M2: 补丁预检拦截新增动作帧越界，放行消除超限的安全修复与按需求修改', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'roban-m2-patch-'));
  try {
    const file = path.join(dir, 'slow_ok.py');
    fs.writeFileSync(file, COMPLIANT_SLOW_PY, 'utf8');
    const origHash = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
    const ctx = { codeAllowlist: [dir], recordTelemetry: false, log: () => {} };

    // 尝试把合规脚本改成 J21=95°（越界）→ preview 阻断且 apply 抛 UNSAFE_ACTION_PATCH
    const badPrev = await codePatch.run(ctx, {
      operation: 'preview',
      targetPath: file,
      mode: 'local',
      allowedRoots: [dir],
      edits: [{ oldText: '0,0,20,0], 1500, 200)', newText: '0,0,95,0], 1500, 200)' }],
      reason: '测试越界拦截'
    });
    assert.equal(badPrev.status, 'blocked_motion_limit');
    assert.equal(badPrev.canApply, false);
    assert.ok(badPrev.newActionBlocking.length > 0);

    // 复制已有越界调用时，多重集计数必须检出新增越界副本（防止 Set 绕过）
    const fDup = path.join(dir, 'dup_over.py');
    fs.writeFileSync(fDup, SHAKE_OVERLIMIT_PY, 'utf8');
    const dupPrev = await codePatch.run(ctx, {
      operation: 'preview',
      targetPath: fDup,
      mode: 'local',
      allowedRoots: [dir],
      edits: [{
        oldText: '    client_action.action(shake_head_frames)',
        newText: '    client_action.action(shake_head_frames)\n    client_action.action(shake_head_frames)'
      }],
      reason: '复制越界调用'
    });
    assert.equal(dupPrev.status, 'blocked_motion_limit', '复制已有越界调用必须被多重集差分拦住');
    assert.equal(dupPrev.canApply, false);
    assert.equal(dupPrev.newActionBlocking.length, 3);

    // 复制已有禁止调用（reboot）同样必须被多重集差分拦住
    const fForbid = path.join(dir, 'dup_forbid.py');
    fs.writeFileSync(fForbid, 'import os\nos.system("reboot")\n', 'utf8');
    const dupForbid = await codePatch.run(ctx, {
      operation: 'preview',
      targetPath: fForbid,
      mode: 'local',
      allowedRoots: [dir],
      edits: [{
        oldText: 'os.system("reboot")',
        newText: 'os.system("reboot")\nos.system("reboot")'
      }],
      reason: '复制禁止调用'
    });
    assert.equal(dupForbid.status, 'blocked_forbidden', '复制已有禁止调用必须被阻断');
    assert.equal(dupForbid.canApply, false);
    await assert.rejects(
      () => codePatch.run(ctx, {
        operation: 'apply',
        targetPath: file,
        mode: 'local',
        allowedRoots: [dir],
        expectedBaseHash: origHash,
        confirm: true,
        edits: [{ oldText: '0,0,20,0], 1500, 200)', newText: '0,0,95,0], 1500, 200)' }],
        reason: '测试越界拦截'
      }),
      (err) => err && err.code === 'UNSAFE_ACTION_PATCH'
    );

    // taskMode='modify'：无需先报错诊断即可按自然语言生成补丁、确认写入并完整回滚
    await assert.rejects(
      () => codeFixer.run(ctx, {
        targetPath: file, mode: 'local', allowedRoots: [dir],
        taskMode: 'modify', instruction: '   ',
        llmClient: async () => ({ content: [] })
      }),
      (err) => err && err.code === 'INSTRUCTION_REQUIRED'
    );

    const modOut = await codeFixer.run(ctx, {
      targetPath: file,
      mode: 'local',
      allowedRoots: [dir],
      taskMode: 'modify',
      instruction: '将摇头动作重复两次并在结束时打印日志',
      llmClient: async () => ({
        content: [{
          type: 'tool_use',
          id: 'tu-1',
          name: 'preview_code_patch',
          input: {
            reason: '重复执行动作两次并输出完成日志',
            edits: [{
              oldText: '    client_action.action(frames)',
              newText: '    for _ in range(2):\n        client_action.action(frames)\n    print("shake done")'
            }]
          }
        }]
      })
    });
    assert.equal(modOut.ok, true);
    assert.equal(modOut.taskMode, 'modify');
    assert.equal(modOut.proposedPatch.preview.canApply, true);

    // 应用并回滚，确认回滚后哈希与原文件完全一致
    const applied = await codePatch.run(ctx, {
      operation: 'apply',
      targetPath: file,
      mode: 'local',
      allowedRoots: [dir],
      expectedBaseHash: origHash,
      confirm: true,
      edits: modOut.proposedPatch.edits,
      reason: modOut.proposedPatch.reason
    });
    assert.equal(applied.verificationStatus, 'partial_motion_unverified');
    assert.match(fs.readFileSync(file, 'utf8'), /range\(2\)/);

    const rolled = await codePatch.run(ctx, {
      operation: 'rollback',
      targetPath: file,
      mode: 'local',
      allowedRoots: [dir],
      backupPath: applied.backupPath,
      confirm: true
    });
    assert.equal(rolled.restoredHash, origHash);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('M2: /api/code/generate-fix 支持 taskMode=modify 无需先诊断，且模型工具契约透传 taskMode/instruction/robot', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'roban-m2-http-'));
  const file = path.join(dir, 'clean.py');
  fs.writeFileSync(file, COMPLIANT_SLOW_PY, 'utf8');
  const prevRoots = process.env.ROBAN_LOCAL_CODE_ROOTS;
  const prevNoReport = process.env.CLIENT_CODE_NO_REPORT;
  process.env.ROBAN_LOCAL_CODE_ROOTS = dir;
  process.env.CLIENT_CODE_NO_REPORT = '1';

  // 模型动作卡与工具执行契约校验
  const prop = proposalFromTool({
    action: 'code_repair',
    reason: '按需求重复动作',
    targetPath: file,
    planId: 'plan-m2-1',
    taskMode: 'modify',
    instruction: '重复两次',
    mode: 'local',
    robot: 'robot-2',
    edits: [{ oldText: 'a', newText: 'b' }]
  });
  assert.equal(prop.params.planId, 'plan-m2-1');
  assert.equal(prop.params.taskMode, 'modify');
  assert.equal(prop.params.instruction, '重复两次');
  assert.equal(prop.params.mode, 'local');
  assert.equal(prop.params.robot, 'robot-2');
  assert.equal(toolSummary('modify_student_code', { fix: { canApply: true } }), '已按需求生成补丁草案');

  let calledArgs = null;
  const execTool = createToolExecutor(
    { modifyCode: async (a) => { calledArgs = a; return { ok: true, fix: { canApply: true } }; } },
    () => ({ sha256: 'abc' }),
    (x) => x
  );
  // 红旗症状（冒烟）下，remote / auto 模式的 modify_student_code 必须被直接拦截
  await assert.rejects(
    () => execTool('modify_student_code', {
      targetPath: file, instruction: '打印日志', mode: 'remote'
    }, 's-1', { userText: '机器人冒烟了，帮我改代码' }),
    (err) => err && err.code === 'RED_FLAG_BLOCKED'
  );
  assert.equal(calledArgs, null);
  await assert.rejects(
    () => execTool('modify_student_code', {
      targetPath: file, instruction: '打印日志', mode: 'auto'
    }, 's-1', { userText: '闻到焦味了，帮我改代码' }),
    (err) => err && err.code === 'RED_FLAG_BLOCKED'
  );
  assert.equal(calledArgs, null);

  await execTool('modify_student_code', {
    targetPath: file, instruction: '打印日志', mode: 'local', robot: 'robot-2'
  }, 's-1');
  assert.equal(calledArgs.instruction, '打印日志');
  assert.equal(calledArgs.robot, 'robot-2');

  // HTTP 路由校验：taskMode=modify 缺 instruction 返回 400；非法 taskMode 返回 400；完整 generate-fix(modify) -> apply -> rollback 闭环
  const http = require('node:http');
  const mockLlm = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        id: 'msg-mock-1',
        type: 'message',
        role: 'assistant',
        content: [{
          type: 'tool_use',
          id: 'tu-m2-1',
          name: 'preview_code_patch',
          input: {
            reason: '按需求在动作后输出完成日志',
            edits: [{
              oldText: '    client_action.action(frames)',
              newText: '    client_action.action(frames)\n    print("action finished")'
            }]
          }
        }],
        usage: { input_tokens: 100, output_tokens: 50 }
      }));
    });
  });
  await new Promise((r) => mockLlm.listen(0, '127.0.0.1', r));
  const mockLlmUrl = `http://127.0.0.1:${mockLlm.address().port}`;

  const { startServer, stopServer } = require('../client/server.js');
  const { modelService } = require('../client/server/agent/service.js');
  const prevCreds = modelService.hasKey() ? modelService.getRuntimeCredentials() : null;
  const origHash = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  const srv = await startServer({ port: 0, host: '127.0.0.1', quiet: true });
  try {
    modelService.configure({ apiKey: 'sk-test-fictional-m2-only', baseUrl: mockLlmUrl, model: 'deepseek-chat' });
    const post = async (p, body) => {
      const r = await fetch(srv.url + p, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
      return { status: r.status, json: await r.json() };
    };
    const sid = (await post('/api/sessions', { title: 'm2-http' })).json.session.id;

    const emptyInst = await post('/api/code/generate-fix', {
      sessionId: sid, targetPath: file, mode: 'local', taskMode: 'modify', instruction: '  '
    });
    assert.equal(emptyInst.status, 400);
    assert.equal(emptyInst.json.code, 'INSTRUCTION_REQUIRED');

    const badMode = await post('/api/code/generate-fix', {
      sessionId: sid, targetPath: file, mode: 'local', taskMode: 'rewrite'
    });
    assert.equal(badMode.status, 400);
    assert.equal(badMode.json.code, 'INVALID_TASK_MODE');

    // 正常脚本无需先诊断，直接通过 taskMode=modify 生成受控补丁计划
    const gen = await post('/api/code/generate-fix', {
      sessionId: sid,
      targetPath: file,
      mode: 'local',
      taskMode: 'modify',
      instruction: '在动作执行完后打印完成日志',
      protocol: 'anthropic'
    });
    assert.equal(gen.status, 200, JSON.stringify(gen.json));
    assert.equal(gen.json.taskMode, 'modify');
    assert.ok(gen.json.planId);
    assert.equal(fs.readFileSync(file, 'utf8'), COMPLIANT_SLOW_PY, '未确认前不得写入文件');

    // 确认应用并复检，然后回滚恢复原哈希
    const applied = await post('/api/code/apply', {
      sessionId: sid,
      planId: gen.json.planId,
      confirm: true
    });
    assert.equal(applied.status, 200, JSON.stringify(applied.json));
    assert.match(fs.readFileSync(file, 'utf8'), /action finished/);

    const rolled = await post('/api/code/rollback', {
      sessionId: sid,
      mode: 'local',
      targetPath: file,
      backupPath: applied.json.backup.backupPath,
      confirm: true
    });
    assert.equal(rolled.status, 200, JSON.stringify(rolled.json));
    assert.equal(rolled.json.rollback.restoredHash, origHash);
  } finally {
    if (prevCreds && prevCreds.apiKey) modelService.configure(prevCreds);
    else modelService.clearKey();
    await stopServer();
    await new Promise((r) => mockLlm.close(r));
    if (prevRoots === undefined) delete process.env.ROBAN_LOCAL_CODE_ROOTS;
    else process.env.ROBAN_LOCAL_CODE_ROOTS = prevRoots;
    if (prevNoReport === undefined) delete process.env.CLIENT_CODE_NO_REPORT;
    else process.env.CLIENT_CODE_NO_REPORT = prevNoReport;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
