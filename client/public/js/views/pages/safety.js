import { icon } from '../../icons.js';
import { esc, fmtDateTime, markdown } from '../../util.js';
import { pageHeader } from './layout.js';

function renderSafetyPage(state) {
  const attention = state.attention;
  const rulesCard = attention && attention.ok
    ? `<div class="rules-card">
        <div class="rules-head">${icon('shield-check')}ATTENTION/ATTENTION.md<span class="spacer"></span><button class="btn btn-ghost btn-sm" data-action="reload-attention">${icon('refresh')}重新读取</button></div>
        <div class="rules-body"><div class="markdown">${markdown(attention.markdown)}</div></div>
      </div>`
    : `<div class="callout callout-danger" style="padding:18px">${icon('alert-triangle')}<div><strong>ATTENTION 不可读取。</strong> ${esc(attention && attention.error ? attention.error : '文件缺失或为空。')} 所有机器人执行都会被代码阻止。恢复文件后再继续。</div></div>`;

  const rules = [
    ['IP 只在内存', '机器人地址只保存在本次客户端进程会话中；不写知识库、日志、报告或 localStorage。'],
    ['先计划，再执行', '真实修复必须先在 20 分钟内完成一次只读计划；服务端会复核计划来源、机器人地址与安全审查。'],
    ['执行要二次确认', '确认弹窗列出动作、前置条件、知识库案例与安全结论；演示模式和被阻止计划不能执行。'],
    ['控制读逐次批准', '关节 ID 识别每一阶段都会单独弹窗，说明 StateJump setStatus → reset 的影响与停止方式。'],
    ['运动必须有停止方案', '含运动动作时，确认框强制填写立即停止方式；关闭网页/断开 SSH 不算停止。'],
    ['知识库 IP 脱敏', '读取知识库时界面会掩码 IPv4，写入由后端自动做 [REDACTED_IP]。']
  ].map(([title, desc], index) => `<div class="rule"><span class="rule-num">${index + 1}</span><div class="rule-text"><b>${title}</b><span>${desc}</span></div></div>`).join('');

  return `<div class="page">
    ${pageHeader({
      kicker: 'SAFETY',
      title: '安全规则',
      desc: 'ATTENTION 是最高优先级约束。每次运行前，后端都会重新读取并计算 SHA-256；文件缺失或为空时拒绝执行。',
      actions: `<button class="btn btn-secondary btn-sm" data-action="reload-attention">${icon('refresh')}重新读取</button>`
    })}
    <div class="safety-hero">
      <div class="shield">${icon('shield-check')}</div>
      <div style="min-width:0;flex:1">
        <h2>${attention && attention.ok ? 'ATTENTION 已加载' : 'ATTENTION 不可读取'}</h2>
        <p>规则优先级高于任何技能、知识库、历史经验或用户习惯。只有用户在当前对话中明确修改文件，才能改变规则。</p>
        <div class="sha">
          <span>${esc(attention && attention.path ? attention.path : 'ATTENTION/ATTENTION.md')}</span>
          <code>${esc(attention && attention.sha256 ? String(attention.sha256).slice(0, 32) + '…' : 'NO SHA')}</code>
          <span>${esc(attention && attention.loadedAt ? '读取于 ' + fmtDateTime(attention.loadedAt) : '')}</span>
        </div>
      </div>
      <span class="pill ${attention && attention.ok ? 'pill-ok' : 'pill-fail'}">${attention && attention.ok ? 'ENFORCED' : 'BLOCKED'}</span>
    </div>
    <div class="safety-layout">
      <div>${rulesCard}</div>
      <div style="display:flex;flex-direction:column;gap:12px">
        <div class="panel">
          <div class="panel-head">${icon('lock')}<div><div class="panel-title">界面如何执行这些规则</div><div class="panel-sub">不是提示词，是代码门禁</div></div></div>
          <div class="panel-body"><div class="rule-list">${rules}</div></div>
        </div>
        <div class="panel">
          <div class="panel-head">${icon('check-circle')}<div><div class="panel-title">确认机制</div><div class="panel-sub">按操作风险分级</div></div></div>
          <div class="table-wrap"><table class="data-table" style="min-width:0">
            <thead><tr><th>操作</th><th>需要</th></tr></thead>
            <tbody>
              <tr><td>只读查询</td><td>无需确认</td></tr>
              <tr><td>白名单修复</td><td>计划 + 二次确认</td></tr>
              <tr><td>控制读</td><td>逐次批准</td></tr>
              <tr><td>运动</td><td>逐次批准 + 停止方式</td></tr>
              <tr><td>写 offset / 重启</td><td class="strong">agent 不执行</td></tr>
            </tbody>
          </table></div>
        </div>
        <div class="panel">
          <div class="panel-head">${icon('alert-triangle')}<div><div class="panel-title">运行前检查清单</div><div class="panel-sub">界面会按此顺序阻断</div></div></div>
          <div class="panel-body">
            <div class="todo-list">
              <div class="todo">${icon('check')}<span>规则文件可读，SHA-256 已记录。</span></div>
              <div class="todo">${icon('check')}<span>IP 来自本次输入，不是历史记录。</span></div>
              <div class="todo">${icon('check')}<span>动作已分类：只读 / 非运动修复 / 运动 / 禁止。</span></div>
              <div class="todo">${icon('check')}<span>确认真实执行前的计划仍在 20 分钟有效期内。</span></div>
              <div class="todo">${icon('check')}<span>知识库读写均做 IP 脱敏。</span></div>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>`;
}

export { renderSafetyPage };
