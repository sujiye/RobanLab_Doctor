import { icon } from '../../icons.js';
import { verdictCard, checksCard, diagnosisCard } from './diagnosis.js';
import { planCard, repairCard, verifyCard } from './repair.js';
import { safetyCard, kbWriteCard, reportCard } from './audit.js';
import { calibrationCards } from './calibration.js';
import { visualCards } from './visual.js';
import { jointCards } from './joints.js';

function renderResultCards(result, run, session) {
  if (!result) return '';
  const pieces = [];
  const isVisual = Boolean(result.general);
  if (result.demo) {
    pieces.push(`<div class="callout callout-warn">${icon('sparkles')}<div><strong>演示运行。</strong> 证据是合成的，规则与知识库是真实的；没有连接机器人，也不会写报告或知识库。</div></div>`);
  }
  if (result.summary) pieces.push(verdictCard(result, run));
  if (result.checks && result.checks.length) pieces.push(checksCard(result, run));
  if (result.findings || result.hypotheses || result.needsUserInput) pieces.push(diagnosisCard(result, run));
  if (result.plans || result.planSummary) pieces.push(planCard(result, run, session));
  if (result.repairParallel || result.repair) pieces.push(repairCard(result, run));
  if (result.verify) pieces.push(verifyCard(result));
  if (!isVisual && result.safety) pieces.push(safetyCard(result, run));
  if (result.kbWrite) pieces.push(kbWriteCard(result));
  if (result.calibration) pieces.push(calibrationCards(result));
  if (result.general) pieces.push(visualCards(result));
  if (result.jointIdentify) pieces.push(jointCards(result));
  if (isVisual && result.safety) pieces.push(safetyCard(result, run));
  if (result.reportPath) pieces.push(reportCard(result));
  return pieces.filter(Boolean).join('');
}

export { renderResultCards };
