'use strict';

const path = require('path');
const fs = require('fs');

const REPO_ROOT = path.resolve(__dirname, '../..');
const KNOWLEDGE_DIR = path.join(REPO_ROOT, 'knowledge');
const MANUALS_TEXT_DIR = path.join(KNOWLEDGE_DIR, 'manuals', 'text');
const SOURCE_DIGESTS_DIR = path.join(KNOWLEDGE_DIR, 'source-digests');
const MANUALS_MANIFEST_PATH = path.join(KNOWLEDGE_DIR, 'manuals', 'manifest.json');
const MANUALS_PAGES_PATH = path.join(KNOWLEDGE_DIR, 'manuals', 'pages.json');
const TOPICS_SERVICES_PATH = path.join(KNOWLEDGE_DIR, 'manuals', 'topics-services.json');
const BASELINE_PATH = path.join(KNOWLEDGE_DIR, 'official-baseline.json');
const ROBOT_PROFILES_PATH = path.join(KNOWLEDGE_DIR, 'robot-profiles.json');
const EXPERIMENT_PROFILES_PATH = path.join(KNOWLEDGE_DIR, 'experiment-profiles.json');
const DEFAULT_KB_DIR = path.join(REPO_ROOT, 'kb');

/* --------------------------- JSON Helpers ------------------------------ */

function readJsonSafe(file, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (_) {
    return fallback;
  }
}

function resolveKbDir(kbDir) {
  if (kbDir) return path.resolve(kbDir);
  if (process.env.ROBAN_KB_DIR) return path.resolve(process.env.ROBAN_KB_DIR);
  if (process.env.ROBAN_DATA_DIR) return path.join(path.resolve(process.env.ROBAN_DATA_DIR), 'kb');
  return DEFAULT_KB_DIR;
}

module.exports = {
  MANUALS_TEXT_DIR, SOURCE_DIGESTS_DIR, KNOWLEDGE_DIR, MANUALS_MANIFEST_PATH,
  MANUALS_PAGES_PATH, readJsonSafe, resolveKbDir, ROBOT_PROFILES_PATH,
  EXPERIMENT_PROFILES_PATH, TOPICS_SERVICES_PATH, BASELINE_PATH
};
