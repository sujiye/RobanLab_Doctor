import { icon } from '../../icons.js';
import { esc } from '../../util.js';
import { modalShell } from './layout.js';

function renderConnectModal(state, session) {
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
    <div class="callout callout-warn" style="margin-top:8px">${icon('alert-triangle')}<div>SSH 使用密钥认证。客户端不会保存密码，也不会尝试猜密码。</div></div>`;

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

export { renderConnectModal };
