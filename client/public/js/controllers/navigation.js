import { state, setRouteFromHash } from '../store.js';
import { renderAll, dom } from './view.js';
import { ensureKb, ensureReports, ensureCalibration } from './resources.js';
import { ensureMotion } from './motion.js';
import { ensureFleet } from './fleet.js';

const ALLOWED_PAGES = new Set(['chat', 'kb', 'reports', 'calibration', 'diagnosis', 'safety', 'motion', 'fleet']);

/* -------------------------------- routing ------------------------------ */

function parseLocation() {
  const raw = (location.hash || '#/').replace(/^#\/?/, '');
  const [pathPart, queryPart] = raw.split('?');
  const page = pathPart.split('/').filter(Boolean)[0] || 'chat';
  return { page, query: new URLSearchParams(queryPart || '') };
}

async function go(page, params = {}) {
  if (page === 'calibration' && params.tab) state.calTab = params.tab;
  const query = new URLSearchParams(params).toString();
  const target = page === 'chat' ? '#/' : `#/${page}${query ? `?${query}` : ''}`;
  closeMobileChrome();
  if (location.hash === target) {
    setRouteFromHash();
    await handleRoute();
  } else {
    location.hash = target;
  }
}

async function handleRoute() {
  const parsed = parseLocation();
  let page = parsed.page;
  if (!ALLOWED_PAGES.has(page)) {
    page = 'chat';
    history.replaceState(null, '', '#/');
  }
  state.route = page;
  state.routeQuery = parsed.query;
  if (page === 'calibration' && parsed.query.get('tab')) {
    const tab = parsed.query.get('tab');
    if (['calibrate', 'identify', 'artifacts'].includes(tab)) state.calTab = tab;
  }
  closeMobileChrome();
  renderAll({ forceBottom: page === 'chat', resetScroll: true });
  await loadRouteData();
}

async function loadRouteData() {
  if (state.route === 'kb') await ensureKb();
  else if (state.route === 'reports') await ensureReports();
  else if (state.route === 'calibration') await ensureCalibration();
  else if (state.route === 'motion') await ensureMotion();
  else if (state.route === 'fleet') await ensureFleet();
}

function closeMobileChrome() {
  dom.app.classList.remove('sidebar-open', 'inspector-open');
}

export { parseLocation, ALLOWED_PAGES, loadRouteData, handleRoute, go };
