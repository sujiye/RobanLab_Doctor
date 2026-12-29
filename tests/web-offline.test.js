'use strict';

// Only render strings. No browser, backend, network or robot account required.
const test = require('node:test');
const assert = require('node:assert/strict');

test('Web: the two themes retain navigation, session markup and every main page', async () => {
  const store = await import('../client/public/js/store.js');
  const shell = await import('../client/public/js/components.js');
  const { renderPage } = await import('../client/public/js/pages.js');
  const session = store.createSession('示例 <test>');
  for (const theme of ['light', 'dark']) {
    const state = { ...store.state, settings: { ...store.state.settings, theme } };
    const sidebar = shell.renderSidebar(state);
    assert.match(sidebar, /示例 &lt;test&gt;/);
    assert.match(sidebar, /data-action="theme-toggle"/);
    assert.match(sidebar, /data-action="new-session"/);
    const html = new Set([shell.renderThread(state, session)]);
    for (const route of ['kb', 'reports', 'calibration', 'motion', 'fleet', 'diagnosis', 'safety']) {
      assert.ok(sidebar.includes('data-page="' + route + '"'), route);
      html.add(renderPage({ ...state, route }));
    }
    assert.equal(html.size, 8);
    for (const page of html) assert.ok(page.length > 100);
  }
});

test('Web: approval remains blocked and patch preview escapes student code', async () => {
  const { renderApprovalModal, renderCodeRepairModal } = await import('../client/public/js/modals.js');
  const { state } = await import('../client/public/js/store.js');
  const modal = renderApprovalModal(state, {}, { safety: { approved: false, violations: [] } });
  assert.match(modal, /data-approval="checked" disabled/);
  assert.match(modal, /data-action="confirm-approval" data-blocked="true"/);
  const patch = renderCodeRepairModal({ ...state, codeRepair: {
    targetPath: 'script.py', preview: { canApply: false, diff: { unified: '+<unsafe>' } }
  } });
  assert.match(patch, /&lt;unsafe&gt;/);
  assert.doesNotMatch(patch, /<unsafe>/);
  assert.match(patch, /data-action="code-apply"[^>]*disabled/);
});
