/**
 * A soft brake on memory-heavy jobs when the machine is short of memory.
 *
 * Several workflows run at once on a 16 GB machine, and the heavy moments are
 * the commands agents run to check their work: type-aware eslint, tsc, test
 * suites, production builds. One typed eslint run in launch-studio peaked at
 * 3.4 GB (2026-11-21) while phoclub's Supabase stack and e2e run were up, and
 * the machine ran out of memory. Nothing in Build Studio decided to run that
 * lint: the builder agent did, as a check, and Build Studio never saw it.
 *
 * So the brake sits where the command starts: a PreToolUse hook on Bash for
 * Claude Code and Codex agents (heavy-gate-hook.js), and before the suites Build Studio
 * runs itself. It is deliberately lenient. It never refuses a command and never
 * waits long: with enough free memory it lets everything through at once, and
 * after MAX_WAIT_MS it lets the command through anyway. Its job is to keep two
 * 3 GB jobs from starting into an already full machine, not to queue work.
 *
 *   free >= SOFT_FREE_PCT              go
 *   LOW_FREE_PCT <= free < SOFT        go unless MAX_HEAVY_WHEN_TIGHT heavy jobs already run
 *   free < LOW_FREE_PCT                wait
 *   waited >= MAX_WAIT_MS              go anyway
 *   memory unreadable                  go
 *
 * Every wait is logged to ~/.build-studio/heavy-gate.jsonl so its cost can be
 * read back, with the job's name only: a command line can carry secrets
 * (`DATABASE_URL=… npm test`).
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const SOFT_FREE_PCT = 30;
const LOW_FREE_PCT = 20;
const MAX_HEAVY_WHEN_TIGHT = 2;
const MAX_WAIT_MS = 3 * 60 * 1000;
const POLL_MS = 10 * 1000;

// Command text an agent types. Matched after quoted strings are removed, so a
// commit message or an echo mentioning eslint is not a lint run.
const HEAVY_COMMANDS = [
  ['eslint', /\beslint\b/],
  ['tsc', /\b(vue-)?tsc\b/],
  ['vitest', /\bvitest\b/],
  ['jest', /\bjest\b/],
  ['playwright test', /\bplaywright\s+test\b/],
  ['build', /\b(next|vite|electron-vite|astro|nuxt)\s+build\b/],
  ['xcodebuild', /\bxcodebuild\b/],
  ['gradle', /\bgradlew?\b/],
  ['npm script', /\b(npm|pnpm|yarn|bun)\s+(run\s+)?(lint|test|build|typecheck|type-check|check|e2e)(:[\w:-]+)?\b/],
  // A device boot holds GBs for as long as it runs, not only while a command
  // does. An Android emulator, an iOS simulator and other projects' stacks
  // together ran the Mac out of memory and it restarted (2026-12-05). Project
  // test runners that boot one (run-deskrhythm-tests.sh) count too.
  ['device boot', /\b(emulator\s+-avd|simctl\s+boot)\b|(^|[\s/])run-[\w-]*tests\.sh\b/],
];

// Processes already running. Matched on the worker binary, so `npx eslint`
// (npm exec + node eslint) counts once, and an idle Gradle daemon not at all.
const HEAVY_PROCESSES = [
  /eslint\/bin\/eslint\.js|node_modules\/\.bin\/eslint\b/,
  /typescript\/bin\/tsc\b|node_modules\/\.bin\/(vue-)?tsc\b/,
  /vitest\.mjs|node_modules\/\.bin\/vitest\b/,
  /jest\/bin\/jest\.js|node_modules\/\.bin\/jest\b/,
  /playwright(\.js|\/cli\.js)?\s+test\b/,
  /next\/dist\/bin\/next\s+build|\bnext\s+build\b/,
  /^\S*xcodebuild\s/,
  // A running Android emulator (the qemu process, not the launcher).
  /(^|\/)qemu-system-[\w-]+\s.*-avd\s/,
];

function stripQuoted(command) {
  return String(command || '').replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, ' ');
}

/** The heavy job a shell command starts, or null. */
function heavyJob(command) {
  const text = stripQuoted(command);
  for (const [name, re] of HEAVY_COMMANDS) {
    if (re.test(text)) return name;
  }
  return null;
}

/** How many heavy jobs a `ps -axo command=` listing shows running. */
function countHeavyProcesses(psListing) {
  let n = 0;
  for (const line of String(psListing || '').split('\n')) {
    const cmd = line.trim();
    if (cmd && HEAVY_PROCESSES.some((re) => re.test(cmd))) n++;
  }
  return n;
}

/** System-wide free memory % from `memory_pressure -Q`, or null. */
function parseFreePercent(text) {
  const m = /free percentage:\s*(\d+)%/i.exec(String(text || ''));
  return m ? Number(m[1]) : null;
}

/** 'go' or 'wait' — see the table in the header. */
function decide({ freePct, heavyRunning, waitedMs }) {
  if (freePct == null) return 'go';
  if (waitedMs >= MAX_WAIT_MS) return 'go';
  if (freePct >= SOFT_FREE_PCT) return 'go';
  if (freePct >= LOW_FREE_PCT) return heavyRunning < MAX_HEAVY_WHEN_TIGHT ? 'go' : 'wait';
  return 'wait';
}

function sample() {
  let freePct = null;
  let heavyRunning = 0;
  try {
    freePct = parseFreePercent(execFileSync('memory_pressure', ['-Q'], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }));
  } catch (_) { /* not macOS, or it failed: no brake */ }
  try {
    heavyRunning = countHeavyProcesses(execFileSync('ps', ['-axo', 'command='], { encoding: 'utf8', timeout: 5000, maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] }));
  } catch (_) { /* count stays 0: the memory reading alone decides */ }
  return { freePct, heavyRunning };
}

function logPath(home = os.homedir()) {
  return path.join(home, '.build-studio', 'heavy-gate.jsonl');
}

function logWait(entry) {
  try {
    const file = logPath();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n');
  } catch (_) { /* logging must never hold up the job */ }
}

/**
 * Wait (synchronously) until there is room for `job`. For the hook, which is a
 * short-lived process with nothing else to do. Returns what happened.
 */
function waitForRoomSync({ job, source, cwd, sampler = sample, sleep = sleepSync, now = Date.now, log = logWait } = {}) {
  const started = now();
  const first = sampler();
  let s = first;
  let waited = false;
  while (decide({ ...s, waitedMs: now() - started }) === 'wait') {
    waited = true;
    sleep(POLL_MS);
    s = sampler();
  }
  return finish({ job, source, cwd, started, waited, first, last: s, now, log });
}

/** The same, without blocking the event loop — for the project-server itself. */
async function waitForRoom({ job, source, cwd, sampler = sample, now = Date.now, log = logWait, delay = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const started = now();
  const first = sampler();
  let s = first;
  let waited = false;
  while (decide({ ...s, waitedMs: now() - started }) === 'wait') {
    waited = true;
    await delay(POLL_MS);
    s = sampler();
  }
  return finish({ job, source, cwd, started, waited, first, last: s, now, log });
}

function finish({ job, source, cwd, started, waited, first, last, now, log }) {
  // Only a real wait counts: the time spent sampling memory (~0.2 s) is not
  // one, and logging it would put every heavy command in the log.
  const waitedMs = waited ? now() - started : 0;
  const outcome = { job, waitedMs, freeAtStart: first.freePct, freeAtGo: last.freePct, heavyRunning: last.heavyRunning, gaveUp: waitedMs >= MAX_WAIT_MS };
  if (waited) log({ source, cwd, ...outcome });
  return outcome;
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Claude Code settings that install the hook for one agent. Passed with
 * `--settings`, so it applies to Build Studio's agents only — not to the
 * owner's own sessions in the same checkout.
 */
function stableNodeBin() {
  // process.execPath is the versioned Cellar path (…/Cellar/node/25.6.1/bin/
  // node), which a `brew upgrade` deletes. The hook would then fail on every
  // Bash call (non-blocking, but noise) until the next launch rewrote it.
  for (const p of ['/opt/homebrew/bin/node', '/usr/local/bin/node']) {
    try { if (fs.existsSync(p)) return p; } catch (_) {}
  }
  return process.execPath;
}

function agentHookSettings({ nodeBin = stableNodeBin(), hookScript = HOOK_SCRIPT } = {}) {
  return {
    hooks: {
      PreToolUse: [{
        matcher: 'Bash',
        hooks: [{
          type: 'command',
          command: `'${nodeBin}' '${hookScript}'`,
          // Seconds. Above MAX_WAIT_MS plus the sampling, so the hook ends the
          // wait itself rather than being cut off by Claude Code.
          timeout: Math.ceil(MAX_WAIT_MS / 1000) + 60,
        }],
      }],
    },
  };
}

// Codex has no per-launch settings file to carry the hook. A hook passed with
// `-c hooks…` is skipped until trusted, and trusting one asks the owner every
// launch. So the Codex hook lives in the owner's own $CODEX_HOME/hooks.json,
// where trusting it once (`/hooks` in codex) holds. It then runs for every
// Codex session on the machine, the owner's own too, so it acts only where
// Build Studio's start script exports AGENT_ENV_VAR, and exits at once elsewhere.
const AGENT_ENV_VAR = 'BUILD_STUDIO_HEAVY_GATE';
const AGENTS_ONLY_FLAG = '--build-studio-agents-only';
const HOOK_SCRIPT = path.join(__dirname, 'heavy-gate-hook.js');

function codexHookCommand({ nodeBin = stableNodeBin(), hookScript = HOOK_SCRIPT } = {}) {
  return `'${nodeBin}' '${hookScript}' ${AGENTS_ONLY_FLAG}`;
}

function hookScriptOf(command) {
  const m = /'([^']*heavy-gate-hook\.js)'/.exec(String(command || ''));
  return m ? m[1] : null;
}

/**
 * Adds the hook to $CODEX_HOME/hooks.json, keeping everything else in it.
 * Codex trusts a hook by the hash of its definition, so an existing entry is
 * left exactly as it is while its script still exists: rewriting it (another
 * checkout, another node path) would put it back up for review. Only an entry
 * whose script is gone is repointed. Never throws; a hooks.json it cannot read
 * is left alone.
 *
 * Returns { status: 'present' | 'installed' | 'updated' | 'skipped', file, reason? }.
 */
function ensureCodexHook({
  codexHome = process.env.CODEX_HOME || path.join(os.homedir(), '.codex'),
  nodeBin = stableNodeBin(),
  hookScript = HOOK_SCRIPT,
} = {}) {
  const file = path.join(codexHome, 'hooks.json');
  try {
    if (!fs.existsSync(codexHome)) return { status: 'skipped', file, reason: 'no Codex home' };
    let doc = {};
    if (fs.existsSync(file)) {
      try { doc = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) {
        return { status: 'skipped', file, reason: 'hooks.json is not valid JSON, left alone' };
      }
    }
    if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return { status: 'skipped', file, reason: 'hooks.json is not an object' };
    if (doc.hooks == null) doc.hooks = {};
    if (typeof doc.hooks !== 'object' || Array.isArray(doc.hooks)) return { status: 'skipped', file, reason: '"hooks" is not an object' };
    if (doc.hooks.PreToolUse == null) doc.hooks.PreToolUse = [];
    if (!Array.isArray(doc.hooks.PreToolUse)) return { status: 'skipped', file, reason: '"PreToolUse" is not a list' };

    const command = codexHookCommand({ nodeBin, hookScript });
    let status = 'installed';
    let existing = null;
    for (const entry of doc.hooks.PreToolUse) {
      for (const h of (entry && Array.isArray(entry.hooks) ? entry.hooks : [])) {
        if (h && hookScriptOf(h.command)) existing = existing || h;
      }
    }
    if (existing) {
      if (fs.existsSync(hookScriptOf(existing.command))) return { status: 'present', file };
      existing.command = command;
      status = 'updated';
    } else {
      doc.hooks.PreToolUse.push({
        matcher: 'Bash',
        hooks: [{ type: 'command', command, timeout: Math.ceil(MAX_WAIT_MS / 1000) + 60 }],
      });
    }
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(doc, null, 2) + '\n');
    fs.renameSync(tmp, file);
    return { status, file };
  } catch (e) {
    return { status: 'skipped', file, reason: e.message };
  }
}

module.exports = {
  SOFT_FREE_PCT, LOW_FREE_PCT, MAX_HEAVY_WHEN_TIGHT, MAX_WAIT_MS, POLL_MS,
  AGENT_ENV_VAR, AGENTS_ONLY_FLAG,
  heavyJob, countHeavyProcesses, parseFreePercent, decide,
  sample, waitForRoomSync, waitForRoom, agentHookSettings, logPath,
  codexHookCommand, ensureCodexHook,
};
