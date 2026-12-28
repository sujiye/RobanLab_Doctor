import { icon } from '../../icons.js';
import { esc, fileNameOf } from '../../util.js';

const SEVERITY_RANK = { fail: 0, warn: 1, unknown: 2, ok: 3 };

function card({
  iconName = 'activity',
  tone = '',
  title = '',
  sub = '',
  tools = '',
  body = '',
  foot = '',
  caption = '',
  className = ''
}) {
  return `<section class="card ${className}">
    <div class="card-head">
      <div class="card-icon ${tone}">${icon(iconName)}</div>
      <div class="card-head-text">
        <div class="card-title">${title}</div>
        ${sub ? `<div class="card-sub">${sub}</div>` : ''}
      </div>
      ${tools ? `<div class="card-tools">${tools}</div>` : ''}
    </div>
    ${body ? `<div class="card-body">${body}</div>` : ''}
    ${foot ? `<div class="card-foot">${foot}</div>` : ''}
    ${caption ? `<div class="card-caption">${caption}</div>` : ''}
  </section>`;
}

function demoPill() {
  return `<span class="pill pill-demo">${icon('sparkles', 'xs')}演示</span>`;
}

function reportButton(pathValue, label = '查看报告') {
  if (!pathValue) return '';
  return `<button class="btn btn-secondary btn-sm" data-action="open-report" data-path="${esc(pathValue)}">${icon('file-text')}${label}</button>`;
}

function copyButton(text, label = '复制路径') {
  return `<button class="btn btn-ghost btn-sm" data-action="copy" data-copy="${esc(text)}">${icon('copy')}${label}</button>`;
}

function artifactRow({ pathValue, label, iconName = 'file-text', meta = '' }) {
  if (!pathValue) return '';
  return `<button class="artifact" data-action="open-artifact" data-path="${esc(pathValue)}">
    <span class="artifact-icon">${icon(iconName)}</span>
    <span class="artifact-text">
      <span class="artifact-name">${esc(label || fileNameOf(pathValue))}</span>
      <span class="artifact-path">${esc(pathValue)}</span>
    </span>
    ${meta ? `<span class="mono faint" style="font-size:9px">${esc(meta)}</span>` : icon('chevron-right', 'sm')}
  </button>`;
}

export { reportButton, demoPill, SEVERITY_RANK, card, artifactRow, copyButton };
