import { icon } from '../../icons.js';
import { esc, fmtRelative } from '../../util.js';
import { calibrationCards, jointCards } from '../../cards.js';
import { renderRunInline } from '../../components.js';
import { pageHeader } from './layout.js';

function jointPicker(state) {
  const active = Number(state.calForm.jointId);
  return `<div class="joint-picker">${Array.from({ length: 22 }, (_, index) => index + 1).map((id) => `<button type="button" class="joint-btn ${id === active ? 'is-active' : ''}" data-action="cal-joint" data-joint="${id}">${id}</button>`).join('')}</div>`;
}

function captureOptions(state) {
  const files = state.calibrationData && state.calibrationData.groups && state.calibrationData.groups.captures
    ? state.calibrationData.groups.captures.files
    : [];
  return `<option value="">使用手填实际角度</option>${files.map((file) => `<option value="${esc(file.id)}" ${state.calCapture === file.id ? 'selected' : ''}>${esc(file.name)} · ${esc(fmtRelative(file.mtime))}</option>`).join('')}`;
}

function latestOffset(state) {
  if (!state.calResult || !state.calResult.calibration) return null;
  return state.calResult.calibration.offset || null;
}

function calibrationArtifacts(state) {
  const groups = state.calibrationData && state.calibrationData.groups;
  if (!groups) {
    return `<div class="empty"><div class="empty-icon">${icon('file-text')}</div><div class="empty-title">还没有标定产物</div><div class="empty-text">生成候选 offset 后，备份、补丁和 apply 脚本会出现在这里。</div></div>`;
  }
  const order = [
    ['patches', '候选补丁'],
    ['scripts', '人工 apply 脚本'],
    ['backups', '原始备份'],
    ['captures', '手机测量 JSON'],
    ['reports', '标定记录'],
    ['state', '识别状态']
  ];
  const filled = order.filter(([key]) => groups[key] && (groups[key].files || []).length > 0);
  if (!filled.length) {
    return `<div class="empty"><div class="empty-icon">${icon('file-text')}</div><div class="empty-title">还没有标定产物</div><div class="empty-text">生成候选 offset 后，备份、补丁和 apply 脚本会出现在这里。</div></div>`;
  }
  return filled.map(([key, label]) => {
    const group = groups[key];
    const rows = (group.files || []).slice(0, 8).map((file) => `<button class="artifact" data-action="open-artifact" data-path="${esc(file.id)}">
      <span class="artifact-icon">${icon(key === 'scripts' ? 'terminal' : key === 'captures' ? 'camera' : 'file-text')}</span>
      <span class="artifact-text"><span class="artifact-name">${esc(file.name)}</span><span class="artifact-path">${esc(file.id)}</span></span>
      <span class="mono faint" style="font-size:8.5px">${esc(fmtRelative(file.mtime))}</span>
    </button>`).join('');
    return `<div class="result-section"><div class="result-title">${icon('file-text')}${label} <span class="faint small mono" style="font-weight:400">${(group.files || []).length}</span></div><div class="artifact-list">${rows}</div></div>`;
  }).join('');
}

function calibrationResultPanel(state) {
  const activeRun = state.run && state.run.status === 'running' && ['calibration', 'calibration-verify'].includes(state.run.action)
    ? state.run : null;
  const result = state.calResult;
  if (!activeRun && !result) {
    return `<div class="panel"><div class="panel-head">${icon('sliders')}<div><div class="panel-title">本次标定</div><div class="panel-sub">人工在环 · 只生成补丁</div></div></div><div class="empty" style="padding:46px 20px">
      <div class="empty-icon">${icon('sliders')}</div>
      <div class="empty-title">还没有标定结果</div>
      <div class="empty-text">在左侧选择关节并填写期望/实测角度，生成候选 offset；过程不会写机器人。</div>
    </div></div>`;
  }
  return `<div class="panel">
    <div class="panel-head">${icon('sliders')}<div><div class="panel-title">本次标定</div><div class="panel-sub">${activeRun ? '运行中' : '结果只保存在本地'}</div></div><span class="spacer"></span>${result && result.demo ? '<span class="pill pill-demo">演示</span>' : ''}</div>
    <div class="panel-body" style="display:flex;flex-direction:column;gap:12px">
      ${activeRun ? renderRunInline(activeRun) : ''}
      ${result ? calibrationCards(result) : ''}
    </div>
  </div>`;
}

function calibrationVerifyPanel(state) {
  const latestOffset = state.calResult && state.calResult.calibration && state.calResult.calibration.offset
    ? state.calResult.calibration.offset.candidateOffset
    : '';
  const jointId = state.calVerify.jointId || state.calForm.jointId || 7;
  const offset = state.calVerify.offset || latestOffset || '';
  return `<form class="panel" data-form="calibration-verify">
    <div class="panel-head">${icon('refresh')}<div><div class="panel-title">apply 之后复检</div><div class="panel-sub">只读读取当前 offset 并比对；不校验机械真值</div></div><span class="spacer"></span><span class="pill pill-orange">人工在环</span></div>
    <div class="panel-body">
      <div class="form-grid">
        <div class="field">
          <label>关节 ID</label>
          <input class="input mono" type="number" min="1" max="22" data-cal-verify-joint value="${esc(jointId)}">
        </div>
        <div class="field">
          <label>期望 offset</label>
          <input class="input mono" name="expectedOffset" data-cal-verify-offset value="${esc(offset)}" placeholder="例如 8.2">
        </div>
      </div>
      <div class="callout callout-info" style="margin-top:10px">${icon('info')}<div>先由你手动运行 apply 脚本并手动重启 BodyHub，再回来复检；数值匹配后仍要人工复测机械角度。</div></div>
      <button class="btn btn-secondary btn-block" style="margin-top:10px" type="submit">${icon('refresh')}开始只读复检</button>
    </div>
  </form>`;
}

function identifyPanel(state) {
  const result = state.identify.result;
  const j = result && result.jointIdentify ? result.jointIdentify : null;
  const status = j && j.status;
  const activeRun = state.run && state.run.status === 'running' && state.run.action === 'joint-identify' ? state.run : null;
  const step1 = status ? 'is-done' : 'is-active';
  const step2 = ['identified', 'zero_captured'].includes(status) ? 'is-done' : status === 'baseline_saved' ? 'is-active' : '';
  const step3 = status === 'zero_captured' ? 'is-done' : status === 'identified' ? 'is-active' : '';
  const jointId = state.identify.jointId || (j && j.jointId) || '';
  return `<div class="cal-layout">
    <div style="display:flex;flex-direction:column;gap:12px">
      <div class="panel">
        <div class="panel-head">${icon('cpu')}<div><div class="panel-title">手动转动识别关节</div><div class="panel-sub">每一步控制读都需要逐次批准</div></div></div>
        <div class="panel-body">
          <div class="stepper">
            <div class="step ${step1}"><span class="step-num">${step1 === 'is-done' ? icon('check', 'xs') : '1'}</span>基线</div>
            <div class="step ${step2}"><span class="step-num">${step2 === 'is-done' ? icon('check', 'xs') : '2'}</span>转动 / 识别</div>
            <div class="step ${step3}"><span class="step-num">${step3 === 'is-done' ? icon('check', 'xs') : '3'}</span>零点 / offset</div>
          </div>
          <div class="callout callout-warn" style="margin-bottom:12px">${icon('alert-triangle')}<div><strong>控制读不是运动。</strong> 只执行 <code>StateJump setStatus → reset</code> 刷新缓存，不发布运动、不改扭矩；但会短暂占用 BodyHub 状态机，每次都必须由你批准。</div></div>
          <div class="manual-steps">
            <div class="manual-step"><span><strong>读取基线</strong>：机器人支撑好，处于 <code>preReady</code>，<code>masterID=0</code>。读取 22 个关节。</span></div>
            <div class="manual-step"><span><strong>只转动一个关节</strong>（其他关节保持不动），然后读取并比较变化量。</span></div>
            <div class="manual-step"><span><strong>把候选关节放到正确零点</strong>，再读一次软件角度，作为候选 offset 的实际角度。</span></div>
          </div>
          <div class="plan-action-row" style="margin-top:14px">
            <button class="btn btn-secondary btn-sm" data-action="identify-run" data-phase="baseline">${icon('refresh')}读取基线</button>
            <button class="btn btn-secondary btn-sm" data-action="identify-run" data-phase="diff" ${status ? '' : 'disabled'}>${icon('activity')}识别关节</button>
            <span class="spacer"></span>
            <input class="input mono" data-identify-joint value="${esc(jointId)}" placeholder="ID" style="width:64px" ${status === 'identified' ? '' : ''}>
            <button class="btn btn-primary btn-sm" data-action="identify-run" data-phase="zero" ${jointId ? '' : 'disabled'}>${icon('circle-dot')}读取零点</button>
          </div>
        </div>
        <div class="card-caption">失败或状态机未释放时立即停止，不要继续标定。</div>
      </div>
      <div class="panel">
        <div class="panel-head">${icon('camera')}<div><div class="panel-title">手机测量辅助</div><div class="panel-sub">单张手持照片不能作为绝对零位</div></div></div>
        <div class="panel-body">
          <div class="small muted" style="line-height:1.65">在仓库根目录运行下面的命令，手机与电脑连同一 Wi-Fi，用页面标出基座参考线和连杆方向。提交后得到 capture JSON，可在“零位标定”表单里选用。</div>
          <div class="artifact" style="margin-top:10px;cursor:default">
            <span class="artifact-icon">${icon('terminal')}</span>
            <span class="artifact-text"><span class="artifact-name mono">node tools/phone-camera/server.js</span><span class="artifact-path">默认端口 8787</span></span>
            <button class="icon-btn" data-action="copy" data-copy="node tools/phone-camera/server.js" title="复制命令">${icon('copy')}</button>
          </div>
        </div>
      </div>
    </div>
    <div data-page-results>
      ${activeRun ? renderRunInline(activeRun) : ''}
      ${result ? jointCards(result) : `<div class="panel"><div class="empty" style="padding:46px 20px"><div class="empty-icon">${icon('cpu')}</div><div class="empty-title">还没有识别结果</div><div class="empty-text">先读取基线。每个阶段都会弹出控制读批准窗口，说明本次动作与前置条件。</div></div></div>`}
    </div>
  </div>`;
}

function renderCalibrationPage(state) {
  const tabs = [
    ['calibrate', '零位标定', 'sliders'],
    ['identify', '关节 ID 识别', 'cpu'],
    ['artifacts', '产物与手机测量', 'file-text']
  ].map(([key, label, iconName]) => `<button class="tab-btn ${state.calTab === key ? 'is-active' : ''}" data-action="cal-tab" data-tab="${key}">${icon(iconName, 'xs')}${label}</button>`).join('');

  const calibrateTab = `<div class="cal-layout">
    <form class="panel" data-form="calibration">
      <div class="panel-head">${icon('sliders')}<div><div class="panel-title">生成候选 offset</div><div class="panel-sub">只读取 offset 与生成补丁，不写机器人</div></div><span class="spacer"></span><span class="pill pill-orange">人工在环</span></div>
      <div class="panel-body" style="display:flex;flex-direction:column;gap:12px">
        <div class="field">
          <label>关节 ID <span class="req">*</span></label>
          ${jointPicker(state)}
        </div>
        <div class="form-grid">
          <div class="field">
            <label>offset 层</label>
            <select class="select" data-cal-field="layer">
              <option value="pose" ${state.calForm.layer === 'pose' ? 'selected' : ''}>pose · ~/.lejuconfig/offset.yaml</option>
              <option value="pack" ${state.calForm.layer === 'pack' ? 'selected' : ''}>pack · bodyhub_new/config/offset.yaml</option>
            </select>
          </div>
          <div class="field">
            <label>修正方向 sign</label>
            <select class="select" data-cal-field="sign">
              <option value="1" ${Number(state.calForm.sign) === 1 ? 'selected' : ''}>+1</option>
              <option value="-1" ${Number(state.calForm.sign) === -1 ? 'selected' : ''}>-1（归零常用）</option>
            </select>
          </div>
          <div class="field">
            <label>期望角度 <span class="req">*</span></label>
            <input class="input mono" type="number" step="0.1" data-cal-field="expectedAngle" value="${esc(state.calForm.expectedAngle)}" placeholder="0">
          </div>
          <div class="field">
            <label>实际角度（手填）</label>
            <input class="input mono" type="number" step="0.1" data-cal-field="actualAngle" value="${esc(state.calForm.actualAngle)}" placeholder="例如 3.2">
          </div>
          <div class="field span-2">
            <label>或选择手机测量 capture JSON</label>
            <select class="select" data-cal-capture>${captureOptions(state)}</select>
            <div class="hint">选择 capture 后优先使用其 angleDeg；单张照片必须由你确认。</div>
          </div>
          <div class="field span-2">
            <label>现场备注</label>
            <textarea class="textarea" data-cal-field="note" placeholder="是否拆装过舵机臂、测量工具、现场观察…">${esc(state.calForm.note)}</textarea>
          </div>
        </div>
        <div class="callout callout-warn">${icon('alert-triangle')}<div><strong>sign 不确定时先做小角度测试。</strong> 偏差 &gt;15° 会警告机械安装问题，&gt;45° 会阻止只靠软件补偿。</div></div>
        <button class="btn btn-amber btn-block" type="submit" ${state.calRunning ? 'disabled' : ''}>${icon('sliders')}${state.calRunning ? '正在生成…' : '生成候选 offset'}</button>
        <div class="hint" style="text-align:center">不会写 offset、不会重启 BodyHub、不会让关节运动</div>
      </div>
    </form>
    <div style="display:flex;flex-direction:column;gap:12px" data-page-results>
      ${calibrationResultPanel(state)}
      ${calibrationVerifyPanel(state)}
      <div class="panel">
        <div class="panel-head">${icon('file-text')}<div><div class="panel-title">最近产物</div><div class="panel-sub">点击查看文本内容</div></div><span class="spacer"></span><button class="btn btn-ghost btn-sm" data-action="refresh-calibration">${icon('refresh')}刷新</button></div>
        <div class="panel-body">${calibrationArtifacts(state)}</div>
      </div>
    </div>
  </div>`;

  const artifactsTab = `<div class="cal-layout">
    <div class="panel">
      <div class="panel-head">${icon('file-text')}<div><div class="panel-title">标定产物</div><div class="panel-sub">备份 / 补丁 / apply 脚本 / 测量记录</div></div><span class="spacer"></span><button class="btn btn-ghost btn-sm" data-action="refresh-calibration">${icon('refresh')}刷新</button></div>
      <div class="panel-body">${calibrationArtifacts(state)}</div>
    </div>
    <div style="display:flex;flex-direction:column;gap:12px">
      <div class="panel">
        <div class="panel-head">${icon('camera')}<div><div class="panel-title">手机测量页</div><div class="panel-sub">零依赖本地 HTTP 服务</div></div></div>
        <div class="panel-body">
          <div class="manual-steps">
            <div class="manual-step"><span>在仓库根目录运行 <code>node tools/phone-camera/server.js</code>，终端会打印局域网地址。</span></div>
            <div class="manual-step"><span>手机和电脑连接同一 Wi-Fi，打开该地址。</span></div>
            <div class="manual-step"><span>固定手机，画面包含基座参考线；标出参考线两点和连杆两点，提交测量。</span></div>
            <div class="manual-step"><span>把生成的 <code>calibration/captures/capture-*.json</code> 选进零位标定表单。</span></div>
          </div>
          <div class="callout callout-info" style="margin-top:12px">${icon('info')}<div>手机页面只做人工测量辅助：手机要固定、画面要有基座参考线；手持单张照片不能当绝对零位真值。</div></div>
          <button class="btn btn-secondary btn-block" style="margin-top:12px" data-action="copy" data-copy="node tools/phone-camera/server.js">${icon('copy')}复制启动命令</button>
        </div>
      </div>
      <div class="panel">
        <div class="panel-head">${icon('shield')}<div><div class="panel-title">apply 之后</div><div class="panel-sub">必须由人工完成</div></div></div>
        <div class="panel-body">
          <div class="manual-steps">
            <div class="manual-step"><span>审阅并手动运行 <code>calibration/scripts/apply-offset-*.sh</code>。</span></div>
            <div class="manual-step"><span>手动重启 BodyHub，或按厂家流程重新加载 offset。</span></div>
            <div class="manual-step"><span>回到同一参考姿态复测，运行 offset 复检并目视确认。</span></div>
          </div>
        </div>
      </div>
    </div>
  </div>`;

  return `<div class="page">
    ${pageHeader({
      kicker: 'CALIBRATION',
      title: '零位标定',
      desc: '软件读不到机械零位。这里只做“人工测量 + 自动计算 + 生成补丁”，apply 和重启 BodyHub 必须由你手动完成。',
      actions: `<button class="btn btn-secondary btn-sm" data-action="refresh-calibration">${icon('refresh')}刷新产物</button><a class="btn btn-outline btn-sm" href="#/safety">${icon('shield')}安全边界</a>`
    })}
    <div class="tabs" style="max-width:520px;margin-bottom:16px">${tabs}</div>
    ${state.calTab === 'identify' ? identifyPanel(state) : state.calTab === 'artifacts' ? artifactsTab : calibrateTab}
  </div>`;
}

export { renderCalibrationPage };
