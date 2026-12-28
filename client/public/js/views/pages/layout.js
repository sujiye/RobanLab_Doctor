import { esc } from '../../util.js';

function pageHeader({ kicker, title, desc, actions = '' }) {
  return `<div class="page-head">
    <div class="page-head-text">
      <div class="page-kicker">${esc(kicker)}</div>
      <h1 class="page-title">${esc(title)}</h1>
      ${desc ? `<p class="page-desc">${esc(desc)}</p>` : ''}
    </div>
    ${actions ? `<div class="page-actions">${actions}</div>` : ''}
  </div>`;
}

function skeletonRows(count = 4) {
  return `<div class="panel"><div class="panel-body" style="display:flex;flex-direction:column;gap:10px">${Array.from({ length: count }).map(() => '<div class="skeleton" style="height:58px"></div>').join('')}</div></div>`;
}

export { pageHeader, skeletonRows };
