import { icon } from '../../icons.js';
import { esc } from '../../util.js';
import { pageHeader, skeletonRows } from './layout.js';

const CHECK_LABEL = {
  camera_chin: '下巴相机画面', chin_camera_node: '下巴相机节点', camera_color: '头部相机画面',
  expected_nodes: '预期节点', servo_temperature: '舵机温度', usb_cam_device: '相机 USB',
  battery_voltage: '电池电压', bodyhub_owner: '控制权', bodyhub_queues: '指令队列',
  dead_processes: '已退出进程', ros_master: 'ROS 主节点', servo_scan: '舵机扫描', time_sync: '时钟同步'
};
const VERDICT_LABEL = { ok: '正常', warn: '警告', fail: '失败', unknown: '未知', missing: '缺失' };

function renderFleetPage(state) {
  const f = state.fleet;
  const selected = new Set(f.selected || []);
  const selectedCount = selected.size;
  const result = f.result;
  const batch = f.batch;
  const report = f.report;
  return `<div class="page">
    ${pageHeader({
      kicker: 'FLEET LEDGER',
      title: '实验室台账',
      desc: '20 台验机台账、批量只读体检、多机对比与单机综合验收报告。所有地址仅保存在本机台账，不用于历史连接。',
      actions: `<button class="btn btn-secondary btn-sm" data-action="fleet-refresh">${icon('refresh')}刷新台账</button>
        <button class="btn btn-secondary btn-sm" data-action="fleet-export-md">${icon('download')}导出台账 MD</button>
        <a class="btn btn-outline btn-sm" href="/api/fleet/export?format=csv" download="roban-fleet-ledger.csv">${icon('download')}导出 CSV</a>`
    })}

    <div class="panel">
      <div class="panel-head">${icon('server')}<div><div class="panel-title">登记设备</div><div class="panel-sub">编号唯一 · 固定 IPv4 地址唯一 · 台账写入本机数据目录</div></div></div>
      <div class="panel-body">
        <form data-form="fleet-add" style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
          <input class="input mono" name="id" style="width:130px" placeholder="新编号（如 R-01）" value="${esc(f.newId || '')}" data-fleet-field="newId" maxlength="40" autocomplete="off">
          <input class="input mono" name="host" style="width:170px" placeholder="固定 IPv4 地址" value="${esc(f.newHost || '')}" data-fleet-field="newHost" maxlength="40" autocomplete="off">
          <button class="btn btn-primary btn-sm" type="submit" ${f.busy ? 'disabled' : ''}>${icon('plus')}登记设备</button>
          <span class="spacer" style="flex:1"></span>
          <input class="input" type="password" style="width:190px" placeholder="批量/对比临时 SSH 密码（可选）" value="${esc(f.password || '')}" data-fleet-field="password" autocomplete="off">
        </form>
      </div>
    </div>

    <div class="panel" style="margin-top:14px">
      <div class="panel-head">${icon('cpu')}<div><div class="panel-title">设备台账（${(f.robots || []).length} 台）</div><div class="panel-sub">勾选设备后可只读对比或批量体检；单台可生成/查看单机综合验收报告</div></div><span class="spacer" style="flex:1"></span>
        <button class="btn btn-secondary btn-sm" data-action="fleet-batch" ${f.busy || !f.robots.length ? 'disabled' : ''}>${icon('activity')}${selectedCount ? `批量体检 (${selectedCount})` : '全部台账批量体检'}</button>
        <button class="btn btn-primary btn-sm" data-action="fleet-compare" ${f.busy || selectedCount < 2 ? 'disabled' : ''}>${icon('sliders')}只读对比 (${selectedCount})</button>
      </div>
      <div class="panel-body">
        ${f.loading && !f.robots.length ? skeletonRows(4) : (f.robots.length ? `<div class="table-wrap"><table class="table"><thead><tr><th style="width:36px"></th><th>编号</th><th>地址</th><th>机型</th><th>已隔离关节</th><th>最近自检</th><th>操作</th></tr></thead><tbody>
          ${f.robots.map((robot) => {
            const sc = robot.lastSelfcheck || robot.selfcheck || null;
            const status = sc && sc.status ? sc.status : '未体检';
            const summary = sc && sc.summary ? `ok ${sc.summary.ok} / warn ${sc.summary.warn} / fail ${sc.summary.fail}` : '';
            return `<tr>
              <td><input type="checkbox" data-action="fleet-toggle" data-id="${esc(robot.id)}" ${selected.has(robot.id) ? 'checked' : ''}></td>
              <td class="mono"><strong>${esc(robot.id)}</strong>${robot.name ? `<div class="small faint">${esc(robot.name)}</div>` : ''}</td>
              <td class="mono">${esc(robot.host || '')}</td>
              <td class="small">${esc(robot.model || '—')}</td>
              <td class="small mono">${(robot.disabledJointIds || []).length ? esc(robot.disabledJointIds.map((x) => 'J' + x).join('、')) : '—'}</td>
              <td class="small">${esc(status)}${summary ? `<div class="faint">${esc(summary)}</div>` : ''}</td>
              <td><div style="display:flex;gap:4px;flex-wrap:wrap">
                <button class="btn btn-outline btn-xs" data-action="fleet-report" data-id="${esc(robot.id)}" ${f.busy ? 'disabled' : ''}>生成验收报告</button>
                <button class="btn btn-ghost btn-xs" data-action="fleet-load-report" data-id="${esc(robot.id)}">读取最近报告</button>
                <button class="btn btn-ghost btn-xs" data-action="fleet-delete" data-id="${esc(robot.id)}" ${f.busy ? 'disabled' : ''}>删除</button>
              </div></td>
            </tr>`;
          }).join('')}
        </tbody></table></div>` : `<div class="empty"><div class="empty-icon">${icon('server')}</div><div class="empty-title">台账为空</div><div class="empty-text">先登记实验室机器人编号与固定 IPv4 地址。</div></div>`)}
        ${f.message ? `<div class="callout callout-info" style="margin-top:10px"><div>${esc(f.message)}</div></div>` : ''}
      </div>
    </div>

    ${result ? `<div class="panel" style="margin-top:14px">
      <div class="panel-head">${icon('sliders')}<div><div class="panel-title">多机只读对比结果</div><div class="panel-sub">${(result.robots || []).length} 台设备 · ${(result.matrix || []).length} 项检查 · 仅列异常与未知项</div></div></div>
      <div class="panel-body">
        <div class="small" style="margin-bottom:8px">${(result.robots || []).map((r) => `${esc(r.id)} ${r.online ? pill('在线', 'ok') : pill('离线/失败', 'fail')}`).join(' &nbsp; ')}</div>
        ${(result.matrix || []).filter((row) => row.verdict !== 'ok').map((row) => `<div class="small" style="padding:5px 0;border-bottom:1px solid var(--line)">
          <strong>${{ isolated: '单机异常', common: '多机异常', unknown: '证据不足' }[row.verdict] || row.verdict} · ${esc(CHECK_LABEL[row.id] || row.id)}</strong>：
          ${(row.values || []).map((v, i) => `${esc((result.robots || [])[i] ? result.robots[i].id : '')} ${esc(VERDICT_LABEL[v] || v)}`).join(' · ')}
        </div>`).join('') || '<div class="small faint">未发现异常项。</div>'}
        ${result.reason ? `<div class="callout callout-info" style="margin-top:8px"><div>${esc(result.reason)}</div></div>` : ''}
        ${result.reportPath ? `<div class="small faint" style="margin-top:6px">报告：<span class="mono">${esc(result.reportPath)}</span></div>` : ''}
        ${result.candidate ? `<div class="callout callout-warn" style="margin-top:10px"><div>
          <strong>修复候选：${esc(result.candidate.robotId)} · ${esc(result.candidate.action)}</strong>
          <div style="margin-top:6px;display:flex;gap:8px;align-items:center;flex-wrap:wrap">
            <label class="check-line"><input type="checkbox" data-fleet-approval ${f.approval ? 'checked' : ''}><span class="text"><strong>确认仅对该设备执行一次白名单修复（如需密码请在上方填写）</strong></span></label>
            <button class="btn btn-amber btn-sm" data-action="fleet-repair" ${f.busy || !f.approval ? 'disabled' : ''}>确认并复检</button>
          </div>
        </div></div>` : ''}
        ${result.repair ? `<div class="callout callout-${result.repair.verified ? 'ok' : 'warn'}" style="margin-top:10px"><div>复检：${result.repair.verified ? '通过' : '未通过，请人工检查'} · ${result.repair.recorded ? '已记录经验' : '经验未写入'}</div></div>` : ''}
      </div>
    </div>` : ''}

    ${batch ? `<div class="panel" style="margin-top:14px">
      <div class="panel-head">${icon('activity')}<div><div class="panel-title">批量只读体检 · ${esc(batch.status || '')}</div><div class="panel-sub">${batch.completed || 0} / ${batch.total || 0} 台完成 · 并发 ${batch.concurrency || '—'}</div></div></div>
      <div class="panel-body">
        ${(batch.items || []).map((item) => `<div class="small" style="display:flex;gap:8px;padding:4px 0;border-bottom:1px solid var(--line)">
          <strong class="mono" style="width:90px">${esc(item.id)}</strong>
          <span style="width:110px">${pill(item.status || 'pending', item.status === 'ok' ? 'ok' : (item.status === 'warn' ? 'warn' : (item.status === 'pending' || item.status === 'running' ? 'info' : 'fail')))}</span>
          <span class="faint">${esc(item.host || '')}${item.error ? ` · ${esc(item.error)}` : ''}${item.reportPath ? ` · ${esc(item.reportPath)}` : ''}</span>
        </div>`).join('')}
      </div>
    </div>` : ''}

    ${report && report.markdown ? `<div class="panel" style="margin-top:14px">
      <div class="panel-head">${icon('file-text')}<div><div class="panel-title">${esc(report.robotId ? report.robotId + ' 单机综合验收报告' : '实验室台账总览')}</div><div class="panel-sub">${esc(report.reportPath || '')}${report.overallStatus ? ' · ' + esc(report.overallStatus) : ''}</div></div></div>
      <div class="panel-body">
        ${report.recommendation ? `<div class="callout callout-info" style="margin-bottom:8px"><div>${esc(report.recommendation)}</div></div>` : ''}
        <pre style="max-height:420px;overflow:auto;white-space:pre-wrap;font-family:var(--mono);font-size:11px;line-height:1.55;background:var(--surface-2);border:1px solid var(--line);padding:10px;margin:0">${esc(report.markdown)}</pre>
      </div>
    </div>` : ''}
  </div>`;
}

function pill(text, tone) {
  return `<span class="pill pill-${tone || 'muted'}">${esc(text)}</span>`;
}

export { renderFleetPage };
