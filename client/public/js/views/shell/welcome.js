import { esc } from '../../util.js';
import { icon } from '../../icons.js';
import { QUICK_ACTIONS } from '../../intents.js';
import { attentionOk } from './status.js';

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

function renderWelcome(state, session) {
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

export { renderWelcome };
