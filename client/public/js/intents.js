export const QUICK_ACTIONS = [
  {
    id: 'selfcheck',
    label: '只读自检',
    desc: '关节 · BodyHub · 相机 · 电源',
    icon: 'stethoscope',
    tone: '',
    key: '/selfcheck',
    intent: { kind: 'workflow', mode: 'selfcheck', requiresRobot: true }
  },
  {
    id: 'plan',
    label: '修复计划',
    desc: '故障分组 + 知识库检索',
    icon: 'book',
    tone: 'blue',
    key: '/plan',
    intent: { kind: 'workflow', mode: 'plan', requiresRobot: true }
  },
  {
    id: 'auto',
    label: '自动修复',
    desc: '完整 dry-run，不接触机器人',
    icon: 'shield-check',
    tone: 'violet',
    key: '/auto',
    intent: { kind: 'workflow', mode: 'auto', requiresRobot: true }
  },
  {
    id: 'calibrate',
    label: '零位标定',
    desc: '人工测量，生成候选补丁',
    icon: 'sliders',
    tone: 'orange',
    key: '/calibrate',
    intent: { kind: 'navigate', page: 'calibration', tab: 'calibrate' }
  },
  {
    id: 'diagnosis',
    label: '视觉诊断',
    desc: '描述 + 图片 + 只读证据',
    icon: 'camera',
    tone: 'blue',
    key: '/diagnose',
    intent: { kind: 'navigate', page: 'diagnosis' }
  }
];

export const SLASH_COMMANDS = [
  { name: 'selfcheck', desc: '只读自检与归因', icon: 'stethoscope', run: 'selfcheck' },
  { name: 'plan', desc: '故障分组 + 知识库修复计划', icon: 'book', run: 'plan' },
  { name: 'auto', desc: '完整流程 dry-run，不动机器人', icon: 'shield-check', run: 'auto' },
  { name: 'repair', desc: '请求执行修复（需要二次确认）', icon: 'zap', run: 'approval' },
  { name: 'calibrate', desc: '零位标定（人工在环）', icon: 'sliders', run: 'calibrate' },
  { name: 'identify', desc: '手动转动识别关节 ID', icon: 'cpu', run: 'identify' },
  { name: 'diagnose', desc: '视觉 + 自然语言泛用诊断', icon: 'camera', run: 'diagnosis' },
  { name: 'report', desc: '打开历史报告', icon: 'file-text', run: 'reports' },
  { name: 'kb', desc: '浏览知识库经验', icon: 'book', run: 'kb' },
  { name: 'safety', desc: '查看 ATTENTION 安全规则', icon: 'shield', run: 'safety' },
  { name: 'connect', desc: '登记机器人地址', icon: 'wifi', run: 'connect' },
  { name: 'demo', desc: '用合成证据运行一次演示', icon: 'sparkles', run: 'demo' },
  { name: 'model', desc: '模型与 API Key 设置', icon: 'sliders', run: 'model' }
];

const WORKFLOW_INTENTS = {
  selfcheck: { kind: 'workflow', mode: 'selfcheck', requiresRobot: true },
  plan: { kind: 'workflow', mode: 'plan', requiresRobot: true },
  auto: { kind: 'workflow', mode: 'auto', requiresRobot: true },
  probe: { kind: 'workflow', mode: 'probe', requiresRobot: true },
  repair: { kind: 'approval', requiresRobot: true }
};

export function slashMatches(query = '') {
  const q = String(query || '').replace(/^\//, '').toLowerCase();
  if (!q) return SLASH_COMMANDS.slice();
  return SLASH_COMMANDS.filter((item) => item.name.startsWith(q) || item.desc.includes(q));
}

export function slashCommand(name) {
  return SLASH_COMMANDS.find((item) => item.name === String(name || '').replace(/^\//, ''));
}

export function inferIntent(raw) {
  const text = String(raw || '').trim();
  if (!text) return { kind: 'empty', label: '' };
  if (text === '/') return { kind: 'command' };

  if (text.startsWith('/')) {
    const first = text.slice(1).split(/\s+/)[0].toLowerCase();
    if (first in WORKFLOW_INTENTS) {
      return { ...WORKFLOW_INTENTS[first], origin: 'slash' };
    }
    if (first === 'repair' || first === 'apply') {
      return { kind: 'approval', requiresRobot: true, origin: 'slash' };
    }
    if (first === 'calibrate') return { kind: 'navigate', page: 'calibration', tab: 'calibrate', origin: 'slash' };
    if (first === 'identify') return { kind: 'navigate', page: 'calibration', tab: 'identify', origin: 'slash' };
    if (first === 'diagnose' || first === 'visual') return { kind: 'navigate', page: 'diagnosis', origin: 'slash' };
    if (first === 'report' || first === 'reports') return { kind: 'navigate', page: 'reports', origin: 'slash' };
    if (first === 'kb') return { kind: 'navigate', page: 'kb', origin: 'slash' };
    if (first === 'safety') return { kind: 'navigate', page: 'safety', origin: 'slash' };
    if (first === 'connect') return { kind: 'connect', origin: 'slash' };
    if (first === 'demo') return { kind: 'demo', origin: 'slash' };
    if (first === 'model') return { kind: 'model', origin: 'slash' };
    return { kind: 'unknown', origin: 'slash', slash: first };
  }

  if (/取消|停止运行|停止任务|停一下/.test(text)) return { kind: 'cancel' };
  if (/模型设置|接入模型|API\s*Key|apiKey/i.test(text)) return { kind: 'model' };
  if (/演示|demo/i.test(text)) return { kind: 'demo' };

  if (/视觉|看图|图片|照片|摄像头|画面|拍一张/.test(text)) {
    return { kind: 'navigate', page: 'diagnosis' };
  }
  if (/关节.*识别|识别.*关节|不知道.*(id|编号)|哪个关节/.test(text)) {
    return { kind: 'navigate', page: 'calibration', tab: 'identify' };
  }
  if (/标定|零点|零位|offset/i.test(text)) {
    return { kind: 'navigate', page: 'calibration', tab: 'calibrate' };
  }
  if (/确认执行|真正修复|开始修复|执行修复|真修|帮我修|修复一下|apply/i.test(text)) {
    return { kind: 'approval', requiresRobot: true };
  }
  if (/修复|自动修复|repair/i.test(text)) {
    return { kind: 'workflow', mode: 'auto', requiresRobot: true };
  }
  if (/计划|plan|知识库.*(修|方案)/i.test(text)) {
    return { kind: 'workflow', mode: 'plan', requiresRobot: true };
  }
  if (/自检|检查|体检|状态|健康|诊断/.test(text)) {
    return { kind: 'workflow', mode: 'selfcheck', requiresRobot: true };
  }
  if (/报告|历史记录|上次/.test(text)) return { kind: 'navigate', page: 'reports' };
  if (/知识库|案例|经验|kb/i.test(text)) return { kind: 'navigate', page: 'kb' };
  if (/安全|规则|attention/i.test(text)) return { kind: 'navigate', page: 'safety' };
  if (/连接|ip|地址|机器人地址/i.test(text)) return { kind: 'connect' };
  if (/^(你好|hi|hello|嗨|在吗)[!！。\s]*$/i.test(text)) return { kind: 'chat' };
  return { kind: 'unknown' };
}

export function intentLabel(intent) {
  if (!intent) return '只读';
  if (intent.kind === 'empty') return '安全优先';
  if (intent.kind === 'command') return '命令';
  if (intent.kind === 'model') return '模型设置';
  if (intent.kind === 'workflow') {
    return {
      selfcheck: '只读',
      probe: '只读 · 探测',
      plan: '只读 · 计划',
      auto: '修复 · dry-run'
    }[intent.mode] || '只读';
  }
  if (intent.kind === 'approval') return '修复 · 需确认';
  if (intent.kind === 'navigate') {
    return {
      calibration: '人工在环',
      diagnosis: '多证据诊断',
      kb: '知识库',
      reports: '报告',
      safety: '安全规则'
    }[intent.page] || '页面';
  }
  if (intent.kind === 'demo') return '演示';
  if (intent.kind === 'connect') return '连接';
  if (intent.kind === 'cancel') return '取消';
  if (intent.kind === 'chat') return '对话';
  return '未识别';
}

export function intentTone(intent) {
  if (!intent) return '';
  if (intent.kind === 'approval') return 'is-orange';
  if (intent.kind === 'navigate' && ['calibration', 'diagnosis'].includes(intent.page)) return 'is-violet';
  if (intent.kind === 'workflow' && intent.mode === 'auto') return 'is-violet';
  return '';
}

export function intentModeName(kind, extra = {}) {
  if (kind === 'workflow') return `workflow:${extra.mode}`;
  return kind;
}
