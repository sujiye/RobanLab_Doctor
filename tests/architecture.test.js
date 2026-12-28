'use strict';

// Read source files only. Resolving a module here must never run its entry point.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire, wrap } = require('node:module');
const { Script } = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(file, 'utf8');
const inRepo = file => path.relative(root, file).split(path.sep).join('/');

function files(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const item = path.join(dir, entry.name);
    if (entry.isDirectory()) return files(item);
    return entry.name.endsWith('.js') && !entry.name.endsWith('.test.js') ? [item] : [];
  });
}

function checkGraph(modules, dependencies) {
  const graph = new Map(modules.map(file => [file, dependencies(file)]));
  const complete = new Set();
  function visit(file, stack) {
    if (complete.has(file) || !graph.has(file)) return;
    assert.ok(!stack.includes(file), 'Circular imports: ' + [...stack, file].map(inRepo).join(' -> '));
    for (const child of graph.get(file)) visit(child, [...stack, file]);
    complete.add(file);
  }
  for (const file of graph.keys()) visit(file, []);
  return graph;
}

test('CommonJS entry points parse and local module paths resolve without executing them', () => {
  const modules = ['client/server', 'client/model', 'workflow', 'skills', 'desktop', 'tools']
    .flatMap(dir => files(path.join(root, dir)))
    .concat(['client/server.js', 'client/model.js'].map(file => path.join(root, file)));
  // DSH evaluates its workflow as an async function body, outside the Node CLI.
  const dsh = path.join(root, 'workflow', 'dsh-workflow.js');
  new Script('(async () => {\n' + read(dsh) + '\n})', { filename: dsh });
  const graph = checkGraph(modules.filter(file => file !== dsh), file => {
    const source = read(file);
    new Script(wrap(source.replace(/^#![^\n]*/, '')), { filename: file });
    const local = createRequire(file);
    const code = source.replace(/^\s*(?:\/\/|\*|\/\*).*$/gm, '');
    return Array.from(code.matchAll(/\brequire\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)/g),
      match => local.resolve(match[1]));
  });
  for (const [file, imports] of graph) {
    if (!/^(skills|workflow)\//.test(inRepo(file))) continue;
    for (const child of imports) {
      assert.doesNotMatch(inRepo(child), /^(client|desktop|tests|windows|macos)\//, inRepo(file));
    }
  }
});

test('browser module graph has no cycles, missing files or imports outside the static root', () => {
  const web = path.join(root, 'client/public/js');
  const graph = checkGraph(files(web), file => {
    const source = read(file);
    return Array.from(source.matchAll(/\bfrom\s*['"](\.{1,2}\/[^'"]+)['"]/g), match => {
      const target = path.resolve(path.dirname(file), match[1]);
      assert.ok(target.startsWith(web + path.sep) && fs.existsSync(target), inRepo(target));
      return target;
    });
  });
  const visited = new Set();
  function visit(file) {
    if (visited.has(file)) return;
    visited.add(file);
    for (const dep of graph.get(file)) visit(dep);
  }
  visit(path.join(web, 'app.js'));
  assert.deepEqual([...graph.keys()].filter(file => !visited.has(file)).map(inRepo), []);
});

test('all HTTP route modules are registered and desktop builds include the server modules', () => {
  const router = read(path.join(root, 'client/server/router.js'));
  for (const file of files(path.join(root, 'client/server/routes'))) {
    assert.ok(router.includes('./routes/' + path.basename(file)), inRepo(file));
  }
  const windows = read(path.join(root, 'windows/RobanLabConsole/package_native.py'));
  const electron = JSON.parse(read(path.join(root, 'package.json'))).build.files;
  for (const name of ['server', 'model']) {
    assert.ok(windows.includes('"' + name + '"'));
    assert.ok(windows.includes('"' + name + '.js"'));
  }
  assert.ok(electron.includes('client/**/*'));
  assert.ok(electron.includes('!reports/fleet/**/*'));
});
