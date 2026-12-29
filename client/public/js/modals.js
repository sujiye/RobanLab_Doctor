import { icon } from './icons.js';
import { esc, fmtDateTime, fmtNumber, fmtRelative, compactJson, markdown } from './util.js';

function modalShell({ title, sub, iconName = 'shield', tone = '', body = '', foot = '', wide = false, narrow = false, headExtra = '' }) {
  return `<div class="modal-backdrop" data-action="close-overlay"></div>
  <div class="modal" role="dialog" aria-modal="true" aria-label="${esc(title)}">
    <div class="modal-panel ${wide ? 'wide' : ''} ${narrow ? 'narrow' : ''}">
      <div class="modal-head">
        <div class="modal-head-icon ${tone}">${icon(iconName)}</div>
        <div class="modal-head-text">
          <h2 class="modal-title">${esc(title)}</h2>
          ${sub ? `<p class="modal-sub">${sub}</p>` : ''}
        </div>
        ${headExtra}
        <button class="icon-btn modal-close" data-action="close-overlay" title="关闭">${icon('x')}</button>
      </div>
      <div class="modal-body">${body}</div>
      ${foot ? `<div class="modal-foot">${foot}</div>` : ''}
    </div>
  </div>`;
}

function drawerShell({ title, sub, iconName = 'file-text', tone = '', body = '', foot = '', headExtra = '' }) {
  return `<div class="drawer-backdrop" data-action="close-overlay"></div>
  <div class="drawer" role="dialog" aria-modal="true" aria-label="${esc(title)}">
    <div class="drawer-panel">
      <div class="drawer-head">
        <div class="modal-head-icon ${tone}">${icon(iconName)}</div>
        <div class="modal-head-text">
          <h2 class="modal-title">${esc(title)}</h2>
          ${sub ? `<p class="modal-sub">${sub}</p>` : ''}
        </div>
        ${headExtra}
        <button class="icon-btn modal-close" data-action="close-overlay" title="关闭">${icon('x')}</button>
      </div>
      <div class="drawer-body">${body}</div>
      ${foot ? `<div class="modal-foot">${foot}</div>` : ''}
    </div>
  </div>`;
}

export function renderConnectModal(state, session) {
  const robot = session && session.robot;
  const settings = state.settings;
  const body = `${robot ? `<div class="approval-robot">
      ${icon('wifi')}
      <span>${esc(robot.host)}</span>
      <span class="spacer"></span>
      <span class="pill ${robot.sshOk === true ? 'pill-ok' : 'pill-muted'}">${robot.sshOk === true ? 'SSH 已验证' : '本次会话'}</span>
    </div>` : ''}
    <div class="callout callout-info" style="margin-bottom:14px">${icon('shield')}<div><strong>地址只用于本次会话。</strong> 不会写入知识库、报告、日志或 localStorage；关闭客户端后即失效。IP 必须来自你当前知道且确认的机器人。</div></div>
    <form id="connect-form" data-form="connect">
      <div class="field" style="margin-bottom:12px">
        <label for="connect-host">机器人 IP / 主机名 <span class="req">*</span></label>
        <input class="input mono" id="connect-host" name="host" value="${robot ? esc(robot.host) : ''}" placeholder="例如 192.0.2.10" autocomplete="off" spellcheck="false" autofocus required>
        <div class="hint">确认后立即通过 SSH 执行只读 <span class="mono">hostname</span> 验证；不要从历史报告、知识库或旧会话里找地址。</div>
      </div>
      <div class="form-grid">
        <div class="field">
          <label for="connect-user">SSH 用户</label>
          <input class="input mono" id="connect-user" name="user" value="${esc(robot ? robot.user : settings.sshUser)}" autocomplete="off">
        </div>
        <div class="field">
          <label for="connect-port">SSH 端口</label>
          <input class="input mono" id="connect-port" name="port" type="number" value="${esc(robot ? robot.port : settings.sshPort)}">
        </div>
      </div>
      <details style="margin-top:12px">
        <summary class="small muted" style="cursor:pointer">高级：SOCKS5 代理</summary>
        <div class="field" style="margin-top:8px">
          <label>代理地址 host:port</label>
          <input class="input mono" name="proxy" value="${esc(robot && robot.proxy ? robot.proxy : '')}" placeholder="可留空，例如 127.0.0.1:1080">
        </div>
      </details>
      <label class="check-line" style="margin-top:8px">
        <input type="checkbox" name="ack" required>
        <span class="text"><strong>我确认这是机器人当前地址</strong><small>确认后立即进行 SSH 验证；只读 hostname，不会执行修复或让机器人运动。</small></span>
      </label>
    </form>
    <div class="callout callout-warn" style="margin-top:8px">${icon('alert-triangle')}<div>SSH 默认账户 lemon：先尝试免密公钥；未配置公钥时自动依次尝试实验室默认密码（softdev → 123456）。密码只保存在本次服务进程内存，不写磁盘、日志或报告。</div></div>`;

  const foot = `${robot ? `<button class="btn btn-danger btn-sm" data-action="disconnect">${icon('x')}断开</button>` : ''}
    <span class="spacer"></span>
    <button class="btn btn-secondary" data-action="close-overlay">取消</button>
    <button class="btn btn-primary" type="submit" form="connect-form">${icon('wifi')}${robot ? '更新并验证' : '连接并验证'}</button>
    <span class="hint">先验证 SSH，再采集证据</span>`;

  return modalShell({
    title: robot ? '更换机器人地址' : '连接 Roban',
    sub: '立即 SSH 验证 · 仅本次会话 · 先只读再修复',
    iconName: 'wifi',
    body,
    foot
  });
}

export function renderApprovalModal(state, session, plan) {
  const plans = plan.plans || [];
  const ready = plans.filter((item) => item.status === 'ready');
  const safety = plan.safety || null;
  const motion = (safety && safety.motionActions) || [];
  const violations = (safety && safety.violations) || [];
  const blocked = violations.length > 0 || (safety && safety.approved === false);
  const actions = [];
  for (const item of ready) {
    for (const step of item.playbook || []) {
      if (!step.action) continue;
      if (!actions.some((existing) => existing.action === step.action)) {
        actions.push({ action: step.action, note: step.note || '', component: item.title || item.unitId });
      }
    }
  }
  const kbCases = ready.filter((item) => item.caseId);
  const age = Math.max(0, Date.now() - plan.at);

  const actionRows = actions.length
    ? actions.map((item) => `<div class="approval-action">
        ${icon('zap')}
        <div><div class="name">${esc(item.action)}</div><div class="desc">${esc(item.component || '')}${item.note ? ' · ' + esc(item.note) : ''}</div></div>
      </div>`).join('')
    : `<div class="callout callout-warn">${icon('alert-triangle')}<div>计划中没有可执行动作。</div></div>`;

  const kbHtml = kbCases.length
    ? kbCases.map((item) => `<div class="mini-row"><span class="name">${esc(item.caseTitle || item.caseId)}</span><span class="pill pill-kb">score ${fmtNumber(item.score, 2)}</span></div>`).join('')
    : '<div class="faint small">未命中知识库，将由安全阶梯自行尝试。</div>';

  const body = `
    <div class="approval-robot">
      ${icon('robot')}
      <span>${esc(session && session.robot ? session.robot.host : '未连接')}</span>
      <span class="faint">· BodyHub 前置条件由服务端再次检查</span>
      <span class="spacer"></span>
      <span class="pill pill-muted">计划 ${fmtRelative(plan.at)}</span>
    </div>
    ${motion.length
      ? `<div class="callout callout-danger" style="margin-bottom:12px">${icon('alert-triangle')}<div><strong>这一步会真正让机器人运动。</strong> 请确认机器人已支撑、动作范围/速度/时长和现场人员，并按下方要求逐次批准、填写立即停止方式。</div></div>`
      : `<div class="callout callout-warn" style="margin-bottom:12px">${icon('alert-triangle')}<div><strong>这一步会真正接触机器人。</strong> 白名单动作不会让关节运动，但会改变机器人上的进程状态。执行前请确认现场安全。</div></div>`}
    <div class="result-title" style="margin-top:0">${icon('zap')}将执行的动作</div>
    <div class="approval-list">${actionRows}</div>
    <div class="kv">
      <div class="kv-row"><span class="kv-key">知识库依据</span><div class="kv-value">${kbHtml}</div></div>
      <div class="kv-row"><span class="kv-key">安全审查</span><span class="kv-value">${safety && safety.approved ? '通过' : '未通过'}${safety && safety.rules ? ` · rules ${String(safety.rules.sha256 || '').slice(0, 10)}` : ''}</span></div>
      <div class="kv-row"><span class="kv-key">计划年龄</span><span class="kv-value">${Math.floor(age / 60000)} 分钟（20 分钟内有效）</span></div>
      <div class="kv-row"><span class="kv-key">复检</span><span class="kv-value">执行后会重新采集证据；复检通过才记为有效经验</span></div>
    </div>
    ${blocked ? `<div class="callout callout-danger" style="margin-top:12px">${icon('x-circle')}<div><strong>安全审查未通过，不能执行。</strong> ${esc(violations.map((item) => `${item.action}：${item.reason}`).join('；') || '存在未授权动作。')}</div></div>` : ''}
    <label class="check-line">
      <input type="checkbox" data-approval="checked" ${blocked ? 'disabled' : ''}>
      <span class="text"><strong>我已阅读并理解上述动作与影响</strong><small>该批准仅对本次计划有效；参数或机器人状态变化后需要重新确认。</small></span>
    </label>
    ${motion.length ? `
      <div class="callout callout-danger" style="margin-top:8px">${icon('alert-triangle')}<div><strong>该计划包含 ${motion.length} 个运动动作。</strong> 必须在现场确认支撑、风险与停止方式，并单独勾选。</div></div>
      <label class="check-line is-motion">
        <input type="checkbox" data-approval="motionAck" ${blocked ? 'disabled' : ''}>
        <span class="text"><strong>我已确认机器人已支撑，现场有人能执行急停</strong><small>运动批准是逐次有效的，上次批准不算本次批准。</small></span>
      </label>
      <div class="field stop-plan">
        <label>立即停止方式 <span class="req">*</span></label>
        <textarea class="textarea" data-approval="stopPlan" placeholder="例如：操作员站在机器人右侧，手按硬件急停；终端前台保持打开可 Ctrl-C。关闭网页/断开 SSH 不算停止。"></textarea>
      </div>
    ` : ''}
    <div class="callout callout-info" style="margin-top:8px">${icon('shield-check')}<div>服务端会再次校验：计划必须在 20 分钟内、机器人地址一致、没有 blocked/violation、且已勾选确认。任何一项不满足都会拒绝执行；本计划只会被消费一次。</div></div>`;

  const foot = `<span class="hint">${actions.length} 个动作 · ${ready.length} 个单元</span>
    <span class="spacer"></span>
    <button class="btn btn-secondary" data-action="close-overlay">取消</button>
    <button class="btn btn-amber" data-action="confirm-approval" data-blocked="${blocked ? 'true' : 'false'}" disabled>${icon('shield-check')}确认执行</button>`;

  return modalShell({
    title: '确认执行修复？',
    sub: '真实执行 · 不是 dry-run',
    iconName: 'zap',
    tone: 'orange',
    body,
    foot,
    wide: true
  });
}

const CONTROL_PHASE = {
  baseline: { title: '批准这次控制读（基线）', desc: '读取 22 个关节的软件缓存角，保存为后续比较基线。' },
  diff: { title: '批准这次控制读（识别）', desc: '再次刷新并读取 22 个关节，比较变化量识别你刚转动的关节。' },
  zero: { title: '批准这次控制读（零点）', desc: '刷新并读取指定关节的软件角度，作为候选 offset 的实际角度。' }
};

export function renderControlModal(state, session, pending) {
  const phase = pending && pending.phase ? pending.phase : 'baseline';
  const meta = CONTROL_PHASE[phase] || CONTROL_PHASE.baseline;
  const joint = pending && pending.jointId ? `ID${pending.jointId}` : '指定关节';
  const body = `
    <div class="approval-robot">${icon('robot')}<span>${esc(session && session.robot ? session.robot.host : '未连接')}</span><span class="spacer"></span><span class="pill pill-orange">${esc(phase)}</span></div>
    <div class="callout callout-warn">${icon('alert-triangle')}<div><strong>控制读会短暂占用 BodyHub 状态机。</strong> 只执行 <code>StateJump setStatus → reset</code> 触发 ReadJointValue 刷新，不发布运动、不改扭矩、不写 offset、不重启节点。</div></div>
    <div class="kv" style="margin-top:12px">
      <div class="kv-row"><span class="kv-key">本次阶段</span><span class="kv-value">${esc(meta.desc)}</span></div>
      <div class="kv-row"><span class="kv-key">目标关节</span><span class="kv-value mono">${esc(joint)}</span></div>
      <div class="kv-row"><span class="kv-key">前置条件</span><span class="kv-value">机器人已支撑 · BodyHub <code>preReady</code> · <code>masterID=0</code></span></div>
      <div class="kv-row"><span class="kv-key">退出保护</span><span class="kv-value">脚本 trap 确保 reset；结束后检查状态回到 preReady、masterID=0</span></div>
      <div class="kv-row"><span class="kv-key">立即停止</span><span class="kv-value">硬件急停/断电优先；前台终端 Ctrl-C。关闭网页或断开 SSH <strong>不算</strong>停止。</span></div>
    </div>
    <div class="callout callout-danger" style="margin-top:12px">${icon('x-circle')}<div>如果读取失败、状态机未释放，或机器人不在 preReady，立即停止，不要继续标定。本次批准只对这一个阶段有效。</div></div>
    <label class="check-line is-motion" style="margin-top:4px">
      <input type="checkbox" data-control="checked">
      <span class="text"><strong>我确认机器人已支撑、现场安全，并批准这一次控制读</strong><small>不运动、不改扭矩；只是刷新并读取关节角。</small></span>
    </label>`;
  const foot = `<span class="hint">只读刷新，不是运动</span><span class="spacer"></span>
    <button class="btn btn-secondary" data-action="close-overlay">取消</button>
    <button class="btn btn-amber" data-action="confirm-control" disabled>${icon('lock')}批准并读取</button>`;
  return modalShell({
    title: meta.title,
    sub: '逐次批准 · 仅本次有效',
    iconName: 'lock',
    tone: 'orange',
    body,
    foot
  });
}

export function renderSettingsModal(state) {
  const s = state.settings;
  const model = state.model || {};
  const body = `<form id="settings-form" data-form="settings">
    <div class="form-grid">
      <div class="field">
        <label>外观</label>
        <select class="select" name="theme">
          <option value="dark" ${s.theme === 'dark' ? 'selected' : ''}>深色战术</option>
          <option value="light" ${s.theme === 'light' ? 'selected' : ''}>浅色档案（默认）</option>
        </select>
      </div>
      <div class="field">
        <label>修复并发上限</label>
        <select class="select" name="concurrency">
          ${[1, 2, 3, 4, 5].map((n) => `<option value="${n}" ${Number(s.concurrency) === n ? 'selected' : ''}>${n}</option>`).join('')}
        </select>
      </div>
      <div class="field">
        <label>SSH 用户（默认）</label>
        <input class="input mono" name="sshUser" value="${esc(s.sshUser)}" autocomplete="off">
      </div>
      <div class="field">
        <label>SSH 端口（默认）</label>
        <input class="input mono" type="number" name="sshPort" value="${esc(s.sshPort)}">
      </div>
    </div>
    <div class="callout callout-info" style="margin-top:12px">${icon('shield')}<div><strong>这里不会保存机器人 IP。</strong> 地址只保存在当前会话内存；刷新页面或关闭客户端即丢失。SSH 用户与端口只作为输入默认值。</div></div>
    <div class="kv" style="margin-top:12px">
      <div class="kv-row"><span class="kv-key">本地服务</span><span class="kv-value mono">127.0.0.1:${esc(location.port || '8790')}</span></div>
      <div class="kv-row"><span class="kv-key">知识库</span><span class="kv-value mono">kb/</span></div>
      <div class="kv-row"><span class="kv-key">报告</span><span class="kv-value mono">reports/ · diagnosis/reports/ · calibration/reports/</span></div>
      <div class="kv-row"><span class="kv-key">存储原则</span><span class="kv-value">会话不落盘；偏好只存主题、SSH 用户/端口、并发</span></div>
    </div>
    <div class="result-section">
      <div class="result-title">${icon('sparkles')}模型对话</div>
      <div class="mini-row">
        <span class="name">${model.configured ? `${esc(model.provider || '模型')} · ${esc(model.model || '')}` : '未配置（自由文本使用本地规则）'}</span>
        <button class="btn btn-secondary btn-sm" type="button" data-action="open-model">${icon('sliders')}模型与 API Key</button>
      </div>
    </div>
  </form>`;
  const foot = `<button class="btn btn-danger btn-sm" data-action="reset-settings">${icon('refresh')}恢复默认</button>
    <span class="spacer"></span>
    <button class="btn btn-secondary" data-action="close-overlay">取消</button>
    <button class="btn btn-primary" type="submit" form="settings-form">${icon('check')}保存</button>`;
  return modalShell({
    title: '设置',
    sub: '偏好与本地服务信息',
    iconName: 'settings',
    body,
    foot
  });
}

const MODEL_SOURCE_LABEL = {
  env: '服务端环境变量',
  memory: '本次进程内存',
  none: '未配置'
};

export function renderModelModal(state) {
  const model = state.model || {};
  const test = state.modelTest;
  const configured = model.configured === true;
  const source = MODEL_SOURCE_LABEL[model.source] || '未配置';
  const body = `
    <div class="approval-robot" style="margin-bottom:12px">
      ${icon('sparkles')}
      <span>${configured ? `${esc(model.provider || '模型')} · ${esc(model.model || '')}` : '模型未配置'}</span>
      <span class="spacer"></span>
      <span class="pill ${configured ? 'pill-ok' : 'pill-warn'}">${configured ? '已配置' : '未配置'}</span>
      <span class="pill pill-muted">${esc(source)}</span>
    </div>
    <div class="callout callout-info" style="margin-bottom:12px">${icon('shield')}<div><strong>API Key 只保存在本机客户端服务进程内存。</strong> 不写入磁盘、localStorage、报告或知识库；浏览器之后不会再次携带它。关闭/重启客户端服务后需要重新输入（服务端环境变量密钥除外）。</div></div>
    <form id="model-form" data-form="model">
      <div class="field" style="margin-bottom:12px">
        <label for="model-api-key">API Key ${configured ? '' : '<span class="req">*</span>'}</label>
        <div class="key-input-row">
          <input class="input mono" id="model-api-key" name="apiKey" type="password"
            autocomplete="new-password" spellcheck="false"
            placeholder="${configured ? '已配置；留空保持不变（不显示）' : '粘贴 API Key'}">
          <button class="icon-btn" type="button" data-action="toggle-model-key" title="显示/隐藏">${icon('eye')}</button>
        </div>
        <div class="hint">输入新 Key 会覆盖当前密钥；留空表示保持不变。只粘贴英文/数字密钥，中文或全角字符会被拒绝。${model.envAvailable ? ' 当前还有服务端环境变量密钥可用。' : ''}</div>
      </div>
      <div class="form-grid">
        <div class="field span-2">
          <label for="model-base-url">Base URL（Anthropic Messages 兼容端点）</label>
          <input class="input mono" id="model-base-url" name="baseUrl" value="${esc(model.baseUrl || 'https://api.deepseek.com/anthropic')}" placeholder="https://api.deepseek.com/anthropic" autocomplete="off" spellcheck="false">
          <div class="hint">必须 HTTPS；仅 localhost 允许 HTTP。DeepSeek 请填 <span class="mono">https://api.deepseek.com/anthropic</span>（只填域名会 404）。密钥只会发送到这个地址。</div>
        </div>
        <div class="field span-2">
          <label for="model-name">模型</label>
          <input class="input mono" id="model-name" name="model" value="${esc(model.model || 'deepseek-flash[1m]')}" placeholder="deepseek-flash[1m]" autocomplete="off" spellcheck="false">
        </div>
      </div>
      ${test ? (test.ok
        ? `<div class="callout callout-ok" style="margin-top:12px">${icon('check-circle')}<div><strong>连通成功</strong> · ${esc(model.provider || '模型')} ${esc(test.model || model.model || '')} · ${esc(String(test.latencyMs || 0))} ms${test.text ? `<br><span class="mono">${esc(test.text)}</span>` : ''}</div></div>`
        : `<div class="callout callout-danger" style="margin-top:12px">${icon('x-circle')}<div><strong>连通失败</strong><br>${esc(test.error || '未知错误')}</div></div>`)
        : ''}
      <div class="callout callout-warn" style="margin-top:12px">${icon('alert-triangle')}<div><strong>模型会看到对话上下文、工具结果和最近一次运行摘要</strong>（不含机器人 IP/主机名）。知识库与报告内容在送入模型前会做 IPv4 脱敏；但请仍不要在聊天里粘贴不必要的敏感信息。</div></div>
      <div class="hint" style="margin-top:8px">模型会自主调用工具（robot_exec SSH[普通命令直接执行、高危需你在弹窗确认]、靶向实测、只读工作流、学生代码诊断）收集证据并提交动作卡；ATTENTION 禁止项（重启/卸力/写零位等）不会执行。真实修复仍走“计划 → 二次确认 → 服务端复核”。</div>
    </form>`;
  const foot = `<div class="modal-foot-left">
      ${model.memoryKeyActive ? `<button class="btn btn-danger btn-sm" type="button" data-action="clear-model-key">${icon('trash')}清除内存密钥</button>` : ''}
      ${model.envAvailable && !model.memoryKeyActive ? `<span class="faint small">环境变量密钥可用</span>` : ''}
    </div>
    <span class="spacer"></span>
    <button class="btn btn-secondary" data-action="close-overlay">取消</button>
    <button class="btn btn-primary" type="submit" form="model-form">${icon('sparkles')}保存并测试</button>`;
  return modalShell({
    title: '模型与 API Key',
    sub: '本地代理 · 流式对话 · 自主只读工具 + 动作提案',
    iconName: 'sparkles',
    body,
    foot,
    wide: true
  });
}

export function renderCaseDrawer(state, item) {
  if (!item) return '';
  const attempts = Number(item.stats.attempts || 0);
  const successes = Number(item.stats.successes || 0);
  const rate = attempts ? Math.round((successes / attempts) * 100) : 0;
  const playbook = (item.playbook || []).map((step, index) => `<div class="manual-step"><span><strong>${esc(step.action)}</strong>${step.note ? `<br>${esc(step.note)}` : ''}</span></div>`).join('');
  const pre = item.preconditions ? Object.entries(item.preconditions).map(([key, value]) => `<div class="kv-row"><span class="kv-key">${esc(key)}</span><span class="kv-value mono">${esc(Array.isArray(value) ? value.join(', ') : value)}</span></div>`).join('') : '';
  const verification = item.verification ? Object.entries(item.verification).map(([key, value]) => `<div class="kv-row"><span class="kv-key">${esc(key)}</span><span class="kv-value mono">${esc(value)}</span></div>`).join('') : '';
  const body = `
    <div class="case-head" style="margin-bottom:10px">
      <span class="case-comp">${esc(item.component)}</span>
      <span class="spacer"></span>
      ${item.degraded ? '<span class="pill pill-fail">DEGRADED</span>' : ''}
      <span class="pill ${item.autoRepairable ? 'pill-accent' : 'pill-info'}">${item.autoRepairable ? '可自动' : '人工'}</span>
      <span class="pill pill-muted">${item.source === 'seed' ? 'SEED' : 'LEARNED'}</span>
    </div>
    <h3 style="margin:0 0 6px;font-size:15px;line-height:1.45">${esc(item.title)}</h3>
    <div class="case-meta" style="margin-bottom:14px">
      <span>${attempts ? `${successes}/${attempts} 成功` : '未运行'}</span>
      ${item.updatedAt ? `<span>· 更新于 ${esc(fmtRelative(item.updatedAt))}</span>` : ''}
      ${item.cooldownMs ? `<span>· 冷却 ${Math.round(item.cooldownMs / 60000)} 分钟</span>` : ''}
      ${item.recurrences ? `<span>· 复发 ${item.recurrences} 次</span>` : ''}
    </div>
    <div class="rate" style="margin-bottom:14px"><div class="rate-bar"><span style="width:${rate}%"></span></div><span class="rate-label">${attempts ? rate + '%' : 'NO DATA'}</span></div>
    ${item.containsIp ? `<div class="callout callout-danger" style="margin-bottom:12px">${icon('alert-triangle')}<div><strong>该案例文本包含 IP，已做展示脱敏。</strong> 连接地址不会被采用，也不应用于任何运行。</div></div>` : ''}
    <div class="result-section"><div class="result-title">${icon('zap')}修复剧本</div>${playbook ? `<div class="manual-steps">${playbook}</div>` : '<div class="faint small">没有可执行剧本，仅人工建议。</div>'}</div>
    <div class="result-section"><div class="result-title">${icon('lock')}前置条件</div>${pre ? `<div class="kv">${pre}</div>` : '<div class="faint small">无额外条件。</div>'}</div>
    <div class="result-section"><div class="result-title">${icon('check-circle')}验证</div>${verification ? `<div class="kv">${verification}</div>` : '<div class="faint small">未定义。</div>'}</div>
    <div class="result-section"><div class="result-title">${icon('activity')}故障签名</div><div class="evidence-tags">${(item.checkIds || []).map((id) => `<span class="evidence-tag">${esc(id)}</span>`).join('')}</div>${item.signature ? `<pre style="white-space:pre-wrap;word-break:break-word;font-family:var(--mono);font-size:9px;color:var(--faint);margin-top:8px">${esc(compactJson(item.signature, 1200))}</pre>` : ''}</div>
    ${item.notes ? `<div class="result-section"><div class="result-title">${icon('file-text')}现场备注</div><div class="assistant-text" style="font-size:11.5px">${esc(item.notes).replace(/\n/g, '<br>')}</div></div>` : ''}
    ${(item.caveats || []).length ? `<div class="result-section"><div class="result-title">${icon('alert-triangle')}注意事项</div>${item.caveats.map((text) => `<div class="todo">${icon('alert-triangle')}<span>${esc(text)}</span></div>`).join('')}</div>` : ''}`;
  const foot = `<button class="btn btn-secondary btn-sm" data-action="copy" data-copy="${esc(item.file || item.id)}">${icon('copy')}复制文件路径</button>
    <span class="spacer"></span><button class="btn btn-ghost" data-action="close-overlay">关闭</button>`;
  return drawerShell({
    title: '知识库案例',
    sub: esc(item.id),
    iconName: 'book',
    tone: 'violet',
    body,
    foot
  });
}

export function renderArtifactDrawer({ title, pathValue, text, error }) {
  const body = error
    ? `<div class="callout callout-danger">${icon('x-circle')}<div>${esc(error)}</div></div>`
    : `<div class="callout callout-info" style="margin-bottom:12px">${icon('info')}<div>本文件来自本地标定/诊断产物，只读展示。</div></div>
      <pre style="white-space:pre-wrap;word-break:break-word;font-family:var(--mono);font-size:10.5px;line-height:1.7;background:var(--terminal-bg);color:var(--terminal-text);padding:14px;border-radius:10px;border:1px solid var(--line);max-height:60vh;overflow:auto">${esc(text || '(空文件)')}</pre>`;
  const foot = `<button class="btn btn-secondary btn-sm" data-action="copy" data-copy="${esc(text || '')}">${icon('copy')}复制内容</button>
    <button class="btn btn-secondary btn-sm" data-action="download-text" data-filename="${esc((pathValue || 'artifact').split('/').pop())}">${icon('download')}下载</button>
    <span class="spacer"></span><button class="btn btn-ghost" data-action="close-overlay">关闭</button>`;
  return drawerShell({
    title: title || '文件内容',
    sub: esc(pathValue || ''),
    iconName: 'file-text',
    body,
    foot
  });
}

function codeSyntaxLabel(syntax) {
  if (!syntax) return '';
  if (syntax.ok === true) return '通过';
  if (syntax.ok === false) {
    const line = syntax.line != null ? `第 ${syntax.line} 行：` : '';
    return `未通过 — ${line}${syntax.message || syntax.errorType || ''}`;
  }
  return `未验证 — ${syntax.message || syntax.errorType || '无法完成语法检查'}`;
}

function codePreviewStatus(status) {
  if (status === 'ready') return { label: 'READY', cls: 'pill-ok' };
  if (status === 'blocked_syntax') return { label: 'SYNTAX BLOCKED', cls: 'pill-fail' };
  if (status === 'blocked_forbidden') return { label: 'FORBIDDEN', cls: 'pill-fail' };
  return { label: String(status || 'preview').toUpperCase(), cls: 'pill-muted' };
}

function codeVerificationMeta(status) {
  if (status === 'static_verified') return { label: 'STATIC VERIFIED', cls: 'pill-ok' };
  if (status === 'partial_motion_unverified') return { label: 'MOTION UNVERIFIED', cls: 'pill-warn' };
  if (status === 'static_failed') return { label: 'STATIC FAILED', cls: 'pill-fail' };
  return { label: String(status || 'applied').toUpperCase(), cls: 'pill-muted' };
}

function renderCodeFindings(title, items, tone) {
  if (!Array.isArray(items) || !items.length) return '';
  const cls = tone === 'ok' ? 'is-ok' : tone === 'fail' ? 'is-fail' : 'is-warn';
  const rows = items.map((item) => `<div class="code-finding-row"><span class="mono code-finding-line">${item.line != null ? `L${item.line}` : '—'}</span><span>${esc(item.message || item.id || '')}</span></div>`).join('');
  return `<div class="code-findings ${cls}"><div class="code-findings-title">${esc(title)}</div>${rows}</div>`;
}

function renderUnifiedDiff(unified) {
  if (!unified) return '';
  const lines = String(unified).split('\n');
  const rows = lines.map((line) => {
    let cls = 'is-ctx';
    if (line.startsWith('+++') || line.startsWith('---')) cls = 'is-meta';
    else if (line.startsWith('+')) cls = 'is-add';
    else if (line.startsWith('-')) cls = 'is-del';
    else if (line.startsWith('@@')) cls = 'is-hunk';
    return `<div class="code-diff-line ${cls}">${esc(line || ' ')}</div>`;
  }).join('');
  const height = Math.min(Math.max(52, Math.min(lines.length, 18) * 17 + 12), 300);
  return `<div class="code-diff">
    <div class="code-diff-head">${icon('file-text', 'xs')}UNIFIED DIFF<span class="spacer"></span><span>+ 新增 / - 删除</span></div>
    <div class="code-diff-body" style="max-height:${height}px">${rows}</div>
  </div>`;
}

export function renderCodeRepairModal(state) {
  const cr = state.codeRepair || {};
  const preview = cr.preview || null;
  const apply = cr.apply || null;
  const rollback = cr.rollback || null;
  const backups = Array.isArray(cr.backups) ? cr.backups : [];
  const pending = cr.pendingRollback || null;
  const edits = Array.isArray(cr.edits) ? cr.edits : [];
  const targetPath = cr.targetPath || '';
  const mode = cr.resolvedMode || '';
  const busy = cr.busy === true;
  const error = cr.error || '';
  const baseName = (value) => String(value || '').split(/[\\/]/).pop() || '';

  const targetCard = `<div class="result-section">
    <div class="result-title">${icon('file-text')}目标脚本</div>
    <div class="kv">
      <div class="kv-row"><span class="kv-key">文件</span><span class="kv-value mono">${esc(targetPath || '—')}</span></div>
      <div class="kv-row"><span class="kv-key">替换</span><span class="kv-value">${edits.length} 处${mode ? ` · ${mode === 'remote' ? 'REMOTE' : 'LOCAL'}` : ''}</span></div>
      ${cr.reason ? `<div class="kv-row"><span class="kv-key">模型建议</span><span class="kv-value">${esc(cr.reason)}</span></div>` : ''}
    </div>
    <div style="display:flex;align-items:center;gap:8px;margin-top:8px;flex-wrap:wrap">
      ${apply ? '' : `<button class="btn btn-secondary btn-sm" data-action="code-preview" ${busy || !edits.length ? 'disabled' : ''}>${icon('refresh')}重新预览</button>`}
      <span class="spacer"></span>
      <span class="faint small">预览只在服务端内存中生成，不写文件；写入前自动备份到 .roban-doctor-backups/。</span>
    </div>
  </div>`;

  let previewHtml = '';
  if (apply) {
    const delta = apply.delta || null;
    const vmeta = codeVerificationMeta(apply.verificationStatus);
    previewHtml = `<div class="result-section">
      <div class="result-title">${icon('shield-check')}写入结果 <span class="pill ${vmeta.cls}">${esc(vmeta.label)}</span></div>
      ${(apply.autoRolledBack === true || apply.status === 'rolled_back_after_verify_fail') ? `<div class="callout callout-warn" style="margin-bottom:8px">${icon('alert-triangle')}<div><strong>静态复测未通过，已自动回滚到备份。</strong></div></div>` : ''}
      <div class="kv">
        <div class="kv-row"><span class="kv-key">文件</span><span class="kv-value mono">${esc(apply.targetPath || targetPath)}</span></div>
        <div class="kv-row"><span class="kv-key">新哈希</span><span class="kv-value mono">${esc(String(apply.newHash || '').slice(0, 16))}</span></div>
        <div class="kv-row"><span class="kv-key">备份</span><span class="kv-value mono">${esc(apply.backupPath || '—')}</span></div>
        ${delta ? `<div class="kv-row"><span class="kv-key">阻塞项</span><span class="kv-value">${Number(delta.beforeBlockingCount || 0)} → ${Number(delta.afterBlockingCount || 0)}</span></div>` : ''}
      </div>
      ${delta ? renderCodeFindings('已消除', delta.fixedFindings, 'ok') + renderCodeFindings('仍存在阻塞项', delta.remainingBlocking, 'fail') + renderCodeFindings('新增发现', delta.newFindings, 'warn') : ''}
      ${(apply.warnings || []).map((warning) => `<div class="callout callout-warn" style="margin-top:8px">${icon('alert-triangle')}<div>${esc(warning)}</div></div>`).join('')}
      <div class="callout callout-info" style="margin-top:8px">${icon('info')}<div>写入后只做静态复测，不会自动运行脚本或让机器人运动；请现场人工验证后再运行。</div></div>
    </div>`;
  } else if (preview) {
    const pMeta = codePreviewStatus(preview.status);
    const syntax = preview.preflightSyntax;
    const diff = preview.diff || {};
    previewHtml = `<div class="result-section">
      <div class="result-title">${icon('eye')}补丁预览 <span class="pill ${pMeta.cls}">${esc(pMeta.label)}</span></div>
      <div class="kv">
        <div class="kv-row"><span class="kv-key">文件</span><span class="kv-value mono">${esc(preview.targetPath || targetPath)}</span></div>
        <div class="kv-row"><span class="kv-key">Base 哈希</span><span class="kv-value mono">${esc(String(preview.baseHash || '').slice(0, 16))}</span></div>
        <div class="kv-row"><span class="kv-key">补丁哈希</span><span class="kv-value mono">${esc(String(preview.proposedHash || '').slice(0, 16))}</span></div>
        <div class="kv-row"><span class="kv-key">改动</span><span class="kv-value">+${Number(diff.added || 0)} / -${Number(diff.removed || 0)} 行（${Number(diff.hunks || 0)} 个 hunk）</span></div>
        ${syntax ? `<div class="kv-row"><span class="kv-key">语法预检</span><span class="kv-value">${esc(codeSyntaxLabel(syntax))}</span></div>` : ''}
      </div>
      ${(preview.warnings || []).map((warning) => `<div class="callout callout-warn" style="margin-top:8px">${icon('alert-triangle')}<div>${esc(warning)}</div></div>`).join('')}
      ${preview.canApply !== true ? `<div class="callout callout-danger" style="margin-top:8px">${icon('x-circle')}<div><strong>当前补丁未通过预检，服务端会拒绝写入。</strong> 请重新检查文件或让模型修正补丁。</div></div>` : ''}
      ${renderUnifiedDiff(diff.unified || '')}
      <div style="display:flex;align-items:center;gap:8px;margin-top:10px;flex-wrap:wrap">
        <button class="btn btn-amber btn-sm" data-action="code-apply" ${busy || preview.canApply !== true ? 'disabled' : ''}>${icon('shield-check')}确认写入并静态复测</button>
        <span class="spacer"></span>
        <span class="faint small">写入后只做静态复测，不会自动运行脚本或让机器人运动。</span>
      </div>
    </div>`;
  }

  const rollbackHtml = rollback ? `<div class="result-section">
    <div class="result-title">${icon('refresh')}回滚结果 <span class="pill pill-ok">ROLLED BACK</span></div>
    <div class="kv">
      <div class="kv-row"><span class="kv-key">文件</span><span class="kv-value mono">${esc(rollback.targetPath || targetPath)}</span></div>
      <div class="kv-row"><span class="kv-key">恢复哈希</span><span class="kv-value mono">${esc(String(rollback.restoredHash || '').slice(0, 16))}</span></div>
      <div class="kv-row"><span class="kv-key">来源备份</span><span class="kv-value mono">${esc(rollback.backupPath || '—')}</span></div>
      ${rollback.verifyAfter && rollback.verifyAfter.syntax ? `<div class="kv-row"><span class="kv-key">语法预检</span><span class="kv-value">${esc(codeSyntaxLabel(rollback.verifyAfter.syntax))}</span></div>` : ''}
      ${rollback.verifyAfter && rollback.verifyAfter.summary ? `<div class="kv-row"><span class="kv-key">复检状态</span><span class="kv-value">${esc(rollback.verifyAfter.summary.status || '—')}</span></div>` : ''}
    </div>
  </div>` : '';

  const backupRows = backups.length
    ? backups.map((item, index) => `<div class="code-backup-row">
        ${icon('file-text')}
        <div style="min-width:0;flex:1">
          <div class="mono small" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(baseName(item.backupPath) || '备份')}</div>
          <div class="faint" style="font-size:9px">${esc(fmtDateTime(item.appliedAt) || '—')} · ${esc(item.mode || 'local')} · ${esc(item.verificationStatus || '—')}</div>
        </div>
        ${item.rolledBackAt ? '<span class="pill pill-muted">已回滚</span>' : `<button class="btn btn-secondary btn-sm" data-action="code-rollback-request" data-index="${index}" ${busy ? 'disabled' : ''}>回滚…</button>`}
      </div>`).join('')
    : '<div class="faint small">还没有该文件的备份。写入成功后会在目标目录 .roban-doctor-backups/ 生成。</div>';
  const pendingHtml = pending
    ? `<div class="callout callout-warn" style="margin-top:8px">${icon('alert-triangle')}<div><strong>确认回滚？</strong> 将用备份 ${esc(baseName(pending.backupPath))} 覆盖目标文件，并立即做静态复检；不会自动运行脚本。</div></div>
      <div style="display:flex;gap:8px;margin-top:8px">
        <button class="btn btn-secondary btn-sm" data-action="code-rollback-cancel" ${busy ? 'disabled' : ''}>取消</button>
        <button class="btn btn-danger btn-sm" data-action="code-rollback-confirm" ${busy ? 'disabled' : ''}>${icon('alert-triangle')}确认回滚</button>
      </div>`
    : '';

  const body = `${targetCard}
    ${error ? `<div class="callout callout-danger" style="margin-top:10px">${icon('x-circle')}<div>${esc(error)}</div></div>` : ''}
    ${(busy && !preview && !apply) ? `<div class="callout callout-info" style="margin-top:10px">${icon('loader', 'spin')}<div>正在只读检查并生成 Diff 预览…</div></div>` : ''}
    ${previewHtml}
    ${rollbackHtml}
    <div class="result-section">
      <div class="result-title">${icon('clock')}本会话备份</div>
      ${backupRows}
      ${pendingHtml}
    </div>`;
  const foot = `<button class="btn btn-ghost btn-sm" data-action="code-refresh-backups" ${busy || !targetPath ? 'disabled' : ''}>${icon('refresh')}刷新备份</button>
    <span class="spacer"></span>
    <button class="btn btn-secondary btn-sm" data-action="close-overlay">关闭</button>`;

  return modalShell({
    title: '学生代码受控修复',
    sub: '只读预览 Diff · 明确确认后备份写入 · 仅静态复测',
    iconName: 'terminal',
    tone: 'violet',
    body,
    foot,
    wide: true
  });
}

export function renderConfirmModal({ title, sub, body, confirmLabel = '确认', tone = 'orange', iconName = 'alert-triangle' }) {
  return modalShell({
    title,
    sub,
    iconName,
    tone,
    body,
    narrow: true,
    foot: `<span class="spacer"></span>
      <button class="btn btn-secondary" data-action="close-overlay">取消</button>
      <button class="btn ${tone === 'red' ? 'btn-danger' : 'btn-amber'}" data-action="confirm-pending">${esc(confirmLabel)}</button>`
  });
}

export function renderMarkdownModal({ title, sub, markdown: source }) {
  return modalShell({
    title,
    sub,
    iconName: 'file-text',
    wide: true,
    body: `<div class="markdown">${markdown(source || '')}</div>`,
    foot: `<span class="spacer"></span><button class="btn btn-ghost" data-action="close-overlay">关闭</button>`
  });
}
