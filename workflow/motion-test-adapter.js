'use strict';
// npm run motion-test -- prepare SJ-21  (optional JSON options on stdin)
// execute reads {testId,mode,remote,params,...approvals}; observe reads {record,observation}.
const flow = require('./motion-test-workflow');
const fs = require('node:fs');
async function main() {
  const args = process.argv.slice(2);
  const [action = 'list', testId] = args.filter(arg => arg !== '--debug');
  if (action === 'list') return flow.list({});
  const input = JSON.parse(process.stdin.isTTY ? '{}' : fs.readFileSync(0,'utf8').trim() || '{}');
  const ctx = {debug:args.includes('--debug'),remote:input.remote,disabledJointIds:input.disabledJointIds,log:msg => console.error(msg)};
  if (testId) input.testId = testId;
  if (action === 'prepare') return flow.prepare(ctx,input);
  if (action === 'execute') {
    const prepared = flow.prepare(ctx,input);
    if (prepared.mode === 'remote' && input.robotBinding !== prepared.robotBinding) throw Error('ROBOT_CHANGED');
    return flow.execute(ctx,prepared,input);
  }
  if (action === 'observe') return flow.observe(ctx,input.record,input.observation);
  if (action === 'report') return flow.report(input.record);
  throw Error('list | prepare | execute | observe | report');
}
main().then(out => console.log(typeof out === 'string' ? out : JSON.stringify(out,null,2)))
  .catch(err => { console.error(err.message); process.exitCode = 1; });
