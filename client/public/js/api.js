async function request(path, options = {}) {
  const opts = { ...options };
  opts.headers = { ...(options.headers || {}) };
  if (opts.body && !(opts.body instanceof Blob) && typeof opts.body !== 'string') {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(opts.body);
  }
  let response;
  try {
    response = await fetch(path, opts);
  } catch (error) {
    const err = new Error('无法连接本地客户端服务，请确认 node client/server.js 仍在运行');
    err.cause = error;
    throw err;
  }
  let data = null;
  const type = response.headers.get('content-type') || '';
  if (type.includes('application/json')) {
    try {
      data = await response.json();
    } catch (_) {
      data = null;
    }
  } else {
    data = await response.text();
  }
  if (!response.ok || (data && data.ok === false)) {
    const message = (data && data.error) || `请求失败（HTTP ${response.status}）`;
    const error = new Error(message);
    error.status = response.status;
    error.code = data && data.code;
    error.data = data;
    throw error;
  }
  return data;
}

export const api = {
  status: () => request('/api/status'),
  attention: () => request('/api/attention'),
  kb: () => request('/api/kb'),
  reports: () => request('/api/reports'),
  report: (id) => request(`/api/report?id=${encodeURIComponent(id)}`),
  calibration: () => request('/api/calibration'),
  artifact: (path) => request(`/api/artifact?path=${encodeURIComponent(path)}`),
  createSession: (title) => request('/api/sessions', { method: 'POST', body: { title } }),
  getSession: (id) => request(`/api/sessions/${encodeURIComponent(id)}`),
  connect: (payload) => request('/api/connect', { method: 'POST', body: payload }),
  disconnect: (sessionId) => request('/api/disconnect', { method: 'POST', body: { sessionId } }),
  startRun: (payload) => request('/api/runs', { method: 'POST', body: payload }),
  run: (id) => request(`/api/runs/${encodeURIComponent(id)}`),
  cancelRun: (id) => request(`/api/runs/${encodeURIComponent(id)}/cancel`, { method: 'POST', body: {} }),
  upload: (payload) => request('/api/uploads', { method: 'POST', body: payload }),
  saveObservations: (observations) => request('/api/observations', { method: 'POST', body: { observations } }),
  imageUrl: (path) => `/api/image?path=${encodeURIComponent(path)}`,
  modelStatus: () => request('/api/model'),
  saveModelConfig: (payload) => request('/api/model/config', { method: 'POST', body: payload }),
  testModel: () => request('/api/model/test', { method: 'POST', body: {} }),
  clearModelKey: () => request('/api/model/clear', { method: 'POST', body: {} }),
  // 学生代码受控修复：预览/写入/回滚全部经服务端门禁（一次性 planId、20 分钟有效、
  // 写入前自动备份、写入后仅静态复测，不执行脚本）。
  codePreview: (payload) => request('/api/code/preview', { method: 'POST', body: payload }),
  codeApply: (payload) => request('/api/code/apply', { method: 'POST', body: payload }),
  codeRollback: (payload) => request('/api/code/rollback', { method: 'POST', body: payload }),
  codeBackups: (sessionId, targetPath, robot) => request(
    `/api/code/backups?sessionId=${encodeURIComponent(sessionId)}&targetPath=${encodeURIComponent(targetPath)}` +
    (robot ? `&robot=${encodeURIComponent(robot)}` : '')
  ),
  // 高危 SSH 命令人工确认后执行（confirm=true 只能由确认交互传入）
  robotExec: (payload) => request('/api/robot/exec', { method: 'POST', body: payload }),
  // 知识库分层检索与调用热力图
  kbHeatmap: (params = {}) => {
    const query = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') query.set(k, String(v));
    return request('/api/knowledge/heatmap' + (query.toString() ? `?${query}` : ''));
  },
  knowledgeSearch: (params = {}) => {
    const query = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') query.set(k, String(v));
    return request('/api/knowledge/search' + (query.toString() ? `?${query}` : ''));
  },
  knowledgeCatalog: () => request('/api/knowledge/catalog'),
  // 运动测试：故障关节申报/确认、验机方案、单用例预演与执行/观察
  motionRegistry: () => request('/api/motion/registry'),
  motionCase: (id) => request(`/api/motion/case?id=${encodeURIComponent(id)}`),
  motionExecutions: (sessionId, robotId) => request(`/api/motion/executions?sessionId=${encodeURIComponent(sessionId || '')}${robotId ? `&robotId=${encodeURIComponent(robotId)}` : ''}`),
  motionFaultDraft: (sessionId, draftId) => request(`/api/motion/fault-draft?sessionId=${encodeURIComponent(sessionId)}&draftId=${encodeURIComponent(draftId)}`),
  motionParseFaults: (payload) => request('/api/motion/parse-faults', { method: 'POST', body: payload }),
  motionConfirmFaults: (payload) => request('/api/motion/confirm-faults', { method: 'POST', body: payload }),
  motionPlanSuite: (payload) => request('/api/motion/plan-suite', { method: 'POST', body: payload }),
  motionPrepare: (payload) => request('/api/motion/prepare', { method: 'POST', body: payload }),
  motionExecute: (payload) => request('/api/motion/execute', { method: 'POST', body: payload }),
  motionObserve: (payload) => request('/api/motion/observe', { method: 'POST', body: payload }),
  // 实验室台账、批量体检与单机验收报告
  fleetList: () => request('/api/fleet'),
  fleetSaveRobot: (payload) => request('/api/fleet/robot', { method: 'POST', body: payload }),
  fleetDeleteRobot: (id) => request(`/api/fleet/robot?id=${encodeURIComponent(id)}`, { method: 'DELETE' }),
  fleetCompare: (payload) => request('/api/fleet/compare', { method: 'POST', body: payload }),
  fleetCompareRepair: (payload) => request('/api/fleet/compare/repair', { method: 'POST', body: payload }),
  fleetReportGet: (robotId) => request(`/api/fleet/report?robotId=${encodeURIComponent(robotId)}`),
  fleetReportGenerate: (payload) => request('/api/fleet/report', { method: 'POST', body: payload }),
  fleetSelfcheck: (payload) => request('/api/fleet/selfcheck', { method: 'POST', body: payload }),
  fleetBatch: (id) => request(`/api/fleet/batch/${encodeURIComponent(id)}`),
  fleetExportMd: () => request('/api/fleet/export?format=md'),
  fleetExportUrl: (format = 'md') => `/api/fleet/export?format=${encodeURIComponent(format)}`
};

export function subscribeRun(runId, handlers = {}) {
  const source = new EventSource(`/api/runs/${encodeURIComponent(runId)}/events`);
  let closed = false;

  const close = () => {
    if (!closed) {
      closed = true;
      source.close();
    }
  };

  source.onmessage = (event) => {
    let data;
    try {
      data = JSON.parse(event.data);
    } catch (_) {
      return;
    }
    if (handlers.onEvent) handlers.onEvent(data);
    if (data.type === 'run-end') {
      close();
      if (handlers.onEnd) handlers.onEnd(data);
    }
  };

  source.onerror = () => {
    if (source.readyState === EventSource.CLOSED) {
      close();
      if (handlers.onClosed) handlers.onClosed();
    } else if (handlers.onRetry) {
      handlers.onRetry();
    }
  };

  return close;
}

/**
 * 模型对话使用 POST + SSE（EventSource 不支持 POST）。
 * 服务器发送 data: {json}\n\n，心跳注释以 ':' 开头会被忽略。
 */
export async function chatStream(payload, handlers = {}, signal) {
  const response = await fetch('/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal
  });
  if (!response.ok) {
    let data = null;
    try { data = await response.json(); } catch (_) { /* ignore */ }
    const error = new Error((data && data.error) || `模型请求失败（HTTP ${response.status}）`);
    error.status = response.status;
    error.code = data && data.code;
    throw error;
  }
  if (!response.body) {
    throw new Error('模型响应没有可读取的流');
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let finished = false;
  while (!finished) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let match;
    while ((match = buffer.match(/\r?\n\r?\n/))) {
      const block = buffer.slice(0, match.index);
      buffer = buffer.slice(match.index + match[0].length);
      for (const line of block.split(/\r?\n/)) {
        if (!line.startsWith('data:')) continue;
        const text = line.slice(5).trim();
        if (!text) continue;
        let event;
        try {
          event = JSON.parse(text);
        } catch (_) {
          continue;
        }
        if (handlers.onEvent) handlers.onEvent(event);
        if (event.type === 'done') {
          finished = true;
          break;
        }
      }
      if (finished) break;
    }
  }
  try { await reader.cancel(); } catch (_) { /* ignore */ }
}

export function readFileAsDataURL(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('读取文件失败'));
    reader.readAsDataURL(file);
  });
}

export async function uploadImage(file) {
  const dataUrl = await readFileAsDataURL(file);
  return api.upload({
    name: file.name,
    mime: file.type,
    data: dataUrl
  });
}
