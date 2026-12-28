import {
  esc,
  fmtClock,
  fmtDateTime,
  fmtDuration,
  fmtRelative,
  fmtNumber,
  summaryStatus,
  CHECK_META,
  CHECK_META as CHECK,
  severityPill,
  fileNameOf,
  markdown
} from './util.js';
import { icon, brandMark } from './icons.js';
import { QUICK_ACTIONS, inferIntent, intentLabel, intentTone, slashMatches } from './intents.js';
import { renderResultCards } from './cards.js';

/* ---------------------------- shared bits ------------------------------ */

export function latestRunOf(state, session) {
  if (!session || !session.runIds || !session.runIds.length) return null;
  for (let i = session.runIds.length - 1; i >= 0; i -= 1) {
    const run = state.runs.get(session.runIds[i]);
    if (run) return run;
  }
  return null;
}

export function latestProbeOf(state, session, { includeDemo = false } = {}) {
  if (!session || !session.runIds) return null;
  for (let i = session.runIds.length - 1; i >= 0; i -= 1) {
    const run = state.runs.get(session.runIds[i]);
    if (!run) continue;
    // 演示证据是合成的，不能用来宣称已连上真实机器人。
    if (!includeDemo && run.demo === true) continue;
    if (run.result && run.result.probe) return run.result.probe;
    if (run.patch && run.patch.probe) return run.patch.probe;
  }
  return null;
}

function attentionOk(state) {
  return Boolean(state.attention && state.attention.ok);
}

function runStateClass(run) {
  if (!run) return 'idle';
  if (run.status === 'running') return 'running';
  if (run.status === 'failed') return 'fail';
  if (run.status === 'completed') return 'ok';
  return 'idle';
}

function robotStateLabel(session, state) {
  const probe = latestProbeOf(state, session);
  if (!session || !session.robot) return '未连接';
  if (probe && probe.sshOk === false) return 'SSH 失败';
  if (session.robot.sshOk === false) return 'SSH 失败';
  if (probe && probe.bodyhubState) return probe.bodyhubState;
  if (session.robot.sshOk === true) return 'SSH 已验证';
  return '待验证';
}

function bodyhubDotClass(label) {
  if (['preReady', 'pause', 'SSH 已验证'].includes(label)) return 'ok';
  if (['error', 'SSH 失败'].includes(label)) return 'fail';
  if (label === '未连接') return '';
  return 'warn';
}

export function modePillHtml(intent) {
  return `<span class="mode-pill ${intentTone(intent)}" id="composer-mode">${icon('command', 'xs')}${esc(intentLabel(intent))}</span>`;
}

/* ------------------------------ sidebar -------------------------------- */

export function renderSidebar(state) {
  const session = state.sessions.find((item) => item.id === state.activeSessionId) || null;
  const attention = attentionOk(state);
  const sessions = [...state.sessions].sort((a, b) => b.updatedAt - a.updatedAt);
  const sessionHtml = sessions.length
    ? sessions.map((item) => {
        const active = item.id === state.activeSessionId;
        const running = item.status === 'running' || (state.run && state.run.status === 'running' && state.run.sessionId === item.id);
        const dotClass = running ? 'running'
          : item.status === 'success' ? 'ok'
          : item.status === 'stopped' ? 'warn'
          : item.status === 'fail' ? 'fail' : '';
        return `<button class="session-item ${active ? 'is-active' : ''}" data-action="select-session" data-session="${esc(item.id)}">
          <span class="session-dot ${dotClass}"></span>
          <span class="session-text">
            <span class="session-title">${esc(item.title)}</span>
            <span class="session-meta">${esc(fmtRelative(item.updatedAt))}${item.robot ? ' · ' + esc(item.robot.host) : ''}</span>
          </span>
        </button>`;
      }).join('')
    : '<div class="side-empty">还没有会话。新建会话后，从一次只读自检开始。</div>';

  const kbCount = state.status && state.status.counts ? state.status.counts.kbCases : null;
  const reportCount = state.status && state.status.counts ? state.status.counts.reports : null;
  const nav = [
    { page: 'kb', label: '知识库', iconName: 'book', badge: kbCount },
    { page: 'reports', label: '报告', iconName: 'file-text', badge: reportCount },
    { page: 'calibration', label: '零位标定', iconName: 'sliders', badge: null },
    { page: 'diagnosis', label: '视觉诊断', iconName: 'camera', badge: null },
    { page: 'safety', label: '安全规则', iconName: 'shield', badge: null }
  ].map((item) => `<a class="nav-item ${state.route === item.page ? 'is-active' : ''}" href="#/${item.page}" data-action="navigate" data-page="${item.page}">
    ${icon(item.iconName, 'nav-icon')}
    <span>${item.label}</span>
    ${item.badge != null ? `<span class="nav-badge">${item.badge}</span>` : ''}
  </a>`).join('');

  const robotLabel = robotStateLabel(session, state);
  const robotHost = session && session.robot ? session.robot.host : null;
  const robotTitle = !robotHost
    ? 'Roban 未连接'
    : robotLabel === 'SSH 失败'
      ? 'SSH 未连通'
      : robotLabel === '待验证'
        ? 'SSH 待验证'
        : robotLabel === 'SSH 已验证'
          ? 'SSH 已验证'
          : 'Roban 已连接';
  const theme = state.settings.theme;

  return `<div class="sidebar-inner">
    <div class="brand">
      ${brandMark}
      <div class="brand-text">
        <div class="brand-name">RobanLab <em>Doctor</em></div>
        <div class="brand-sub">Diagnostics Console</div>
      </div>
    </div>
    <button class="side-new" data-action="new-session">${icon('plus')}新建会话<span class="kbd" style="margin-left:auto">⌘N</span></button>
    <div class="side-scroll">
      <div class="side-section">
        <div class="side-label"><span>会话</span><span>${sessions.length}</span></div>
        <div class="session-list">${sessionHtml}</div>
      </div>
      <nav class="side-nav">
        <div class="side-label" style="margin:2px 0 6px"><span>工作区</span><span>${attention ? 'ATTENTION OK' : 'CHECK'}</span></div>
        ${nav}
      </nav>
    </div>
    <div class="sidebar-footer">
      <button class="robot-mini" data-action="connect" title="${robotHost ? '更换本次会话的机器人地址' : '登记机器人地址'}">
        <span class="robot-mini-icon">${icon('robot')}</span>
        <span class="robot-mini-text">
          <span class="robot-mini-title">${robotTitle}<span class="chip-dot ${bodyhubDotClass(robotLabel)}"></span></span>
          <span class="robot-mini-sub">${robotHost ? `${esc(robotHost)} · ${esc(robotLabel)}` : '点击登记 IP（仅本次会话）'}</span>
        </span>
      </button>
      <div class="side-tools">
        <button class="icon-btn" data-action="theme-toggle" title="${theme === 'dark' ? '切换到浅色' : '切换到深色'}">${icon(theme === 'dark' ? 'sun' : 'moon')}</button>
        <button class="icon-btn" data-action="open-settings" title="设置">${icon('settings')}</button>
        <span class="spacer"></span>
        <button class="icon-btn" data-action="navigate" data-page="safety" title="安全规则">${icon(attention ? 'shield-check' : 'alert-triangle')}</button>
      </div>
    </div>
  </div>`;
}

/* ------------------------------- topbar -------------------------------- */

const PAGE_META = {
  kb: { title: '知识库', sub: '经验 · 剧本 · 审计日志' },
  reports: { title: '报告', sub: '自检 / 诊断 / 标定记录' },
  calibration: { title: '零位标定', sub: '人工在环 · 只生成补丁' },
  diagnosis: { title: '视觉诊断', sub: '描述 + 图片 + 只读证据' },
  safety: { title: '安全规则', sub: 'ATTENTION · 最高优先级' }
};

export function renderTopbar(state) {
  const session = state.sessions.find((item) => item.id === state.activeSessionId) || null;
  const isChat = state.route === 'chat';
  const meta = PAGE_META[state.route] || null;
  const title = isChat ? (session ? session.title : '新的诊断会话') : meta.title;
  const probe = latestProbeOf(state, session);
  const robot = session && session.robot;
  const robotState = robotStateLabel(session, state);
  const attention = attentionOk(state);
  const running = state.run && state.run.status === 'running';
  const demo = running && state.run.demo;
  const sshFailed = Boolean(robot && ((probe && probe.sshOk === false) || robot.sshOk === false));
  const sshVerified = Boolean(robot && ((probe && probe.sshOk === true) || robot.sshOk === true));
  const connection = !robot
    ? '未连接机器人'
    : sshFailed
      ? `SSH 连接失败 · ${robot.host}`
      : sshVerified
        ? `SSH 已验证 · ${robot.host}`
        : `已登记 IP · ${robot.host}`;
  const bodyhubText = robot && !sshFailed && probe && probe.bodyhubState ? ` · ${probe.bodyhubState}` : '';

  const sub = isChat
    ? `${connection} · ${attention ? 'ATTENTION 已加载' : 'ATTENTION 不可读取'}${bodyhubText}`
    : meta.sub;

  return `<button class="icon-btn menu-btn" data-action="toggle-sidebar" title="会话与导航">${icon('menu')}</button>
    <div class="topbar-left">
      <div class="topbar-heading">
        <div class="topbar-title">${esc(title)}</div>
        <div class="topbar-sub">${esc(sub)}</div>
      </div>
    </div>
    <div class="topbar-right">
      ${running ? `<button class="chip" data-action="focus-run" title="查看运行">${icon('loader', 'spin')}<span class="label">${esc(state.run.label || '运行中')}</span></button>` : ''}
      ${demo ? `<span class="chip chip-demo">${icon('sparkles')}<span class="label">演示</span></span>` : ''}
      <button class="chip model-chip ${state.model && state.model.configured ? 'is-on' : 'is-off'}"
        data-action="open-model"
        title="${state.model && state.model.configured ? `${esc(state.model.provider || '模型')} · ${esc(state.model.model || '')} · 点击配置` : '尚未接入模型；点击填写 API Key'}">
        ${icon('sparkles')}
        <span class="chip-model-name">${state.model && state.model.configured ? esc(state.model.provider || '模型') : '模型未配置'}</span>
        <span class="chip-dot ${state.model && state.model.configured ? 'ok' : 'warn'}"></span>
      </button>
      <button class="chip chip-robot ${robot ? (sshFailed ? 'is-error' : 'is-connected') : ''}" data-action="connect">
        ${icon(robot ? 'wifi' : 'link')}
        <span class="chip-host">${robot ? esc(robot.host) : '连接机器人'}</span>
        <span class="chip-dot ${bodyhubDotClass(robotState)}"></span>
      </button>
      <button class="chip chip-safe ${attention ? '' : 'is-bad'}" data-action="navigate" data-page="safety" title="查看 ATTENTION 安全规则">
        ${icon(attention ? 'shield-check' : 'alert-triangle')}
        <span class="label">${attention ? 'ATTENTION 已加载' : '安全规则缺失'}</span>
      </button>
      ${isChat ? `<button class="icon-btn" data-action="toggle-inspector" title="运行上下文">${icon('panel-right')}</button>` : ''}
    </div>`;
}

/* ------------------------------ welcome -------------------------------- */

function robotIllustration() {
  return `<div class="robot-stage">
    <div class="float-chip c1">${icon('activity')}<span><b>22</b> joints</span></div>
    <div class="float-chip c2">${icon('shield-check')}<span><b>ATTENTION</b></span></div>
    <div class="float-chip c3">${icon('lock')}<span><b>只读优先</b></span></div>
    <div class="float-chip c4">${icon('check-circle')}<span><b>人工确认</b></span></div>
    <svg class="robot-svg" viewBox="0 0 320 400" role="img" aria-label="Roban 机器人线稿">
      <circle class="ring" cx="160" cy="205" r="146"></circle>
      <circle class="ring" cx="160" cy="205" r="116" opacity=".55"></circle>
      <path class="line-soft" d="M160 30v340" stroke-dasharray="2 8"></path>
      <path class="line-soft" d="M38 205h22M260 205h22M160 22v14M160 374v14" stroke-dasharray="2 5"></path>
      <ellipse class="line-soft" cx="160" cy="374" rx="104" ry="13"></ellipse>
      <g class="tick">
        <path d="M30 88h10M30 108h6M30 128h10M30 148h6"></path>
        <path d="M280 88h10M284 108h6M280 128h10M284 148h6"></path>
      </g>
      <line class="scanline" x1="46" y1="205" x2="274" y2="205"></line>

      <rect class="body-fill" x="133" y="50" width="54" height="49" rx="17"></rect>
      <path class="line" d="M149 74h9M162 74h9M146 86h28"></path>
      <path class="line" d="M160 99v13"></path>
      <circle class="joint" cx="160" cy="117" r="4"></circle>

      <path class="body-fill" d="M121 122Q160 108 199 122L207 226Q160 243 113 226Z"></path>
      <path class="line-soft" d="M126 146Q160 158 194 146M117 208Q160 223 203 208"></path>
      <circle class="body-fill" cx="160" cy="176" r="15"></circle>
      <path class="line" d="M160 167v18M151 176h18"></path>

      <circle class="joint" cx="117" cy="132" r="4.5"></circle>
      <circle class="joint" cx="203" cy="132" r="4.5"></circle>
      <path class="line" d="M117 132 92 188 86 244"></path>
      <path class="line" d="M203 132 228 188 234 244"></path>
      <circle class="joint-hot" cx="92" cy="188" r="4"></circle>
      <circle class="joint" cx="228" cy="188" r="4"></circle>
      <circle class="joint" cx="86" cy="244" r="3.6"></circle>
      <circle class="joint" cx="234" cy="244" r="3.6"></circle>
      <path class="line" d="M86 244q-6 10 0 16M86 244q7 7 2 16M234 244q6 10 0 16M234 244q-7 7-2 16"></path>
      <path class="line-soft" d="M92 158a30 30 0 0 1 8 24" stroke-dasharray="2 4"></path>
      <text class="label" x="55" y="172">94°</text>
      <text class="label" x="236" y="150">R-ARM</text>

      <circle class="joint" cx="138" cy="229" r="4.2"></circle>
      <circle class="joint" cx="182" cy="229" r="4.2"></circle>
      <path class="line" d="M138 229 132 306 126 362"></path>
      <path class="line" d="M182 229 188 306 194 362"></path>
      <circle class="joint" cx="132" cy="306" r="4"></circle>
      <circle class="joint-hot" cx="188" cy="306" r="4"></circle>
      <circle class="joint" cx="126" cy="362" r="3.6"></circle>
      <circle class="joint" cx="194" cy="362" r="3.6"></circle>
      <path class="line" d="M126 362 108 371h30M194 362 176 371h30"></path>

      <path class="line-soft" d="M264 206a104 104 0 0 1-26 69" stroke-dasharray="2 6"></path>
      <path class="line-soft" d="M56 206a104 104 0 0 0 26 69" stroke-dasharray="2 6"></path>
      <text class="label" x="44" y="58">JOINT MAP / 01</text>
      <text class="label" x="228" y="370">SCAN 6.6kg</text>
    </svg>
  </div>`;
}

export function renderWelcome(state, session) {
  const attention = attentionOk(state);
  const robot = session && session.robot;
  const settings = state.settings;
  const model = state.model;
  const modelOn = Boolean(model && model.configured);
  const connectedCard = robot
    ? `<div class="connect-card">
        <div class="approval-robot" style="margin-bottom:12px">
          ${icon('wifi')}
          <span>${esc(robot.host)}</span>
          <span class="faint">· ${esc(robot.user || settings.sshUser)}@${esc(robot.port || settings.sshPort)}</span>
          <span class="spacer"></span>
          <span class="pill ${robot.sshOk === true ? 'pill-ok' : 'pill-accent'}">${robot.sshOk === true ? 'SSH 已验证' : '本次会话'}</span>
        </div>
        <div class="connect-row">
          <button class="btn btn-primary" data-action="quick-intent" data-intent="selfcheck">${icon('stethoscope')}开始只读自检</button>
          <button class="btn btn-secondary" data-action="connect">${icon('refresh')}更换地址</button>
        </div>
        <div class="hint" style="margin-top:8px">地址只保存在本次会话内存，不写入知识库、报告或本地存储。</div>
      </div>`
    : `<form class="connect-card" data-form="quick-connect">
        <div class="field">
          <label for="welcome-host">机器人 IP</label>
          <div class="connect-row">
            <input class="input mono" id="welcome-host" name="host" placeholder="例如 192.0.2.10" autocomplete="off" spellcheck="false" required>
            <button class="btn btn-primary" type="submit">${icon('wifi')}连接并自检</button>
          </div>
          <div class="hint">确认后立即 SSH 验证，再采集只读基线。IP 只用于本次会话，不写入知识库或磁盘。SSH 用户 ${esc(settings.sshUser)} · 端口 ${esc(settings.sshPort)} · <button type="button" class="linklike" data-action="open-settings">修改</button></div>
        </div>
      </form>`;

  const quickCards = QUICK_ACTIONS.map((action) => `<button class="quick-card" data-action="quick" data-quick="${esc(action.id)}">
    <span class="quick-icon ${action.tone}">${icon(action.icon)}</span>
    <span class="quick-title">${action.label}</span>
    <span class="quick-desc">${action.desc}</span>
    <span class="quick-key">${esc(action.key)}</span>
  </button>`).join('');

  return `<div class="welcome">
    <div class="welcome-grid">
      <div class="welcome-copy">
        <div class="eyebrow"><span class="dot"></span>${attention ? 'ATTENTION 已加载 · 只读优先' : 'ATTENTION 不可读取 · 执行已禁用'}</div>
        <h1 class="welcome-title">先给机器人<span class="accent">做一次体检。</span></h1>
        <p class="welcome-lead">连接 Roban，采集<strong>只读证据</strong>，按知识库给出修复计划。任何真正接触机器人的动作，都必须经过你的<strong>逐次确认</strong>。</p>
        ${attention ? '' : `<div class="callout callout-danger" style="margin-bottom:14px">${icon('alert-triangle')}<div>ATTENTION/ATTENTION.md 缺失或为空。代码会阻止所有机器人操作，请先恢复安全规则文件。</div></div>`}
        ${connectedCard}
        ${!modelOn ? `<div class="model-nudge">
          <span class="model-nudge-icon">${icon('sparkles')}</span>
          <div><strong>接入模型，用自然语言驱动诊断</strong><span>API Key 只保存在本机服务进程内存；模型可自主调用只读工具与机器人 SSH 命令（高危操作需你确认）。</span></div>
          <button class="btn btn-secondary btn-sm" data-action="open-model">${icon('sliders')}设置模型</button>
        </div>` : ''}
        <div class="welcome-links">
          <span>没有机器人？</span>
          <button data-action="run-demo">运行一次演示</button>
          <span>·</span>
          <a href="#/kb">浏览知识库</a>
          <span>·</span>
          <a href="#/safety">阅读安全规则</a>
          <span class="model-sep">·</span>
          <button data-action="open-model">${modelOn ? `模型：${esc(model.provider || '已接入')}` : '接入模型'}</button>
        </div>
      </div>
      <div class="welcome-visual">${robotIllustration()}</div>
    </div>
    <div class="quick-grid">${quickCards}</div>
    <div class="welcome-trust">
      <span>${icon('lock')}只读证据采集</span>
      <span>${icon('book')}知识库驱动修复</span>
      <span>${icon('sliders')}人工在环标定</span>
      <span>${icon('shield-check')}真实执行二次确认</span>
      <span>${icon('sparkles')}${modelOn ? `模型已接入 · ${esc(model.provider || '')}` : '本地规则'}</span>
      <span class="spacer"></span>
      <span class="mono">${modelOn ? 'MODEL CONTEXT · NO IP' : 'LOCAL ONLY · NO CLOUD UPLOAD'}</span>
    </div>
  </div>`;
}

/* ------------------------------ composer ------------------------------- */

function attachmentHtml(item) {
  return `<div class="attachment">
    <img src="${esc(item.dataUrl)}" alt="${esc(item.name)}">
    <button class="attachment-remove" data-action="remove-attachment" data-id="${esc(item.id)}" title="移除">${icon('x')}</button>
  </div>`;
}

export function renderSlashMenu(state) {
  if (!state.slash.open) return '';
  const items = state.slash.items.length ? state.slash.items : slashMatches('');
  return `<div class="slash-menu" id="slash-menu">
    <div class="slash-head">命令 · ↑↓ 选择 · Enter 执行</div>
    ${items.map((item, index) => `<button class="slash-item ${index === state.slash.index ? 'is-active' : ''}" data-action="slash-select" data-command="${esc(item.name)}">
      <span class="slash-icon">${icon(item.icon)}</span>
      <span class="slash-text"><span class="slash-name">/${esc(item.name)}</span><span class="slash-desc">${esc(item.desc)}</span></span>
      <span class="slash-key">${index === state.slash.index ? '↵' : ''}</span>
    </button>`).join('') || '<div class="inspector-empty">没有匹配的命令</div>'}
  </div>`;
}

export function renderSlashMenuInner(items, activeIndex) {
  return `<div class="slash-head">命令 · ↑↓ 选择 · Enter 执行</div>
    ${items.map((item, index) => `<button class="slash-item ${index === activeIndex ? 'is-active' : ''}" data-action="slash-select" data-command="${esc(item.name)}">
      <span class="slash-icon">${icon(item.icon)}</span>
      <span class="slash-text"><span class="slash-name">/${esc(item.name)}</span><span class="slash-desc">${esc(item.desc)}</span></span>
      <span class="slash-key">${index === activeIndex ? '↵' : ''}</span>
    </button>`).join('') || '<div class="inspector-empty">没有匹配的命令</div>'}`;
}

export function renderComposer(state, session) {
  const intent = state.slash.open ? { kind: 'command' } : inferIntent(state.composerValue);
  const running = state.run && state.run.status === 'running';
  const streaming = state.chat && state.chat.streaming;
  const modelOn = Boolean(state.model && state.model.configured);
  const modelProvider = (state.model && state.model.provider) || '模型';
  const attachments = state.attachments || [];
  const quick = QUICK_ACTIONS.map((action) => `<button class="chip-action ${action.tone === 'orange' ? 'is-orange' : ''}" data-action="quick" data-quick="${esc(action.id)}" ${running || streaming ? 'disabled' : ''}>${icon(action.icon)}${action.label}</button>`).join('');

  const banner = running
    ? `<div class="run-banner">
        ${icon('loader', 'spin')}
        <span>正在运行：<strong>${esc(state.run.label || '任务')}</strong>${state.run.activePhase ? ` · ${esc(phaseLabelOf(state.run, state.run.activePhase))}` : ''}</span>
        <span class="spacer"></span>
        <button class="btn btn-danger btn-sm" data-action="cancel-run">${icon('square')}停止</button>
      </div>`
    : streaming
      ? `<div class="run-banner model-banner">
          ${icon('loader', 'spin')}
          <span>模型 <strong>${esc(modelProvider)}</strong> 正在回复…</span>
          <span class="spacer"></span>
          <button class="btn btn-danger btn-sm" data-action="stop-chat">${icon('square')}停止</button>
        </div>`
      : '';

  const hasThread = session && session.messages && session.messages.length > 0;
  const placeholder = streaming
    ? '模型回复中… 可点击停止'
    : running
      ? '任务运行中，可先输入下一步…'
      : modelOn
        ? '问 Roban Doctor，或输入 / 打开命令；模型只会提交动作卡'
        : '告诉 Roban Doctor 你想做什么，例如：只读自检，或 /plan';
  return `<div class="composer">
    ${renderSlashMenu(state)}
    ${banner}
    ${hasThread && !streaming ? `<div class="composer-quick">${quick}<span style="flex:1"></span><span class="composer-hint" style="padding:0 4px">${running ? '同一时间只允许一个机器人任务' : '/ 打开命令'}</span></div>` : ''}
    <div class="composer-box">
      ${attachments.length ? `<div class="attachments">${attachments.map(attachmentHtml).join('')}</div>` : ''}
      <textarea class="composer-input" id="composer-input" data-composer
        placeholder="${placeholder}" ${streaming ? 'disabled' : ''}
        rows="1" spellcheck="false">${esc(state.composerValue)}</textarea>
      <div class="composer-bar">
        <div class="composer-tools">
          <button class="icon-btn" data-action="attach-image" title="添加现场图片" ${streaming ? 'disabled' : ''}>${icon('paperclip')}</button>
          <button class="icon-btn" data-action="toggle-slash" title="命令" ${streaming ? 'disabled' : ''}>${icon('command')}</button>
          ${streaming ? `<span class="mode-pill is-violet">${icon('sparkles', 'xs')}模型</span>` : modePillHtml(intent)}
        </div>
        <span class="composer-hint">Enter 发送 · Shift + Enter 换行</span>
        ${streaming
          ? `<button class="send-btn is-stop" data-action="stop-chat" title="停止模型回复">${icon('square')}</button>`
          : running
            ? `<button class="send-btn is-stop" data-action="cancel-run" title="停止运行">${icon('square')}</button>`
            : `<button class="send-btn" data-action="send" title="发送" ${!state.composerValue.trim() && !attachments.length ? 'disabled' : ''}>${icon('arrow-up')}</button>`}
      </div>
    </div>
    <div class="composer-foot">
      <button class="foot-link" data-action="open-model">${icon('sparkles')}${modelOn ? `${esc(modelProvider)} · 模型` : '接入模型'}</button>
      <span class="foot-sep">·</span>
      ${icon('shield-check')}运行前重新读取 ATTENTION · IP 仅本次会话 · 真实执行需二次确认
    </div>
  </div>`;
}

/* ------------------------------- thread -------------------------------- */

function assistantHead(msg) {
  return `<div class="msg-head">
    <div class="avatar"><img src="/assets/logo.svg" alt=""></div>
    <span class="msg-name">Roban Doctor</span>
    <span class="msg-role">diagnostics</span>
    <span class="msg-time">${esc(fmtClock(msg.at))}</span>
  </div>`;
}

export function phaseLabelOf(run, id) {
  const phase = (run.phases || []).find((item) => item.id === id);
  return phase ? phase.label || phase.title || id : id;
}

export function summarizeResult(result) {
  if (!result) return '';
  const parts = [];
  if (result.summary) {
    const s = result.summary;
    const total = (s.ok || 0) + (s.warn || 0) + (s.fail || 0) + (s.unknown || 0);
    if (s.fail > 0) {
      parts.push(`自检完成：${total} 项检查中发现 ${s.fail} 项故障、${s.warn} 项警告、${s.unknown} 项未知。先看归因与修复计划，暂不直接动机器人。`);
    } else if (s.warn > 0) {
      parts.push(`自检完成：${total} 项检查中 ${s.ok} 项正常、${s.warn} 项警告、${s.unknown} 项未知，没有阻断性故障。`);
    } else if (s.unknown > 0) {
      parts.push(`自检完成：${total} 项检查中 ${s.ok} 项正常、${s.unknown} 项未知，未发现明确故障。未知项多为事件式发布或未接入传感器。`);
    } else {
      parts.push(`自检完成：${total} 项检查全部正常。`);
    }
  }
  if (result.planSummary) {
    const p = result.planSummary;
    if (p.ready > 0) {
      parts.push(`修复计划归并出 ${p.units} 个单元，其中 ${p.ready} 个命中可执行方案、${p.manual} 个需要人工、${p.blocked} 个被阻止。可以先 dry-run，确认后再执行。`);
    } else if (p.units > 0) {
      parts.push(`修复计划归并出 ${p.units} 个单元，当前没有可自动执行的方案；${p.manual} 个单元给了人工建议。`);
    } else {
      parts.push('修复计划没有发现需要处理的故障单元。');
    }
  }
  if (result.repairParallel) {
    const s = result.repairParallel.summary || {};
    const mode = result.repairParallel.mode === 'apply' ? '执行' : 'dry-run';
    if (result.repairParallel.mode === 'apply') {
      parts.push(`${mode}结果：成功 ${s.success || 0}、失败 ${s.failed || 0}、阻止 ${s.blocked || 0}、人工 ${s.manual_required || 0}。${result.verify ? (result.verify.verified ? '复检通过。' : '复检未全部通过，需人工确认。') : ''}`);
    } else {
      parts.push(`dry-run 完成：${s.dry_run || 0} 个单元具备执行条件，${s.manual_required || 0} 个只能人工处理。没有接触机器人。`);
    }
  }
  if (result.calibration) {
    const cal = result.calibration;
    if (cal.offset) {
      parts.push(`零位标定：ID${cal.offset.jointId} 的候选 offset 已生成（${fmtNumber(cal.offset.currentOffset, 2)}° → ${fmtNumber(cal.offset.candidateOffset, 2)}°）。补丁和 apply 脚本都在本地，需由你手动应用并重启 BodyHub。`);
    } else if (cal.verify) {
      parts.push(`offset 复检：当前 ${fmtNumber(cal.verify.currentOffset, 2)}°，期望 ${fmtNumber(cal.verify.expectedOffset, 2)}°，${cal.verify.matches ? '数值匹配。' : '数值不匹配，请检查 apply 是否完成。'}仍需人工复测机械角度。`);
    } else if (cal.plan) {
      parts.push(`标定规划完成：ID${cal.plan.jointId}，偏差 ${fmtNumber(cal.plan.delta, 2)}°。${cal.plan.status === 'blocked' ? '偏差过大，流程已阻止。' : '可以继续生成候选 offset。'}`);
    }
  }
  if (result.general) {
    const g = result.general;
    if (g.generalDiagnosis) {
      const d = g.generalDiagnosis;
      parts.push(`视觉诊断完成：形成 ${(d.hypotheses || []).length} 个候选原因${d.recommendedWorkflow ? `，建议下一步 ${d.recommendedWorkflow}` : ''}。图片与描述只是证据，仍需现场确认。`);
    } else if (g.symptom) {
      parts.push('视觉诊断完成：已结构化症状，但还没有足够的视觉/软件证据形成候选原因。');
    }
  }
  if (result.jointIdentify) {
    const j = result.jointIdentify;
    if (j.status === 'identified') parts.push(`识别到关节 ID${j.jointId}（变化 ${fmtNumber(j.delta, 2)}°）。请确认后把该关节手动放到零点。`);
    else if (j.status === 'zero_captured') parts.push(`读到 ID${j.jointId} 的零点角度 ${fmtNumber(j.zeroAngle, 2)}°，可以生成候选 offset。`);
    else if (j.status === 'baseline_saved') parts.push('基线已保存。现在请手动转动一个关节，再来识别。');
    else if (['ambiguous', 'no_clear_motion'].includes(j.status)) parts.push('本次没有唯一识别到关节。请只转动一个关节，或重新做基线。');
    else if (['blocked', 'release_failed'].includes(j.status)) parts.push(`关节识别被阻止：${j.reason || j.message || '需要人工确认状态机。'}`);
  }
  if (result.reportPath) {
    parts.push('详细报告已写入本地，可在“报告”页查看。');
  }
  if (!parts.length) parts.push('运行完成。');
  return parts.join('');
}

export function summaryForRun(run) {
  if (!run) return '';
  if (run.status === 'running') {
    const phase = run.activePhase ? phaseLabelOf(run, run.activePhase) : '建立安全上下文';
    return `正在${run.label || '处理'}… 当前阶段：${phase}。`;
  }
  if (run.status === 'failed') {
    if (/取消|已停止/.test(run.error || '')) {
      return `运行已停止：${run.error || '请现场确认机器人状态。'}`;
    }
    return `运行失败：${run.error || '请查看运行日志。'}`;
  }
  const summary = summarizeResult(run.result);
  return summary || '运行完成，但没有返回结构化结果；请查看运行日志或报告。';
}

function runCard(run) {
  if (!run) return '';
  const running = run.status === 'running';
  const failed = run.status === 'failed';
  const cancelled = failed && /取消|已停止/.test(run.error || '');
  const progressClass = running ? 'is-running' : failed ? (cancelled ? 'is-stopped' : 'is-error') : 'is-done';
  const started = run.startedAt || Date.now();
  const elapsed = run.endedAt ? run.endedAt - started : Date.now() - started;
  const statusText = running ? '运行中' : cancelled ? '已停止' : failed ? '失败' : '完成';
  const phases = run.phases || [];
  const logCount = (run.logs || []).length;

  const phaseHtml = phases.length
    ? phases.map((phase) => {
        const cls = phase.status === 'start' ? 'is-active'
          : phase.status === 'done' ? 'is-done'
          : phase.status === 'error' ? 'is-error'
          : phase.status === 'stopped' ? 'is-stopped'
          : phase.status === 'skipped' ? 'is-skipped' : '';
        const nodeIcon = phase.status === 'start' ? 'loader'
          : phase.status === 'done' ? 'check'
          : phase.status === 'error' ? 'x'
          : phase.status === 'stopped' ? 'square'
          : phase.status === 'skipped' ? 'minus' : 'circle-dot';
        return `<div class="phase ${cls}">
          <span class="phase-node">${icon(nodeIcon)}</span>
          <span class="phase-name">${esc(phase.label || phase.title || phase.id)}</span>
          <span class="phase-ms">${phase.status === 'done' && phase.ms != null ? fmtDuration(phase.ms) : phase.status === 'error' ? '失败' : phase.status === 'stopped' ? '已中断' : phase.status === 'skipped' ? '跳过' : ''}</span>
        </div>`;
      }).join('')
    : `<div class="phase is-active"><span class="phase-node">${icon('loader')}</span><span class="phase-name">建立安全上下文</span><span class="phase-ms"></span></div>`;

  const logHtml = run.logOpen
    ? `<div class="log-lines" id="run-log-${esc(run.id)}">${(run.logs || []).slice(-160).map((line) => `<div class="log-line ${esc(line.level)}"><span class="t">${esc(fmtClock(line.ts))}</span><span>${esc(line.text)}</span></div>`).join('') || '<div class="log-line"><span class="t">—</span><span>暂无日志</span></div>'}</div>`
    : '';

  return `<section class="card run-card" data-run-card="${esc(run.id)}">
    <div class="run-progress ${progressClass}"><div class="run-progress-bar"></div></div>
    <div class="run-head">
      <div class="run-spinner ${running ? 'is-running' : cancelled ? 'is-stopped' : failed ? 'is-failed' : 'is-done'}">${icon(running ? 'loader' : cancelled ? 'square' : failed ? 'x' : 'check')}</div>
      <div class="run-title">
        <h4>${esc(run.label || '机器人任务')}${run.demo && !/演示/.test(run.label || '') ? ' · 演示' : ''}</h4>
        <p>${esc(run.command || 'workflow')} · ${running ? '实时' : '本地'}${run.rules && run.rules.sha256 ? ` · rules ${esc(String(run.rules.sha256).slice(0, 8))}` : ''}</p>
      </div>
      <div class="run-status">
        <span class="${running ? '' : failed ? 'faint' : 'faint'}">${statusText}</span>
        <span class="elapsed" data-elapsed data-start="${started}" data-end="${run.endedAt || ''}">${fmtDuration(elapsed)}</span>
        ${running ? `<button class="btn btn-ghost btn-sm" data-action="cancel-run" title="停止运行">${icon('square')}停止</button>` : ''}
      </div>
    </div>
    <div class="phase-list">${phaseHtml}</div>
    ${run.error ? `<div class="run-error ${cancelled ? 'is-stopped' : ''}">${esc(run.error)}</div>` : ''}
    <div class="run-log">
      <div class="log-toolbar" data-action="toggle-run-log" data-run="${esc(run.id)}">
        ${icon(run.logOpen ? 'chevron-down' : 'chevron-right')}
        <span>运行日志</span>
        <span class="faint">· ${logCount} 行</span>
        <span class="spacer"></span>
        ${running ? '<span class="log-live">live</span>' : ''}
      </div>
      ${logHtml}
    </div>
  </section>`;
}

function messageActions(run, result, session) {
  if (!result) return '';
  const items = [];
  if (result.summary || result.plans) {
    items.push(`<button class="btn btn-ghost btn-sm" data-action="quick-intent" data-intent="selfcheck">${icon('refresh')}重新自检</button>`);
  }
  if (result.summary && !result.plans) {
    items.push(`<button class="btn btn-ghost btn-sm" data-action="quick-intent" data-intent="plan">${icon('book')}查看修复计划</button>`);
  }
  if (result.reportPath) {
    items.push(`<button class="btn btn-ghost btn-sm" data-action="open-report" data-path="${esc(result.reportPath)}">${icon('file-text')}打开报告</button>`);
  }
  if (result.calibration && result.calibration.offset) {
    items.push(`<button class="btn btn-ghost btn-sm" data-action="navigate" data-page="calibration">${icon('sliders')}去复检</button>`);
  }
  if (result.demo) {
    items.push(`<button class="btn btn-ghost btn-sm" data-action="connect">${icon('wifi')}连接真实机器人</button>`);
  }
  return items.length ? `<div class="msg-actions">${items.join('')}</div>` : '';
}

function renderModelProposal(proposal) {
  if (!proposal || !proposal.action) return '';
  const params = proposal.params || {};
  const physical = proposal.action === 'repair_confirm';
  const codeRepair = proposal.action === 'code_repair';
  const execConfirm = proposal.action === 'exec_confirm';
  const caution = physical || codeRepair || execConfirm;
  const description = params.description ? params.description : '';
  const targetPath = params.targetPath ? String(params.targetPath) : '';
  const edits = Array.isArray(params.edits) ? params.edits : [];
  const command = params.command ? String(params.command) : '';
  return `<div class="model-proposal ${caution ? 'is-physical' : ''}">
    <div class="model-proposal-head">
      ${icon('sparkles')}
      <span>模型建议下一步</span>
      <span class="pill ${caution ? 'pill-orange' : 'pill-accent'}">${esc(proposal.label || proposal.action)}</span>
    </div>
    <div class="model-proposal-reason">${esc(proposal.reason || '')}</div>
    ${targetPath ? `<div class="model-proposal-target mono">目标脚本：${esc(targetPath)}</div>` : ''}
    ${execConfirm && command ? `<pre class="code-diff-block mono" style="margin:8px 0 0; padding:8px; border:1px solid var(--line); background:#111; color:#e8e8e2; white-space:pre-wrap; overflow:auto; max-height:160px">${esc(command)}</pre><div class="model-proposal-hint faint small">高危命令：打开后需你本人确认并点击执行，模型不能自动运行。</div>` : ''}
    ${edits.length ? `<div class="model-proposal-hint faint small">模型建议 ${edits.length} 处替换（写入前会先展示 Diff 预览）</div>` : ''}
    <div class="model-proposal-actions">
      <button class="btn ${caution ? 'btn-amber' : 'btn-primary'} btn-sm"
        data-action="run-proposal"
        data-kind="${esc(proposal.action)}"
        data-description="${esc(description)}">
        ${icon(caution ? 'shield-check' : 'play')}${esc(proposal.button || '执行')}
      </button>
      <span class="faint small">${codeRepair ? '按钮只会生成只读 Diff 预览；写入前还需再次确认，模型不会直接改文件。' : (execConfirm ? '按钮打开人工确认弹窗；只有你明确批准后才执行这一次。' : '由客户端安全流程执行；模型不会自动运行')}</span>
    </div>
  </div>`;
}

function renderModelTools(tools) {
  if (!Array.isArray(tools) || !tools.length) return '';
  return `<div class="model-tools">${tools.map((tool) => {
    const running = tool.status === 'running';
    const failed = tool.ok === false;
    const cls = running ? 'is-running' : failed ? 'is-error' : 'is-done';
    return `<span class="model-tool ${cls}">
      ${icon(running ? 'loader' : failed ? 'x-circle' : 'check', 'xs')}
      ${esc(tool.label || tool.name)}
      ${tool.summary && !running ? `<em>${esc(tool.summary)}</em>` : ''}
    </span>`;
  }).join('')}</div>`;
}

function renderModelMessage(state, msg) {
  const provider = msg.provider || (state.model && state.model.provider) || '模型';
  const modelName = msg.model || (state.model && state.model.model) || '';
  const streaming = msg.streaming === true;
  const thinking = msg.thinking
    ? `<details class="model-thinking"><summary>${icon('sparkles', 'xs')}模型思考过程 · ${msg.thinking.length} 字</summary><div class="model-thinking-text">${esc(msg.thinking)}</div></details>`
    : '';
  const tools = renderModelTools(msg.tools);
  const waiting = streaming && !msg.text
    ? `<div class="model-status-line" data-model-status>${icon('loader', 'spin')}${msg.thinking ? '思考完成，正在组织回答…' : '正在思考…'}</div>`
    : '';
  const text = msg.text
    ? (streaming
      ? `<div class="model-text streaming" data-model-text>${esc(msg.text)}</div>`
      : `<div class="model-text markdown" data-model-text>${markdown(msg.text)}</div>`)
    : (streaming ? `<div class="model-text streaming" data-model-text></div>` : '');
  const notice = msg.notice
    ? `<div class="callout callout-warn" style="margin-top:8px">${icon('alert-triangle')}<div>${esc(msg.notice)}</div></div>`
    : '';
  const proposal = renderModelProposal(msg.proposal);
  const error = msg.error
    ? `<div class="callout callout-danger">${icon('x-circle')}<div><strong>模型调用失败。</strong> ${esc(msg.error)}<div style="margin-top:8px"><button class="btn btn-secondary btn-sm" data-action="open-model">${icon('sliders')}模型与 API Key</button></div></div></div>`
    : '';
  const stopped = msg.stopped
    ? `<div class="model-status-line is-stopped">${icon('square')}已停止模型回复</div>`
    : '';
  const empty = !streaming && !msg.stopped && !msg.text && !msg.proposal && !msg.error
    ? `<div class="model-status-line">模型没有返回可显示的文本。</div>`
    : '';
  const usage = msg.usage
    ? `<span>输入 ${Number(msg.usage.input_tokens || 0)} / 输出 ${Number(msg.usage.output_tokens || 0)} tokens</span>`
    : '';
  const duration = msg.durationMs ? `<span>${fmtDuration(msg.durationMs)}</span>` : '';
  const meta = (streaming && !msg.usage)
    ? `<div class="model-meta"><span>${esc(provider)}${modelName ? ' · ' + esc(modelName) : ''}</span></div>`
    : `<div class="model-meta"><span>${esc(provider)}${modelName ? ' · ' + esc(modelName) : ''}</span>${duration}${usage}</div>`;
  return `<div class="msg msg-assistant model-message" data-msg="${esc(msg.id)}" data-model-msg="${esc(msg.id)}">
    <div class="avatar"><img src="/assets/logo.svg" alt=""></div>
    <div class="msg-body">
      <div class="msg-head">
        <span class="msg-name">Roban Doctor</span>
        <span class="msg-role">model · ${esc(provider)}</span>
        <span class="msg-time">${esc(fmtClock(msg.at))}</span>
      </div>
      ${thinking}
      ${tools}
      ${waiting}
      ${text}
      ${notice}
      ${proposal}
      ${error}
      ${stopped}
      ${empty}
      ${meta}
    </div>
  </div>`;
}

function renderMessage(state, msg, session) {
  if (msg.role === 'user') {
    return `<div class="msg msg-user">
      <div class="bubble-user">${esc(msg.text)}<span class="msg-time">${esc(fmtClock(msg.at))}</span></div>
    </div>`;
  }
  if (msg.role === 'system') {
    return `<div class="msg system-note">${icon('info')}<span>${esc(msg.text)}</span></div>`;
  }
  if (msg.kind === 'model') {
    return renderModelMessage(state, msg);
  }
  const run = msg.runId ? state.runs.get(msg.runId) : null;
  if (msg.kind === 'run' && run) {
    return `<div class="msg msg-assistant" data-msg="${esc(msg.id)}" data-run-msg="${esc(run.id)}">
      <div class="avatar"><img src="/assets/logo.svg" alt=""></div>
      <div class="msg-body">
        <div class="msg-head">
          <span class="msg-name">Roban Doctor</span>
          <span class="msg-role">diagnostics</span>
          <span class="msg-time">${esc(fmtClock(msg.at))}</span>
        </div>
        <p class="assistant-text">${esc(summaryForRun(run))}</p>
        <div class="msg-stack">
          ${runCard(run)}
          ${run.result ? `<div class="result-stack" data-result-stack="${esc(run.id)}">${renderResultCards(run.result, run, session)}</div>` : ''}
          ${messageActions(run, run.result, session)}
        </div>
      </div>
    </div>`;
  }
  return `<div class="msg msg-assistant">
    <div class="avatar"><img src="/assets/logo.svg" alt=""></div>
    <div class="msg-body">
      <div class="msg-head">
        <span class="msg-name">Roban Doctor</span>
        <span class="msg-role">console</span>
        <span class="msg-time">${esc(fmtClock(msg.at))}</span>
      </div>
      <div class="assistant-text">${esc(msg.text || '').replace(/\n/g, '<br>')}</div>
      ${msg.actions ? `<div class="msg-actions">${msg.actions}</div>` : ''}
    </div>
  </div>`;
}

export function renderThread(state, session) {
  const messages = session ? session.messages : [];
  if (!messages.length) return renderWelcome(state, session);
  return `<div class="thread"><div class="thread-inner">${messages.map((msg) => renderMessage(state, msg, session)).join('')}</div></div>`;
}

/* ------------------------------ inspector ------------------------------- */

function inspectorRunTab(state, session) {
  const run = state.run && state.run.status === 'running'
    ? state.run
    : latestRunOf(state, session);
  if (!run) {
    return `<div class="inspector-card"><div class="inspector-empty">${icon('terminal')}<div>运行一次任务后，这里会显示阶段、耗时与实时日志。</div></div></div>`;
  }
  const running = run.status === 'running';
  const cancelled = run.status === 'failed' && /取消|已停止/.test(run.error || '');
  const phases = run.phases || [];
  return `<div class="inspector-card">
    <div class="inspector-card-head">${icon(running ? 'loader' : cancelled ? 'square' : run.status === 'failed' ? 'x-circle' : 'check-circle')}
      <span>${esc(run.label || '任务')}</span>
      <span class="spacer"></span>
      <span class="pill ${running ? 'pill-accent' : cancelled ? 'pill-warn' : run.status === 'failed' ? 'pill-fail' : 'pill-ok'}">${running ? '运行中' : cancelled ? '已停止' : run.status === 'failed' ? '失败' : '完成'}</span>
    </div>
    <div class="inspector-card-body">
      <div class="mini-list">
        ${phases.length ? phases.map((phase) => {
          const cls = phase.status === 'start' ? 'is-active'
            : phase.status === 'done' ? 'is-done'
            : phase.status === 'error' ? 'is-error'
            : phase.status === 'stopped' ? 'is-stopped'
            : phase.status === 'skipped' ? 'is-skipped' : '';
          const iconName = phase.status === 'start' ? 'loader'
            : phase.status === 'done' ? 'check'
            : phase.status === 'error' ? 'x'
            : phase.status === 'stopped' ? 'square' : 'circle-dot';
          return `<div class="step-mini ${cls}"><span class="dot">${icon(iconName)}</span><span>${esc(phase.label || phase.title || phase.id)}</span><span class="ms">${phase.ms != null ? fmtDuration(phase.ms) : ''}</span></div>`;
        }).join('') : '<div class="step-mini is-active"><span class="dot">' + icon('loader') + '</span><span>初始化…</span><span class="ms"></span></div>'}
      </div>
      ${(run.logs || []).length ? `<div class="result-section"><div class="result-title">${icon('terminal')}日志</div><div class="log-console" id="inspector-log">${run.logs.slice(-70).map((line) => `<div class="console-line ${esc(line.level)}"><span class="t">${esc(fmtClock(line.ts))}</span>${esc(line.text)}</div>`).join('')}</div></div>` : ''}
    </div>
  </div>`;
}

function metric(label, value, cls = '') {
  return `<div class="metric"><div class="metric-label">${esc(label)}</div><div class="metric-value ${cls}">${value}</div></div>`;
}

function inspectorRobotTab(state, session) {
  if (!session || !session.robot) {
    return `<div class="inspector-card"><div class="inspector-empty">${icon('wifi')}<div>尚未连接机器人。地址只保存在本次会话内存。</div><button class="btn btn-secondary btn-sm" data-action="connect" style="margin-top:10px">${icon('plus')}连接机器人</button></div></div>`;
  }
  const probe = latestProbeOf(state, session);
  if (!probe) {
    const verified = session.robot.sshOk === true;
    return `<div class="inspector-card">
      <div class="inspector-card-head">${icon('robot')}<span>${esc(session.robot.host)}</span><span class="spacer"></span><span class="pill ${verified ? 'pill-ok' : 'pill-muted'}">${verified ? 'SSH 已验证' : '待验证'}</span></div>
      <div class="inspector-empty">${verified
        ? 'SSH 已连通。运行一次只读自检后，这里会显示 BodyHub、电池、相机与节点状态。'
        : '地址已登记，但还没有完成 SSH 验证。点击“连接并自检”采集只读基线。'}</div>
    </div>`;
  }
  if (probe.sshOk === false) {
    const stderr = (probe.stderrTail || []).filter(Boolean).join('\n');
    return `<div class="inspector-card">
      <div class="inspector-card-head">${icon('robot')}<span>${esc(session.robot.host)}</span><span class="spacer"></span><span class="pill pill-fail">SSH 失败</span></div>
      <div class="inspector-empty">
        <div>SSH 未连通，本次没有取得任何远程数据。</div>
        <div style="margin-top:8px">检查机器人电源、当前 IP、网络，以及 SSH 用户/端口。</div>
        ${stderr ? `<pre class="mono small" style="white-space:pre-wrap;text-align:left;max-height:180px;overflow:auto;margin-top:10px">${esc(stderr)}</pre>` : ''}
        <button class="btn btn-secondary btn-sm" data-action="quick-intent" data-intent="selfcheck" style="margin-top:12px">${icon('refresh')}重新自检</button>
      </div>
    </div>`;
  }
  const rates = probe.rates || {};
  const battery = probe.battery || {};
  const bodyhub = probe.bodyhubState || 'UNKNOWN';
  const bodyhubCls = ['preReady', 'pause'].includes(bodyhub) ? 'ok' : bodyhub === 'error' ? 'fail' : 'warn';
  const chin = Number.isFinite(rates.chinCamera) ? `${fmtNumber(rates.chinCamera, 1)} Hz` : '无数据';
  const color = Number.isFinite(rates.cameraColor) ? `${fmtNumber(rates.cameraColor, 1)} Hz` : '无数据';
  const batteryValue = Number.isFinite(battery.voltage) ? `${fmtNumber(battery.voltage, 1)} V` : '—';
  const tempZero = (probe.tempZeroIds || []).length;
  return `<div class="inspector-card">
    <div class="inspector-card-head">${icon('robot')}<span>${esc(session.robot.host)}</span><span class="spacer"></span><span class="pill pill-accent">${esc(probe.robotModel || 'Roban')}</span></div>
    <div class="inspector-card-body">
      <div class="metric-grid">
        ${metric('BodyHub', esc(bodyhub), bodyhubCls)}
        ${metric('Master ID', probe.masterId == null ? '—' : esc(probe.masterId), probe.masterId === 0 ? 'ok' : 'warn')}
        ${metric('电池', batteryValue, Number(battery.voltage) >= 10.8 ? 'ok' : 'warn')}
        ${metric('ROS 节点', probe.nodeCount == null ? '—' : `${esc(probe.nodeCount)}`, '')}
        ${metric('下巴相机', chin, Number.isFinite(rates.chinCamera) && rates.chinCamera >= 5 ? 'ok' : 'warn')}
        ${metric('RealSense', color, Number.isFinite(rates.cameraColor) && rates.cameraColor >= 5 ? 'ok' : 'warn')}
        ${metric('关节缓存', probe.jointCount == null ? '—' : `${esc(probe.jointCount)} / 22`, probe.jointCount === 22 ? 'ok' : 'warn')}
        ${metric('舵机扫描', (probe.servoScanIds || []).length ? `${(probe.servoScanIds || []).length} / 22` : '—', (probe.servoScanIds || []).length === 22 ? 'ok' : 'warn')}
      </div>
      <div class="result-section"><div class="result-title">${icon('activity')}传感器</div>
        <div class="mini-list">
          <div class="mini-row"><span class="name">舵机温度无读数</span><span class="value">${tempZero ? `${tempZero} 个 ID` : '无'}</span></div>
          <div class="mini-row"><span class="name">IMU / 躯干</span><span class="value">${rates.imuTorso == null ? '无数据（事件式）' : fmtNumber(rates.imuTorso, 1) + ' Hz'}</span></div>
          <div class="mini-row"><span class="name">SensorHub 温度</span><span class="value">${rates.sensorTemperature == null ? '无数据' : fmtNumber(rates.sensorTemperature, 1) + ' Hz'}</span></div>
          <div class="mini-row"><span class="name">磁盘占用</span><span class="value">${probe.diskUsedPct == null ? '—' : probe.diskUsedPct + '%'}</span></div>
        </div>
      </div>
      ${(probe.nodes || []).length ? `<details class="result-section"><summary class="small muted" style="cursor:pointer">ROS 节点（${probe.nodes.length}）</summary><div class="evidence-tags" style="margin-top:8px">${probe.nodes.map((node) => `<span class="evidence-tag">${esc(node)}</span>`).join('')}</div></details>` : ''}
    </div>
    <div class="card-caption">只读证据。知识库写入前会做 IP 脱敏；界面不会保存连接地址。</div>
  </div>`;
}

function inspectorKbTab(state, session) {
  const run = latestRunOf(state, session);
  const lookups = (run && run.patch && run.patch.kbLookups) || (run && run.result && run.result.kbLookups) || [];
  const stats = state.kb && state.kb.summary;
  const cases = state.kb && state.kb.cases ? state.kb.cases.slice(0, 4) : [];
  const hitHtml = lookups.filter((item) => item.matched).slice(0, 6).map((item) => `<button class="side-report" data-action="open-case" data-case="${esc(item.matchedCaseId)}">
    <span class="side-report-title">${esc(item.matchedTitle || item.matchedCaseId)}</span>
    <span class="side-report-meta">${esc(item.unitId)} · score ${fmtNumber(item.score, 2)}${item.degraded ? ' · degraded' : ''}</span>
  </button>`).join('');
  const caseHtml = cases.map((item) => `<button class="side-report" data-action="open-case" data-case="${esc(item.id)}">
    <span class="side-report-title">${esc(item.title)}</span>
    <span class="side-report-meta">${esc(item.component)} · ${item.autoRepairable ? '可自动' : '人工'} · ${item.source === 'seed' ? 'seed' : 'learned'}</span>
  </button>`).join('');
  return `<div class="inspector-card">
    <div class="inspector-card-head">${icon('book')}<span>知识库</span><span class="spacer"></span>${stats ? `<span class="pill pill-muted">${stats.cases} cases</span>` : ''}</div>
    <div class="inspector-card-body">
      ${hitHtml ? `<div class="result-title">${icon('link')}本次命中</div><div class="mini-list" style="gap:5px">${hitHtml}</div>` : ''}
      ${caseHtml ? `<div class="result-section"><div class="result-title">${icon('book')}最近案例</div><div class="mini-list" style="gap:5px">${caseHtml}</div></div>` : ''}
      ${!hitHtml && !caseHtml ? `<div class="inspector-empty">${icon('book')}<div>知识库尚未加载。打开“知识库”页面即可浏览。</div></div>` : ''}
    </div>
  </div>`;
}

function inspectorReportTab(state, session) {
  const run = latestRunOf(state, session);
  const latest = run && run.result && run.result.reportPath;
  const reports = state.reports ? state.reports.slice(0, 6) : [];
  return `<div class="inspector-card">
    <div class="inspector-card-head">${icon('file-text')}<span>报告</span><span class="spacer"></span></div>
    <div class="inspector-card-body">
      ${latest ? `<button class="side-report" data-action="open-report" data-path="${esc(latest)}"><span class="side-report-title">本次报告</span><span class="side-report-meta">${esc(latest)}</span></button>` : ''}
      ${reports.length ? `<div class="result-section"><div class="result-title">${icon('clock')}最近报告</div><div class="mini-list" style="gap:5px">${reports.map((item) => `<button class="side-report" data-action="open-report" data-path="${esc(item.id)}"><span class="side-report-title">${esc(item.title)}</span><span class="side-report-meta">${esc(item.kindLabel)} · ${esc(fmtRelative(item.mtime))}</span></button>`).join('')}</div></div>` : `<div class="inspector-empty">${icon('file-text')}<div>还没有可浏览的报告。</div></div>`}
      <button class="btn btn-secondary btn-sm btn-block" data-action="navigate" data-page="reports" style="margin-top:10px">${icon('arrow-right')}打开报告页</button>
    </div>
  </div>`;
}

export function renderInspector(state) {
  const session = state.sessions.find((item) => item.id === state.activeSessionId) || null;
  const tabs = [
    ['run', '运行', 'terminal'],
    ['robot', '机器人', 'robot'],
    ['kb', '知识库', 'book'],
    ['report', '报告', 'file-text']
  ].map(([key, label, iconName]) => `<button class="tab ${state.inspectorTab === key ? 'is-active' : ''}" data-action="inspector-tab" data-tab="${key}">${icon(iconName)}${label}</button>`).join('');

  const body = state.inspectorTab === 'robot'
    ? inspectorRobotTab(state, session)
    : state.inspectorTab === 'kb'
      ? inspectorKbTab(state, session)
      : state.inspectorTab === 'report'
        ? inspectorReportTab(state, session)
        : inspectorRunTab(state, session);

  return `<div class="inspector-head">
      <div>
        <div class="inspector-title">运行上下文</div>
        <div class="inspector-sub">Context Panel</div>
      </div>
      <span class="spacer"></span>
      <button class="icon-btn" data-action="toggle-inspector" title="收起">${icon('x')}</button>
    </div>
    <div class="inspector-tabs">${tabs}</div>
    <div class="inspector-body">${body}</div>`;
}

export function renderRunInline(run) {
  return runCard(run);
}
