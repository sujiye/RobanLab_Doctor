import { ensureSession } from '../store.js';
import { addUserMessage } from './messages.js';
import { startActionRun } from './runs.js';

async function runDemo(userText) {
  const session = ensureSession();
  addUserMessage(userText || '运行演示');
  const result = await startActionRun({
    action: 'demo',
    scenario: 'camera',
    label: '演示 · 下巴相机故障',
    userText: null,
    addChat: true
  });
  if (!result) return;
}

export { runDemo };
