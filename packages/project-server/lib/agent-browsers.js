'use strict';

// Playwright browser sessions an agent opens outlive the agent.
//
// Agents drive browsers with `playwright-cli -s=<name> open …`. Each session is
// a detached daemon (`node …/playwright-core/lib/tools/cli-daemon/program.js
// <name>`, reparented to launchd) with a chrome-headless-shell and its helpers
// below it. The role files tell agents to `playwright-cli close` when they are
// done, but an agent forgets, or is killed first, and the daemon stays: three
// of them had been running for two and a half days in one project. A plain
// `playwright-cli list` or `close-all` cannot find them either, because the CLI
// only sees sessions of the workspace it is run from, and two of the three had
// been opened from temp folders, not the agent's worktree.
//
// So Build Studio marks what it spawns and cleans up after it. Every agent it
// launches gets BUILD_STUDIO_AGENT in its environment, naming the project, the
// run and the agent. The daemon inherits it (the CLI spawns it with its own
// environment), and so do the browser processes below it. When the agent's
// work ends, the daemons carrying that agent's marker are closed:
//
//   1. `playwright-cli -s=<name> close`, run from the daemon's own folder with
//      the daemon's own Playwright, so the browser shuts down cleanly. Only
//      when the session registry provably points at THIS daemon's socket: the
//      registry is shared by every workspace without a `.playwright` folder,
//      so an agent's `default` session and the owner's own `default` session
//      live in the same place, and the newest one wins the name.
//   2. SIGTERM to the daemon, if it is still there.
//   3. SIGKILL to the daemon and anything left of its browser processes.
//
// Before each signal the process is checked again: same pid, same command, and
// for the daemon the same marker, so a reused pid is never signalled. A process
// without this project's marker is never touched: the owner's own sessions,
// the Claude in Chrome extension, another project's agents, a test runner's
// browsers (those are not cli-daemons at all).
//
// Reading another process's environment: Linux has /proc/<pid>/environ. macOS
// prints it after the command line with `ps -E`, for processes of the same
// user that are not Apple platform binaries — node and chrome-headless-shell
// qualify. The marker's value holds only [A-Za-z0-9_.-], so it reads back as
// one space-delimited token.

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');

const AGENT_VAR = 'BUILD_STUDIO_AGENT';
const PS_TIMEOUT_MS = 5000;
const CLOSE_TIMEOUT_MS = 20_000;
const EXIT_WAIT_MS = 5000;
const TERM_GRACE_MS = 5000;

const part = (s) => String(s == null ? '' : s).replace(/[^A-Za-z0-9_-]/g, '-') || 'x';
const encode = (s) => Buffer.from(String(s == null ? '' : s), 'utf8').toString('base64url') || 'x';
const decode = (s) => { try { return Buffer.from(String(s), 'base64url').toString('utf8'); } catch (_) { return null; } };

/** Short, stable tag for a project, so two projects' markers never match. */
function projectTag(projectRoot) {
  return crypto.createHash('sha1').update(path.resolve(String(projectRoot))).digest('hex').slice(0, 12);
}

/**
 * The marker an agent carries. `scope` says how the agent's liveness is known
 * (see sweep): 'wf' a workflow agent (runKey = workflow id, agentKey = window),
 * 'tmux' an agent in its own tmux window (use tmuxAgentMarker),
 * 'os' a one-shot run (runKey = run id).
 */
function agentMarker({ projectRoot, scope, runKey, agentKey }) {
  return [projectTag(projectRoot), part(scope), part(runKey), part(agentKey)].join('.');
}

/**
 * The marker for an agent running in its own tmux window. The session and
 * window names are kept whole (base64url), so the sweep can ask tmux about
 * exactly that window: a name squeezed into the marker's alphabet could point
 * at a window that does not exist and make a live agent look finished.
 */
function tmuxAgentMarker({ projectRoot, sessionName, window }) {
  return agentMarker({ projectRoot, scope: 'tmux', runKey: encode(sessionName), agentKey: encode(window) });
}

/** `session:window` of a 'tmux' marker, or null. */
function tmuxTargetOf(marker) {
  if (!marker || marker.scope !== 'tmux') return null;
  const session = decode(marker.runKey);
  const window = decode(marker.agentKey);
  return session && window ? `${session}:${window}` : null;
}

function describeMarker(m) {
  return m.scope === 'tmux' ? `tmux ${tmuxTargetOf(m) || '?'}` : `${m.scope} ${m.runKey}/${m.agentKey}`;
}

function parseMarker(value) {
  const m = /^([0-9a-f]{12})\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/.exec(String(value || ''));
  return m ? { value: m[0], projectTag: m[1], scope: m[2], runKey: m[3], agentKey: m[4] } : null;
}

/** For a start script. The value needs no quoting: [A-Za-z0-9_.-] only. */
function envLine(marker) {
  return `export ${AGENT_VAR}=${marker}\n`;
}

/** For a command typed into a pane: applies to that one command only. */
function envPrefix(marker) {
  return `${AGENT_VAR}=${marker} `;
}

/**
 * A playwright-cli session daemon: `<node> <dir>/cli-daemon/program.js <name>
 * [--flags]`. Returns its parts, or null for anything else.
 */
function parseDaemonCommand(command) {
  const tokens = String(command || '').trim().split(/\s+/);
  const i = tokens.findIndex((t) => /[\\/]cli-daemon[\\/]program\.js$/.test(t) && /playwright/.test(t));
  if (i < 1) return null;
  const session = tokens.slice(i + 1).find((t) => !t.startsWith('-'));
  if (!session) return null;
  const toolsDir = path.dirname(path.dirname(tokens[i]));
  return {
    node: tokens[0],
    program: tokens[i],
    session,
    clientCli: path.join(toolsDir, 'cli-client', 'cli.js'),
    // playwright-core/lib/tools → playwright-core/package.json
    corePackageJson: path.join(path.dirname(path.dirname(toolsDir)), 'package.json'),
  };
}

// --- Process inspection (real implementations; tests inject their own) -----

function listProcesses() {
  const r = spawnSync('ps', ['-A', '-o', 'pid=,ppid=,command='], { encoding: 'utf8', timeout: PS_TIMEOUT_MS });
  return (r.stdout || '').split('\n').map((line) => {
    const m = line.match(/^\s*(\d+)\s+(\d+)\s+(.*)$/);
    return m ? { pid: Number(m[1]), ppid: Number(m[2]), command: m[3] } : null;
  }).filter(Boolean);
}

function readMarker(pid) {
  try {
    const entry = fs.readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0').find((e) => e.startsWith(`${AGENT_VAR}=`));
    return entry ? entry.slice(AGENT_VAR.length + 1) : null;
  } catch (_) { /* not Linux, or the process is gone */ }
  const r = spawnSync('ps', ['-E', '-ww', '-o', 'command=', '-p', String(pid)], { encoding: 'utf8', timeout: PS_TIMEOUT_MS });
  const m = new RegExp(`(?:^|\\s)${AGENT_VAR}=([A-Za-z0-9_.-]+)(?=\\s|$)`).exec(r.stdout || '');
  return m ? m[1] : null;
}

function lsofNames(args) {
  const r = spawnSync('lsof', args, { encoding: 'utf8', timeout: PS_TIMEOUT_MS });
  return (r.stdout || '').split('\n').filter((l) => l.startsWith('n')).map((l) => l.slice(1));
}

function cwdOf(pid) {
  try { return fs.readlinkSync(`/proc/${pid}/cwd`); } catch (_) { /* not Linux */ }
  return lsofNames(['-a', '-p', String(pid), '-d', 'cwd', '-Fn'])[0] || null;
}

function socketsOf(pid) {
  return lsofNames(['-a', '-p', String(pid), '-U', '-Fn']).filter((n) => n.startsWith('/'));
}

/** Where playwright-cli keeps its session registry, with no override set. */
function defaultRegistryDir() {
  const home = os.homedir();
  let cache;
  if (process.platform === 'darwin') cache = path.join(home, 'Library', 'Caches');
  else if (process.platform === 'win32') cache = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
  else cache = process.env.XDG_CACHE_HOME || path.join(home, '.cache');
  return path.join(cache, 'ms-playwright', 'daemon');
}

/** Run the daemon's own client: `<node> cli.js -s=<name> close`, from `cwd`. */
function runClose({ node, clientCli, session, cwd, timeoutMs = CLOSE_TIMEOUT_MS }) {
  return new Promise((resolve) => {
    const env = { ...process.env };
    delete env.PLAYWRIGHT_CLI_SESSION;
    delete env.PLAYWRIGHT_DAEMON_SESSION_DIR;
    delete env[AGENT_VAR];
    let child;
    try {
      child = spawn(node, [clientCli, `-s=${session}`, 'close'], { cwd, env, stdio: 'ignore' });
    } catch (_) { resolve(false); return; }
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch (_) {} resolve(false); }, timeoutMs);
    if (timer.unref) timer.unref();
    child.on('error', () => { clearTimeout(timer); resolve(false); });
    child.on('exit', (code) => { clearTimeout(timer); resolve(code === 0); });
  });
}

const sleep = (ms) => new Promise((r) => { const t = setTimeout(r, ms); if (t.unref) t.unref(); });

const DEFAULT_DEPS = {
  listProcesses, readMarker, cwdOf, socketsOf, runClose, sleep,
  kill: (pid, sig) => process.kill(pid, sig),
  exists: (p) => { try { return fs.existsSync(p); } catch (_) { return false; } },
  isDir: (p) => { try { return fs.statSync(p).isDirectory(); } catch (_) { return false; } },
  readFile: (p) => fs.readFileSync(p, 'utf8'),
  realpath: (p) => { try { return fs.realpathSync(p); } catch (_) { return p; } },
  registryDir: defaultRegistryDir,
  log: (msg) => console.log(msg),
  exitWaitMs: EXIT_WAIT_MS,
  termGraceMs: TERM_GRACE_MS,
};

// --- Finding -----------------------------------------------------------------

/**
 * The session daemons of `projectRoot`'s agents that `match` accepts.
 * `match(marker)` gets the parsed marker; omit it to take every one of them.
 * Each result carries the daemon's descendants, so its browser processes can
 * be stopped even after the daemon is gone.
 */
function findAgentBrowsers({ projectRoot, match = () => true }, deps = {}) {
  const d = { ...DEFAULT_DEPS, ...deps };
  const tag = projectTag(projectRoot);
  let procs;
  try { procs = d.listProcesses(); } catch (_) { return []; }
  const children = new Map();
  for (const p of procs) {
    if (!children.has(p.ppid)) children.set(p.ppid, []);
    children.get(p.ppid).push(p);
  }
  const found = [];
  for (const p of procs) {
    if (p.pid === process.pid) continue;
    const daemon = parseDaemonCommand(p.command);
    if (!daemon) continue;
    let marker;
    try { marker = parseMarker(d.readMarker(p.pid)); } catch (_) { marker = null; }
    if (!marker || marker.projectTag !== tag) continue;
    let wanted = false;
    try { wanted = !!match(marker); } catch (_) { wanted = false; }
    if (!wanted) continue;
    const descendants = [];
    const queue = [...(children.get(p.pid) || [])];
    while (queue.length) {
      const c = queue.shift();
      descendants.push({ pid: c.pid, command: c.command });
      queue.push(...(children.get(c.pid) || []));
    }
    found.push({ pid: p.pid, command: p.command, ...daemon, marker, descendants });
  }
  return found;
}

// --- Closing -----------------------------------------------------------------

/** The registry hash the client computes when run from `cwd` (registry.js). */
function clientRegistryHash(cwd, corePackageJson, d) {
  let workspaceDir;
  let dir = cwd;
  for (let i = 0; i < 10; i++) {
    if (d.isDir(path.join(dir, '.playwright'))) { workspaceDir = dir; break; }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return crypto.createHash('sha1').update(workspaceDir || d.realpath(corePackageJson)).digest('hex').slice(0, 16);
}

/**
 * Whether `playwright-cli -s=<name> close` run from `cwd` reaches THIS daemon
 * and no other: the client resolves the registry the daemon listens under,
 * and that registry's entry for the name is this daemon's socket.
 */
function closeReachesDaemon(daemon, cwd, d) {
  if (!cwd || !d.isDir(cwd) || !d.exists(daemon.clientCli)) return false;
  let sockets;
  try { sockets = d.socketsOf(daemon.pid); } catch (_) { return false; }
  const suffix = `-${daemon.session}.sock`;
  const socket = (sockets || []).find((s) => s.endsWith(suffix) && /^[0-9a-f]{16}$/.test(path.basename(s).slice(0, -suffix.length)));
  if (!socket) return false;
  const hash = path.basename(socket).slice(0, 16);
  if (clientRegistryHash(cwd, daemon.corePackageJson, d) !== hash) return false;
  try {
    const entry = JSON.parse(d.readFile(path.join(d.registryDir(), hash, `${daemon.session}.session`)));
    return entry.socketPath === socket;
  } catch (_) { return false; }
}

/** pid → command, for re-checking a process before it is signalled. */
function snapshot(d) {
  try { return new Map(d.listProcesses().map((p) => [p.pid, p.command])); } catch (_) { return new Map(); }
}

function daemonStillOurs(daemon, d) {
  if (snapshot(d).get(daemon.pid) !== daemon.command) return false;
  try { return d.readMarker(daemon.pid) === daemon.marker.value; } catch (_) { return false; }
}

async function waitGone(daemon, d, ms) {
  const step = 250;
  for (let waited = 0; waited < ms; waited += step) {
    if (!daemonStillOurs(daemon, d)) return true;
    await d.sleep(step);
  }
  return !daemonStillOurs(daemon, d);
}

function signal(pid, sig, d) {
  try { d.kill(pid, sig); return true; } catch (_) { return false; }
}

const inFlight = new Set();

/**
 * Close one daemon and its browser. Never throws.
 * @returns {Promise<{pid, session, cwd, how, leftovers}>} how: 'close' |
 *   'SIGTERM' | 'SIGKILL' | 'gone' (it exited before anything was sent)
 */
async function closeDaemon(daemon, d) {
  let cwd = null;
  try { cwd = d.cwdOf(daemon.pid); } catch (_) { cwd = null; }
  let how = null;
  if (closeReachesDaemon(daemon, cwd, d)) {
    await d.runClose({ node: daemon.node, clientCli: daemon.clientCli, session: daemon.session, cwd });
    if (await waitGone(daemon, d, d.exitWaitMs)) how = 'close';
  }
  if (!how) {
    if (!daemonStillOurs(daemon, d)) how = 'gone';
    else {
      signal(daemon.pid, 'SIGTERM', d);
      if (await waitGone(daemon, d, d.termGraceMs)) how = 'SIGTERM';
      else {
        if (daemonStillOurs(daemon, d)) signal(daemon.pid, 'SIGKILL', d);
        how = 'SIGKILL';
      }
    }
  }
  // Browser processes normally go with the daemon. Whatever is left, with the
  // same pid and command as when the daemon was found, is killed.
  let leftovers = 0;
  if (daemon.descendants.length) {
    const now = snapshot(d);
    const left = daemon.descendants.filter((c) => now.get(c.pid) === c.command);
    if (left.length) {
      await d.sleep(500);
      const later = snapshot(d);
      for (const c of left) {
        if (later.get(c.pid) === c.command && signal(c.pid, 'SIGKILL', d)) leftovers++;
      }
    }
  }
  return { pid: daemon.pid, session: daemon.session, cwd, how, leftovers };
}

/**
 * Close the browser sessions of `projectRoot`'s agents that `match` accepts.
 * Never throws and never rejects: an agent or a run ending must not fail
 * because of cleanup.
 *
 * @param {object} opts
 * @param {string} opts.projectRoot
 * @param {function} [opts.match]   (marker) => boolean
 * @param {string} [opts.reason]    for the log line
 * @param {function} [opts.logTo]   (lines: string[]) => void, e.g. the run's log
 * @returns {Promise<object[]>} one result per daemon closed
 */
async function closeAgentBrowsers({ projectRoot, match, reason = 'agent ended', logTo } = {}, deps = {}) {
  const d = { ...DEFAULT_DEPS, ...deps };
  let daemons;
  try {
    daemons = findAgentBrowsers({ projectRoot, match }, d).filter((x) => !inFlight.has(x.pid));
  } catch (_) { return []; }
  if (!daemons.length) return [];
  for (const x of daemons) inFlight.add(x.pid);
  try {
    const results = await Promise.all(daemons.map((x) => closeDaemon(x, d).catch(() => (
      { pid: x.pid, session: x.session, cwd: null, how: 'failed', leftovers: 0 }
    ))));
    const lines = results.map((r, i) => {
      const m = daemons[i].marker;
      const extra = r.leftovers ? `, ${r.leftovers} browser process(es) killed` : '';
      const verb = r.how === 'gone' ? 'already exited:' : r.how === 'failed' ? 'could not close' : 'closed';
      const by = r.how === 'gone' || r.how === 'failed' ? '' : ` by ${r.how === 'close' ? 'playwright-cli close' : r.how}`;
      return `${verb} Playwright session '${r.session}' (pid ${r.pid}, ${describeMarker(m)})${by}${r.cwd ? ` in ${r.cwd}` : ''}${extra}`;
    });
    for (const line of lines) d.log(`[agent-browsers] ${reason}: ${line}`);
    if (typeof logTo === 'function') {
      try { logTo(lines, reason); } catch (_) { /* the log is a record, not a gate */ }
    }
    return results;
  } finally {
    for (const x of daemons) inFlight.delete(x.pid);
  }
}

/** Fire and forget, for callers on a request path or a sync hook. */
function closeAgentBrowsersLater(opts, deps) {
  closeAgentBrowsers(opts, deps).catch(() => {});
}

/**
 * The sweep's rule: is the agent that opened a browser still at work?
 *
 *   'wf'    while its run is the project's workflow, not completed, and the
 *           agent is 'running' there or its CLI is still alive in its window
 *           (a resumed or limit-blocked agent keeps its browser).
 *   'tmux'  while its CLI is alive in its window.
 *   other   always: those are closed by whoever started them.
 *
 * @param {object} m     parsed marker
 * @param {object} deps  { loadWorkflow, agentsOf(wf), tmuxAgentRunning(target) }
 */
function isAgentLive(m, { loadWorkflow, agentsOf, tmuxAgentRunning }) {
  if (m.scope === 'wf') {
    const wf = loadWorkflow();
    if (!wf || !wf.id || part(wf.id) !== m.runKey || wf.currentStep === 'completed') return false;
    const running = (agentsOf(wf) || []).some((a) => a && a.status === 'running'
      && a.window && part(a.window) === m.agentKey);
    if (running) return true;
    return !!wf.sessionName && !!tmuxAgentRunning(`${wf.sessionName}:${m.agentKey}`);
  }
  if (m.scope === 'tmux') {
    const target = tmuxTargetOf(m);
    return !target || !!tmuxAgentRunning(target);
  }
  return true;
}

/**
 * Close every agent browser of `projectRoot` whose agent is no longer live.
 * `isLive(marker)` decides; it should return true when it cannot tell, so an
 * unknown case is left alone. The safety net behind the explicit closes:
 * catches a step skipped by hand, an agent that died and was given up on, and
 * a project-server restarted while a daemon was running.
 */
function sweep({ projectRoot, isLive, logTo }, deps = {}) {
  return closeAgentBrowsers({
    projectRoot,
    reason: 'agent no longer running',
    match: (m) => { try { return !isLive(m); } catch (_) { return false; } },
    logTo,
  }, deps);
}

module.exports = {
  AGENT_VAR,
  agentMarker,
  tmuxAgentMarker,
  tmuxTargetOf,
  parseMarker,
  envLine,
  envPrefix,
  projectTag,
  markerPart: part,
  parseDaemonCommand,
  findAgentBrowsers,
  closeAgentBrowsers,
  closeAgentBrowsersLater,
  isAgentLive,
  sweep,
  // for tests
  closeReachesDaemon,
  clientRegistryHash,
};
