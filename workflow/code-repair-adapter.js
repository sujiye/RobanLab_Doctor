'use strict';
/**
 * 学生实验代码诊断与受控修复 CLI。
 *
 * 用法：
 *   # 本机只读静态检查（离线/演示；--allow-root 仅兼容保留，已不再限制目录）
 *   node workflow/code-repair-adapter.js inspect --local --file ./sandbox/demo.py
 *
 *   # 远端机器人脚本静态检查
 *   ROBAN_HOST=<ROBOT_IP> node workflow/code-repair-adapter.js inspect --file ~/student_ws/demo.py
 *
 *   # 预演补丁（生成 Diff + 静态语法预检，不写入）
 *   node workflow/code-repair-adapter.js preview --local --allow-root ./sandbox \
 *     --file ./sandbox/demo.py --replace-old "/chin_cam/image" --replace-new "/chin_camera/image"
 *
 *   # 确认写入（需显式 --confirm 与 --base-hash）
 *   node workflow/code-repair-adapter.js apply --local --allow-root ./sandbox \
 *     --file ./sandbox/demo.py --base-hash <SHA256> --edits-file patch.json --confirm
 *
 *   # 回滚到备份
 *   node workflow/code-repair-adapter.js rollback --local --allow-root ./sandbox \
 *     --file ./sandbox/demo.py --backup <backupPath> --confirm
 */

const fs = require('fs');
const { makeCtx } = require('./harness-adapter.example.js');
const { TASKS, runTask } = require('./code-repair-workflow.js');

function argValue(argv, name) {
  const index = argv.indexOf(name);
  if (index >= 0) return argv[index + 1];
  const prefix = `${name}=`;
  const hit = argv.find((item) => item.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : undefined;
}

function argValues(argv, name) {
  const out = [];
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === name && i + 1 < argv.length) {
      out.push(argv[i + 1]);
      i += 1;
    } else if (argv[i].startsWith(`${name}=`)) {
      out.push(argv[i].slice(name.length + 1));
    }
  }
  return out;
}

function usage() {
  console.log([
    '用法:',
    '  node workflow/code-repair-adapter.js inspect --file <path> [--local] [--allow-root <dir>] [--log <path>] [--error "..."]',
    '  node workflow/code-repair-adapter.js diagnose --file <path> [--symptom "..."] [--error "..."] [--model <name>] [--base-url <url>] [--local] [--allow-root <dir>]',
    '  node workflow/code-repair-adapter.js generate-fix --file <path> --diagnosis-file <diagnose.json> [--local] [--allow-root <dir>]',
    '  node workflow/code-repair-adapter.js cycle --file <path> [--max-cycles 3] [--confirm] [--local] [--allow-root <dir>]',
    '  node workflow/code-repair-adapter.js preview --file <path> (--edits-file <json> | --replace-old <s> --replace-new <s>) [--local] [--allow-root <dir>]',
    '  node workflow/code-repair-adapter.js apply --file <path> --base-hash <sha256> (--edits-file <json> | --replace-old <s> --replace-new <s>) --confirm [--recheck] [--local] [--allow-root <dir>]',
    '  node workflow/code-repair-adapter.js rollback --file <path> --backup <backupPath> --confirm [--local] [--allow-root <dir>]',
    '',
    '说明:',
    '  - 远端模式需通过环境变量 ROBAN_HOST=<IP> 指定机器人地址（不得从知识库读取）。',
    '  - 代码修复已取消目录白名单限制；--allow-root 仅兼容保留，不再生效；仍禁止 offset.yaml/bodyhub/系统与密钥文件。',
    '  - diagnose 模式需设置 ROBAN_MODEL_API_KEY 或 DEEPSEEK_API_KEY，仅只读排错。cycle 默认停在预演，--confirm 授权本次循环内的写入。',
    '  - 严禁修改 offset.yaml / bodyhub / 系统目录；apply/rollback 必须显式加 --confirm。'
  ].join('\n'));
}

function parseEdits(argv) {
  const editsFile = argValue(argv, '--edits-file');
  if (editsFile) {
    const raw = JSON.parse(fs.readFileSync(editsFile, 'utf8'));
    if (raw.fixer?.proposedPatch) return { edits: raw.fixer.proposedPatch.edits };
    if (Array.isArray(raw)) return { edits: raw };
    if (raw && Array.isArray(raw.edits)) return { edits: raw.edits };
    if (raw && typeof raw.newContent === 'string') return { newContent: raw.newContent };
    throw new Error('edits-file 必须是 edits 数组，或包含 edits/newContent 字段的对象');
  }
  const oldText = argValue(argv, '--replace-old');
  const newText = argValue(argv, '--replace-new');
  if (oldText !== undefined && newText !== undefined) {
    return { edits: [{ oldText, newText }] };
  }
  return {};
}

async function main() {
  const argv = process.argv.slice(2);
  const operation = argv.find((a) => !a.startsWith('--'));
  if (!operation || !['inspect', 'diagnose', 'generate-fix', 'cycle', 'preview', 'apply', 'rollback'].includes(operation)) {
    usage();
    process.exit(2);
  }

  const targetPath = argValue(argv, '--file');
  if (!targetPath) {
    console.error('[fatal] 缺少 --file <path>');
    usage();
    process.exit(2);
  }

  const isLocal = argv.includes('--local');
  const ctx = makeCtx({ quiet: true });
  if (!isLocal && !ctx.remote.host) {
    console.error('[fatal] 远端模式缺少 ROBAN_HOST（如需本地检查请加 --local）');
    usage();
    process.exit(2);
  }

  const allowedRoots = argValues(argv, '--allow-root');
  const patchSpec = (operation === 'preview' || operation === 'apply') ? parseEdits(argv) : {};

  const diagnosisFile = argValue(argv, '--diagnosis-file');
  const raw = diagnosisFile ? JSON.parse(fs.readFileSync(diagnosisFile, 'utf8').replace(/^\uFEFF/, '')) : {};
  const agent = raw.agent || raw;
  const out = await runTask(ctx, TASKS['roban-code-repair'], {
    operation,
    state: {
      operation,
      diagnosis: agent.diagnosis || agent,
      inspection: agent.inspection,
      maxCycles: argValue(argv, '--max-cycles'),
      recheckWithDiagnose: argv.includes('--recheck'),
      mode: isLocal ? 'local' : 'remote',
      targetPath,
      allowedRoots: allowedRoots.length ? allowedRoots : undefined,
      pythonBin: argValue(argv, '--python'),
      logPath: argValue(argv, '--log'),
      errorText: argValue(argv, '--error'),
      symptom: argValue(argv, '--symptom') || '',
      llm: {
        baseUrl: argValue(argv, '--base-url'),
        model: argValue(argv, '--model'),
        protocol: argValue(argv, '--protocol')
      },
      expectedBaseHash: argValue(argv, '--base-hash'),
      backupPath: argValue(argv, '--backup'),
      reason: argValue(argv, '--reason') || '',
      confirm: argv.includes('--confirm'),
      autoRollbackOnVerifyFail: argv.includes('--auto-rollback'),
      ...patchSpec
    }
  });

  console.log(JSON.stringify(out, null, 2));
}

if (require.main === module) {
  main().catch((err) => {
    console.error('[fatal]', err.code ? `[${err.code}]` : '', err.message);
    process.exit(1);
  });
}

module.exports = { main };
