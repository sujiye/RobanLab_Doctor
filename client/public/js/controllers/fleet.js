import { api } from '../api.js';
import { state } from '../store.js';
import { renderPageOnly } from './view.js';
import { toast } from './overlays.js';

function renderFleet() {
  if (state.route === 'fleet') renderPageOnly();
}

async function ensureFleet(force = false) {
  const f = state.fleet;
  if (f.robots.length && !force) return f.robots;
  f.loading = true;
  renderFleet();
  try {
    const data = await api.fleetList();
    f.robots = data.robots || [];
    f.selected = (f.selected || []).filter((id) => f.robots.some((r) => r.id === id));
  } catch (error) {
    f.message = error.message || '实验室台账加载失败';
    toast(f.message, { type: 'error', title: '台账加载失败' });
  } finally {
    f.loading = false;
    renderFleet();
  }
  return f.robots;
}

async function fleetAdd() {
  const f = state.fleet;
  const id = String(f.newId || '').trim();
  const host = String(f.newHost || '').trim();
  if (!id || !host) {
    toast('请填写设备编号与固定 IPv4 地址', { type: 'warn' });
    return;
  }
  f.busy = true;
  renderFleet();
  try {
    const data = await api.fleetSaveRobot({ id, host, createOnly: true });
    f.robots = (data.fleet && data.fleet.robots) || [];
    f.newId = '';
    f.newHost = '';
    f.message = `已登记 ${id} · ${host}`;
    toast('已登记设备', `${id} · ${host}`, { type: 'ok' });
  } catch (error) {
    f.message = error.message || '登记失败';
    toast(f.message, { type: 'error', title: '登记失败' });
  } finally {
    f.busy = false;
    renderFleet();
  }
}

async function fleetDelete(id) {
  const f = state.fleet;
  if (!id || f.busy) return;
  f.busy = true;
  renderFleet();
  try {
    const data = await api.fleetDeleteRobot(id);
    f.robots = (data.fleet && data.fleet.robots) || [];
    f.selected = (f.selected || []).filter((x) => x !== id);
    f.message = `已删除设备 ${id}`;
    toast('已删除设备', id, { type: 'ok' });
  } catch (error) {
    f.message = error.message || '删除失败';
    toast(f.message, { type: 'error', title: '删除失败' });
  } finally {
    f.busy = false;
    renderFleet();
  }
}

function fleetToggle(id) {
  const f = state.fleet;
  const set = new Set(f.selected || []);
  if (set.has(id)) set.delete(id);
  else set.add(id);
  f.selected = [...set];
  f.approval = false;
  renderFleet();
}

async function fleetCompare() {
  const f = state.fleet;
  if (f.selected.length < 2 || f.selected.length > 20) {
    toast('请选择 2–20 台设备进行只读对比', { type: 'warn' });
    return;
  }
  const password = String(f.password || '');
  f.busy = true;
  f.message = '正在并行只读检测，请稍候…';
  f.result = null;
  f.report = null;
  f.approval = false;
  renderFleet();
  try {
    const data = await api.fleetCompare({
      robotIds: f.selected,
      ...(password ? { password } : {})
    });
    f.result = data;
    f.password = '';
    f.message = data.reason || '';
    toast('多机只读对比完成', `${(data.robots || []).length} 台 · ${(data.matrix || []).length} 项检查`, { type: 'ok' });
  } catch (error) {
    f.message = error.message || '对比失败';
    toast(f.message, { type: 'error', title: '对比失败' });
  } finally {
    f.busy = false;
    renderFleet();
  }
}

async function fleetRepair() {
  const f = state.fleet;
  const result = f.result || {};
  const candidate = result.candidate;
  if (!candidate || !result.planId || !f.approval) return;
  const password = String(f.password || '');
  f.busy = true;
  f.message = '正在重新核对、修复及复检…';
  renderFleet();
  try {
    const data = await api.fleetCompareRepair({
      planId: result.planId,
      robotId: candidate.robotId,
      action: candidate.action,
      confirm: true,
      ...(password ? { password } : {})
    });
    f.password = '';
    f.approval = false;
    f.result = { ...result, repair: data, candidate: null };
    const status = data.verified ? '复检通过' : '未通过复检，请人工检查';
    f.message = `${data.robotId} · ${status} · ${data.recorded ? '已记录经验' : '经验未写入'}`;
    toast(status, f.message, { type: data.verified ? 'ok' : 'warn' });
  } catch (error) {
    f.message = error.message || '修复失败';
    toast(f.message, { type: 'error', title: '修复失败' });
  } finally {
    f.busy = false;
    renderFleet();
  }
}

async function fleetBatch() {
  const f = state.fleet;
  if (f.busy) return;
  const ids = [...(f.selected || [])];
  const password = String(f.password || '');
  f.busy = true;
  f.batch = null;
  f.message = ids.length ? `正在启动 ${ids.length} 台批量体检…` : '正在启动全部台账设备批量体检…';
  renderFleet();
  try {
    const payload = { ...(ids.length ? { robotIds: ids } : {}), ...(password ? { password } : {}) };
    const started = await api.fleetSelfcheck(payload);
    f.password = '';
    let batch = started.batch || { id: started.batchId, status: 'running' };
    f.batch = batch;
    f.message = `批量体检进行中 ${batch.completed || 0}/${batch.total || 0}`;
    renderFleet();
    for (let i = 0; i < 900 && batch.status === 'running'; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 1200));
      try {
        const res = await api.fleetBatch(started.batchId);
        batch = res.batch || batch;
        f.batch = batch;
        f.message = `批量体检进行中 ${batch.completed || 0}/${batch.total || 0}`;
        renderFleet();
      } catch (error) {
        f.message = error.message || '批量体检状态读取失败';
        break;
      }
    }
    const bad = (batch.items || []).filter((item) => !['ok', 'warn'].includes(item.status));
    f.message = `批量体检 ${batch.status}：${batch.completed || 0}/${batch.total || 0} 台`
      + (bad.length ? ' · 异常/跳过：' + bad.map((item) => `${item.id} ${item.status}`).join('、') : '');
    toast('批量体检结束', f.message, { type: batch.status === 'completed' ? 'ok' : 'warn', timeout: 8000 });
    await ensureFleet(true);
  } catch (error) {
    f.message = error.message || '批量体检失败';
    toast(f.message, { type: 'error', title: '批量体检失败' });
  } finally {
    f.busy = false;
    renderFleet();
  }
}

async function fleetGenerateReport(robotId) {
  const f = state.fleet;
  if (!robotId || f.busy) return;
  f.busy = true;
  f.message = `正在生成 ${robotId} 单机综合验收报告…`;
  renderFleet();
  try {
    const data = await api.fleetReportGenerate({ robotId });
    f.report = data;
    f.message = `已生成 ${robotId} 单机综合验收报告：${data.reportPath || ''}`;
    toast('验收报告已生成', data.recommendation || data.reportPath || '', { type: 'ok', timeout: 7000 });
  } catch (error) {
    f.message = error.message || '生成验收报告失败';
    toast(f.message, { type: 'error', title: '生成失败' });
  } finally {
    f.busy = false;
    renderFleet();
  }
}

async function fleetExportMd() {
  const f = state.fleet;
  try {
    const data = await api.fleetExportMd();
    f.report = { generated: true, markdown: data.markdown || '', reportPath: 'roban-fleet-ledger.md' };
    f.message = '已生成台账 Markdown 总览';
    renderFleet();
  } catch (error) {
    toast(error.message || '导出失败', { type: 'error' });
  }
}

async function fleetLoadReport(robotId) {
  const f = state.fleet;
  try {
    const data = await api.fleetReportGet(robotId);
    f.report = { ...data, generated: false };
    f.message = `已读取 ${robotId} 最近验收报告：${data.reportPath || ''}`;
    renderFleet();
  } catch (error) {
    f.message = error.message || '读取验收报告失败';
    toast(f.message, { type: 'warn' });
    renderFleet();
  }
}

export {
  ensureFleet, fleetAdd, fleetDelete, fleetToggle, fleetCompare, fleetRepair, fleetBatch,
  fleetGenerateReport, fleetExportMd, fleetLoadReport
};
