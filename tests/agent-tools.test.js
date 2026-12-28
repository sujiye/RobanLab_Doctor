'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const robotRead = require('../skills/robot-read.js');
const activeProbe = require('../skills/active-probe.js');

/* --------------------------- robot-exec 权限与风险分级 --------------------------- */

test('全权限：grep/管道/引号/重定向/改文件/运行脚本/ROS 只读均直接放行（normal）', () => {
  const allowed = [
    'hostname',
    'grep -rn "SetServo\\|StateJump\\|reboot\\|cmd_vel" /home/lemon/student_ws',
    'grep -rn "joint angle" /home/lemon/student_ws/a.py | head -20 | wc -l',
    "grep -n 'password\\|token' /home/lemon/student_ws/config.py",
    'cat /home/lemon/student_ws/demo.py | sed -n "1,40p"',
    'echo "rm -rf / 只是文本" > /home/lemon/student_ws/note.txt',
    'sed -i "s/old/new/" /home/lemon/student_ws/a.py',
    'cp /home/lemon/student_ws/a.py /home/lemon/student_ws/a.bak.py',
    'rm -rf /home/lemon/student_ws/tmp_build',
    'mkdir -p /home/lemon/student_ws/logs && ls -la /home/lemon/student_ws/logs',
    'python3 /home/lemon/student_ws/run_test.py --dry-run',
    'python3 -c "print(1 + 1)"',
    'rostopic list && rosnode list',
    'rostopic echo -n 1 /chin_camera/image',
    "rosservice call /MediumSize/BodyHub/GetStatus 'str: agent'",
    'rosparam get /rosdistro',
    'lsusb; dmesg | tail -20',
    'journalctl -u ssh -n 30 --no-pager',
    'cat /home/lemon/robot_ros_application/catkin_ws/src/bodyhub_new/a.py',
    'cat ~/.lejuconfig/offset.yaml',
    'git -C /home/lemon/student_ws status',
    'find /home/lemon/student_ws -name "*.py" | xargs grep -n "StateJump"',
    'for f in /home/lemon/student_ws/*.py; do grep -n StateJump $f; done',
    'if grep -q StateJump /home/lemon/student_ws/a.py; then echo found; fi'
  ];
  for (const command of allowed) {
    const check = robotRead.validateCommand(command);
    assert.equal(check.ok, true, `校验异常: ${command} -> ${check.error}`);
    assert.equal(check.tier, 'normal', `应直接放行: ${command} -> ${check.tier} ${JSON.stringify(check.reasons)}`);
  }
});

test('高危操作 -> approval（需人工同意，不直接执行）', () => {
  const approval = [
    "rosservice call /MediumSize/BodyHub/StateJump '99 setStatus'",
    "rosservice call /MediumSize/BodyHub/DirectMethod/GetServoPositionAll x",
    'rostopic pub /MediumSize/BodyHub/MotoPosition bodyhub/MotoPosition "{}"',
    'rostopic pub /test std_msgs/String "data: hi"',
    'rosparam set /x 1',
    'rosparam delete /x',
    'roslaunch bodyhub_new bodyhub.launch',
    'rosrun bodyhub_new bodyhub_node',
    'systemctl restart ssh',
    'service ssh restart',
    'sudo id',
    'python3 -c "import rospy; rospy.Publisher(\'/cmd_vel\', None)"',
    'find /home/lemon/student_ws -name "*.py" -delete',
    'nohup python3 /home/lemon/student_ws/serve.py',
    'echo start $(date)',
    'chmod 666 /home/lemon/robot_ros_application/catkin_ws/src/bodyhub_new/x.py',
    'apt-get install nginx',
    'bash -c "rostopic pub /cmd_vel x y"'
  ];
  for (const command of approval) {
    const check = robotRead.validateCommand(command);
    assert.equal(check.ok, true);
    assert.equal(check.tier, 'approval', `应需人工批准: ${command} -> ${check.tier} ${JSON.stringify(check.reasons)}`);
    assert.ok(check.reasons.length > 0, `需给出风险原因: ${command}`);
  }
});

test('ATTENTION 规则 3 禁止操作 -> forbidden（人工手动处理，批准也不执行）', () => {
  const forbidden = [
    'reboot',
    'shutdown -h now',
    'killall roslaunch',
    'rosnode kill /chin_camera',
    'pkill -f roscore',
    'echo 0 > /sys/class/leds/x',
    'systemctl restart bodyhub_new',
    'service roscore restart',
    "rosservice call /MediumSize/BodyHub/DirectMethod/SetServoLockState '13 0'",
    "rosservice call /MediumSize/BodyHub/DirectMethod/SetServoTarPosition '13 2 3 4 5 6'",
    'python3 -c "rospy.ServiceProxy(\'/MediumSize/BodyHub/DirectMethod/SetServoLockState\', None)(13, 0)"',
    'python3 -c "from dynamixel_sdk import *; SyncWrite()"',
    'sed -i "s/a/b/" /home/lemon/.lejuconfig/offset.yaml',
    'echo "x" > /home/lemon/robot_ros_application/catkin_ws/src/bodyhub_new/config/offset.yaml',
    'echo "x" > /home/lemon/.lejuconfig/dxlInitPose.yaml',
    'tee /etc/udev/rules.d/99-x.rules',
    'cat ~/.ssh/id_rsa',
    'cat /proc/1/environ',
    'cat /etc/shadow',
    'cp /tmp/a /opt/ros/kinetic/setup.bash'
  ];
  for (const command of forbidden) {
    const check = robotRead.validateCommand(command);
    assert.equal(check.tier, 'forbidden', `应禁止: ${command} -> ${check.tier} ${JSON.stringify(check.reasons)}`);
    assert.ok(check.reasons.length > 0);
  }
});

test('run()：审批/禁止先返回结构化结论；批准后以 bash -s heredoc 执行并脱敏 IP', async () => {
  const calls = [];
  const fakeSsh = {
    run: async (ctx, input) => {
      calls.push(input);
      if (calls.length === 1) return { code: 0, stdout: 'robot at 192.168.10.20\n/chin_camera/image\n', stderr: '' };
      return { code: 124, stdout: 'average rate: 12.5\n', stderr: '' };
    }
  };
  const ctx = { remote: { host: '192.0.2.10', user: 'lemon', port: 22 }, log: () => {} };

  const need = await robotRead.run(ctx, { command: "rosservice call /MediumSize/BodyHub/StateJump '99 setStatus'" }, { ssh: fakeSsh });
  assert.equal(need.ok, false);
  assert.equal(need.approvalRequired, true);
  assert.equal(need.code, 'APPROVAL_REQUIRED');
  assert.match(need.guidance, /exec_confirm/);
  assert.equal(calls.length, 0);

  const denied = await robotRead.run(ctx, { command: 'reboot', approved: true }, { ssh: fakeSsh });
  assert.equal(denied.ok, false);
  assert.equal(denied.blocked, true);
  assert.equal(denied.code, 'ATTENTION_FORBIDDEN');
  assert.equal(calls.length, 0);

  // grep 带关键字/管道/引号：不再被误拦，直接执行
  const grepCmd = 'grep -rn "StateJump\\|SetServoTarPosition" /home/lemon/student_ws/a.py | head -5';
  const first = await robotRead.run(ctx, { command: grepCmd, timeoutMs: 9000 }, { ssh: fakeSsh });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].command, 'bash -s');
  assert.match(calls[0].input, /\/opt\/ros\/\$distro\/setup\.bash/);
  assert.match(calls[0].input, /robot_ros_application\/catkin_ws\/devel\/setup\.bash/);
  assert.match(calls[0].input, /timeout -k 2 9 bash -s <<'__ROBAN_AGENT_CMD_7f3c__'/);
  assert.ok(calls[0].input.includes(grepCmd));
  assert.equal(first.ok, true);
  assert.equal(first.exitCode, 0);
  assert.equal(first.tier, 'normal');
  assert.match(first.stdout, /\[REDACTED_IP\]/);
  assert.doesNotMatch(first.stdout, /192\.168\.10\.20/);

  // 批准后的高危命令可执行
  const approved = await robotRead.run(ctx, { command: 'rosparam set /x 1', approved: true }, { ssh: fakeSsh });
  assert.equal(calls.length, 2);
  assert.equal(approved.ok, true);
  assert.equal(approved.approved, true);
  assert.equal(approved.tier, 'approval');
  assert.match(approved.stdout, /average rate/);
  assert.equal(approved.timedOut, true);

  // 正常命令未连接机器人 -> ROBOT_NOT_CONNECTED
  await assert.rejects(
    () => robotRead.run({ remote: {} }, { command: 'hostname' }, { ssh: fakeSsh }),
    (err) => err.code === 'ROBOT_NOT_CONNECTED'
  );
});

/* --------------------------- active-probe 自主选测项 --------------------------- */

test('active-probe 支持显式 tests：校验、去重、红牌优先', () => {
  const picked = activeProbe.resolveTests({ tests: ['joints', 'camera_chin', 'joints'] });
  assert.deepEqual(picked, { tests: ['joints', 'camera_chin'], redFlags: false });

  const red = activeProbe.resolveTests({ description: '关节处冒烟了', tests: ['joints'] });
  assert.deepEqual(red, { tests: [], redFlags: true });

  assert.throws(
    () => activeProbe.resolveTests({ tests: ['joints', 'drop_database'] }),
    (err) => err.code === 'UNKNOWN_TEST'
  );

  // 未显式给 tests 时仍保持原有按描述关键词的固定映射
  const auto = activeProbe.resolveTests({ description: '下巴相机黑屏' });
  assert.equal(auto.redFlags, false);
  assert.ok(auto.tests.includes('camera_chin'));
});

test('deepseek-client 为 opencode.ai 网关附带 x-opencode-session（与 client/model.js 一致）', () => {
  const dc = require('../skills/deepseek-client.js');
  const headers = dc.opencodeSessionHeaders('https://opencode.ai/inference/go/anthropic', 'abc-123');
  assert.equal(headers['x-opencode-session'], 'ses_abc-123');
  assert.deepEqual(dc.opencodeSessionHeaders('https://api.deepseek.com/anthropic', 'abc-123'), {});
  const cfg = dc.resolveLlmConfig({ apiKey: 'x', baseUrl: 'https://opencode.ai/inference/go/anthropic', model: 'm', sessionId: 'sid' });
  assert.equal(cfg.sessionId, 'sid');
});

/* --------------------------- DSML 工具调用兜底解析 --------------------------- */

test('DSML 兜底解析：空格/全角分隔变体、参数类型与流式屏蔽', () => {
  const model = require('../client/model.js');
  const spaced = '结论先写。\n< | DSML | calls> < | DSML | invoke name="robot_ssh_read"> '
    + '< | DSML | parameter name="command" string="true">rostopic list</ | DSML | parameter> '
    + '< / | DSML | invoke> < | DSML | invoke name="robot_run_tests"> '
    + '< | DSML | parameter name="tests" string="false">["joints", "battery"]</ | DSML | parameter> '
    + '< / | DSML | invoke> < / | DSML | calls>';
  const parsed = model.parseDsmlToolCalls(spaced);
  assert.equal(parsed.found, true);
  assert.equal(parsed.text, '结论先写。\n');
  assert.deepEqual(parsed.calls, [
    { name: 'robot_ssh_read', input: { command: 'rostopic list' } },
    { name: 'robot_run_tests', input: { tests: ['joints', 'battery'] } }
  ]);

  const fw = String.fromCharCode(0xff5c);
  const compact = '<' + fw + 'DSML' + fw + 'calls><' + fw + 'DSML' + fw + 'invoke name="read_repo_file">'
    + '<' + fw + 'DSML' + fw + 'parameter name="path" string="true">README.md</' + fw + 'DSML' + fw + 'parameter>'
    + '</' + fw + 'DSML' + fw + 'invoke></' + fw + 'DSML' + fw + 'calls>';
  const parsed2 = model.parseDsmlToolCalls(compact);
  assert.equal(parsed2.found, true);
  assert.deepEqual(parsed2.calls, [{ name: 'read_repo_file', input: { path: 'README.md' } }]);

  // 流式输出：完整块被去掉；半截起始标记被扣住；普通文本原样保留
  assert.equal(model.cleanStreamText('普通文本'), '普通文本');
  assert.equal(model.cleanStreamText('普通文本 <|DS'), '普通文本 ');
  assert.equal(model.cleanStreamText('normal <b'), 'normal <b');
  assert.equal(model.cleanStreamText('前面' + spaced), '前面结论先写。\n');
  // 内容块恢复：text 里的 DSML 变成 tool_use
  const recovered = model.recoverDsmlInContent([
    { type: 'text', text: spaced },
    { type: 'tool_use', id: 'real_1', name: 'get_attention', input: {} }
  ]);
  assert.equal(recovered.calls.length, 2);
  assert.equal(recovered.content.filter((b) => b.type === 'tool_use').length, 3);
  assert.equal(recovered.content.find((b) => b.type === 'text').text, '结论先写。\n');
});

test('DSML 兜底解析：网关双竖线形态 <｜｜DSML｜｜ calls>（真实泄漏样本）也能恢复为 robot_exec 且命令判为 normal', () => {
  const model = require('../client/model.js');
  const bars = String.fromCharCode(0xff5c, 0xff5c);
  const tag = (name, closing, attrs) => '<' + (closing ? '/' : '') + bars + 'DSML' + bars + ' ' + name + (attrs || '') + '>';
  const cmd = 'S=/home/lemon/robot_ros_application/catkin_ws/src/keyboards/scripts/keyboards_node.py; wc -l $S; '
    + 'echo "=== main/exit ==="; grep -nE "sys.exit|exit(|except|Exception|def main|import |dev/input|keyboard." $S | head -40';
  const sample = '先检查键盘节点脚本。\n'
    + tag('calls') + ' ' + tag('invoke', false, ' name="robot_exec"') + ' '
    + tag('parameter', false, ' name="command" string="true"') + cmd + tag('parameter', true) + ' '
    + tag('parameter', false, ' name="reason" string="true"') + '定位 keyboards_node 提前退出的代码路径与依赖' + tag('parameter', true) + ' '
    + tag('invoke', true) + ' ' + tag('calls', true);
  const parsed = model.parseDsmlToolCalls(sample);
  assert.equal(parsed.found, true);
  assert.equal(parsed.text, '先检查键盘节点脚本。\n');
  assert.equal(parsed.calls.length, 1);
  assert.equal(parsed.calls[0].name, 'robot_exec');
  assert.equal(parsed.calls[0].input.command, cmd);
  assert.equal(parsed.calls[0].input.reason, '定位 keyboards_node 提前退出的代码路径与依赖');
  assert.equal(model.cleanStreamText(sample), '先检查键盘节点脚本。\n');
  // 半截标记也要扣住，不能流式显示出来
  assert.equal(model.cleanStreamText('正文<' + bars + 'DSML' + bars + ' cal'), '正文');
  const recovered = model.recoverDsmlInContent([{ type: 'text', text: sample }]);
  assert.equal(recovered.calls.length, 1);
  assert.equal(recovered.content.filter((b) => b.type === 'tool_use')[0].name, 'robot_exec');
  // 该命令本身按全权限规则属于 normal（grep 搜索模式/管道/引号不再误拦）
  const risk = robotRead.classifyCommand(cmd);
  assert.equal(risk.tier, 'normal', JSON.stringify(risk.reasons));
});
