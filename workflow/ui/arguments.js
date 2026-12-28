'use strict';

function parseArgs(argv) {
  const positionals = [];
  const flags = Object.create(null);
  const repeated = new Set(['image', 'capture']);
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      const name = arg.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        i += 1;
        if (repeated.has(name)) {
          if (!Array.isArray(flags[name])) flags[name] = [];
          flags[name].push(next);
        } else {
          flags[name] = next;
        }
      } else {
        flags[name] = true;
      }
    } else {
      positionals.push(arg);
    }
  }
  return { positionals, flags };
}

function num(value, fallback = undefined) {
  if (value === undefined || value === null || value === '') return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

const MODES = {
  probe: { task: 'roban-selfcheck', until: 'probe' },
  selfcheck: { task: 'roban-selfcheck', until: 'diagnose' },
  diagnose: { task: 'roban-selfcheck', until: 'diagnose' },
  all: { task: 'roban-selfcheck', until: 'report' },
  plan: { task: 'roban-auto-repair', until: 'safety-review' },
  repair: { task: 'roban-auto-repair', until: 'repair' },
  verify: { task: 'roban-auto-repair', until: 'verify' },
  auto: { task: 'roban-auto-repair', until: 'report' }
};

module.exports = { MODES, num, parseArgs };
