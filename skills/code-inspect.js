'use strict';
/**
 * code-inspect —— 学生实验脚本只读静态体检（R0，支持本机与远端 SSH）。
 *
 * 检查内容（全程不执行学生代码顶层逻辑、不修改文件、不写 .pyc）：
 *   1) 白名单路径与敏感文件阻断（绝不碰 offset.yaml / bodyhub / 系统目录）；
 *   2) 读取源码、大小、行数与 SHA-256（供后续补丁防并发覆盖 baseHash 校验）；
 *   3) Python AST 内存静态语法解析（兼容 Python 2.7 / 3.x）；
 *   4) import 依赖可发现性检查（find_spec / pkgutil，不 import 执行模块）；
 *   5) ROS 话题/服务字面量与官方清单对照（自动捕获拼写错误并给建议）；
 *   6) 运动与力矩风险静态扫描（判断脚本是否涉及关节运动，防止误把静态复测当实机通过）；
 *   7) 可选读取日志或用户粘贴的 Traceback，并与脚本行号关联。
 */

const fsDefault = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const safety = require('./safety.js');
const sshRun = require('./ssh-run.js');
const common = require('./code-common.js');
const actionFrames = require('./code/action-frames.js');

const INSPECTOR_PY_PATH = path.join(__dirname, '..', 'tools', 'student_code_inspector.py');

const id = 'code-inspect';
const title = '学生实验脚本只读静态体检（R0）';
const description = '只读检查白名单目录内的实验脚本：语法、依赖可发现性、ROS 话题拼写、运动风险与 Traceback';
const inputs = {
  targetPath: 'string，目标脚本路径（远端需绝对路径或 ~/；本地需在白名单目录内）',
  mode: 'string，auto | local | remote，默认 auto（有 ctx.remote.host 走 remote）',
  allowedRoots: 'string[]，可选，覆盖允许的实验根目录白名单',
  pythonBin: 'string，可选，指定目标 Python 解释器（如 python3 / python）',
  logPath: 'string，可选，关联日志文件路径（只读）',
  errorText: 'string，可选，用户粘贴的报错/Traceback 文本',
  maxBytes: 'number，可选，默认 262144（256 KB）'
};

function loadInspectorPySource() {
  return fsDefault.readFileSync(INSPECTOR_PY_PATH, 'utf8').replace(/\r\n?/g, '\n');
}

function buildRemotePythonExecBlock(cmdName, envExports) {
  const pyB64 = Buffer.from(loadInspectorPySource(), 'utf8').toString('base64');
  return [
    // ROS setup.bash（尤其是 Kinetic 的 1.ros_distro.sh）可能引用未定义环境变量，
    // 绝不能在 source 之前开启 set -u，否则会直接以 code=1 中止且丢失 stderr。
    'set +u',
    'for _ros_setup in /opt/ros/kinetic/setup.bash /opt/ros/noetic/setup.bash /opt/ros/melodic/setup.bash; do',
    '  if [ -f "$_ros_setup" ]; then . "$_ros_setup" >/dev/null 2>&1 || true; break; fi',
    'done',
    'for _ws_setup in "$HOME/robot_ros_application/catkin_ws/devel/setup.bash" "$HOME/robot_ros_application_newest/catkin_ws/devel/setup.bash" "$HOME/catkin_ws/devel/setup.bash"; do',
    '  if [ -f "$_ws_setup" ]; then . "$_ws_setup" >/dev/null 2>&1 || true; break; fi',
    'done',
    ...envExports,
    `ROBAN_INSPECTOR_CMD=${sshRun.shQuote(cmdName)}`,
    `INSPECTOR_PY_B64=${sshRun.shQuote(pyB64)}`,
    'PY_BIN=""',
    'if [ -n "${PREFERRED_PY:-}" ] && command -v "$PREFERRED_PY" >/dev/null 2>&1; then PY_BIN="$PREFERRED_PY";',
    // ROS Kinetic / Melodic 绑定 Python 2.7，优先选 python，避免误用无 rospy 的 python3。
    'elif [ "${ROS_DISTRO:-}" = "kinetic" ] || [ "${ROS_DISTRO:-}" = "melodic" ]; then',
    '  if command -v python >/dev/null 2>&1; then PY_BIN="python"; elif command -v python3 >/dev/null 2>&1; then PY_BIN="python3"; fi',
    'elif command -v python3 >/dev/null 2>&1; then PY_BIN="python3";',
    'elif command -v python >/dev/null 2>&1; then PY_BIN="python"; fi',
    'if [ -z "$PY_BIN" ]; then echo \'{"ok":false,"code":"NO_PYTHON","error":"远端未找到 python/python3"}\'; exit 0; fi',
    'export ROBAN_INSPECTOR_CMD INSPECTOR_PY_B64',
    // 传原始 UTF-8 bytes 给 compile()，同时兼容 Python 2.7（避免 unicode + coding 声明报 SyntaxError）与 Python 3.x。
    '"$PY_BIN" -c "import base64, os; exec(compile(base64.b64decode(os.environ[\'INSPECTOR_PY_B64\']), \'student_code_inspector.py\', \'exec\'))"'
  ].join('\n');
}

function detectLocalPython(preferredBin) {
  const candidates = preferredBin
    ? [preferredBin]
    : (process.platform === 'win32' ? ['python', 'python3', 'py'] : ['python3', 'python']);

  for (const bin of candidates) {
    try {
      const args = bin === 'py' ? ['-3', '--version'] : ['--version'];
      const probe = spawnSync(bin, args, { encoding: 'utf8', timeout: 5000 });
      if (!probe.error && probe.status === 0) {
        return { bin, prefixArgs: bin === 'py' ? ['-3'] : [] };
      }
    } catch (_) { /* try next */ }
  }
  return null;
}

function runLocalPythonAnalysis(source, targetPath, preferredBin) {
  const py = detectLocalPython(preferredBin);
  if (!py) {
    return {
      available: false,
      pythonVersion: null,
      executable: null,
      rosDistro: process.env.ROS_DISTRO || null,
      syntax: { ok: null, errorType: null, line: null, offset: null, message: '本机未找到可用 Python 解释器', text: null },
      imports: []
    };
  }
  const proc = spawnSync(py.bin, [...py.prefixArgs, INSPECTOR_PY_PATH, 'analyze'], {
    input: source,
    encoding: 'utf8',
    timeout: 10000,
    env: {
      ...process.env,
      PYTHONIOENCODING: 'utf-8',
      ROBAN_SCRIPT_PATH: targetPath
    }
  });
  if (proc.error || proc.status !== 0) {
    return {
      available: false,
      pythonVersion: null,
      executable: py.bin,
      rosDistro: process.env.ROS_DISTRO || null,
      syntax: {
        ok: null,
        errorType: 'AnalyzerError',
        line: null,
        offset: null,
        message: (proc.stderr || (proc.error && proc.error.message) || '静态语法分析器运行失败').trim().slice(0, 300),
        text: null
      },
      imports: []
    };
  }
  try {
    const parsed = JSON.parse(proc.stdout);
    return { available: true, ...parsed };
  } catch (err) {
    return {
      available: false,
      pythonVersion: null,
      executable: py.bin,
      rosDistro: null,
      syntax: { ok: null, errorType: 'ParseError', line: null, offset: null, message: err.message, text: null },
      imports: []
    };
  }
}

function buildRemoteInspectScript({ targetPath, allowedRoots, logPath, pythonBin, maxBytes }) {
  const rootsJson = JSON.stringify(allowedRoots || []);
  return buildRemotePythonExecBlock('inspect', [
    `export TARGET_PATH=${sshRun.shQuote(targetPath)}`,
    `export LOG_PATH=${sshRun.shQuote(logPath || '')}`,
    `export MAX_BYTES=${Number(maxBytes || common.MAX_CODE_BYTES)}`,
    `export ALLOWED_ROOTS_JSON=${sshRun.shQuote(rootsJson)}`,
    `PREFERRED_PY=${sshRun.shQuote(pythonBin || '')}`
  ]);
}

function analyzeJsonSyntax(content) {
  try {
    JSON.parse(content);
    return { ok: true, errorType: null, line: null, offset: null, message: null, text: null };
  } catch (err) {
    return { ok: false, errorType: 'JSONSyntaxError', line: null, offset: null, message: err.message, text: null };
  }
}

function buildFindings({ ext, syntax, imports, rosRefs, motionRisk, actionAnalysis, traceback, logError }) {
  const findings = [];

  if (syntax && syntax.ok === false) {
    findings.push({
      id: 'syntax_error',
      ruleId: 'R002',
      checkId: 'PY-03',
      severity: 'blocking',
      category: 'student_software',
      line: syntax.line,
      message: `${ext === '.json' ? 'JSON' : 'Python'} 静态语法检查失败：${syntax.errorType || 'SyntaxError'}${syntax.line ? `（第 ${syntax.line} 行）` : ''} — ${syntax.message || ''}`,
      suggestion: '先修复语法错误，再重新静态检查。'
    });
  }

  for (const imp of imports || []) {
    if (imp.status === 'missing') {
      findings.push({
        id: `missing_import_${imp.root}`,
        ruleId: 'PY-04',
        checkId: 'PY-04',
        severity: 'blocking',
        category: 'student_software',
        line: imp.line,
        message: `未在目标 Python 环境中找到导入模块 "${imp.module}"（第 ${imp.line} 行）`,
        suggestion: `检查模块名拼写、是否已 source ROS setup.bash，或确认目标解释器是否已安装 ${imp.root}。`
      });
    }
  }

  for (const ref of rosRefs || []) {
    if (ref.status === 'suspected_typo') {
      findings.push({
        id: `ros_typo_${ref.line}_${ref.name}`,
        ruleId: 'ROS-03',
        checkId: 'ROS-03',
        severity: 'blocking',
        category: 'student_software',
        line: ref.line,
        message: `第 ${ref.line} 行引用的 ROS 名称 "${ref.name}" 不在官方清单中，疑似拼写错误`,
        suggestion: `建议核对并修改为 "${ref.suggestion}"${ref.purpose ? `（${ref.purpose}）` : ''}。`,
        expected: ref.suggestion,
        actual: ref.name
      });
    }
  }

  if (motionRisk && motionRisk.forbiddenHits.length) {
    for (const hit of motionRisk.forbiddenHits) {
      findings.push({
        id: `forbidden_call_${hit.id}_${hit.line}`,
        ruleId: 'SAFETY-FORBIDDEN',
        checkId: 'SAFETY',
        severity: 'warning',
        category: 'safety_notice',
        line: hit.line,
        message: `第 ${hit.line} 行检测到高风险/禁止自动操作模式：${hit.reason}`,
        suggestion: '不要自动执行该脚本，且补丁阶段将阻止新增此类调用。'
      });
    }
  }

  if (motionRisk && motionRisk.involvesMotion) {
    findings.push({
      id: 'script_involves_motion',
      ruleId: 'SAFETY-R3',
      checkId: 'SAFETY',
      severity: 'info',
      category: 'safety_notice',
      line: motionRisk.hits[0] ? motionRisk.hits[0].line : null,
      message: `脚本包含 ${motionRisk.hits.length} 处可能触发机器人运动/状态机切换的调用（如 ${motionRisk.hits[0].label}）`,
      suggestion: '受控代码修复后仅执行静态复测（partial_motion_unverified），不得自动运行该脚本，实机运行前需走 R3 人工确认与急停准备。'
    });
  }

  if (actionAnalysis && Array.isArray(actionAnalysis.findings) && actionAnalysis.findings.length) {
    for (const af of actionAnalysis.findings) {
      findings.push(af);
    }
  }

  if (traceback && traceback.hasTraceback) {
    const targetFrame = (traceback.frames || []).slice().reverse().find((f) => f.matchesTarget) || traceback.frames[traceback.frames.length - 1];
    findings.push({
      id: 'runtime_traceback',
      ruleId: 'PY-06',
      checkId: 'PY-06',
      severity: 'warning',
      category: 'student_software',
      line: targetFrame ? targetFrame.line : null,
      message: `运行日志包含异常 ${traceback.errorType || 'Error'}${traceback.errorMessage ? `：${traceback.errorMessage}` : ''}${targetFrame ? `（定位到 ${targetFrame.file}:${targetFrame.line}）` : ''}`,
      suggestion: '结合源码对应行与 ROS/设备只读状态联合定位。'
    });
  }

  if (logError) {
    findings.push({
      id: 'log_read_warning',
      ruleId: 'PY-06',
      checkId: 'PY-06',
      severity: 'info',
      category: 'robot_software',
      line: null,
      message: `附加日志未能读取：${logError}`,
      suggestion: '可检查日志路径或直接粘贴终端报错文本。'
    });
  }

  return findings;
}

async function run(ctx, input = {}) {
  const safeCtx = ctx || { log: () => {} };
  const log = typeof safeCtx.log === 'function' ? safeCtx.log : () => {};

  const review = safety.assertActionAllowed(safeCtx, 'code-inspect', { execute: true });
  const requestedMode = input.mode || 'auto';
  const mode = requestedMode === 'auto'
    ? (safeCtx.remote && safeCtx.remote.host ? 'remote' : 'local')
    : requestedMode;
  if (mode !== 'local' && mode !== 'remote') {
    throw common.makeError(`不支持的 mode：${mode}`, 'INVALID_MODE', 400);
  }

  const maxBytes = Number(input.maxBytes || common.MAX_CODE_BYTES);
  const pythonBin = common.validatePythonBin(input.pythonBin);
  const user = (safeCtx.remote && safeCtx.remote.user) || 'lemon';
  const pathCheck = common.validateTargetPath(input.targetPath, {
    mode,
    purpose: 'inspect',
    allowedRoots: input.allowedRoots || safeCtx.codeAllowlist,
    user
  });

  let validatedLogPath = null;
  if (input.logPath) {
    validatedLogPath = common.validateTargetPath(input.logPath, {
      mode,
      purpose: 'log',
      allowedRoots: input.allowedRoots || safeCtx.codeAllowlist,
      user
    }).normalized;
  }

  let content = '';
  let realPath = pathCheck.normalized;
  let sizeBytes = 0;
  let baseHash = '';
  let pyAnalysis = null;
  let logText = '';
  let logError = null;
  let pythonEnv = { version: null, executable: null, rosDistro: null };

  if (mode === 'local') {
    const fs = (safeCtx && safeCtx.fs) || fsDefault;
    if (!fs.existsSync(pathCheck.normalized)) {
      throw common.makeError(`目标文件不存在：${pathCheck.normalized}`, 'FILE_NOT_FOUND', 404);
    }
    const stat = fs.statSync(pathCheck.normalized);
    if (!stat.isFile()) {
      throw common.makeError(`目标路径不是普通文件：${pathCheck.normalized}`, 'NOT_A_FILE', 400);
    }
    realPath = typeof fs.realpathSync === 'function' ? fs.realpathSync(pathCheck.normalized) : pathCheck.normalized;
    // 防符号链接逃逸到白名单外
    common.validateTargetPath(realPath, {
      mode: 'local',
      purpose: 'inspect',
      allowedRoots: pathCheck.allowedRoots
    });
    if (stat.size > maxBytes) {
      throw common.makeError(`文件体积超过上限（${maxBytes} bytes）`, 'FILE_TOO_LARGE', 413);
    }
    content = fs.readFileSync(realPath, 'utf8');
    sizeBytes = Buffer.byteLength(content, 'utf8');
    baseHash = common.sha256(content);

    if (pathCheck.ext === '.py') {
      pyAnalysis = runLocalPythonAnalysis(content, realPath, pythonBin);
      pythonEnv = {
        version: pyAnalysis.pythonVersion || null,
        executable: pyAnalysis.executable || null,
        rosDistro: pyAnalysis.rosDistro || null
      };
    }

    if (validatedLogPath) {
      if (fs.existsSync(validatedLogPath) && fs.statSync(validatedLogPath).isFile()) {
        const buf = fs.readFileSync(validatedLogPath);
        logText = buf.slice(0, common.MAX_LOG_BYTES).toString('utf8');
      } else {
        logError = `日志文件不存在：${validatedLogPath}`;
      }
    }
  } else {
    const script = buildRemoteInspectScript({
      targetPath: pathCheck.normalized,
      allowedRoots: pathCheck.allowedRoots,
      logPath: validatedLogPath,
      pythonBin,
      maxBytes
    });
    const exec = safeCtx.sshRun || sshRun;
    const res = await exec.run(safeCtx, { command: 'bash -s', input: script, timeoutMs: 25000 });
    if (res.code !== 0) {
      throw common.makeError(
        `远端脚本检查失败 (code=${res.code})：${(res.stderr || res.stdout || '').trim().slice(0, 300)}`,
        'REMOTE_INSPECT_FAILED',
        502
      );
    }
    let payload;
    try {
      payload = JSON.parse(String(res.stdout || '').trim());
    } catch (err) {
      throw common.makeError(`无法解析远端检查输出：${err.message}`, 'REMOTE_PARSE_FAILED', 502);
    }
    if (!payload.ok) {
      const statusMap = { FILE_NOT_FOUND: 404, SYMLINK_ESCAPE: 403, FILE_TOO_LARGE: 413 };
      throw common.makeError(payload.error || '远端脚本检查失败', payload.code || 'REMOTE_ERROR', statusMap[payload.code] || 400);
    }
    realPath = payload.realPath || pathCheck.normalized;
    common.validateTargetPath(realPath, {
      mode: 'remote',
      purpose: 'inspect',
      allowedRoots: pathCheck.allowedRoots,
      user
    });
    content = Buffer.from(payload.contentB64 || '', 'base64').toString('utf8');
    sizeBytes = Number(payload.sizeBytes || Buffer.byteLength(content, 'utf8'));
    baseHash = payload.baseHash || common.sha256(content);
    pythonEnv = {
      version: payload.pythonVersion || null,
      executable: payload.executable || null,
      rosDistro: payload.rosDistro || null
    };
    if (pathCheck.ext === '.py' && payload.analysis) {
      pyAnalysis = payload.analysis;
    }
    if (payload.logB64) {
      logText = Buffer.from(payload.logB64, 'base64').toString('utf8');
    }
    logError = payload.logError || null;
  }

  let syntax = { ok: true, errorType: null, line: null, offset: null, message: null, text: null };
  let imports = [];
  if (pathCheck.ext === '.py') {
    syntax = (pyAnalysis && pyAnalysis.syntax) || { ok: null, errorType: null, line: null, offset: null, message: '未执行语法分析', text: null };
    imports = (pyAnalysis && Array.isArray(pyAnalysis.imports)) ? pyAnalysis.imports : [];
  } else if (pathCheck.ext === '.json') {
    syntax = analyzeJsonSyntax(content);
  }

  const rosRefs = pathCheck.ext === '.py' || pathCheck.ext === '.launch' || pathCheck.ext === '.yaml' || pathCheck.ext === '.yml'
    ? common.analyzeRosReferences(content, {
        caller: 'code-inspect',
        kbDir: safeCtx && safeCtx.kbDir,
        recordTelemetry: !safeCtx || safeCtx.recordTelemetry !== false
      })
    : [];
  const motionRisk = common.scanMotionRisk(content);
  const actionAnalysis = pathCheck.ext === '.py'
    ? actionFrames.analyzeActionFrames(pyAnalysis)
    : actionFrames.analyzeActionFrames(null);
  if (actionAnalysis.hasActionCalls && !motionRisk.involvesMotion) {
    motionRisk.involvesMotion = true;
  }
  const combinedLog = [logText, input.errorText || ''].filter(Boolean).join('\n');
  const basename = mode === 'remote' ? path.posix.basename(realPath) : path.basename(realPath);
  const traceback = common.parseTraceback(combinedLog, basename);
  const findings = buildFindings({
    ext: pathCheck.ext,
    syntax,
    imports,
    rosRefs,
    motionRisk,
    actionAnalysis,
    traceback,
    logError
  });

  const blockingCount = findings.filter((f) => f.severity === 'blocking').length;
  const warningCount = findings.filter((f) => f.severity === 'warning').length;
  const lineCount = content ? content.replace(/\r\n/g, '\n').split('\n').length : 0;

  const result = {
    ok: true,
    mode,
    targetPath: pathCheck.normalized,
    realPath,
    ext: pathCheck.ext,
    baseHash,
    sizeBytes,
    lineCount,
    content,
    pythonEnv,
    syntax,
    imports,
    rosRefs,
    motionRisk,
    actionAnalysis,
    traceback,
    findings,
    summary: {
      status: blockingCount > 0 ? 'FAIL' : (warningCount > 0 ? 'WARN' : 'PASS'),
      blockingCount,
      warningCount,
      totalFindings: findings.length,
      involvesMotion: motionRisk.involvesMotion
    },
    safety: {
      approved: review.approved,
      rulesSha256: review.rules.sha256
    },
    inspectedAt: new Date().toISOString()
  };

  log(`[code-inspect] mode=${mode} file=${basename} status=${result.summary.status} findings=${findings.length} motion=${motionRisk.involvesMotion}`);
  return { state: { codeInspect: result }, ...result };
}

module.exports = {
  id,
  title,
  description,
  inputs,
  run,
  INSPECTOR_PY_PATH,
  buildRemotePythonExecBlock,
  runLocalPythonAnalysis
};
