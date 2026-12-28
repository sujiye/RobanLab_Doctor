import { state, ensureSession, addMessage, setSessionTitleFromText } from '../store.js';
import { icon } from '../icons.js';

const MODE_LABEL = {
  probe: '只读探测',
  selfcheck: '只读自检',
  diagnose: '只读诊断',
  all: '完整自检报告',
  plan: '修复计划',
  repair: '修复阶段 dry-run',
  verify: '修复与复检',
  auto: '自动修复 dry-run'
};

function addUserMessage(text) {
  const session = ensureSession();
  if (!text) return;
  addMessage(session, { role: 'user', text });
  setSessionTitleFromText(session, text);
}

function addAssistantText(text, actions = '') {
  const session = ensureSession();
  addMessage(session, { role: 'assistant', text, actions });
}

function suggestionActions() {
  return `<button class="btn btn-ghost btn-sm" data-action="quick-intent" data-intent="selfcheck">${icon('stethoscope')}只读自检</button>
    <button class="btn btn-ghost btn-sm" data-action="quick-intent" data-intent="plan">${icon('book')}修复计划</button>
    <button class="btn btn-ghost btn-sm" data-action="run-demo">${icon('sparkles')}运行演示</button>
    ${state.model && state.model.configured ? '' : `<button class="btn btn-ghost btn-sm" data-action="open-model">${icon('sliders')}接入模型</button>`}`;
}

export { addUserMessage, addAssistantText, suggestionActions, MODE_LABEL };
