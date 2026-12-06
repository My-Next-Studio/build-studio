const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const gate = require('./heavy-gate');

test('heavyJob names the heavy commands agents run', () => {
  assert.equal(gate.heavyJob('npx eslint src/main src/shared --max-warnings 0 2>&1 | tail -20'), 'eslint');
  assert.equal(gate.heavyJob('cd /x && npx tsc --noEmit -p tsconfig.node.json'), 'tsc');
  assert.equal(gate.heavyJob('npx vitest run src/foo.test.ts'), 'vitest');
  assert.equal(gate.heavyJob('npx playwright test e2e/a.spec.ts'), 'playwright test');
  assert.equal(gate.heavyJob('npx next build'), 'build');
  assert.equal(gate.heavyJob('xcodebuild test -scheme Fazon'), 'xcodebuild');
  assert.equal(gate.heavyJob('./gradlew connectedAndroidTest'), 'gradle');
  assert.equal(gate.heavyJob('DATABASE_URL=postgresql://localhost:5432/test npm test'), 'npm script');
  assert.equal(gate.heavyJob('npm run lint'), 'npm script');
  assert.equal(gate.heavyJob('npm run test:integration'), 'npm script');
  assert.equal(gate.heavyJob('pnpm typecheck'), 'npm script');
});

test('heavyJob leaves light commands alone, including ones that only mention a tool', () => {
  assert.equal(gate.heavyJob('git status'), null);
  assert.equal(gate.heavyJob('git commit -m "fix eslint warnings in src/main"'), null);
  assert.equal(gate.heavyJob("echo 'run vitest later'"), null);
  assert.equal(gate.heavyJob('npm install'), null);
  assert.equal(gate.heavyJob('npm run dev'), null);
  assert.equal(gate.heavyJob('playwright-cli open http://localhost:3000'), null);
  assert.equal(gate.heavyJob(''), null);
  assert.equal(gate.heavyJob(undefined), null);
});

test('countHeavyProcesses counts worker binaries once, not wrappers or daemons', () => {
  const ps = [
    'npm exec eslint src/main',
    'node /p/node_modules/.bin/eslint src/main --max-warnings 0',
    '/Applications/Xcode.app/Contents/Developer/usr/bin/xcodebuild test -scheme X',
    'node /p/node_modules/vitest/vitest.mjs run',
    'node /p/node_modules/vitest/dist/workers/forks.js',
    'java -Xmx2g org.gradle.launcher.daemon.bootstrap.GradleDaemon 8.7',
    '/usr/bin/zsh',
    'node /p/node_modules/.bin/next dev',
  ].join('\n');
  assert.equal(gate.countHeavyProcesses(ps), 3);
  assert.equal(gate.countHeavyProcesses(''), 0);
});

test('parseFreePercent reads memory_pressure -Q', () => {
  const out = 'The system has 17179869184 (1048576 pages with a page size of 16384).\nSystem-wide memory free percentage: 51%\n';
  assert.equal(gate.parseFreePercent(out), 51);
  assert.equal(gate.parseFreePercent('garbage'), null);
});

test('decide: lenient by design', () => {
  // Plenty of memory: always go, however much is running.
  assert.equal(gate.decide({ freePct: 30, heavyRunning: 9, waitedMs: 0 }), 'go');
  // Tight: go unless two heavy jobs already run.
  assert.equal(gate.decide({ freePct: 25, heavyRunning: 1, waitedMs: 0 }), 'go');
  assert.equal(gate.decide({ freePct: 25, heavyRunning: 2, waitedMs: 0 }), 'wait');
  // Low: wait.
  assert.equal(gate.decide({ freePct: 19, heavyRunning: 0, waitedMs: 0 }), 'wait');
  // Never longer than the maximum, never on an unreadable machine.
  assert.equal(gate.decide({ freePct: 5, heavyRunning: 5, waitedMs: gate.MAX_WAIT_MS }), 'go');
  assert.equal(gate.decide({ freePct: null, heavyRunning: 5, waitedMs: 0 }), 'go');
});

function clock() {
  let t = 1_000_000;
  return { now: () => t, sleep: (ms) => { t += ms; } };
}

test('waitForRoomSync goes at once when there is room, and logs nothing', () => {
  const c = clock();
  const logs = [];
  const out = gate.waitForRoomSync({ job: 'eslint', sampler: () => ({ freePct: 50, heavyRunning: 0 }), sleep: c.sleep, now: c.now, log: (e) => logs.push(e) });
  assert.equal(out.waitedMs, 0);
  assert.equal(logs.length, 0);
});

test('time spent sampling memory is not a wait, and is not logged', () => {
  const c = clock();
  const logs = [];
  const slowSampler = () => { c.sleep(200); return { freePct: 35, heavyRunning: 5 }; };
  const out = gate.waitForRoomSync({ job: 'tsc', sampler: slowSampler, sleep: c.sleep, now: c.now, log: (e) => logs.push(e) });
  assert.equal(out.waitedMs, 0);
  assert.equal(logs.length, 0);
});

test('waitForRoomSync waits for memory to free up, then logs the wait', () => {
  const c = clock();
  const logs = [];
  const readings = [{ freePct: 12, heavyRunning: 2 }, { freePct: 15, heavyRunning: 2 }, { freePct: 35, heavyRunning: 1 }];
  const out = gate.waitForRoomSync({ job: 'eslint', source: 'agent', cwd: '/p', sampler: () => readings.shift(), sleep: c.sleep, now: c.now, log: (e) => logs.push(e) });
  assert.equal(out.waitedMs, 2 * gate.POLL_MS);
  assert.equal(out.gaveUp, false);
  assert.equal(logs.length, 1);
  assert.deepEqual({ job: logs[0].job, freeAtStart: logs[0].freeAtStart, freeAtGo: logs[0].freeAtGo }, { job: 'eslint', freeAtStart: 12, freeAtGo: 35 });
});

test('waitForRoomSync gives up after the maximum wait and lets the job run', () => {
  const c = clock();
  const logs = [];
  const out = gate.waitForRoomSync({ job: 'tsc', sampler: () => ({ freePct: 5, heavyRunning: 4 }), sleep: c.sleep, now: c.now, log: (e) => logs.push(e) });
  assert.equal(out.gaveUp, true);
  assert.ok(out.waitedMs >= gate.MAX_WAIT_MS && out.waitedMs < gate.MAX_WAIT_MS + gate.POLL_MS);
  assert.equal(logs[0].gaveUp, true);
});

test('waitForRoom (async) follows the same rule', async () => {
  const c = clock();
  const readings = [{ freePct: 10, heavyRunning: 0 }, { freePct: 40, heavyRunning: 0 }];
  const out = await gate.waitForRoom({ job: 'xcodebuild', sampler: () => readings.shift(), now: c.now, delay: async (ms) => c.sleep(ms), log: () => {} });
  assert.equal(out.waitedMs, gate.POLL_MS);
});

test('the log carries the job name, never the command line', () => {
  const c = clock();
  const logs = [];
  const readings = [{ freePct: 10, heavyRunning: 0 }, { freePct: 40, heavyRunning: 0 }];
  gate.waitForRoomSync({ job: gate.heavyJob('DATABASE_URL=postgres://u:secret@h/db npm test'), sampler: () => readings.shift(), sleep: c.sleep, now: c.now, log: (e) => logs.push(e) });
  assert.ok(!JSON.stringify(logs).includes('secret'));
});

test('agentHookSettings installs a Bash PreToolUse hook that outlasts the maximum wait', () => {
  const s = gate.agentHookSettings({ nodeBin: '/opt/node', hookScript: '/App Support/heavy-gate-hook.js' });
  const entry = s.hooks.PreToolUse[0];
  assert.equal(entry.matcher, 'Bash');
  assert.equal(entry.hooks[0].command, "'/opt/node' '/App Support/heavy-gate-hook.js'");
  assert.ok(entry.hooks[0].timeout * 1000 > gate.MAX_WAIT_MS);
  // The default points at a script that exists next to this module.
  const def = gate.agentHookSettings().hooks.PreToolUse[0].hooks[0].command;
  const script = def.split("'").filter(Boolean).pop();
  assert.ok(fs.existsSync(script), script);
});

function runHook(stdin) {
  return spawnSync(process.execPath, [path.join(__dirname, 'heavy-gate-hook.js')], { input: stdin, encoding: 'utf8', timeout: 20000 });
}

test('the hook lets light commands and anything malformed straight through', () => {
  for (const input of [
    JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'git status' } }),
    JSON.stringify({ tool_name: 'Edit', tool_input: { file_path: '/x' } }),
    'not json',
    '',
  ]) {
    const r = runHook(input);
    assert.equal(r.status, 0, input);
    assert.equal(r.stdout, '', input);
  }
});

// Codex: the hook lives in the owner's ~/.codex/hooks.json (trusted once under
// /hooks) and acts only for Build Studio's agents.
function tmpCodexHome() {
  return fs.mkdtempSync(path.join(require('os').tmpdir(), 'codex-home-'));
}

test('ensureCodexHook installs a Bash PreToolUse hook for agents only, keeping other hooks', () => {
  const home = tmpCodexHome();
  const other = { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'say done' }] }], PreToolUse: [{ matcher: 'apply_patch', hooks: [{ type: 'command', command: 'lint-patch' }] }] } };
  fs.writeFileSync(path.join(home, 'hooks.json'), JSON.stringify(other));
  const r = gate.ensureCodexHook({ codexHome: home, nodeBin: '/opt/node' });
  assert.equal(r.status, 'installed');
  const doc = JSON.parse(fs.readFileSync(path.join(home, 'hooks.json'), 'utf8'));
  assert.deepEqual(doc.hooks.Stop, other.hooks.Stop);
  assert.equal(doc.hooks.PreToolUse.length, 2);
  const ours = doc.hooks.PreToolUse[1];
  assert.equal(ours.matcher, 'Bash');
  assert.match(ours.hooks[0].command, /^'\/opt\/node' '.*heavy-gate-hook\.js' --build-studio-agents-only$/);
  assert.ok(ours.hooks[0].timeout * 1000 > gate.MAX_WAIT_MS);
});

test('ensureCodexHook leaves a working entry byte-for-byte alone, so Codex trust holds', () => {
  const home = tmpCodexHome();
  gate.ensureCodexHook({ codexHome: home, nodeBin: '/opt/node' });
  const before = fs.readFileSync(path.join(home, 'hooks.json'), 'utf8');
  // Another node path or checkout must not rewrite it: that would put it up for review again.
  assert.equal(gate.ensureCodexHook({ codexHome: home, nodeBin: '/other/node' }).status, 'present');
  assert.equal(fs.readFileSync(path.join(home, 'hooks.json'), 'utf8'), before);
});

test('ensureCodexHook repoints an entry whose script is gone', () => {
  const home = tmpCodexHome();
  gate.ensureCodexHook({ codexHome: home, nodeBin: '/opt/node', hookScript: '/gone/lib/heavy-gate-hook.js' });
  assert.equal(gate.ensureCodexHook({ codexHome: home, nodeBin: '/opt/node' }).status, 'updated');
  const doc = JSON.parse(fs.readFileSync(path.join(home, 'hooks.json'), 'utf8'));
  assert.equal(doc.hooks.PreToolUse.length, 1);
  assert.ok(!doc.hooks.PreToolUse[0].hooks[0].command.includes('/gone/'));
});

test('ensureCodexHook leaves an unreadable hooks.json alone and skips a missing Codex home', () => {
  const home = tmpCodexHome();
  fs.writeFileSync(path.join(home, 'hooks.json'), '{ not json');
  assert.equal(gate.ensureCodexHook({ codexHome: home }).status, 'skipped');
  assert.equal(fs.readFileSync(path.join(home, 'hooks.json'), 'utf8'), '{ not json');
  assert.equal(gate.ensureCodexHook({ codexHome: path.join(home, 'missing') }).status, 'skipped');
});

test('the agents-only hook does nothing outside a Build Studio agent', () => {
  // A heavy command with no room would wait; without the env var it must not even sample.
  const env = { ...process.env };
  delete env[gate.AGENT_ENV_VAR];
  const started = Date.now();
  const r = spawnSync(process.execPath, [path.join(__dirname, 'heavy-gate-hook.js'), gate.AGENTS_ONLY_FLAG], {
    input: JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'npx eslint .' } }), encoding: 'utf8', timeout: 20000, env,
  });
  assert.equal(r.status, 0);
  assert.equal(r.stdout, '');
  assert.ok(Date.now() - started < 5000);
});

test('workflow.js exports the gate env var in both Codex scripts and installs the hook', () => {
  const src = fs.readFileSync(path.join(__dirname, 'api', 'workflow.js'), 'utf8');
  assert.match(src, /agentCli === 'codex' && config\.heavy_gate !== false/);
  assert.match(src, /heavyGate\.ensureCodexHook\(\)/);
  assert.match(src, /\$\{codexGateEnvLine\}\$\{goalArmLine\}\$\{cliInvocation\}/);
  assert.match(src, /\$\{codexGateEnvLine\}codex exec resume/);
});

test('workflow.js passes the hook settings to both the start and the resume script', () => {
  const src = fs.readFileSync(path.join(__dirname, 'api', 'workflow.js'), 'utf8');
  assert.match(src, /claude --session-id \$\{cliSessionId\}[^\n]*\$\{settingsFlag\}/);
  assert.match(src, /claude --resume \$\{cliSessionId\}[^\n]*\$\{settingsFlag\}/);
  assert.match(src, /config\.heavy_gate !== false/);
});

// 2026-12-05: an emulator, a simulator and other projects' stacks restarted
// the Mac. A device boot is a heavy job, and a running emulator counts as one.
test('heavyJob counts a device boot and a project test runner that boots one', () => {
  assert.equal(gate.heavyJob('/Volumes/Extern/android-sdk/emulator/emulator -avd dr_api36_target -no-window &'), 'device boot');
  assert.equal(gate.heavyJob('xcrun simctl boot "iPhone 17"'), 'device boot');
  assert.equal(gate.heavyJob('android/scripts/run-deskrhythm-tests.sh >/tmp/t.log 2>&1'), 'device boot');
  assert.equal(gate.heavyJob('ANDROID_HOME="$sdk" android/scripts/run-deskrhythm-tests.sh'), 'device boot');
  assert.equal(gate.heavyJob('android emulator list'), null);
});

test('countHeavyProcesses counts a running emulator once, not its launcher or helpers', () => {
  const ps = [
    '/Volumes/Extern/android-sdk/emulator/qemu/darwin-aarch64/qemu-system-aarch64-headless -avd dr_api36_target -no-window -no-boot-anim',
    '/Volumes/Extern/android-sdk/emulator/emulator -avd dr_api36_target -no-window',
    '/Volumes/Extern/android-sdk/emulator/netsimd --logs',
    '/Volumes/Extern/android-sdk/platform-tools/adb -L tcp:5037 fork-server server',
  ].join('\n');
  assert.equal(gate.countHeavyProcesses(ps), 1);
});
