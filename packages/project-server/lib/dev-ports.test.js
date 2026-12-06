'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const devPorts = require('./dev-ports');
const {
  devServerRoles, devServerUrls, devUrlEnvLines, allocateDevPorts,
  readClaims, claimedByOther, writeClaims, CLAIM_FRESH_MS,
} = devPorts;

const VALKOMNA = [
  { name: 'backend', cmd: 'npm run dev', port: 4000 },
  { name: 'frontend', cmd: 'npm run dev', port: 5173 },
  { name: 'admin (local)', cmd: 'npm run dev -- --port 5174' },
];
const FAZON = [{ name: 'web', cmd: 'npm run dev', port: 4321 }];

// ── roles ────────────────────────────────────────────────────────────────────

test('frontend and backend by name, as before', () => {
  assert.deepEqual(devServerRoles(VALKOMNA), { frontend: 'frontend', backend: 'backend' });
});

// fazon (2026-10-27): its one server is `web`, so it exported nothing.
test('a single server under any name is the frontend', () => {
  assert.deepEqual(devServerRoles(FAZON), { frontend: 'web', backend: null });
});

test('an explicit role wins over the name', () => {
  const cmds = [{ name: 'api', role: 'backend', port: 3000 }, { name: 'site', role: 'frontend', port: 3001 }, { name: 'frontend', port: 9 }];
  assert.deepEqual(devServerRoles(cmds), { frontend: 'site', backend: 'api' });
});

test('two unnamed candidates are not guessed between', () => {
  const cmds = [{ name: 'web', port: 3000 }, { name: 'docs', port: 3001 }];
  assert.equal(devServerRoles(cmds).frontend, null);
});

test('a server without a port is never the guessed frontend', () => {
  assert.deepEqual(devServerRoles([{ name: 'backend', port: 4000 }, { name: 'worker' }]), { frontend: null, backend: 'backend' });
});

// ── URLs and the exported lines ──────────────────────────────────────────────

test('urls come from the ports this workflow started, backend on 127.0.0.1', () => {
  assert.deepEqual(devServerUrls({ backend: 4100, frontend: 5273 }, VALKOMNA),
    { frontend: 'http://localhost:5273', backend: 'http://127.0.0.1:4100' });
  assert.equal(devUrlEnvLines({ web: 4421 }, FAZON), 'export E2E_BASE_URL=http://localhost:4421\n');
});

test('no started server, nothing exported', () => {
  assert.equal(devUrlEnvLines({}, VALKOMNA), '');
  assert.equal(devUrlEnvLines(undefined, VALKOMNA), '');
});

// ── allocation ───────────────────────────────────────────────────────────────

test('free ports: configured + 100, and a server with no port is left alone', () => {
  const r = allocateDevPorts({ devCmds: VALKOMNA, isTaken: () => false });
  assert.deepEqual(r.ports, { backend: 4100, frontend: 5273 });
  assert.deepEqual(r.moved, []);
});

// The collision: two projects on 5173 both took 5273, and the second to reach
// QA killed the first one's server.
test('a port held by something else moves to the next free one', () => {
  const r = allocateDevPorts({ devCmds: VALKOMNA, isTaken: (p) => p === 5273 || p === 5274 });
  assert.equal(r.ports.frontend, 5275);
  assert.deepEqual(r.moved, [{ name: 'frontend', wanted: 5273, port: 5275 }]);
});

test('a later round keeps the ports it chose', () => {
  const r = allocateDevPorts({ devCmds: VALKOMNA, previous: { backend: 4100, frontend: 5275 }, isTaken: () => false });
  assert.deepEqual(r.ports, { backend: 4100, frontend: 5275 });
});

test('two servers of one run never get the same port', () => {
  const cmds = [{ name: 'a', port: 3000 }, { name: 'b', port: 3000 }];
  const r = allocateDevPorts({ devCmds: cmds, isTaken: () => false });
  assert.deepEqual(r.ports, { a: 3100, b: 3101 });
});

test('with every port busy it keeps the wanted one rather than inventing one', () => {
  const r = allocateDevPorts({ devCmds: FAZON, isTaken: () => true });
  assert.equal(r.ports.web, 4421);
});

// ── claims ───────────────────────────────────────────────────────────────────

test('a fresh claim by another run blocks; its own, or a stale silent one, does not', () => {
  const now = Date.parse('2026-10-27T12:00:00Z');
  const fresh = new Date(now - 60 * 1000).toISOString();
  const stale = new Date(now - CLAIM_FRESH_MS - 1).toISOString();
  const claims = { 5273: { owner: 'fazon/wf1', at: fresh }, 5274: { owner: 'run-studio/wf2', at: stale } };
  assert.equal(claimedByOther(claims, 5273, 'valkomna/wf3', { now }), true);
  assert.equal(claimedByOther(claims, 5273, 'fazon/wf1', { now }), false);
  assert.equal(claimedByOther(claims, 5274, 'valkomna/wf3', { now }), false);
  assert.equal(claimedByOther(claims, 5274, 'valkomna/wf3', { now, isListening: () => true }), true, 'a listening port still counts');
  assert.equal(claimedByOther(claims, 9999, 'valkomna/wf3', { now }), false);
});

test('writing claims replaces this run\'s old ones and drops dead ones', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dev-ports-')), 'claims.json');
  const now = Date.parse('2026-10-27T12:00:00Z');
  const stale = new Date(now - CLAIM_FRESH_MS - 1).toISOString();
  fs.writeFileSync(file, JSON.stringify({
    5273: { owner: 'valkomna/wf3', at: stale },
    4421: { owner: 'fazon/wf1', at: stale },
    4100: { owner: 'fazon/wf1', at: new Date(now).toISOString() },
  }));
  writeClaims(file, { frontend: 5275 }, 'valkomna/wf3', { now });
  const after = readClaims(file);
  assert.deepEqual(Object.keys(after).sort(), ['4100', '5275']);
  assert.equal(after[5275].owner, 'valkomna/wf3');
});

test('an unreadable claims file reads as empty', () => {
  assert.deepEqual(readClaims(path.join(os.tmpdir(), 'no-such-dir-x', 'claims.json')), {});
});

// ── wiring in workflow.js ────────────────────────────────────────────────────

const SRC = fs.readFileSync(path.join(__dirname, 'api', 'workflow.js'), 'utf8');

test('every script that starts the CLI exports the dev server URLs', () => {
  assert.match(SRC, /\$\{simEnvLine\}\$\{devUrlEnvLine\}\$\{runIdEnvLine\}\$\{suiteEnvLine\}\$\{codexGateEnvLine\}\$\{goalArmLine\}\$\{cliInvocation\}/, 'first launch');
  assert.match(SRC, /\$\{simEnvLine\}\$\{devUrlEnvLine\}\$\{runIdEnvLine\}\$\{suiteEnvLine\}claude --resume /, 'claude resume after a crash or lost session');
  assert.match(SRC, /\$\{simEnvLine\}\$\{devUrlEnvLine\}\$\{runIdEnvLine\}\$\{suiteEnvLine\}\$\{codexGateEnvLine\}codex exec resume/, 'codex resume after a limit');
});

test('workflow.js no longer kills a port it did not record', () => {
  assert.doesNotMatch(SRC, /WORKTREE_PORT_OFFSET/);
  assert.match(SRC, /const ownPort = previouslyReused\[dev\.name\] \? null : \(previous\[dev\.name\] \|\| null\);/);
  assert.match(SRC, /devPorts\.allocateDevPorts\(/);
});

test('the QA prompt and the agents\' environment name the same servers', () => {
  assert.match(SRC, /devPorts\.devServerUrls\(ports, config\.dev_commands\)/);
  assert.match(SRC, /devPorts\.devUrlEnvLines\(wf\.devServerPorts, config\.dev_commands\)/);
});

test('vite dev servers still fail loudly on a taken port', () => {
  assert.match(SRC, /-- --port \$\{wtPort\} --strictPort/);
});

// ── the project's own server, for a run in the main checkout (2026-11-19) ────

const { reusableServers, ownedPorts } = require('./dev-ports');

test('a run in the main checkout uses the server already serving that checkout', () => {
  const r = reusableServers({
    devCmds: [{ name: 'web', port: 3000 }, { name: 'api', port: 4000 }],
    projectRoot: '/p/app',
    worktreesPath: '/p/app/tmp/.worktrees',
    isListening: (port) => port === 3000,
    cwdsOf: () => ['/p/app/apps/web'],
  });
  assert.deepEqual(r, { web: 3000 }, 'the api server is not running: the run starts its own');
});

test('a server on the same port from another checkout, or a worktree, is not borrowed', () => {
  const base = { devCmds: [{ name: 'web', port: 3000 }], projectRoot: '/p/app', worktreesPath: '/p/app/tmp/.worktrees', isListening: () => true };
  assert.deepEqual(reusableServers({ ...base, cwdsOf: () => ['/p/other-app'] }), {});
  assert.deepEqual(reusableServers({ ...base, cwdsOf: () => ['/p/app-two/web'] }), {}, 'a prefix is not inside');
  assert.deepEqual(reusableServers({ ...base, cwdsOf: () => ['/p/app/tmp/.worktrees/exec-X/apps/web'] }), {});
  assert.deepEqual(reusableServers({ ...base, cwdsOf: () => [] }), {});
});

test('a workflow stops only the dev servers it started', () => {
  assert.deepEqual(ownedPorts({ devServerPorts: { web: 3000, api: 4100 }, devServersReused: { web: 3000 } }), { api: 4100 });
  assert.deepEqual(ownedPorts({ devServerPorts: { web: 3100 } }), { web: 3100 });
  assert.deepEqual(ownedPorts({}), {});
});

test('workflow.js borrows only in the main checkout, and never kills a borrowed port', () => {
  assert.match(SRC, /path\.resolve\(worktreePath\) === path\.resolve\(projectRoot\)\s*\?\s*devPorts\.reusableServers\(/);
  assert.doesNotMatch(SRC, /killSessionAndDevPorts\(wf\.sessionName, wf\.devServerPorts\)/);
  assert.match(SRC, /devPorts\.writeClaims\(claimsFile, started,/);
});

// phoclub PHO-046, 2026-12-05: with the project's own server down, the run
// started one on :3100 in the main checkout. Next allows one `next dev` per app,
// so Playwright's webServer could not start and QA ran no E2E, two rounds in a row.
test('a run in the main checkout starts no dev server of its own', () => {
  const { devServersToStart } = devPorts;
  const devCmds = [{ name: 'web', port: 3000 }, { name: 'api', port: 4000 }];
  assert.deepEqual(devServersToStart({ devCmds, reused: {}, inMainCheckout: true }), []);
  assert.deepEqual(devServersToStart({ devCmds, reused: { web: 3000 }, inMainCheckout: true }), []);
  assert.deepEqual(devServersToStart({ devCmds, reused: {}, inMainCheckout: false }).map((d) => d.name), ['web', 'api']);
  assert.deepEqual(devServersToStart({ devCmds, reused: { web: 3000 }, inMainCheckout: false }).map((d) => d.name), ['api']);
  assert.match(SRC, /devPorts\.devServersToStart\(\{ devCmds, reused, inMainCheckout \}\)/);
});
