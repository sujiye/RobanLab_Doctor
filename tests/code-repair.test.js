'use strict';
/**
 * 学生实验代码诊断与受控修复后端测试（零 npm 依赖，node:test）。
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const codeCommon = require('../skills/code-common.js');
const codeInspect = require('../skills/code-inspect.js');
const codePatch = require('../skills/code-patch.js');
const codeAgent = require('../skills/code-agent.js');
const workflow = require('../workflow/code-repair-workflow.js');
const safety = require('../skills/safety.js');

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'roban-code-repair-test-'));
}

function makeLocalCtx(allowedRoots) {
  const logs = [];
  return {
    log: (msg) => logs.push(msg),
    fs,
    remote: {},
    codeAllowlist: allowedRoots,
    _logs: logs
  };
}

test('安全路径与敏感路径阻断：拒绝路径穿越与敏感文件，但取消目录白名单限制', () => {
  const dir = makeTempDir();
  try {
    assert.throws(
      () => codeCommon.validateTargetPath(`${dir}/../secret.py`, { mode: 'local', allowedRoots: [dir] }),
      (err) => err.code === 'PATH_TRAVERSAL'
    );
    // 白名单外本地路径现在允许检查/预览（allowedRoots 不再拦截）
    const outsideLocal = path.join(dir, '..', 'secret.py');
    const okLocalOutside = codeCommon.validateTargetPath(outsideLocal, { mode: 'local', purpose: 'patch', allowedRoots: [dir] });
    assert.equal(okLocalOutside.normalized, path.resolve(outsideLocal));
    assert.throws(
      () => codeCommon.validateTargetPath(path.join(dir, 'offset.yaml'), { mode: 'local', purpose: 'patch', allowedRoots: [dir] }),
      (err) => err.code === 'FORBIDDEN_PATH'
    );
    assert.throws(
      () => codeCommon.validateTargetPath(path.join(dir, '.env'), { mode: 'local', purpose: 'inspect', allowedRoots: [dir] }),
      (err) => err.code === 'FORBIDDEN_PATH'
    );
    assert.throws(
      () => codeCommon.validateTargetPath('/home/lemon/catkin_ws/src/bodyhub_new/scripts/demo.py', { mode: 'remote', purpose: 'patch' }),
      (err) => err.code === 'FORBIDDEN_PATH'
    );
    assert.throws(
      () => codeCommon.validateTargetPath('/etc/passwd', { mode: 'remote', purpose: 'inspect' }),
      (err) => err.code === 'FORBIDDEN_PATH'
    );
    // 白名单外远端路径允许检查/修复
    const okRemoteOutside = codeCommon.validateTargetPath('/home/lemon/other_dir/demo.py', { mode: 'remote', purpose: 'patch' });
    assert.equal(okRemoteOutside.normalized, '/home/lemon/other_dir/demo.py');
    const okRemote = codeCommon.validateTargetPath('~/student_ws/vision_demo.py', { mode: 'remote', purpose: 'patch', user: 'lemon' });
    assert.equal(okRemote.normalized, '/home/lemon/student_ws/vision_demo.py');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('取消目录白名单：白名单外路径可完整 inspect / preview / apply / rollback', async () => {
  const dir = makeTempDir();
  const other = makeTempDir();
  try {
    const file = path.join(dir, 'outside.py');
    fs.writeFileSync(file, 'x = 1\n', 'utf8');
    const ctx = makeLocalCtx([other]);
    const insp = await codeInspect.run(ctx, { targetPath: file, mode: 'local', allowedRoots: [other] });
    assert.equal(insp.targetPath, path.resolve(file));
    const preview = await codePatch.run(ctx, {
      operation: 'preview', targetPath: file, mode: 'local', allowedRoots: [other],
      edits: [{ oldText: 'x = 1', newText: 'x = 2' }], reason: '白名单外路径测试'
    });
    assert.equal(preview.canApply, true);
    const applied = await codePatch.run(ctx, {
      operation: 'apply', targetPath: file, mode: 'local', allowedRoots: [other],
      edits: [{ oldText: 'x = 1', newText: 'x = 2' }], expectedBaseHash: preview.baseHash,
      confirm: true, reason: '白名单外路径测试'
    });
    assert.equal(fs.readFileSync(file, 'utf8'), 'x = 2\n');
    await codePatch.run(ctx, {
      operation: 'rollback', targetPath: file, mode: 'local', allowedRoots: [other],
      backupPath: applied.backupPath, confirm: true
    });
    assert.equal(fs.readFileSync(file, 'utf8'), 'x = 1\n');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(other, { recursive: true, force: true });
  }
});

test('code-inspect：捕获 Python 语法错误且绝不执行脚本顶层副作用代码', async () => {
  const dir = makeTempDir();
  try {
    const marker = path.join(dir, 'should_not_exist.txt');
    const scriptPath = path.join(dir, 'broken_syntax.py');
    fs.writeFileSync(scriptPath, [
      `open(${JSON.stringify(marker)}, "w").write("pwned")`,
      'def run_vision():',
      '    if True',
      '        print("missing colon")'
    ].join('\n'), 'utf8');

    const ctx = makeLocalCtx([dir]);
    const res = await codeInspect.run(ctx, { targetPath: scriptPath, mode: 'local', allowedRoots: [dir] });

    assert.equal(res.ok, true);
    assert.equal(res.syntax.ok, false);
    assert.equal(res.syntax.line, 3);
    assert.equal(res.summary.status, 'FAIL');
    assert.ok(res.findings.some((f) => f.id === 'syntax_error' && f.severity === 'blocking'));
    // 顶层代码绝不能被执行
    assert.equal(fs.existsSync(marker), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('code-inspect：识别 ROS 话题拼写错误、缺失依赖、运动风险与 Traceback 关联', async () => {
  const dir = makeTempDir();
  try {
    const scriptPath = path.join(dir, 'vision_arm.py');
    fs.writeFileSync(scriptPath, [
      'import os',
      'import nonexistent_roban_pkg_xyz',
      'TOPIC = "/chin_cam/image"',
      'CTRL = "/MediumSize/BodyHub/jointControl"',
      'def main():',
      '    print(TOPIC, CTRL)'
    ].join('\n'), 'utf8');

    const trace = [
      'Traceback (most recent call last):',
      `  File "${scriptPath}", line 2, in <module>`,
      '    import nonexistent_roban_pkg_xyz',
      "ModuleNotFoundError: No module named 'nonexistent_roban_pkg_xyz'"
    ].join('\n');

    const ctx = makeLocalCtx([dir]);
    const res = await codeInspect.run(ctx, {
      targetPath: scriptPath,
      mode: 'local',
      allowedRoots: [dir],
      errorText: trace
    });

    assert.equal(res.syntax.ok, true);
    assert.equal(res.motionRisk.involvesMotion, true);
    const typo = res.rosRefs.find((r) => r.name === '/chin_cam/image');
    assert.ok(typo);
    assert.equal(typo.status, 'suspected_typo');
    assert.equal(typo.suggestion, '/chin_camera/image');
    assert.ok(res.findings.some((f) => f.id === 'missing_import_nonexistent_roban_pkg_xyz'));
    assert.ok(res.findings.some((f) => f.ruleId === 'ROS-03' && f.expected === '/chin_camera/image'));
    assert.ok(res.findings.some((f) => f.id === 'script_involves_motion'));
    assert.equal(res.traceback.errorType, 'ModuleNotFoundError');
    assert.equal(res.traceback.frames[0].matchesTarget, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('code-patch：完整闭环（preview → 门禁校验 → apply 备份写入与复测 → rollback 还原）', async () => {
  const dir = makeTempDir();
  const reportDir = path.join(dir, 'reports');
  try {
    const scriptPath = path.join(dir, 'chin_sub.py');
    const original = [
      'import json',
      'TOPIC = "/chin_cam/image"',
      'def show():',
      '    return TOPIC',
      ''
    ].join('\n');
    fs.writeFileSync(scriptPath, original, 'utf8');

    const ctx = makeLocalCtx([dir]);
    const inspect1 = await workflow.runInspect(ctx, { targetPath: scriptPath, mode: 'local', allowedRoots: [dir] });
    const baseHash = inspect1.inspection.baseHash;
    assert.equal(inspect1.inspection.summary.status, 'FAIL');

    // 1. preview 生成 Unified Diff 且不写文件
    const edits = [{ oldText: 'TOPIC = "/chin_cam/image"', newText: 'TOPIC = "/chin_camera/image"' }];
    const previewOut = await workflow.runPreview(ctx, {
      targetPath: scriptPath,
      mode: 'local',
      allowedRoots: [dir],
      edits,
      reason: '修复下巴相机话题拼写错误（192.0.2.10）'
    });
    assert.equal(previewOut.preview.status, 'ready');
    assert.equal(previewOut.preview.canApply, true);
    assert.match(previewOut.preview.diff.unified, /-TOPIC = "\/chin_cam\/image"/);
    assert.match(previewOut.preview.diff.unified, /\+TOPIC = "\/chin_camera\/image"/);
    assert.equal(fs.readFileSync(scriptPath, 'utf8'), original);

    // 2. 未 confirm 时拒绝 apply
    await assert.rejects(
      () => workflow.runApply(ctx, {
        targetPath: scriptPath,
        mode: 'local',
        allowedRoots: [dir],
        expectedBaseHash: baseHash,
        edits,
        confirm: false,
        reportDir
      }),
      (err) => err.code === 'CONFIRM_REQUIRED'
    );

    // 3. baseHash 不匹配时拒绝 apply
    await assert.rejects(
      () => workflow.runApply(ctx, {
        targetPath: scriptPath,
        mode: 'local',
        allowedRoots: [dir],
        expectedBaseHash: 'deadbeef',
        edits,
        confirm: true,
        reportDir
      }),
      (err) => err.code === 'HASH_MISMATCH'
    );

    // 4. 正常 apply：生成备份、原子写入、静态复测通过、审计报告 IP 脱敏
    const applyOut = await workflow.runApply(ctx, {
      targetPath: scriptPath,
      mode: 'local',
      allowedRoots: [dir],
      expectedBaseHash: baseHash,
      edits,
      reason: '修复下巴相机话题拼写错误（来源 192.0.2.10）',
      confirm: true,
      reportDir
    });
    assert.equal(applyOut.apply.status, 'applied');
    assert.equal(applyOut.apply.verificationStatus, 'static_verified');
    assert.equal(applyOut.apply.delta.beforeBlockingCount, 1);
    assert.equal(applyOut.apply.delta.afterBlockingCount, 0);
    assert.equal(fs.existsSync(applyOut.apply.backupPath), true);
    assert.match(fs.readFileSync(scriptPath, 'utf8'), /\/chin_camera\/image/);
    assert.ok(applyOut.reportPath && fs.existsSync(applyOut.reportPath));
    const reportMd = fs.readFileSync(applyOut.reportPath, 'utf8');
    assert.equal(safety.hasIp(reportMd), false);
    assert.match(reportMd, /\[REDACTED_IP\]/);

    // 5. 非法备份路径被拒绝
    await assert.rejects(
      () => workflow.runRollback(ctx, {
        targetPath: scriptPath,
        backupPath: path.join(dir, 'other.bak'),
        mode: 'local',
        allowedRoots: [dir],
        confirm: true,
        reportDir: null
      }),
      (err) => err.code === 'INVALID_BACKUP_PATH'
    );

    // 6. 合法 rollback 精确还原内容与哈希
    const rbOut = await workflow.runRollback(ctx, {
      targetPath: scriptPath,
      backupPath: applyOut.apply.backupPath,
      mode: 'local',
      allowedRoots: [dir],
      confirm: true,
      reportDir: null
    });
    assert.equal(rbOut.rollback.status, 'rolled_back');
    assert.equal(rbOut.rollback.restoredHash, baseHash);
    assert.equal(fs.readFileSync(scriptPath, 'utf8'), original);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('code-patch：阻止写入语法错误补丁与高危禁止调用，含运动脚本标记为 partial_motion_unverified', async () => {
  const dir = makeTempDir();
  try {
    const scriptPath = path.join(dir, 'arm_move.py');
    const original = [
      'import math',
      'CTRL_TOPIC = "/MediumSize/BodyHub/jointControl"',
      'def step():',
      '    return CTRL_TOPIC',
      ''
    ].join('\n');
    fs.writeFileSync(scriptPath, original, 'utf8');

    const ctx = makeLocalCtx([dir]);
    const baseHash = codeCommon.sha256(original);

    // 语法错误补丁：preview 标 blocked_syntax，apply 被拒绝
    const badSyntaxEdit = [{ oldText: 'def step():', newText: 'def step(' }];
    const preBad = await codePatch.run(ctx, {
      operation: 'preview',
      targetPath: scriptPath,
      mode: 'local',
      allowedRoots: [dir],
      edits: badSyntaxEdit
    });
    assert.equal(preBad.status, 'blocked_syntax');
    assert.equal(preBad.canApply, false);

    await assert.rejects(
      () => codePatch.run(ctx, {
        operation: 'apply',
        targetPath: scriptPath,
        mode: 'local',
        allowedRoots: [dir],
        expectedBaseHash: baseHash,
        edits: badSyntaxEdit,
        confirm: true
      }),
      (err) => err.code === 'SYNTAX_INVALID_PATCH'
    );

    // 新增禁止调用（关节卸力 Torque_Enable = 0）被阻断
    const forbiddenEdit = [{ oldText: 'return CTRL_TOPIC', newText: 'Torque_Enable = 0\n    return CTRL_TOPIC' }];
    await assert.rejects(
      () => codePatch.run(ctx, {
        operation: 'apply',
        targetPath: scriptPath,
        mode: 'local',
        allowedRoots: [dir],
        expectedBaseHash: baseHash,
        edits: forbiddenEdit,
        confirm: true
      }),
      (err) => err.code === 'FORBIDDEN_PATCH'
    );

    // 合法改动但脚本本身涉及运动：复测状态必须为 partial_motion_unverified
    const okEdit = [{ oldText: 'return CTRL_TOPIC', newText: 'return CTRL_TOPIC.strip()' }];
    const applied = await codePatch.run(ctx, {
      operation: 'apply',
      targetPath: scriptPath,
      mode: 'local',
      allowedRoots: [dir],
      expectedBaseHash: baseHash,
      edits: okEdit,
      confirm: true
    });
    assert.equal(applied.verificationStatus, 'partial_motion_unverified');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('远端 SSH 模式（mock）：校验 LF 脚本文本传输与远端 JSON 协议解析', async () => {
  const remoteFile = '/home/lemon/student_ws/demo.py';
  const original = 'import math\nTOPIC = "/chin_cam/image"\n';
  const updated = 'import math\nTOPIC = "/chin_camera/image"\n';
  const calls = [];
  let remoteContent = original;

  const mockSshRun = {
    async run(ctx, { command, input }) {
      calls.push({ command, input });
      assert.equal(command, 'bash -s');
      assert.doesNotMatch(String(input || ''), /\r/);
      if (input.includes('NEW_CONTENT_B64=')) {
        remoteContent = updated;
        return {
          code: 0,
          stdout: JSON.stringify({
            ok: true,
            backupPath: '/home/lemon/student_ws/.roban-doctor-backups/demo.py.2026-12-16T00-00-00.12345678.bak',
            newHash: codeCommon.sha256(remoteContent)
          }),
          stderr: ''
        };
      }
      if (input.includes('SRC_B64=')) {
        return {
          code: 0,
          stdout: JSON.stringify({
            available: true,
            syntax: { ok: true, errorType: null, line: null, offset: null, message: null, text: null },
            imports: []
          }),
          stderr: ''
        };
      }
      return {
        code: 0,
        stdout: JSON.stringify({
          ok: true,
          realPath: remoteFile,
          sizeBytes: Buffer.byteLength(remoteContent, 'utf8'),
          baseHash: codeCommon.sha256(remoteContent),
          contentB64: Buffer.from(remoteContent, 'utf8').toString('base64'),
          pythonVersion: '3.5.2',
          executable: '/usr/bin/python3',
          rosDistro: 'kinetic',
          analysis: {
            available: true,
            pythonVersion: '3.5.2',
            executable: '/usr/bin/python3',
            rosDistro: 'kinetic',
            syntax: { ok: true, errorType: null, line: null, offset: null, message: null, text: null },
            imports: [{ module: 'math', root: 'math', line: 1, relative: false, status: 'available' }]
          },
          logB64: null,
          logError: null
        }),
        stderr: ''
      };
    }
  };

  const ctx = {
    log: () => {},
    fs,
    remote: { host: '192.0.2.99', user: 'lemon', port: 22 },
    sshRun: mockSshRun
  };

  const applied = await codePatch.run(ctx, {
    operation: 'apply',
    targetPath: remoteFile,
    mode: 'remote',
    expectedBaseHash: codeCommon.sha256(original),
    edits: [{ oldText: '/chin_cam/image', newText: '/chin_camera/image' }],
    confirm: true
  });

  assert.equal(applied.status, 'applied');
  assert.equal(applied.verificationStatus, 'static_verified');
  assert.equal(applied.delta.beforeBlockingCount, 1);
  assert.equal(applied.delta.afterBlockingCount, 0);
  assert.ok(calls.length >= 4); // inspect before + remote preflight syntax + atomic apply + inspect after
});

test('独立 Python 工具 tools/student_code_inspector.py 可直接命令行执行 AST 检查', () => {
  const dir = makeTempDir();
  try {
    const file = path.join(dir, 'sample.py');
    fs.writeFileSync(file, 'import json\ndef ok():\n    return 1\n', 'utf8');
    const pyBin = process.platform === 'win32' ? 'python' : 'python3';
    const proc = spawnSync(pyBin, [codeInspect.INSPECTOR_PY_PATH, 'analyze', '--file', file], {
      encoding: 'utf8',
      timeout: 10000
    });
    assert.equal(proc.status, 0);
    const parsed = JSON.parse(proc.stdout);
    assert.equal(parsed.available, true);
    assert.equal(parsed.syntax.ok, true);
    assert.ok(parsed.imports.some((i) => i.root === 'json' && i.status === 'available'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('code-diagnose 查证据并分流，code-fixer 独立预检并纠正语法错误', async () => {
  const dir = makeTempDir();
  try {
    const scriptPath = path.join(dir, 'chin_demo.py');
    const original = [
      'import json',
      'TOPIC = "/chin_cam/image"',
      'def read_topic():',
      '    return TOPIC',
      ''
    ].join('\n');
    fs.writeFileSync(scriptPath, original, 'utf8');

    const seenToolResults = [];
    const mockLlmClient = async ({ conversation, round }) => {
      const lastMsg = conversation[conversation.length - 1];
      if (lastMsg && Array.isArray(lastMsg.content)) {
        seenToolResults.push(...lastMsg.content);
      }

      if (round === 1) {
        return {
          stopReason: 'tool_use',
          usage: { input_tokens: 400, output_tokens: 90 },
          content: [
            { type: 'tool_use', id: 't1', name: 'search_manuals', input: { query: 'chin_camera' } },
            { type: 'tool_use', id: 't2', name: 'search_kb', input: { query: '下巴相机' } },
            { type: 'tool_use', id: 't3', name: 'get_last_selfcheck', input: {} }
          ]
        };
      }
      if (round === 2) {
        // 故意提交一个语法错误的补丁，验证后端预检拦下并把错误喂回给 Agent
        return {
          stopReason: 'tool_use',
          usage: { input_tokens: 600, output_tokens: 80 },
          content: [
            {
              type: 'tool_use',
              id: 't4',
              name: 'preview_code_patch',
              input: {
                reason: '尝试修正话题名（故意写坏语法）',
                edits: [{ oldText: 'TOPIC = "/chin_cam/image"', newText: 'TOPIC = "/chin_camera/image' }]
              }
            }
          ]
        };
      }
      if (round === 3) {
        // 确认上一轮收到了语法错误反馈，本轮自我纠错
        const lastTool = seenToolResults[seenToolResults.length - 1];
        assert.ok(lastTool && lastTool.is_error === true);
        assert.match(lastTool.content, /blocked_syntax/);
        return {
          stopReason: 'tool_use',
          usage: { input_tokens: 700, output_tokens: 90 },
          content: [
            {
              type: 'tool_use',
              id: 't5',
              name: 'preview_code_patch',
              input: {
                reason: '修正下巴相机话题名拼写：/chin_cam/image → /chin_camera/image',
                edits: [{ oldText: 'TOPIC = "/chin_cam/image"', newText: 'TOPIC = "/chin_camera/image"' }]
              }
            }
          ]
        };
      }
      return {
        stopReason: 'tool_use',
        usage: { input_tokens: 800, output_tokens: 120 },
        content: [
          {
            type: 'tool_use',
            id: 't6',
            name: 'finish_diagnosis',
            input: {
              faultCategory: 'student_software',
              confidence: 'confirmed',
              summary: '学生脚本第 2 行将下巴相机话题误写为 /chin_cam/image，与官方清单 /chin_camera/image 不一致。',
              rootCauses: [{ cause: 'ROS 话题拼写错误', category: 'student_software', evidence: 'line 2: /chin_cam/image' }],
              evidenceRefs: ['ROS-03 line 2', 'official topics-services.json'],
              manualRefs: [{ doc: '所有节点-topic-和-service-整理', page: 1, note: '/chin_camera/image' }],
              nextSteps: ['核对官方话题']
            }
          }
        ]
      };
    };

    const ctx = makeLocalCtx([dir]);
    const out = await workflow.runDiagnose(ctx, {
      targetPath: scriptPath,
      mode: 'local',
      allowedRoots: [dir],
      symptom: '下巴相机一直收不到图像',
      lastSelfcheck: { summary: { ok: 24, fail: 0 }, note: '机器人端 /chin_camera/image 正常 13.3 Hz' },
      llmClient: (params) => {
        assert.deepEqual(params.tools.map(t => t.name), [
          'inspect_student_script', 'search_manuals', 'search_kb', 'get_last_selfcheck', 'finish_diagnosis'
        ]);
        return mockLlmClient({ ...params, round: params.round === 1 ? 1 : 4 });
      },
      writeReport: false
    });

    assert.equal(out.ok, true);
    assert.equal(out.agent.diagnosis.faultCategory, 'student_software');
    assert.equal(out.agent.diagnosis.confidence, 'confirmed');
    assert.equal(out.agent.model.roundsUsed, 2);
    assert.equal(out.agent.proposedPatch, undefined);
    assert.equal(out.agent.diagnosis.shouldRepairCode, true);
    const { fixer } = await workflow.runGenerateFix(ctx, {
      ...out.agent, llmClient: (params) => mockLlmClient({ ...params, round: params.round + 1 })
    });
    assert.ok(fixer.proposedPatch);
    assert.equal(fixer.proposedPatch.preview.canApply, true);
    assert.match(fixer.proposedPatch.preview.diff.unified, /\+TOPIC = "\/chin_camera\/image"/);
    // Agent 全程绝不能改动原文件
    assert.equal(fs.readFileSync(scriptPath, 'utf8'), original);
    // trace 记录了坏补丁拦截 + 自我纠错成功
    const previewTraces = fixer.trace.filter((t) => t.tool === 'preview_code_patch');
    assert.equal(previewTraces.length, 2);
    assert.equal(previewTraces[0].ok, false);
    assert.equal(previewTraces[1].ok, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('code-agent HTTP 双协议验证：同时兼容 DeepSeek OpenAI 接口与 Anthropic 接口', async () => {
  const dir = makeTempDir();
  const scriptPath = path.join(dir, 'proto_test.py');
  fs.writeFileSync(scriptPath, 'import os\nTOPIC = "/chin_cam/image"\n', 'utf8');

  let openaiCalls = 0;
  let anthropicCalls = 0;
  const mockServer = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c.toString(); });
    req.on('end', () => {
      const parsed = JSON.parse(body || '{}');
      if (req.url === '/v1/chat/completions') {
        openaiCalls += 1;
        assert.equal(req.headers.authorization, 'Bearer sk-mock-ds-key');
        if (openaiCalls === 1) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            choices: [{
              finish_reason: 'tool_calls',
              message: {
                role: 'assistant',
                content: null,
                tool_calls: [{
                  id: 'call_1',
                  type: 'function',
                  function: {
                    name: 'search_manuals',
                    arguments: JSON.stringify({
                      query: 'chin_camera'
                    })
                  }
                }]
              }
            }],
            usage: { prompt_tokens: 100, completion_tokens: 30 }
          }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          choices: [{
            finish_reason: 'tool_calls',
            message: {
              role: 'assistant',
              content: null,
              tool_calls: [{
                id: 'call_2',
                type: 'function',
                function: {
                  name: 'finish_diagnosis',
                  arguments: JSON.stringify({
                    faultCategory: 'student_software',
                    confidence: 'confirmed',
                    summary: 'OpenAI 协议诊断完成',
                    nextSteps: ['确认应用补丁']
                  })
                }
              }]
            }
          }],
          usage: { prompt_tokens: 120, completion_tokens: 40 }
        }));
        return;
      }

      if (req.url === '/anthropic/v1/messages') {
        anthropicCalls += 1;
        assert.equal(req.headers['anthropic-version'], '2023-06-01');
        assert.ok(parsed.system);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          stop_reason: 'tool_use',
          content: [{
            type: 'tool_use',
            id: 'toolu_1',
            name: 'finish_diagnosis',
            input: {
              faultCategory: 'student_software',
              confidence: 'confirmed',
              summary: 'Anthropic 协议诊断完成',
              nextSteps: ['确认应用补丁']
            }
          }],
          usage: { input_tokens: 90, output_tokens: 25 }
        }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
  });

  await new Promise((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
  const port = mockServer.address().port;

  try {
    const ctx = makeLocalCtx([dir]);
    // 1) OpenAI 协议（标准 api.deepseek.com/v1）
    const resOpenAi = await codeAgent.run(ctx, {
      targetPath: scriptPath,
      mode: 'local',
      allowedRoots: [dir],
      llm: {
        apiKey: 'sk-mock-ds-key',
        baseUrl: `http://127.0.0.1:${port}/v1`,
        model: 'deepseek-chat'
      }
    });
    assert.equal(resOpenAi.model.protocol, 'openai');
    assert.equal(resOpenAi.diagnosis.summary, 'OpenAI 协议诊断完成');
    assert.equal(resOpenAi.proposedPatch, undefined);
    assert.equal(openaiCalls, 2);

    // 2) Anthropic 协议（api.deepseek.com/anthropic）
    const resAnthropic = await codeAgent.run(ctx, {
      targetPath: scriptPath,
      mode: 'local',
      allowedRoots: [dir],
      llm: {
        apiKey: 'sk-mock-ds-key',
        baseUrl: `http://127.0.0.1:${port}/anthropic`,
        model: 'deepseek-flash[1m]'
      }
    });
    assert.equal(resAnthropic.model.protocol, 'anthropic');
    assert.equal(resAnthropic.diagnosis.summary, 'Anthropic 协议诊断完成');
    assert.equal(anthropicCalls, 1);
  } finally {
    mockServer.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function toolTurn(name, input) {
  return { content: [{ type: 'tool_use', id: 'call', name, input }] };
}

test('非学生故障不进入修复器，即使模型尝试使用未授权工具', async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const targetPath = path.join(dir, 'ok.py');
  fs.writeFileSync(targetPath, 'pass\n');
  const ctx = makeLocalCtx([dir]);
  for (const faultCategory of ['robot_software', 'suspected_device', 'insufficient_evidence']) {
    const input = {
      targetPath, mode: 'local', confirm: true,
      llmClient: ({ round }) => round === 1
        ? toolTurn('preview_code_patch', { edits: [{ oldText: 'pass', newText: 'exit()' }] })
        : toolTurn('finish_diagnosis', { faultCategory, summary: '只读分流', confidence: 'suspected' })
    };
    const out = await workflow.runRepairCycle(ctx, input);
    assert.equal(out.stopReason, faultCategory);
    assert.equal(out.cycles.length, 0);
    assert.equal(out.finalDiagnosis.trace[0].ok, false);
    assert.equal(out.finalDiagnosis.diagnosis.shouldRepairCode, false);
    await assert.rejects(workflow.runGenerateFix(ctx, out.finalDiagnosis), { code: 'NOT_STUDENT_SOFTWARE' });
  }
  assert.equal(fs.readFileSync(targetPath, 'utf8'), 'pass\n');
});

test('外层循环按文件新版本复诊，逐次确认、限制轮数并保留每次备份', async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const targetPath = path.join(dir, 'camera.py');
  const original = '#!/usr/bin/env python3\n\ndef run()\n    # camera\n    return "/chin_cam/image"\n';
  const ctx = makeLocalCtx([dir]);
  const input = {
    targetPath, mode: 'local', reportDir: null,
    llmClient: ({ tools, round, conversation }) => {
      const source = fs.readFileSync(targetPath, 'utf8');
      const syntax = source.includes('def run()\n');
      const typo = source.includes('/chin_cam/image');
      if (tools.some(tool => tool.name === 'finish_diagnosis')) {
        assert.ok(!tools.some(tool => tool.name === 'preview_code_patch'));
        return toolTurn('finish_diagnosis', {
          faultCategory: syntax || typo ? 'student_software' : 'insufficient_evidence',
          confidence: syntax || typo ? 'confirmed' : 'insufficient',
          summary: syntax ? 'SyntaxError line 3' : typo ? 'ROS-03 line 5' : '静态检查通过'
        });
      }
      if (round === 2) assert.match(conversation.at(-1).content[0].content, /EDIT_TARGET_NOT_FOUND/);
      const edit = syntax ? { oldText: 'def run()', newText: 'def run():' }
        : { oldText: '/chin_cam/image', newText: '/chin_camera/image' };
      return toolTurn('preview_code_patch', { reason: '修复首个阻塞', edits: [
        round === 1 ? { ...edit, oldText: 'absent' } : edit
      ] });
    }
  };
  fs.writeFileSync(targetPath, original);
  const waiting = await workflow.runRepairCycle(ctx, input);
  assert.equal(waiting.stopReason, 'awaiting_confirmation');
  assert.equal(fs.readFileSync(targetPath, 'utf8'), original);
  const capped = await workflow.runRepairCycle(ctx, { ...input, confirm: true, maxCycles: 1 });
  assert.equal(capped.stopReason, 'max_cycles');
  assert.equal(capped.finalDiagnosis.diagnosis.summary, 'ROS-03 line 5');
  fs.writeFileSync(targetPath, original);
  const approvals = [];
  const result = await workflow.runRepairCycle(ctx, {
    ...input, maxCycles: 2, approvePatch: async (patch, agent) => {
      approvals.push(agent.diagnosis.summary);
      return patch.preview.canApply;
    }
  });
  assert.deepEqual(approvals, ['SyntaxError line 3', 'ROS-03 line 5']);
  assert.deepEqual(result.cycles.map(c => c.apply.verificationStatus), ['static_failed', 'static_verified']);
  const [first, second] = result.cycles;
  assert.equal(fs.readFileSync(first.apply.backupPath, 'utf8'), original);
  assert.equal(fs.readFileSync(second.apply.backupPath, 'utf8'), original.replace('run()', 'run():'));
  assert.equal(second.agent.inspection.baseHash, first.apply.newHash);
  assert.equal(result.finalDiagnosis.inspection.baseHash, second.apply.newHash);
  assert.equal(result.finalDiagnosis.inspection.summary.status, 'PASS');
  assert.equal(result.finalDiagnosis.diagnosis.shouldRepairCode, false);
});

test('写入成功但复诊断网时保留静态结果和回滚凭据', async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const targetPath = path.join(dir, 'offline.py');
  const original = 'def run()\n    pass\n';
  fs.writeFileSync(targetPath, original);
  const out = await workflow.runApply(makeLocalCtx([dir]), {
    targetPath, mode: 'local', reportDir: null, confirm: true, recheckWithDiagnose: true,
    expectedBaseHash: codeCommon.sha256(original), edits: [{ oldText: 'run()', newText: 'run():' }],
    llmClient: async () => { throw Object.assign(new Error('offline'), { code: 'MODEL_TIMEOUT' }); }
  });
  assert.equal(out.apply.verificationStatus, 'static_verified');
  assert.equal(out.postFixDiagnosis, null);
  assert.equal(out.recheckError.code, 'MODEL_TIMEOUT');
  assert.equal(fs.readFileSync(out.apply.backupPath, 'utf8'), original);
});

test('只有 DeepSeek 环境密钥时默认使用 OpenAI，显式 Anthropic 地址优先', () => {
  const script = [
    "const { resolveLlmConfig } = require('./skills/deepseek-client');",
    "const configs = [resolveLlmConfig(), resolveLlmConfig({ baseUrl: 'https://api.deepseek.com/anthropic' })];",
    "console.log(JSON.stringify(configs.map(c => [Boolean(c.apiKey), c.baseUrl, c.protocol, c.model])));"
  ].join('\n');
  const result = spawnSync(process.execPath, ['-e', script], {
    cwd: path.join(__dirname, '..'), encoding: 'utf8',
    env: { SystemRoot: process.env.SystemRoot || '', DEEPSEEK_API_KEY: 'test-only' }
  });
  assert.equal(result.status, 0);
  assert.deepEqual(JSON.parse(result.stdout), [
    [true, 'https://api.deepseek.com/v1', 'openai', 'deepseek-chat'],
    [true, 'https://api.deepseek.com/anthropic', 'anthropic', 'deepseek-flash[1m]']
  ]);
});

test('补丁安全边界：超大补丁在预览/写入前被 413 拒绝，符号链接目标与日志被拦截', async (t) => {
  if (process.platform === 'win32') { t.skip('symlink 测试仅 POSIX'); return; }
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const target = path.join(dir, 'x.py');
  fs.writeFileSync(target, 'x=1\n');
  await assert.rejects(
    () => codePatch.run(makeLocalCtx([dir]), {
      operation: 'preview', targetPath: target, mode: 'local',
      newContent: 'x=1\n' + '#'.repeat(300 * 1024)
    }),
    (err) => err.code === 'PATCH_TOO_LARGE' && err.statusCode === 413
  );
  const real = path.join(dir, 'real.py');
  fs.writeFileSync(real, 'y = 2\n');
  const link = path.join(dir, 'link.py');
  fs.symlinkSync(real, link);
  assert.throws(
    () => codeCommon.validateTargetPath(link, { mode: 'local', purpose: 'patch', allowedRoots: [dir] }),
    (err) => err.code === 'SYMLINK_TARGET'
  );
  const secret = path.join(dir, 'offset.yaml');
  fs.writeFileSync(secret, 'secret: 1\n');
  const notes = path.join(dir, 'notes.log');
  fs.symlinkSync(secret, notes);
  await assert.rejects(
    () => codeInspect.run(makeLocalCtx([dir]), { targetPath: target, mode: 'local', allowedRoots: [dir], logPath: notes }),
    (err) => err.code === 'FORBIDDEN_PATH'
  );
  assert.equal(fs.readFileSync(secret, 'utf8'), 'secret: 1\n');
});

test('Python 执行器拒绝符号链接写入/回滚与 symlink 日志读取', (t) => {
  if (process.platform === 'win32') { t.skip('symlink 测试仅 POSIX'); return; }
  const dir = makeTempDir();
  try {
    const pyBin = process.platform === 'win32' ? 'python' : 'python3';
    const real = path.join(dir, 'real.py');
    fs.writeFileSync(real, 'x = 1\n');
    const link = path.join(dir, 'link.py');
    fs.symlinkSync(real, link);
    const backup = path.join(dir, 'real.py.2026.bak');
    fs.writeFileSync(backup, 'x = 0\n');
    const rollback = spawnSync(pyBin, [codeInspect.INSPECTOR_PY_PATH, 'rollback'], {
      encoding: 'utf8', timeout: 10000,
      env: { ...process.env, TARGET_PATH: link, BACKUP_PATH: backup, ALLOWED_ROOTS_JSON: JSON.stringify([dir]) }
    });
    assert.equal(JSON.parse(rollback.stdout).code, 'SYMLINK_TARGET');
    assert.equal(fs.readFileSync(real, 'utf8'), 'x = 1\n');

    const secret = path.join(dir, 'offset.yaml');
    fs.writeFileSync(secret, 'SECRET_OFFSET\n');
    const notes = path.join(dir, 'notes.log');
    fs.symlinkSync(secret, notes);
    const inspect = spawnSync(pyBin, [codeInspect.INSPECTOR_PY_PATH, 'inspect'], {
      encoding: 'utf8', timeout: 10000,
      env: {
        ...process.env, TARGET_PATH: real, LOG_PATH: notes,
        ALLOWED_ROOTS_JSON: JSON.stringify([dir]), MAX_BYTES: '262144'
      }
    });
    const out = JSON.parse(inspect.stdout);
    assert.equal(out.ok, true);
    assert.equal(out.logB64, null);
    assert.match(out.logError || '', /符号链接/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('本地白名单支持从 .env.local 的 ROBAN_LOCAL_CODE_ROOTS 追加允许目录', () => {
  const dataDir = makeTempDir();
  const codeDir = path.join(dataDir, 'student_download');
  fs.mkdirSync(codeDir, { recursive: true });
  const scriptPath = path.join(codeDir, 'wave.py');
  fs.writeFileSync(scriptPath, 'print(1)\n', 'utf8');
  fs.writeFileSync(path.join(dataDir, '.env.local'), `# 本机配置\nROBAN_LOCAL_CODE_ROOTS=${codeDir}\n`, 'utf8');
  const saved = {
    data: process.env.ROBAN_DATA_DIR,
    roots: process.env.ROBAN_LOCAL_CODE_ROOTS,
    clientRoots: process.env.CLIENT_CODE_LOCAL_ROOTS,
    skip: process.env.ROBAN_SKIP_DOTENV
  };
  process.env.ROBAN_DATA_DIR = dataDir;
  delete process.env.ROBAN_LOCAL_CODE_ROOTS;
  delete process.env.CLIENT_CODE_LOCAL_ROOTS;
  delete process.env.ROBAN_SKIP_DOTENV;
  try {
    const roots = codeCommon.getDefaultLocalAllowlist();
    assert.ok(roots.includes(path.resolve(codeDir)), '应从 .env.local 追加本地白名单目录');
    const ok = codeCommon.validateTargetPath(scriptPath, { mode: 'local', purpose: 'inspect' });
    assert.equal(ok.normalized, scriptPath);

    // ROBAN_SKIP_DOTENV=1 时忽略本地配置文件。
    process.env.ROBAN_SKIP_DOTENV = '1';
    assert.equal(codeCommon.getDefaultLocalAllowlist().includes(path.resolve(codeDir)), false);
    delete process.env.ROBAN_SKIP_DOTENV;

    // 进程环境变量优先于 .env.local。
    process.env.ROBAN_LOCAL_CODE_ROOTS = path.join(dataDir, 'other_root');
    const fromEnv = codeCommon.getDefaultLocalAllowlist();
    assert.equal(fromEnv.includes(path.resolve(codeDir)), false);
    assert.ok(fromEnv.includes(path.resolve(dataDir, 'other_root')));
  } finally {
    if (saved.data === undefined) delete process.env.ROBAN_DATA_DIR; else process.env.ROBAN_DATA_DIR = saved.data;
    if (saved.roots === undefined) delete process.env.ROBAN_LOCAL_CODE_ROOTS; else process.env.ROBAN_LOCAL_CODE_ROOTS = saved.roots;
    if (saved.clientRoots === undefined) delete process.env.CLIENT_CODE_LOCAL_ROOTS; else process.env.CLIENT_CODE_LOCAL_ROOTS = saved.clientRoots;
    if (saved.skip === undefined) delete process.env.ROBAN_SKIP_DOTENV; else process.env.ROBAN_SKIP_DOTENV = saved.skip;
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
