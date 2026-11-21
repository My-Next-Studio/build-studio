#!/usr/bin/env node

const path = require('path');
const fs = require('fs');

// Drop any inherited PORT before we spawn anything. The Electron hub runs on
// PORT=18080 and that value propagates hub → project-server → tmux server →
// agent shells. This server takes its own port via --port (below), never
// process.env.PORT, so removing it here is safe — and it stops project dev
// servers an agent starts (whose port is typically `process.env.PORT ?? <default>`)
// from binding the hub's port and blanking the app. See the agent start script's
// `unset PORT` for the belt-and-suspenders half.
delete process.env.PORT;

// The hub's Next.js internals and NODE_ENV=production go the same way, and are
// cleared from a tmux server that is already running, which keeps the
// environment it started with (lib/hub-env.js).
{
  const { stripHubEnv, stripHubEnvFromTmux } = require('./lib/hub-env');
  const stripped = stripHubEnv(process.env);
  const fromTmux = stripHubEnvFromTmux((tmuxArgs) => require('child_process')
    .execFileSync('tmux', tmuxArgs, { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }));
  if (stripped.length || fromTmux.length) {
    console.log(`[hub-env] removed hub variables: process ${stripped.join(', ') || 'none'}; tmux ${fromTmux.join(', ') || 'none'}`);
  }
}

// Parse CLI args: --project <path> --port <port>
const args = process.argv.slice(2);
let projectRoot = null;
let portOverride = null;

for (let i = 0; i < args.length; i++) {
  if (args[i] === '--project' && args[i + 1]) {
    projectRoot = path.resolve(args[i + 1]);
    i++;
  } else if (args[i] === '--port' && args[i + 1]) {
    portOverride = parseInt(args[i + 1], 10);
    i++;
  } else if (!args[i].startsWith('--')) {
    projectRoot = path.resolve(args[i]);
  }
}

// Fall back to cwd only after args are parsed (avoids crash in Electron where cwd may not exist)
if (!projectRoot) {
  try { projectRoot = process.cwd(); } catch { }
}
if (!projectRoot) {
  console.error('Error: --project <path> is required');
  process.exit(1);
}

const configPath = path.join(projectRoot, '.build-studio', 'config.yaml');
if (!fs.existsSync(configPath)) {
  console.error(`Error: no .build-studio/config.yaml found in ${projectRoot}`);
  process.exit(1);
}

const { startServer } = require('./lib/server');
startServer(projectRoot, { portOverride });
