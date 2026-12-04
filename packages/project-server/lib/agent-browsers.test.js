'use strict';

// Build Studio closes the Playwright browser sessions its agents leave open,
// and only those.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const ab = require('./agent-browsers');

const ROOT = '/p/project-a';
const CORE = '/opt/pw/node_modules/playwright-core';
const daemonCmd = (session, extra = '') => `/usr/bin/node ${CORE}/lib/tools/cli-daemon/program.js ${session}${extra}`;
const CHROME = '/cache/ms-playwright/chromium_headless_shell-1217/chrome-headless-shell --headless';
const HASH = '8c2658aaa2cc9efa';
const sockFor = (session, hash = HASH) => `/var/folders/T/pw-1/cli/${hash}-${session}.sock`;

const wfMarker = (agentKey, runKey = 'feature-1', root = ROOT) => ab.agentMarker({ projectRoot: root, scope: 'wf', runKey, agentKey });

/**
 * A fake machine: processes (pid → {ppid, command, marker, cwd, sockets}),
 * a session registry, and a kill() that removes processes per `onSignal`.
 */
function machine(procs, { registry = {}, closeWorks = true, onSignal = () => true, browserDiesWithDaemon = true } = {}) {
  const alive = new Map(procs.map((p) => [p.pid, p]));
  const removeTree = (pid) => {
    alive.delete(pid);
    for (const c of [...alive.values()]) if (c.ppid === pid) removeTree(c.pid);
  };
  const sent = [];
  const closes = [];
  const logs = [];
  const deps = {
    listProcesses: () => [...alive.values()].map(({ pid, ppid, command }) => ({ pid, ppid, command })),
    readMarker: (pid) => (alive.get(pid) || {}).marker || null,
    cwdOf: (pid) => (alive.get(pid) || {}).cwd || null,
    socketsOf: (pid) => (alive.get(pid) || {}).sockets || [],
    runClose: async ({ session, cwd }) => {
      closes.push({ session, cwd });
      if (!closeWorks) return false;
      for (const p of [...alive.values()]) if (p.session === session) removeTree(p.pid);
      return true;
    },
    kill: (pid, sig) => {
      if (!alive.has(pid)) { const e = new Error('ESRCH'); e.code = 'ESRCH'; throw e; }
      sent.push([pid, sig]);
      if (!onSignal(pid, sig)) return;
      if (browserDiesWithDaemon && alive.get(pid).session) removeTree(pid);
      else alive.delete(pid);
    },
    sleep: async () => {},
    exists: () => true,
    isDir: (p) => !p.endsWith('.playwright'),
    readFile: (p) => {
      if (registry[p] === undefined) throw new Error('ENOENT');
      return JSON.stringify(registry[p]);
    },
    realpath: (p) => p,
    registryDir: () => '/reg',
    log: (m) => logs.push(m),
    exitWaitMs: 1000,
    termGraceMs: 1000,
  };
  return { deps, alive, sent, closes, logs };
}

/** A daemon with three browser processes under it. */
function daemonWithBrowser(pid, session, marker, { cwd = '/wt/qa', hash = HASH } = {}) {
  return [
    { pid, ppid: 1, command: daemonCmd(session), marker, cwd, sockets: [sockFor(session, hash)], session },
    { pid: pid + 1, ppid: pid, command: CHROME, marker },
    { pid: pid + 2, ppid: pid + 1, command: `${CHROME} --type=gpu-process`, marker },
    { pid: pid + 3, ppid: pid + 1, command: `${CHROME} --type=renderer`, marker },
  ];
}

const registryFor = (session, hash = HASH, sock = sockFor(session, hash)) => ({ [`/reg/${hash}/${session}.session`]: { name: session, socketPath: sock } });

// The real client hash for CORE with no .playwright folder: sha1 of the
// package.json path. Computed here the same way registry.js does.
const coreHash = require('crypto').createHash('sha1').update(`${CORE}/package.json`).digest('hex').slice(0, 16);

test('a marker names project, scope, run and agent, and parses back', () => {
  const m = wfMarker('qa-tests', 'execution-2026-12-04T10-00-00');
  assert.match(m, /^[0-9a-f]{12}\.wf\.execution-2026-12-04T10-00-00\.qa-tests$/);
  const parsed = ab.parseMarker(m);
  assert.equal(parsed.scope, 'wf');
  assert.equal(parsed.runKey, 'execution-2026-12-04T10-00-00');
  assert.equal(parsed.agentKey, 'qa-tests');
  assert.equal(parsed.projectTag, ab.projectTag(ROOT));
  assert.notEqual(ab.projectTag(ROOT), ab.projectTag('/p/project-b'));
  assert.equal(ab.parseMarker('garbage'), null);
  assert.equal(ab.parseMarker(''), null);
  assert.equal(ab.envLine(m), `export BUILD_STUDIO_AGENT=${m}\n`);
  assert.equal(ab.envPrefix(m), `BUILD_STUDIO_AGENT=${m} `);
});

test('a tmux marker keeps the session and window names whole', () => {
  const m = ab.parseMarker(ab.tmuxAgentMarker({ projectRoot: ROOT, sessionName: 'my.project 2026-12-04T10-00-00', window: 'draft' }));
  assert.equal(m.scope, 'tmux');
  assert.equal(ab.tmuxTargetOf(m), 'my.project 2026-12-04T10-00-00:draft');
  assert.equal(ab.tmuxTargetOf(ab.parseMarker(wfMarker('qa'))), null);
});

test('recognises a playwright-cli session daemon and nothing else', () => {
  const d = ab.parseDaemonCommand(daemonCmd('pho121-round4-final', ' --headed'));
  assert.equal(d.session, 'pho121-round4-final');
  assert.equal(d.node, '/usr/bin/node');
  assert.equal(d.clientCli, `${CORE}/lib/tools/cli-client/cli.js`);
  assert.equal(d.corePackageJson, `${CORE}/package.json`);
  assert.equal(ab.parseDaemonCommand(CHROME), null);
  assert.equal(ab.parseDaemonCommand('node /x/cli-daemon/program.js sess'), null, 'not playwright');
  assert.equal(ab.parseDaemonCommand(`/usr/bin/node ${CORE}/lib/tools/cli-daemon/program.js`), null, 'no session');
  assert.equal(ab.parseDaemonCommand('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'), null);
});

test('finds only daemons carrying this project\'s marker, with their browser processes', () => {
  const mine = wfMarker('qa');
  const { deps } = machine([
    ...daemonWithBrowser(100, 'qa-session', mine),
    { pid: 200, ppid: 1, command: daemonCmd('default'), marker: null }, // the owner's own
    { pid: 300, ppid: 1, command: daemonCmd('other'), marker: wfMarker('qa', 'feature-1', '/p/project-b') }, // another project
    { pid: 400, ppid: 1, command: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', marker: null }, // Claude in Chrome's browser
    { pid: 500, ppid: 1, command: 'node playwright test', marker: mine }, // a test runner: not a daemon
  ]);
  const found = ab.findAgentBrowsers({ projectRoot: ROOT }, deps);
  assert.deepEqual(found.map((f) => f.pid), [100]);
  assert.deepEqual(found[0].descendants.map((c) => c.pid), [101, 102, 103]);
  assert.equal(found[0].session, 'qa-session');
  assert.equal(found[0].marker.agentKey, 'qa');
});

test('match narrows the daemons to one agent', () => {
  const { deps } = machine([
    ...daemonWithBrowser(100, 'a', wfMarker('qa')),
    ...daemonWithBrowser(200, 'b', wfMarker('builder')),
  ]);
  const found = ab.findAgentBrowsers({ projectRoot: ROOT, match: (m) => m.agentKey === 'builder' }, deps);
  assert.deepEqual(found.map((f) => f.pid), [200]);
});

test('closes with playwright-cli close from the daemon\'s folder when the registry points at it', async () => {
  const marker = wfMarker('qa');
  const m = machine(daemonWithBrowser(100, 'qa-session', marker, { hash: coreHash }), { registry: registryFor('qa-session', coreHash) });
  const lines = [];
  const results = await ab.closeAgentBrowsers({ projectRoot: ROOT, reason: 'QA reported', logTo: (l) => lines.push(...l) }, m.deps);
  assert.deepEqual(m.closes, [{ session: 'qa-session', cwd: '/wt/qa' }]);
  assert.deepEqual(m.sent, [], 'no signal needed');
  assert.equal(results[0].how, 'close');
  assert.equal(m.alive.size, 0);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /closed Playwright session 'qa-session' \(pid 100, wf feature-1\/qa\) by playwright-cli close in \/wt\/qa/);
  assert.match(m.logs[0], /QA reported/);
});

test('never sends close when the name belongs to another session in the registry', async () => {
  // The owner opened their own `default` later: the shared registry now
  // points `default` at the owner's socket, so close would hit the owner's.
  const m = machine(daemonWithBrowser(100, 'default', wfMarker('qa'), { hash: coreHash }), {
    registry: registryFor('default', coreHash, '/var/folders/T/pw-9/cli/owner-default.sock'),
  });
  const results = await ab.closeAgentBrowsers({ projectRoot: ROOT }, m.deps);
  assert.deepEqual(m.closes, []);
  assert.deepEqual(m.sent, [[100, 'SIGTERM']]);
  assert.equal(results[0].how, 'SIGTERM');
});

test('never sends close when the client would resolve another workspace', async () => {
  const m = machine(daemonWithBrowser(100, 'qa-session', wfMarker('qa'), { hash: 'aaaaaaaaaaaaaaaa' }), {
    registry: registryFor('qa-session', 'aaaaaaaaaaaaaaaa'),
  });
  await ab.closeAgentBrowsers({ projectRoot: ROOT }, m.deps);
  assert.deepEqual(m.closes, []);
  assert.deepEqual(m.sent, [[100, 'SIGTERM']]);
});

test('escalates to SIGKILL and kills browser processes left behind', async () => {
  // The daemon ignores SIGTERM; its browser processes outlive the SIGKILL.
  const m = machine(daemonWithBrowser(100, 'qa-session', wfMarker('qa')), {
    onSignal: (pid, sig) => sig === 'SIGKILL',
    browserDiesWithDaemon: false,
  });
  const results = await ab.closeAgentBrowsers({ projectRoot: ROOT }, m.deps);
  assert.equal(results[0].how, 'SIGKILL');
  assert.equal(results[0].leftovers, 3);
  assert.deepEqual(m.sent, [[100, 'SIGTERM'], [100, 'SIGKILL'], [101, 'SIGKILL'], [102, 'SIGKILL'], [103, 'SIGKILL']]);
  assert.equal(m.alive.size, 0);
});

test('a reused pid is never signalled', async () => {
  const procs = daemonWithBrowser(100, 'qa-session', wfMarker('qa'));
  const m = machine(procs, { onSignal: () => false });
  // Between finding and signalling, the daemon exits and its pid goes to
  // something else.
  const listed = m.deps.listProcesses;
  let calls = 0;
  m.deps.listProcesses = () => {
    calls++;
    if (calls === 2) {
      m.alive.set(100, { pid: 100, ppid: 1, command: '/usr/bin/vim notes.txt', marker: null });
      for (const pid of [101, 102, 103]) m.alive.delete(pid);
    }
    return listed();
  };
  const results = await ab.closeAgentBrowsers({ projectRoot: ROOT }, m.deps);
  assert.equal(results[0].how, 'gone');
  assert.deepEqual(m.sent, []);
});

test('a close in progress is not started twice', async () => {
  const m = machine(daemonWithBrowser(100, 'qa-session', wfMarker('qa')));
  const [a, b] = await Promise.all([
    ab.closeAgentBrowsers({ projectRoot: ROOT }, m.deps),
    ab.closeAgentBrowsers({ projectRoot: ROOT }, m.deps),
  ]);
  assert.equal(a.length + b.length, 1);
});

test('nothing to close: no log, no signal', async () => {
  const m = machine([{ pid: 200, ppid: 1, command: daemonCmd('default'), marker: null }]);
  const lines = [];
  const results = await ab.closeAgentBrowsers({ projectRoot: ROOT, logTo: (l) => lines.push(...l) }, m.deps);
  assert.deepEqual(results, []);
  assert.deepEqual(lines, []);
  assert.deepEqual(m.sent, []);
});

test('never rejects, even when inspecting processes fails', async () => {
  const results = await ab.closeAgentBrowsers({ projectRoot: ROOT }, { listProcesses: () => { throw new Error('ps failed'); } });
  assert.deepEqual(results, []);
});

test('sweep closes the browsers of agents that are no longer live, and only those', async () => {
  const m = machine([
    ...daemonWithBrowser(100, 'a', wfMarker('qa')),
    ...daemonWithBrowser(200, 'b', wfMarker('builder')),
    ...daemonWithBrowser(300, 'c', wfMarker('reviewer')),
  ]);
  await ab.sweep({
    projectRoot: ROOT,
    isLive: (mk) => {
      if (mk.agentKey === 'reviewer') throw new Error('cannot tell');
      return mk.agentKey === 'builder';
    },
  }, m.deps);
  assert.deepEqual([...m.alive.keys()].sort((x, y) => x - y), [200, 201, 202, 203, 300, 301, 302, 303]);
});

// --- isAgentLive: the sweep's rule ---

function liveDeps(wf, running = new Set()) {
  return {
    loadWorkflow: () => wf,
    agentsOf: (w) => Object.values(w.steps || {}).flatMap((s) => s.agents || []),
    tmuxAgentRunning: (target) => running.has(target),
  };
}

test('isAgentLive: a workflow agent is live while it runs in the current run', () => {
  const wf = { id: 'feature-1', sessionName: 'proj-1', currentStep: 'qa_tests', steps: { qa_tests: { agents: [
    { window: 'qa', status: 'running' },
    { window: 'builder', status: 'done' },
  ] } } };
  const m = (agentKey, runKey = 'feature-1') => ab.parseMarker(wfMarker(agentKey, runKey));
  assert.equal(ab.isAgentLive(m('qa'), liveDeps(wf)), true);
  assert.equal(ab.isAgentLive(m('builder'), liveDeps(wf)), false, 'reported');
  assert.equal(ab.isAgentLive(m('builder'), liveDeps(wf, new Set(['proj-1:builder']))), true, 'its CLI is still alive');
  assert.equal(ab.isAgentLive(m('qa', 'feature-0'), liveDeps(wf)), false, 'an earlier run');
  assert.equal(ab.isAgentLive(m('qa'), liveDeps({ ...wf, currentStep: 'completed' })), false, 'run completed');
  assert.equal(ab.isAgentLive(m('qa'), liveDeps(null)), false, 'no run');
});

test('isAgentLive: a tmux agent is live while its CLI runs in its window', () => {
  const m = ab.parseMarker(ab.tmuxAgentMarker({ projectRoot: ROOT, sessionName: 'draft-proj', window: 'draft' }));
  assert.equal(ab.isAgentLive(m, liveDeps(null, new Set(['draft-proj:draft']))), true);
  assert.equal(ab.isAgentLive(m, liveDeps(null)), false);
});

test('isAgentLive: scopes it cannot judge are left alone', () => {
  const m = ab.parseMarker(ab.agentMarker({ projectRoot: ROOT, scope: 'os', runKey: 'abc', agentKey: 'marketing' }));
  assert.equal(ab.isAgentLive(m, liveDeps(null)), true);
});

// --- Against real processes ---

test('closes a real marked daemon and leaves an unmarked one running', { skip: process.platform === 'win32' }, async (t) => {
  // A stand-in for the daemon at a path shaped like playwright-core's.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-browsers-'));
  const program = path.join(dir, 'playwright-core', 'lib', 'tools', 'cli-daemon', 'program.js');
  fs.mkdirSync(path.dirname(program), { recursive: true });
  fs.writeFileSync(program, 'setInterval(() => {}, 1000);\n');
  const root = path.join(dir, 'project');
  const marker = ab.agentMarker({ projectRoot: root, scope: 'wf', runKey: 'feature-1', agentKey: 'qa' });
  const env = { ...process.env };
  delete env.BUILD_STUDIO_AGENT;
  const marked = spawn(process.execPath, [program, 'qa-session'], { env: { ...env, BUILD_STUDIO_AGENT: marker }, stdio: 'ignore', cwd: dir });
  const unmarked = spawn(process.execPath, [program, 'owner-session'], { env, stdio: 'ignore', cwd: dir });
  t.after(() => {
    for (const c of [marked, unmarked]) { try { c.kill('SIGKILL'); } catch (_) {} }
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const exited = new Promise((r) => marked.on('exit', (code, sig) => r(sig)));
  await new Promise((r) => setTimeout(r, 300));

  const found = ab.findAgentBrowsers({ projectRoot: root });
  if (found.length === 0) {
    // Some sandboxes hide other processes' environments; nothing to close then.
    t.skip('process environments are not readable here');
    return;
  }
  assert.deepEqual(found.map((f) => f.pid), [marked.pid]);
  const results = await ab.closeAgentBrowsers({ projectRoot: root }, { log: () => {} });
  assert.equal(results.length, 1);
  assert.equal(results[0].how, 'SIGTERM', 'no session registry entry: falls back to SIGTERM');
  assert.equal(await exited, 'SIGTERM');
  assert.equal(unmarked.exitCode, null, 'the unmarked daemon still runs');
  assert.equal(unmarked.signalCode, null);
});
