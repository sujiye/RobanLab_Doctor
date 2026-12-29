'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { atomicLocalWrite } = require('../skills/code/writes.js');
const codePatch = require('../skills/code-patch.js');
const codeCommon = require('../skills/code-common.js');

test('M4: atomicLocalWrite 可覆盖只读脚本、保留只读权限并完成 apply 与 rollback 且无 .tmp 残留', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'roban-m4-ro-'));
  const file = path.join(dir, 'student_readonly.py');
  const orig = [
    'def run():',
    '    return 1',
    ''
  ].join('\n');
  try {
    fs.writeFileSync(file, orig, 'utf8');
    fs.chmodSync(file, 0o444);
    assert.equal(fs.statSync(file).mode & 0o200, 0, '前置条件应为只读文件');

    const ctx = { log: () => {}, codeAllowlist: [dir] };
    const origHash = codeCommon.sha256(orig);

    const applied = await codePatch.run(ctx, {
      operation: 'apply',
      targetPath: file,
      mode: 'local',
      allowedRoots: [dir],
      expectedBaseHash: origHash,
      confirm: true,
      edits: [{ oldText: 'return 1', newText: 'return 2' }],
      reason: '覆盖只读测试脚本'
    });
    assert.equal(applied.ok, true);
    assert.equal(applied.status, 'applied');
    assert.match(fs.readFileSync(file, 'utf8'), /return 2/);
    assert.equal(fs.statSync(file).mode & 0o200, 0, 'apply 成功后应保留原只读属性');

    const leftoversAfterApply = fs.readdirSync(dir).filter((f) => f.includes('.roban-patch-'));
    assert.deepEqual(leftoversAfterApply, [], '应用补丁后不得残留临时文件');

    const rolled = await codePatch.run(ctx, {
      operation: 'rollback',
      targetPath: file,
      mode: 'local',
      allowedRoots: [dir],
      backupPath: applied.backupPath,
      confirm: true
    });
    assert.equal(rolled.ok, true);
    assert.equal(rolled.restoredHash, origHash);
    assert.equal(fs.readFileSync(file, 'utf8'), orig);
    assert.equal(fs.statSync(file).mode & 0o200, 0, 'rollback 成功后应保留原只读属性');

    const leftoversAfterRollback = fs.readdirSync(dir).filter((f) => f.includes('.roban-patch-'));
    assert.deepEqual(leftoversAfterRollback, [], '回滚后不得残留临时文件');
  } finally {
    try { fs.chmodSync(file, 0o666); } catch (_) {}
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('M4: atomicLocalWrite 重命名失败时清理临时文件并恢复原只读权限', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'roban-m4-err-'));
  const target = path.join(dir, 'locked.py');
  fs.writeFileSync(target, 'x = 1\n', 'utf8');
  const chmodCalls = [];
  const fakeStat = {
    mode: 0o100444,
    dev: 1,
    ino: 1001,
    nlink: 1,
    isFile: () => true,
    isSymbolicLink: () => false
  };
  const fakeFs = {
    lstatSync: () => fakeStat,
    statSync: () => fakeStat,
    openSync: (p, flags) => fs.openSync(p, flags),
    closeSync: (fd) => fs.closeSync(fd),
    fstatSync: (fd) => fs.fstatSync(fd),
    fchmodSync: (fd, m) => fs.fchmodSync(fd, m),
    writeFileSync: (fd, c, o) => fs.writeFileSync(fd, c, o),
    chmodSync: (p, m) => {
      chmodCalls.push({ p, m });
      if (p !== target) fs.chmodSync(p, m);
    },
    renameSync: () => {
      const err = new Error('EPERM: busy');
      err.code = 'EPERM';
      throw err;
    },
    unlinkSync: (p) => fs.unlinkSync(p)
  };
  try {
    assert.throws(() => atomicLocalWrite(fakeFs, target, 'x = 2\n'), /EPERM/);
    const leftovers = fs.readdirSync(dir).filter((f) => f.includes('.roban-patch-'));
    assert.deepEqual(leftovers, [], '失败路径必须清理临时文件');
    if (process.platform === 'win32') {
      const targetChmods = chmodCalls.filter((c) => c.p === target);
      assert.equal(targetChmods.length, 2, 'Windows 重试失败应先临时放宽再恢复只读权限');
      assert.equal(targetChmods[0].m, 0o100444 | 0o200);
      assert.equal(targetChmods[1].m, 0o100444);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('M4: atomicLocalWrite 在 wx 遇到 EEXIST 时不删除既有文件，且拒绝修改符号链接/多硬链接目标权限', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'roban-m4-guard-'));
  const target = path.join(dir, 'target.py');
  fs.writeFileSync(target, 'a = 1\n', 'utf8');
  try {
    let unlinkCalled = false;
    const eexistFs = {
      lstatSync: () => ({ mode: 0o100666, dev: 1, ino: 1, nlink: 1, isFile: () => true, isSymbolicLink: () => false }),
      openSync: () => {
        const err = new Error('EEXIST');
        err.code = 'EEXIST';
        throw err;
      },
      closeSync: () => {},
      writeFileSync: () => {},
      unlinkSync: () => { unlinkCalled = true; }
    };
    assert.throws(() => atomicLocalWrite(eexistFs, target, 'a = 2\n'), /EEXIST/);
    assert.equal(unlinkCalled, false, 'EEXIST 绝不可误删既有临时文件');

    for (const badCase of [
      { label: 'symlink', live: { mode: 0o100444, dev: 1, ino: 2, nlink: 1, isFile: () => false, isSymbolicLink: () => true } },
      { label: 'hardlink', live: { mode: 0o100444, dev: 1, ino: 2, nlink: 2, isFile: () => true, isSymbolicLink: () => false } },
      { label: 'inode-swapped', live: { mode: 0o100444, dev: 1, ino: 999, nlink: 1, isFile: () => true, isSymbolicLink: () => false } }
    ]) {
      let chmodCalled = false;
      let calls = 0;
      const before = { mode: 0o100444, dev: 1, ino: 2, nlink: 1, isFile: () => true, isSymbolicLink: () => false };
      const guardFs = {
        lstatSync: () => { calls += 1; return calls === 1 ? before : badCase.live; },
        openSync: (p, flags) => fs.openSync(p, flags),
        closeSync: (fd) => fs.closeSync(fd),
        writeFileSync: (fd, c, o) => fs.writeFileSync(fd, c, o),
        chmodSync: (p) => { if (p === target) chmodCalled = true; },
        renameSync: () => {
          const err = new Error('EPERM');
          err.code = 'EPERM';
          throw err;
        },
        unlinkSync: (p) => fs.unlinkSync(p)
      };
      assert.throws(() => atomicLocalWrite(guardFs, target, 'a = 2\n'), /EPERM/, badCase.label);
      assert.equal(chmodCalled, false, `${badCase.label} 不得对目标执行 chmodSync`);
      const leftovers = fs.readdirSync(dir).filter((f) => f.includes('.roban-patch-'));
      assert.deepEqual(leftovers, [], `${badCase.label} 失败后必须清理临时文件`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('M4: 提交后恢复权限失败不阻断备份登记；fstatSync 失败不盲改权限；提交后内容/身份被篡改报 POST_WRITE_HASH_MISMATCH', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'roban-m4-post-'));
  const file = path.join(dir, 'sample.json');
  const orig = '{"a":1}\n';
  try {
    fs.writeFileSync(file, orig, 'utf8');
    fs.chmodSync(file, 0o444);
    const origHash = codeCommon.sha256(orig);

    // 1) renameSync 成功后恢复权限抛 EACCES：写入已提交，codePatch 仍正常完成并返回 backupPath 与告警
    let chmodTargetCount = 0;
    const restoreFailFs = Object.create(fs);
    restoreFailFs.chmodSync = (p, m) => {
      if (path.resolve(p) === path.resolve(file)) {
        chmodTargetCount += 1;
        if (chmodTargetCount === 2) {
          const err = new Error('EACCES: post-commit chmod denied');
          err.code = 'EACCES';
          throw err;
        }
      }
      return fs.chmodSync(p, m);
    };
    const applied = await codePatch.run(
      { log: () => {}, codeAllowlist: [dir], fs: restoreFailFs },
      {
        operation: 'apply',
        targetPath: file,
        mode: 'local',
        allowedRoots: [dir],
        expectedBaseHash: origHash,
        confirm: true,
        edits: [{ oldText: '"a":1', newText: '"a":2' }],
        reason: '测试提交后权限恢复失败保留备份记录'
      }
    );
    assert.equal(applied.ok, true);
    assert.equal(applied.status, 'applied');
    assert.ok(applied.backupPath && fs.existsSync(applied.backupPath), '必须保留并返回备份路径');
    if (process.platform === 'win32') {
      assert.ok((applied.warnings || []).some((w) => w.includes('恢复只读权限失败')), '应附带权限恢复失败提示');
    }

    // 2) fstatSync 异常时禁止盲目对 targetPath 调用后置 chmodSync
    fs.chmodSync(file, 0o666);
    fs.writeFileSync(file, orig, 'utf8');
    fs.chmodSync(file, 0o444);
    let postChmodOnUnknown = false;
    let targetChmods = 0;
    const fstatFailFs = Object.create(fs);
    fstatFailFs.fstatSync = () => { throw new Error('EIO'); };
    fstatFailFs.chmodSync = (p, m) => {
      if (path.resolve(p) === path.resolve(file)) {
        targetChmods += 1;
        if (targetChmods >= 2) postChmodOnUnknown = true;
      }
      return fs.chmodSync(p, m);
    };
    const metaUnknown = atomicLocalWrite(fstatFailFs, file, '{"a":2}\n');
    if (process.platform === 'win32') {
      assert.equal(postChmodOnUnknown, false, 'fstatSync 失败时不得盲目恢复未知对象权限');
      assert.equal(metaUnknown.modeRestored, false);
      assert.match(metaUnknown.modeWarning || '', /无法确认临时文件身份/);
    }

    // 3) renameSync 后并发覆盖为其他内容：必须拒绝报告成功并抛出 POST_WRITE_HASH_MISMATCH（且附带 backupPath）
    fs.chmodSync(file, 0o666);
    fs.writeFileSync(file, orig, 'utf8');
    fs.chmodSync(file, 0o444);
    const raceFs = Object.create(fs);
    raceFs.renameSync = (src, dst) => {
      fs.renameSync(src, dst);
      if (path.resolve(dst) === path.resolve(file)) {
        fs.writeFileSync(dst, '{"a":3}\n', 'utf8');
      }
    };
    await assert.rejects(
      () => codePatch.run(
        { log: () => {}, codeAllowlist: [dir], fs: raceFs },
        {
          operation: 'apply',
          targetPath: file,
          mode: 'local',
          allowedRoots: [dir],
          expectedBaseHash: origHash,
          confirm: true,
          edits: [{ oldText: '"a":1', newText: '"a":2' }],
          reason: '测试落盘后被外部篡改'
        }
      ),
      (err) => err && err.code === 'POST_WRITE_HASH_MISMATCH' && Boolean(err.extra && err.extra.backupPath)
    );

    // 4) 同内容但文件身份被替换：apply 仍报 POST_WRITE_HASH_MISMATCH 且跳过后置 chmodSync
    fs.chmodSync(file, 0o666);
    fs.writeFileSync(file, orig, 'utf8');
    fs.chmodSync(file, 0o444);
    let postChmodAfterSwap = false;
    let swapChmods = 0;
    const swapSameContentFs = Object.create(fs);
    swapSameContentFs.lstatSync = (p) => {
      const st = fs.lstatSync(p);
      if (path.resolve(p) === path.resolve(file) && swapChmods >= 1) {
        return { ...st, ino: st.ino + 77777, isFile: () => true, isSymbolicLink: () => false };
      }
      return st;
    };
    swapSameContentFs.chmodSync = (p, m) => {
      if (path.resolve(p) === path.resolve(file)) {
        swapChmods += 1;
        if (swapChmods >= 2) postChmodAfterSwap = true;
      }
      return fs.chmodSync(p, m);
    };
    if (process.platform === 'win32') {
      await assert.rejects(
        () => codePatch.run(
          { log: () => {}, codeAllowlist: [dir], fs: swapSameContentFs },
          {
            operation: 'apply',
            targetPath: file,
            mode: 'local',
            allowedRoots: [dir],
            expectedBaseHash: origHash,
            confirm: true,
            edits: [{ oldText: '"a":1', newText: '"a":2' }],
            reason: '测试同内容但身份被替换'
          }
        ),
        (err) => err && err.code === 'POST_WRITE_HASH_MISMATCH' && err.extra && err.extra.committed === true
      );
      assert.equal(postChmodAfterSwap, false, '身份变化时不得执行后置 chmodSync');
    }

    // 5) 提交后读回抛 EACCES：异常必须携带 committed=true 与 backupPath，且 rollback 后置 chmod 失败返回 warnings
    fs.chmodSync(file, 0o666);
    fs.writeFileSync(file, orig, 'utf8');
    fs.chmodSync(file, 0o444);
    let renamedOnce = false;
    const readbackFailFs = Object.create(fs);
    readbackFailFs.renameSync = (s, d) => {
      fs.renameSync(s, d);
      if (path.resolve(d) === path.resolve(file)) renamedOnce = true;
    };
    readbackFailFs.readFileSync = (p, o) => {
      if (renamedOnce && path.resolve(p) === path.resolve(file)) {
        const err = new Error('EACCES: readback denied');
        err.code = 'EACCES';
        throw err;
      }
      return fs.readFileSync(p, o);
    };
    let capturedBackupPath = null;
    await assert.rejects(
      () => codePatch.run(
        { log: () => {}, codeAllowlist: [dir], fs: readbackFailFs },
        {
          operation: 'apply',
          targetPath: file,
          mode: 'local',
          allowedRoots: [dir],
          expectedBaseHash: origHash,
          confirm: true,
          edits: [{ oldText: '"a":1', newText: '"a":2' }],
          reason: '测试提交后读回 EACCES 仍携带备份信息'
        }
      ),
      (err) => {
        capturedBackupPath = err && err.extra && err.extra.backupPath;
        return err && err.code === 'EACCES' && err.extra && err.extra.committed === true && Boolean(capturedBackupPath);
      }
    );

    // 验证 rollback 恢复权限失败时返回 warnings
    fs.chmodSync(file, 0o444);
    let rbChmodCount = 0;
    const rbFailChmodFs = Object.create(fs);
    rbFailChmodFs.chmodSync = (p, m) => {
      if (path.resolve(p) === path.resolve(file)) {
        rbChmodCount += 1;
        if (rbChmodCount === 2) {
          const err = new Error('EACCES: rollback chmod denied');
          err.code = 'EACCES';
          throw err;
        }
      }
      return fs.chmodSync(p, m);
    };
    const rbOut = await codePatch.run(
      { log: () => {}, codeAllowlist: [dir], fs: rbFailChmodFs },
      {
        operation: 'rollback',
        targetPath: file,
        mode: 'local',
        allowedRoots: [dir],
        backupPath: capturedBackupPath,
        confirm: true
      }
    );
    assert.equal(rbOut.ok, true);
    if (process.platform === 'win32') {
      assert.ok((rbOut.warnings || []).some((w) => w.includes('恢复只读权限失败')), 'rollback 权限恢复失败应返回 warnings');
    }

    // 6) GBK 非 UTF-8 文件：写入前拒绝（NON_UTF8_FILE），不破坏原始字节也不生成损坏备份
    const gbkFile = path.join(dir, 'gbk_sample.py');
    const gbkBytes = Buffer.from([0x23, 0x20, 0xd6, 0xd0, 0xce, 0xc4, 0x0a, 0x78, 0x20, 0x3d, 0x20, 0x31, 0x0a]);
    fs.writeFileSync(gbkFile, gbkBytes);
    const inspectedGbk = await codePatch.run(
      { log: () => {}, codeAllowlist: [dir] },
      {
        operation: 'preview',
        targetPath: gbkFile,
        mode: 'local',
        allowedRoots: [dir],
        edits: [{ oldText: 'x = 1', newText: 'x = 2' }],
        reason: '测试 GBK 预览'
      }
    );
    await assert.rejects(
      () => codePatch.run(
        { log: () => {}, codeAllowlist: [dir] },
        {
          operation: 'apply',
          targetPath: gbkFile,
          mode: 'local',
          allowedRoots: [dir],
          expectedBaseHash: inspectedGbk.baseHash,
          confirm: true,
          edits: [{ oldText: 'x = 1', newText: 'x = 2' }],
          reason: '测试 GBK 拒绝破坏性写入'
        }
      ),
      (err) => err && err.code === 'NON_UTF8_FILE'
    );
    assert.equal(Buffer.compare(fs.readFileSync(gbkFile), gbkBytes), 0, 'GBK 原文件字节必须保持完好');
  } finally {
    try { fs.chmodSync(file, 0o666); } catch (_) {}
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('M4: HTTP 路由 /api/code/apply 在提交后异常时仍将备份登记到 session.codeBackups', async () => {
  const { Readable } = require('node:stream');
  const { handleCode } = require('../client/server/routes/code.js');
  const { createSession } = require('../client/server/sessions.js');
  const codeRepairWorkflow = require('../workflow/code-repair-workflow.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'roban-m4-route-'));
  const file = path.join(dir, 'route_test.py');
  fs.writeFileSync(file, 'x = 1\n', 'utf8');
  const bak = path.join(dir, '.roban-doctor-backups', 'route_test.py.2026-01-01T00-00-00.deadbeef.bak');
  fs.mkdirSync(path.dirname(bak), { recursive: true });
  fs.writeFileSync(bak, 'x = 1\n', 'utf8');

  const session = createSession('m4-route-test');
  const sid = session.id;
  const origApply = codeRepairWorkflow.runApply;
  const origRoots = process.env.ROBAN_LOCAL_CODE_ROOTS;
  process.env.ROBAN_LOCAL_CODE_ROOTS = dir;
  session.codePlans.set('plan-m4-1', {
    id: 'plan-m4-1',
    mode: 'local',
    targetPath: file,
    baseHash: codeCommon.sha256('x = 1\n'),
    edits: [{ oldText: 'x = 1', newText: 'x = 2' }],
    reason: 'route test',
    createdAt: Date.now()
  });

  codeRepairWorkflow.runApply = async () => {
    const err = new Error('EACCES: readback failed after commit');
    err.code = 'EACCES';
    err.extra = { committed: true, backupPath: bak, baseHash: codeCommon.sha256('x = 1\n'), targetPath: file, actualHash: null };
    throw err;
  };

  try {
    const req = Readable.from([Buffer.from(JSON.stringify({ sessionId: sid, planId: 'plan-m4-1', confirm: true }))]);
    req.method = 'POST';
    await assert.rejects(
      () => handleCode(req, {}, new URL('http://127.0.0.1/api/code/apply')),
      (err) => err && err.code === 'EACCES'
    );
    assert.equal(session.codeBackups.length, 1, '提交后读回异常也必须在 session.codeBackups 中登记备份');
    assert.equal(session.codeBackups[0].backupPath, bak);
    assert.equal(session.codeBackups[0].verificationStatus, 'post_write_verify_failed');
  } finally {
    codeRepairWorkflow.runApply = origApply;
    if (origRoots === undefined) delete process.env.ROBAN_LOCAL_CODE_ROOTS;
    else process.env.ROBAN_LOCAL_CODE_ROOTS = origRoots;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('M4: 审计报告写入失败降级为告警不丢备份；复测期间并发修改报 POST_WRITE_HASH_MISMATCH 且不触发自动回滚覆盖', async () => {
  const codeRepairWorkflow = require('../workflow/code-repair-workflow.js');
  const codeInspect = require('../skills/code-inspect.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'roban-m4-r3-'));
  const file = path.join(dir, 'sample.json');
  const orig = '{"a":1}\n';
  const origInspectRun = codeInspect.run;
  try {
    fs.writeFileSync(file, orig, 'utf8');
    const origHash = codeCommon.sha256(orig);

    // 1) 审计报告目录不可写（传入文件路径作为目录触发 ENOTDIR/EEXIST）：apply 成功且保留 backupPath + 告警
    const blockedReportDir = path.join(dir, 'not-a-dir');
    fs.writeFileSync(blockedReportDir, 'file-not-dir', 'utf8');
    const out = await codeRepairWorkflow.runApply(
      { log: () => {}, codeAllowlist: [dir] },
      {
        targetPath: file,
        mode: 'local',
        allowedRoots: [dir],
        expectedBaseHash: origHash,
        confirm: true,
        edits: [{ oldText: '"a":1', newText: '"a":2' }],
        reason: '测试报告失败降级告警',
        reportDir: blockedReportDir
      }
    );
    assert.equal(out.ok, true);
    assert.equal(out.reportPath, null);
    assert.ok(out.apply.backupPath && fs.existsSync(out.apply.backupPath));
    assert.ok((out.apply.warnings || []).some((w) => w.includes('审计报告落盘失败')));

    // 2) 首次读回哈希一致，但静态复测期间内容被并发改为非法 JSON：开启 autoRollbackOnVerifyFail 也不覆盖外部修改，并抛出 POST_WRITE_HASH_MISMATCH
    fs.writeFileSync(file, orig, 'utf8');
    let inspectCalls = 0;
    codeInspect.run = async (ctx, inp) => {
      inspectCalls += 1;
      if (inspectCalls === 2) {
        fs.writeFileSync(file, '{broken json', 'utf8');
      }
      return origInspectRun(ctx, inp);
    };
    await assert.rejects(
      () => codePatch.run(
        { log: () => {}, codeAllowlist: [dir] },
        {
          operation: 'apply',
          targetPath: file,
          mode: 'local',
          allowedRoots: [dir],
          expectedBaseHash: origHash,
          confirm: true,
          autoRollbackOnVerifyFail: true,
          edits: [{ oldText: '"a":1', newText: '"a":2' }],
          reason: '测试复测期间并发修改阻止自动回滚覆盖'
        }
      ),
      (err) => err && err.code === 'POST_WRITE_HASH_MISMATCH' && err.extra && err.extra.committed === true && Boolean(err.extra.backupPath)
    );
    assert.equal(fs.readFileSync(file, 'utf8'), '{broken json', '复测期间外部修改不得被自动回滚覆盖');

    // 3) 外部修改发生在 inspectAfter 已读完文件之后、分析返回之前（即使改为合法 JSON 也不得误报 static_verified）
    fs.writeFileSync(file, orig, 'utf8');
    inspectCalls = 0;
    codeInspect.run = async (ctx, inp) => {
      inspectCalls += 1;
      const res = await origInspectRun(ctx, inp);
      if (inspectCalls === 2) {
        fs.writeFileSync(file, '{"a":999}\n', 'utf8');
      }
      return res;
    };
    await assert.rejects(
      () => codePatch.run(
        { log: () => {}, codeAllowlist: [dir] },
        {
          operation: 'apply',
          targetPath: file,
          mode: 'local',
          allowedRoots: [dir],
          expectedBaseHash: origHash,
          confirm: true,
          edits: [{ oldText: '"a":1', newText: '"a":2' }],
          reason: '测试复测读完后外部并发修改禁止误报 static_verified'
        }
      ),
      (err) => err && err.code === 'POST_WRITE_HASH_MISMATCH' && err.extra && err.extra.committed === true && Boolean(err.extra.backupPath)
    );
    assert.equal(fs.readFileSync(file, 'utf8'), '{"a":999}\n');

    // 4) 自动回滚读取备份期间发生外部修改：atomicLocalWrite 在 renameSync 前校验 expectedCurrentHash 阻止覆盖并清理 .tmp
    fs.writeFileSync(file, orig, 'utf8');
    codeInspect.run = origInspectRun;
    const pyFile = path.join(dir, 'syntax_check.py');
    const pyOrig = 'x = 1\n';
    fs.writeFileSync(pyFile, pyOrig, 'utf8');
    const pyOrigHash = codeCommon.sha256(pyOrig);
    let injectedDuringBackupRead = false;
    const lateRaceFs = Object.create(fs);
    lateRaceFs.readFileSync = (p, o) => {
      const res = fs.readFileSync(p, o);
      if (!injectedDuringBackupRead && typeof p === 'string' && p.endsWith('.bak')) {
        injectedDuringBackupRead = true;
        fs.writeFileSync(pyFile, 'x = 42  # external edit during backup read\n', 'utf8');
      }
      return res;
    };
    await assert.rejects(
      () => codePatch.run(
        { log: () => {}, codeAllowlist: [dir], fs: lateRaceFs },
        {
          operation: 'apply',
          targetPath: pyFile,
          mode: 'local',
          allowedRoots: [dir],
          expectedBaseHash: pyOrigHash,
          confirm: true,
          allowInvalidSyntax: true,
          autoRollbackOnVerifyFail: true,
          edits: [{ oldText: 'x = 1', newText: 'def broken(:' }],
          reason: '测试自动回滚读取备份期间外部修改阻止覆盖'
        }
      ),
      (err) => err && err.code === 'POST_WRITE_HASH_MISMATCH' && err.extra && err.extra.committed === true && Boolean(err.extra.backupPath)
    );
    assert.equal(injectedDuringBackupRead, true, '测试必须真实命中读取 .bak 备份的时序窗口');
    assert.match(fs.readFileSync(pyFile, 'utf8'), /x = 42/, '自动回滚读取备份期间的外部修改不得被覆盖');
    const leftoversAfterAbort = fs.readdirSync(dir).filter((f) => f.includes('.roban-patch-'));
    assert.deepEqual(leftoversAfterAbort, [], '中止覆盖后不得残留临时文件');
  } finally {
    codeInspect.run = origInspectRun;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
