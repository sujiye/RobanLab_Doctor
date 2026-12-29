import { esc, fmtRelative } from '../../util.js';
import { icon, brandMark } from '../../icons.js';
import { attentionOk, robotStateLabel, bodyhubDotClass, latestProbeOf } from './status.js';

function renderSidebar(state) {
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
    { page: 'motion', label: '运动测试', iconName: 'activity', badge: null },
    { page: 'fleet', label: '实验室台账', iconName: 'server', badge: (state.fleet && state.fleet.robots && state.fleet.robots.length) || null },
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
  motion: { title: '运动测试', sub: '22 关节标准用例 · 预演 · 逐次审批' },
  fleet: { title: '实验室台账', sub: '20 台验机 · 批量体检 · 验收报告' },
  diagnosis: { title: '视觉诊断', sub: '描述 + 图片 + 只读证据' },
  safety: { title: '安全规则', sub: 'ATTENTION · 最高优先级' }
};

function renderTopbar(state) {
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

export { renderSidebar, renderTopbar };
