import { icon } from '../../icons.js';
import { esc } from '../../util.js';
import { renderResultCards } from '../../cards.js';
import { renderRunInline } from '../../components.js';
import { pageHeader } from './layout.js';

const PART_OPTIONS = [
  ['arm', '手臂 / 肘 / 肩'],
  ['head', '头部 / 颈部'],
  ['leg', '腿 / 胯 / 脚'],
  ['camera', '相机 / 视觉'],
  ['battery', '电源 / 电池'],
  ['voice', '麦克风 / 语音'],
  ['walk', '行走 / 步态'],
  ['other', '其他 / 不确定']
];

function diagnosisForm(state) {
  const d = state.diagnosis;
  const images = d.images.map((item) => `<div class="thumb">
    <img src="${esc(item.dataUrl || '')}" alt="${esc(item.name)}">
    <button class="attachment-remove" data-action="remove-diag-image" data-id="${esc(item.id)}" title="移除">${icon('x')}</button>
  </div>`).join('');
  const obs = d.observations;
  const field = (key, label, placeholder = '') => `<div class="field"><label>${label}</label><input class="input" data-obs-field="${key}" value="${esc(obs[key] || '')}" placeholder="${esc(placeholder)}"></div>`;
  return `<form class="panel" data-form="visual">
    <div class="panel-head">${icon('camera')}<div><div class="panel-title">现场描述与图片</div><div class="panel-sub">没有机器人连接也能先给候选原因</div></div><span class="spacer"></span><span class="pill pill-violet">多证据</span></div>
    <div class="panel-body" style="display:flex;flex-direction:column;gap:12px">
      <div class="field">
        <label>发生了什么？ <span class="req">*</span></label>
        <textarea class="textarea" data-diag-field="description" placeholder="例如：右臂抬不起来，肘部明显下垂，昨天还正常；没有摔倒。">${esc(d.description)}</textarea>
      </div>
      <div class="form-grid">
        <div class="field">
          <label>部位</label>
          <select class="select" data-diag-field="part">${PART_OPTIONS.map(([value, label]) => `<option value="${value}" ${d.part === value ? 'selected' : ''}>${label}</option>`).join('')}</select>
        </div>
        <div class="field">
          <label>什么时候开始</label>
          <input class="input" data-diag-field="since" value="${esc(d.since)}" placeholder="例如：今天上午 / 上电后">
        </div>
        <div class="field">
          <label>最近变化</label>
          <input class="input" data-diag-field="recent" value="${esc(d.recent)}" placeholder="拆装 / 摔碰 / 升级 / 换电池">
        </div>
        <div class="field">
          <label>报错原文</label>
          <input class="input mono" data-diag-field="error" value="${esc(d.error)}" placeholder="终端红字 / ROS 报错">
        </div>
      </div>
      <div class="field">
        <label>现场图片</label>
        <button type="button" class="dropzone" data-action="attach-image">
          ${icon('upload')}
          <span>点击选择或拖入图片（PNG / JPEG / WebP，最多 6 张）</span>
          <span class="hint">上传到 diagnosis/images/，不会上传到外部服务</span>
        </button>
        ${images ? `<div class="thumb-grid">${images}</div>` : ''}
      </div>

      <div class="obs-section">
        <div class="obs-title">${icon('eye')}结构化视觉观察（由你看图填写）</div>
        <div class="hint" style="margin-bottom:8px">只写画面中确实可见的事实；看不清的放进“无法确认”。不能凭图片断言电机/编码器损坏。</div>
        <details ${d.obsOpen ? 'open' : ''}>
          <summary class="small muted" style="cursor:pointer;margin-bottom:8px">展开观察表单</summary>
          ${d.useJson
            ? `<textarea class="textarea mono" data-obs-json rows="10" placeholder='{"scene":"…","visibleFacts":["…"],"uncertainties":["…"]}'>${esc(d.jsonText)}</textarea>
               <button type="button" class="btn btn-ghost btn-sm" style="margin-top:6px" data-action="toggle-obs-json">${icon('sliders')}改用表单</button>`
            : `<div class="obs-grid">
                ${field('scene', '场景', '拍摄角度、光线、画面范围')}
                ${field('robotPose', '机器人姿态', '站立 / 坐 / 手臂下垂…')}
                <div class="field span-2"><label>受影响部位</label><input class="input" data-obs-field="affectedPart" value="${esc(obs.affectedPart || '')}" placeholder="描述可见的异常部位"></div>
                ${field('cables', '线缆', '脱落、破损、遮挡')}
                ${field('connectors', '接头', '松动、脱出、看不清')}
                ${field('leds', '指示灯', '颜色、闪烁')}
                ${field('screenText', '屏幕文字', '可见报错')}
                ${field('damage', '结构损伤', '变形、裂纹、缺失')}
                <div class="field"><label>可见事实（每行一条）</label><textarea class="textarea" data-obs-field="visibleFacts" placeholder="右臂肘部低于左臂...">${esc(obs.visibleFacts || '')}</textarea></div>
                <div class="field"><label>无法确认（每行一条）</label><textarea class="textarea" data-obs-field="uncertainties" placeholder="肘部后方被遮挡...">${esc(obs.uncertainties || '')}</textarea></div>
              </div>
              <div class="plan-action-row" style="margin-top:8px">
                <button type="button" class="btn btn-ghost btn-sm" data-action="fill-obs-example">${icon('sparkles')}填入示例</button>
                <span class="spacer"></span>
                <button type="button" class="btn btn-ghost btn-sm" data-action="toggle-obs-json">${icon('terminal')}改用 JSON</button>
              </div>`}
        </details>
      </div>

      <div class="callout callout-info">${icon('info')}<div>如果机器人已连接，诊断会追加只读 probe/selfcheck；没有连接也能只基于描述与图片给出候选原因。出现冒烟/焦味/过热/跌落时请先断电。</div></div>
      <button class="btn btn-primary btn-block" type="submit" ${d.submitting ? 'disabled' : ''}>${icon('sparkles')}${d.submitting ? '正在整理证据…' : '开始诊断'}</button>
    </div>
  </form>`;
}

function diagnosisResultPanel(state) {
  const d = state.diagnosis;
  const activeRun = state.run && state.run.status === 'running' && state.run.action === 'visual' ? state.run : null;
  const run = d.runId ? state.runs.get(d.runId) : null;
  if (!activeRun && !d.result) {
    return `<div class="panel"><div class="panel-head">${icon('sparkles')}<div><div class="panel-title">诊断结果</div><div class="panel-sub">描述 + 视觉 + 软件证据</div></div></div><div class="empty" style="padding:46px 20px">
      <div class="empty-icon">${icon('camera')}</div>
      <div class="empty-title">还没有诊断结果</div>
      <div class="empty-text">填写描述并上传现场图片。视觉观察由你看图填写，workflow 不假装自己能看图。</div>
    </div></div>`;
  }
  const session = state.sessions.find((item) => item.id === state.activeSessionId);
  const reportPath = d.result && d.result.general ? d.result.general.reportPath : null;
  return `<div style="display:flex;flex-direction:column;gap:12px">
    ${activeRun ? renderRunInline(activeRun) : ''}
    ${d.result ? `<div class="result-clear-row">
      <span class="pill pill-accent">${icon('check', 'xs')}诊断完成</span>
      <span class="mono faint truncate" title="${esc(reportPath || '')}">${esc(reportPath || '')}</span>
      <span class="spacer"></span>
      ${reportPath ? `<button class="btn btn-ghost btn-sm" data-action="open-report" data-path="${esc(reportPath)}">${icon('file-text')}查看报告</button>` : ''}
      <button class="btn btn-ghost btn-sm" data-action="reset-diagnosis">${icon('x')}清空结果</button>
    </div>` : ''}
    ${d.result ? renderResultCards(d.result, run, session) : ''}
  </div>`;
}

function renderDiagnosisPage(state) {
  return `<div class="page">
    ${pageHeader({
      kicker: 'VISUAL DIAGNOSIS',
      title: '视觉诊断',
      desc: '症状说不清、可能是硬件/软件混合问题时，用描述、现场图片与只读软件证据交叉验证。图片只是证据，不是物理真值。',
      actions: `<a class="btn btn-secondary btn-sm" href="#/safety">${icon('shield')}红旗与边界</a>`
    })}
    <div class="diag-layout">
      ${diagnosisForm(state)}
      <div data-page-results>${diagnosisResultPanel(state)}</div>
    </div>
  </div>`;
}

export { renderDiagnosisPage };
