import { state } from '../store.js';
import { summarizeResult, summaryForRun, latestRunOf, latestProbeOf } from '../components.js';

const MODEL_IPV4_RE = /\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3})\b/;
const MODEL_PROBLEM_RE = /冒烟|焦味|异味|发烫|过热|火花|跌落|摔倒|不动|没反应|没有反应|卡住|卡顿|抖动|异响|下垂|抬不起|动不了|失灵|坏了|故障|异常|报错|错误|黑屏|花屏|没画面|没有画面|无图像|连不上|断网|充不上|掉电|站不稳|听不到|不工作|无法|不能|没数据|无数据|不准|偏移|不对劲|问题|不转|不走|没力气|无力/;

function redactModelIps(value) {
  // 机器人地址只由服务端会话持有；模型历史与上下文中一律脱敏。
  return String(value == null ? '' : value).replace(
    /\b(?:\d{1,3}\.){3}\d{1,3}\b/g,
    '[REDACTED_IP]'
  );
}

function buildModelHistory(session, excludeId) {
  const items = [];
  const push = (role, raw) => {
    const content = String(raw || '').trim().slice(0, 6000);
    if (!content) return;
    const last = items[items.length - 1];
    if (last && last.role === role) {
      last.content = `${last.content}\n\n${content}`.slice(0, 7000);
    } else {
      items.push({ role, content });
    }
  };
  for (const msg of session.messages) {
    if (msg.id === excludeId) continue;
    if (msg.role === 'user') {
      push('user', redactModelIps(msg.text));
    } else if (msg.role === 'assistant' && msg.kind === 'model') {
      const parts = [];
      if (msg.text) parts.push(msg.text);
      if (msg.proposal) {
        parts.push(`[已向用户展示动作卡：${msg.proposal.label || msg.proposal.action}] ${msg.proposal.reason || ''}`);
      }
      push('assistant', redactModelIps(parts.join('\n\n')));
    }
  }
  while (items.length && items[0].role !== 'user') items.shift();
  return items.slice(-20);
}

function modelContextChecks(checks) {
  if (!Array.isArray(checks)) return [];
  return checks
    .filter((item) => item && item.status !== 'ok')
    .slice(0, 12)
    .map((item) => ({
      id: item.id || item.label || 'check',
      status: item.status || 'unknown',
      detail: String(item.detail || item.message || '').slice(0, 200)
    }));
}

function buildModelContext(session) {
  const run = latestRunOf(state, session);
  const probe = latestProbeOf(state, session);
  const context = {
    interface: 'RobanLab Doctor 本地客户端',
    route: state.route,
    safety: {
      attentionOk: Boolean(state.attention && state.attention.ok),
      attentionSha256: (state.attention && state.attention.sha256) || null,
      realRepairRequiresConfirm: true
    },
    // 只提供状态，不提供机器人 IP、主机名、用户名或端口。
    robot: {
      connected: Boolean(session && session.robot),
      bodyhubState: probe && probe.bodyhubState ? probe.bodyhubState : null,
      robotModel: probe && probe.robotModel ? probe.robotModel : null
    },
    counts: state.status && state.status.counts ? state.status.counts : null
  };

  if (session && session.lastPlan) {
    context.lastPlan = {
      ageMinutes: Math.max(0, Math.round((Date.now() - session.lastPlan.at) / 60000)),
      planSummary: session.lastPlan.planSummary || null,
      units: (session.lastPlan.plans || []).slice(0, 8).map((plan) => ({
        title: plan.title,
        status: plan.status,
        severity: plan.severity,
        caseId: plan.caseId || null,
        reason: String(plan.reason || '').slice(0, 300)
      }))
    };
  }

  if (run) {
    context.lastRun = {
      label: run.label || null,
      action: run.action || null,
      mode: run.mode || null,
      demo: run.demo === true,
      status: run.status,
      summary: (run.status === 'running' ? summaryForRun(run) : (summarizeResult(run.result) || summaryForRun(run))).slice(0, 900),
      planSummary: (run.result && run.result.planSummary) || null,
      failedChecks: modelContextChecks(run.result && run.result.checks)
    };
  }

  const calibration = state.calResult && state.calResult.calibration;
  if (calibration) {
    context.recentCalibration = {
      offset: calibration.offset ? {
        jointId: calibration.offset.jointId,
        currentOffset: calibration.offset.currentOffset,
        candidateOffset: calibration.offset.candidateOffset,
        status: calibration.offset.status,
        warnings: (calibration.offset.warnings || []).slice(0, 5)
      } : null,
      verify: calibration.verify ? {
        matches: calibration.verify.matches,
        currentOffset: calibration.verify.currentOffset,
        expectedOffset: calibration.verify.expectedOffset
      } : null
    };
  }

  const diagnosis = state.diagnosis.result;
  const general = diagnosis && diagnosis.general && diagnosis.general.generalDiagnosis;
  if (general) {
    context.recentVisualDiagnosis = {
      hypotheses: (general.hypotheses || []).slice(0, 5).map((item) => ({
        cause: String(item.cause || '').slice(0, 400),
        confidence: item.confidence,
        nextChecks: (item.nextChecks || []).slice(0, 5),
        manualActions: (item.manualActions || []).slice(0, 5)
      })),
      needsUserInput: (general.needsUserInput || []).slice(0, 8),
      recommendedWorkflow: general.recommendedWorkflow || null
    };
  }

  return context;
}

export { MODEL_PROBLEM_RE, MODEL_IPV4_RE, buildModelHistory, redactModelIps, buildModelContext };
