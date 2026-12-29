import { renderKbPage } from './knowledge.js';
import { renderReportsPage } from './reports.js';
import { renderCalibrationPage } from './calibration.js';
import { renderDiagnosisPage } from './diagnosis.js';
import { renderSafetyPage } from './safety.js';
import { renderMotionPage } from './motion.js';
import { renderFleetPage } from './fleet.js';

function renderPage(state) {
  switch (state.route) {
    case 'kb':
      return renderKbPage(state);
    case 'reports':
      return renderReportsPage(state);
    case 'calibration':
      return renderCalibrationPage(state);
    case 'diagnosis':
      return renderDiagnosisPage(state);
    case 'safety':
      return renderSafetyPage(state);
    case 'motion':
      return renderMotionPage(state);
    case 'fleet':
      return renderFleetPage(state);
    default:
      return '';
  }
}

export { renderPage };
