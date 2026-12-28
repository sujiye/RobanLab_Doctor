import { api } from '../../api.js';
import { icon } from '../../icons.js';
import { esc, fileNameOf } from '../../util.js';
import { card } from './common.js';
import { reportCard } from './audit.js';

function confidenceLabel(value) {
  return { high: '高', medium: '中', low: '低' }[value] || value || '—';
}

function visualCards(result) {
  const general = result.general || {};
  const symptom = general.symptom;
  const evidence = general.visualEvidence;
  const diagnosis = general.generalDiagnosis;
  if (!symptom && !evidence && !diagnosis) return '';
  const pieces = [];

  if (symptom && symptom.redFlags) {
    pieces.push(`<div class="callout callout-danger">${icon('alert-triangle')}<div><strong>检测到高风险描述（冒烟/焦味/过热/跌落）。</strong> 请先停止机器人并人工断电检查，不要继续运行或执行动作。</div></div>`);
  }

  if (symptom) {
    const tags = (symptom.tags || []).map((tag) => `<span class="pill pill-violet">${esc(tag)}</span>`).join('');
    const questions = (symptom.questions || []).map((q) => `<div class="todo">${icon('help-circle')}<span>${esc(q)}</span></div>`).join('');
    pieces.push(card({
      iconName: 'message',
      tone: 'blue',
      title: '症状理解',
      sub: '自然语言只是证据，不是物理真值',
      tools: `<span class="pill ${symptom.severity === 'critical' ? 'pill-fail' : symptom.severity === 'medium' ? 'pill-warn' : 'pill-muted'}">${esc(symptom.severity || 'low')}</span>`,
      body: `<div class="assistant-text" style="margin-bottom:10px">${esc(symptom.description || '（未填写描述）')}</div>
        ${tags ? `<div class="evidence-tags">${tags}</div>` : ''}
        ${questions ? `<div class="result-section"><div class="result-title">${icon('help-circle')}建议补充</div><div class="todo-list">${questions}</div></div>` : ''}`
    }));
  }

  if (evidence) {
    const images = (evidence.images || []).slice(0, 4).map((item) => {
      const src = api.imageUrl(item.path);
      return `<a class="thumb" href="${esc(src)}" target="_blank" rel="noopener" title="${esc(item.label || fileNameOf(item.path))}"><img src="${esc(src)}" alt="${esc(item.label || '现场图片')}" loading="lazy"></a>`;
    }).join('');
    const obs = evidence.visionObservations || {};
    const facts = (obs.visibleFacts || []).map((item) => `<div class="todo">${icon('eye')}<span>${esc(item)}</span></div>`).join('');
    const uncertain = (obs.uncertainties || []).map((item) => `<div class="todo">${icon('help-circle')}<span>${esc(item)}</span></div>`).join('');
    const missing = (evidence.missing || []).map((item) => `<div class="todo">${icon('alert-triangle')}<span>${esc(item)}</span></div>`).join('');
    const kvFields = [
      ['scene', '场景'], ['robotPose', '机器人姿态'], ['affectedPart', '受影响部位'],
      ['cables', '线缆'], ['connectors', '接头'], ['leds', '指示灯'],
      ['screenText', '屏幕文字'], ['damage', '损伤']
    ].filter(([key]) => obs[key]).map(([key, label]) => `<div class="kv-row"><span class="kv-key">${label}</span><span class="kv-value">${esc(obs[key])}</span></div>`).join('');
    pieces.push(card({
      iconName: 'camera',
      tone: 'blue',
      title: '视觉证据',
      sub: `${(evidence.images || []).length} 张图片 · ${evidence.hasObservations ? '已填写结构化观察' : '尚未填写观察'}`,
      tools: `<span class="pill ${evidence.ready ? 'pill-ok' : 'pill-warn'}">${evidence.ready ? 'READY' : 'INCOMPLETE'}</span>`,
      body: `${images ? `<div class="thumb-grid" style="margin-bottom:12px">${images}</div>` : ''}
        ${kvFields ? `<div class="kv">${kvFields}</div>` : ''}
        ${facts ? `<div class="result-section"><div class="result-title">${icon('eye')}画面中可见</div><div class="todo-list">${facts}</div></div>` : ''}
        ${uncertain ? `<div class="result-section"><div class="result-title">${icon('help-circle')}无法确认</div><div class="todo-list">${uncertain}</div></div>` : ''}
        ${missing ? `<div class="callout callout-warn" style="margin-top:10px">${icon('alert-triangle')}<div>${missing}</div></div>` : ''}`
    }));
  }

  if (diagnosis) {
    const hypotheses = (diagnosis.hypotheses || []).map((item) => {
      const evidenceTags = (item.evidence || []).map((value) => `<span class="evidence-tag">${esc(String(value))}</span>`).join('');
      const next = (item.nextChecks || []).map((value) => `<div class="todo">${icon('arrow-right')}<span>${esc(value)}</span></div>`).join('');
      const manual = (item.manualActions || []).map((value) => `<div class="todo">${icon('lock')}<span>${esc(value)}</span></div>`).join('');
      const safe = (item.safeActions || []).map((value) => `<span class="pill pill-orange">${esc(value.action || value)}</span>`).join('');
      return `<div class="hypothesis">
        <div class="hypothesis-head">
          <span class="hypothesis-title">${esc(item.id || item.category || 'candidate')}</span>
          <span class="confidence ${esc(item.confidence || 'low')}">置信度 ${confidenceLabel(item.confidence)}</span>
        </div>
        <div class="hypothesis-text">${esc(item.cause || item.statement || '')}</div>
        ${evidenceTags ? `<div class="evidence-tags">${evidenceTags}</div>` : ''}
        ${next ? `<div class="result-section"><div class="result-title">${icon('search')}下一步检查</div><div class="todo-list">${next}</div></div>` : ''}
        ${manual ? `<div class="result-section"><div class="result-title">${icon('lock')}人工动作</div><div class="todo-list">${manual}</div></div>` : ''}
        ${safe ? `<div class="evidence-tags" style="margin-top:8px"><span class="small faint">白名单动作：</span>${safe}</div>` : ''}
      </div>`;
    }).join('');
    const recommended = diagnosis.recommendedWorkflow
      ? `<div class="callout callout-info" style="margin-top:10px">${icon('arrow-right')}<div><strong>推荐下一步：</strong> ${esc(diagnosis.recommendedWorkflow)}</div></div>`
      : '';
    pieces.push(card({
      iconName: 'sparkles',
      tone: 'violet',
      title: '候选原因',
      sub: `描述 + 视觉 + 软件证据交叉校验 · ${(diagnosis.hypotheses || []).length} 个候选`,
      body: `<div class="hyp-list">${hypotheses || '<div class="faint small">没有可用候选原因。</div>'}</div>${recommended}`,
      caption: '不能仅凭图片断言电机/编码器损坏；视觉诊断只读，白名单动作仍需用户确认。'
    }));
  }

  if (general.reportPath) {
    pieces.push(reportCard({ reportPath: general.reportPath }));
  }

  return pieces.join('');
}

export { visualCards };
