'use strict';
// npm run motion-test -- prepare SJ-21  (optional JSON options on stdin)
// execute reads {motionPlanId,testId,mode,remote,params,...approvals}; observe reads {record,observation}.
const fs = require('node:fs');
const path = require('node:path');
const flow = require('./motion-test-workflow');
const degrade = require('../skills/motion-degrade');

const REPO_ROOT = path.resolve(__dirname, '..');

function plansDir() {
  const root = process.env.ROBAN_DATA_DIR ? path.resolve(process.env.ROBAN_DATA_DIR) : REPO_ROOT;
  return path.join(root, 'fleet', 'motion-plans');
}

function safePlanId(id) {
  const s = String(id || '').trim();
  if (!/^[A-Za-z0-9-]{8,64}$/.test(s)) return null;
  return s;
}

function pruneExpiredPlans(dir) {
  if (!fs.existsSync(dir)) return;
  const now = Date.now();
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith('.json')) continue;
    const full = path.join(dir, name);
    try {
      const stat = fs.statSync(full);
      if (now - stat.mtimeMs > 30 * 60 * 1000) fs.unlinkSync(full);
    } catch (_) { /* ignore */ }
  }
}

function savePlan(prepared) {
  const dir = plansDir();
  fs.mkdirSync(dir, { recursive: true });
  pruneExpiredPlans(dir);
  const file = path.join(dir, `${prepared.motionPlanId}.json`);
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(prepared), 'utf8');
  fs.renameSync(tmp, file);
  return file;
}

function loadAndConsumePlan(planId) {
  const id = safePlanId(planId);
  if (!id) throw Object.assign(new Error('PLAN_REQUIRED'), { code: 'PLAN_REQUIRED' });
  const dir = plansDir();
  const activePath = path.join(dir, `${id}.json`);
  const consumedPath = path.join(dir, `${id}.consumed.json`);
  if (!fs.existsSync(activePath)) {
    if (fs.existsSync(consumedPath)) {
      throw Object.assign(new Error('PLAN_CONSUMED'), { code: 'PLAN_CONSUMED' });
    }
    throw Object.assign(new Error('PLAN_REQUIRED'), { code: 'PLAN_REQUIRED' });
  }
  const prepared = JSON.parse(fs.readFileSync(activePath, 'utf8'));
  const consume = () => {
    try {
      fs.renameSync(activePath, consumedPath);
    } catch (err) {
      throw Object.assign(new Error('PLAN_CONSUMED'), { code: 'PLAN_CONSUMED', cause: err });
    }
  };
  return { prepared, consume };
}

async function main() {
  const args = process.argv.slice(2);
  const [action = 'list', testId] = args.filter(arg => arg !== '--debug');
  if (action === 'list') return flow.list({});
  const input = JSON.parse(process.stdin.isTTY ? '{}' : fs.readFileSync(0, 'utf8').trim() || '{}');
  const ctx = {
    debug: args.includes('--debug'),
    remote: input.remote,
    disabledJointIds: input.disabledJointIds,
    log: msg => console.error(msg)
  };
  if (testId) input.testId = testId;
  if (action === 'plan-suite') {
    return degrade.planInspectionSuite(input);
  }
  if (action === 'prepare') {
    const prepared = flow.prepare(ctx, input);
    savePlan(prepared);
    return prepared;
  }
  if (action === 'execute') {
    const mode = input.mode || 'simulate';
    if (input.motionPlanId) {
      const { prepared, consume } = loadAndConsumePlan(input.motionPlanId);
      if (prepared.mode === 'remote' && input.robotBinding && input.robotBinding !== prepared.robotBinding) {
        throw Object.assign(new Error('ROBOT_CHANGED'), { code: 'ROBOT_CHANGED' });
      }
      return flow.execute(ctx, prepared, input, consume);
    }
    // 实机 remote 执行必须先经 prepare 生成一次性计划并回传 motionPlanId；仅保留离线 simulate 便捷单步兼容
    if (mode === 'remote') {
      throw Object.assign(new Error('PLAN_REQUIRED'), { code: 'PLAN_REQUIRED' });
    }
    const prepared = flow.prepare(ctx, input);
    return flow.execute(ctx, prepared, input);
  }
  if (action === 'observe') return flow.observe(ctx, input.record, input.observation);
  if (action === 'report') return flow.report(input.record);
  throw Error('list | plan-suite | prepare | execute | observe | report');
}

if (require.main === module) {
  main().then(out => console.log(typeof out === 'string' ? out : JSON.stringify(out, null, 2)))
    .catch(err => { console.error(err.message); process.exitCode = 1; });
}

module.exports = { plansDir, savePlan, loadAndConsumePlan };
