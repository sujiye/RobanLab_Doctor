'use strict';

const { handleMotion } = require('./routes/motion.js');
const { handleChat } = require('./routes/chat.js');
const { handleStatus } = require('./routes/status.js');
const { handleSsh } = require('./routes/ssh.js');
const { handleFleet } = require('./routes/fleet.js');
const { handleBatch } = require('./routes/batch.js');
const { handleKnowledge } = require('./routes/knowledge.js');
const { handleReports } = require('./routes/reports.js');
const { handleConnections } = require('./routes/connections.js');
const { handleRuns } = require('./routes/runs.js');
const { handleUploads } = require('./routes/uploads.js');
const { handleCode } = require('./routes/code.js');
const { handleRobot } = require('./routes/robot.js');
const { handleBackups } = require('./routes/backups.js');
const { sendError } = require('./http/json.js');

// A handled request returns true, including long-lived SSE responses.
const routes = [
  handleMotion,
  handleChat,
  handleStatus,
  handleSsh,
  handleFleet,
  handleBatch,
  handleKnowledge,
  handleReports,
  handleConnections,
  handleRuns,
  handleUploads,
  handleCode,
  handleRobot,
  handleBackups
];

async function handleApi(req, res, url) {
  for (const handle of routes) {
    if (await handle(req, res, url)) return true;
  }
  sendError(res, 404, 'API 不存在');
  return true;
}

module.exports = { handleApi };
