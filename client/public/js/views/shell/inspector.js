import { esc, fmtClock, fmtDuration, fmtRelative, fmtNumber } from '../../util.js';
import { icon } from '../../icons.js';
import { latestRunOf, latestProbeOf } from './status.js';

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

function renderInspector(state) {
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

export { renderInspector };
